import { v, type ObjectType } from "convex/values";
import { type QueryCtx, type MutationCtx } from "../../_generated/server";
import { type Doc, type Id } from "../../_generated/dataModel";
import { requireHouseholdDoc } from "../household_access";
import { localToday } from "../local_date_validation";
import { appendActivity, beginWrite, finishWrite, protection } from "../billWrite";
import { baselineFor, exceptionsFor, occurrenceAt } from "../billSeries";
import { occurrenceDates, scheduleFacts } from "../../../shared/utils/bill-occurrences";
import { type Schedule } from "../../../shared/utils/bills";
import { accountFor, entryState, laterCheckpoint, protectedReads } from "./shared";
import { fundingFor } from "./funding";
import { coveredOccurrence, releaseCovered } from "./covered";

/** What undoing a resolution would touch. Throws when the entry cannot be undone. */
async function undoable(
  ctx: QueryCtx,
  household: Doc<"households">,
  activityId: Id<"billActivity">,
) {
  const item = await requireHouseholdDoc(
    ctx,
    "billActivity",
    activityId,
    household._id,
    "Transaction not found",
  );
  const { actionType, pendingId } = item;
  // A posted hold is undone here. The record of what a pending entry covers is not:
  // that is undone through the payment itself.
  let target = null;
  if (actionType === "pending_post" && pendingId)
    target = await coveredOccurrence(ctx, household, pendingId);
  else if (
    (actionType === "payment" || actionType === "reflected" || actionType === "skip") &&
    !pendingId
  ) {
    const { occurrence, planId, slot, originalDate } = item;
    if (occurrence && planId && slot !== undefined)
      target = { occurrence, planId, slot, originalDate };
  }
  const state = await entryState(ctx, activityId);
  if (state?.reopened) throw Error("Already undone");
  if (!target) throw Error("This entry cannot be undone");
  // A removed transaction already gave its money back; only the occurrence is left.
  const applied = state?.removed || item.included ? 0n : (state ?? item).amount;
  const checkpoint = applied ? await laterCheckpoint(ctx, household, item.accountVersion) : null;
  return { item, state, ...target, applied, checkpoint };
}

const undoOutcome = v.object({ impact: v.int64(), balance: v.int64() });

const undoPreviewArgs = { activityId: v.id("billActivity") };
export const undoPreview = {
  args: undoPreviewArgs,
  returns: v.union(
    v.null(),
    v.object({
      accountVersion: v.number(),
      balance: v.int64(),
      /** Signed effect the entry still has on the recorded balance. */
      applied: v.int64(),
      /** The later balance correction that makes `choice` necessary. */
      checkpoint: v.union(v.null(), v.object({ date: v.string(), balance: v.int64() })),
      reverse: undoOutcome,
      keep: v.union(v.null(), undoOutcome),
      occurrence: v.object({
        seriesId: v.id("billPlans"),
        slot: v.number(),
        originalDate: v.string(),
        date: v.string(),
        name: v.string(),
        amount: v.int64(),
      }),
    }),
  ),
  handler: async (ctx: QueryCtx, { activityId }: ObjectType<typeof undoPreviewArgs>) => {
    const { household, account } = await accountFor(ctx);
    if (!account || !(await protectedReads(ctx, household))) return null;
    const { occurrence, planId, slot, originalDate, applied, checkpoint } = await undoable(
      ctx,
      household,
      activityId,
    );
    const { balance } = account;
    const { name, amount } = occurrence;
    // An undated bill has no stored date: show the day it is due.
    const funding = await fundingFor(ctx, household, account, await baselineFor(ctx, household));
    const dates = occurrenceDates(originalDate ?? occurrence.date, occurrence, funding);
    return {
      accountVersion: account.version ?? 0,
      balance,
      applied,
      checkpoint,
      reverse: { impact: -applied, balance: balance - applied },
      keep: checkpoint && { impact: 0n, balance },
      occurrence: {
        seriesId: planId,
        slot,
        originalDate: dates.originalDate,
        date: dates.date,
        name,
        amount,
      },
    };
  },
};

/**
 * Unmarks a slot resolved ahead of the oldest one. Only while the series still
 * says exactly what was resolved, so nothing about the occurrence changes.
 */
async function reopenInSeries(
  ctx: MutationCtx,
  household: Doc<"households">,
  item: Doc<"billActivity">,
) {
  const { planId, slot, occurrence, originalDate } = item;
  if (!planId || slot === undefined || !occurrence) return false;
  const plan = await ctx.db.get("billPlans", planId);
  if (!plan || plan.householdId !== household._id || plan.closed) return false;
  if (!plan.resolvedSlots?.includes(slot)) return false;
  const found = occurrenceAt(plan, await exceptionsFor(ctx, plan), slot);
  if (!found || found.originalDate !== originalDate) return false;
  const now = scheduleFacts(found.effective);
  const then = scheduleFacts(occurrence);
  const keys = new Set([...Object.keys(now), ...Object.keys(then)]) as Set<keyof Schedule>;
  if ([...keys].some((key) => now[key] !== then[key])) return false;
  const rest = plan.resolvedSlots.filter((resolved) => resolved !== slot);
  await ctx.db.patch("billPlans", planId, {
    resolvedSlots: rest.length ? rest : undefined,
    revision: plan.revision + 1,
  });
  return true;
}

const undoObligationArgs = {
  protect: protection,
  activityId: v.id("billActivity"),
  /** Required across a later balance correction. */
  choice: v.optional(v.union(v.literal("keep"), v.literal("reverse"))),
};
/**
 * Appends a reversal and owes the occurrence again: in its own series when that is
 * unchanged, else as a one-off carrying its series, slot and dates.
 */
export const undoObligation = {
  args: undoObligationArgs,
  returns: v.null(),
  handler: async (
    ctx: MutationCtx,
    { protect, ...args }: ObjectType<typeof undoObligationArgs>,
  ) => {
    const { activityId, choice } = args;
    const { account, household, user } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "undoObligation",
      args: { ...args, protect },
      protect,
    });
    if (!write) return null;
    if (!write.active) throw Error("Bill review is not active");
    const { item, state, occurrence, planId, slot, originalDate, applied, checkpoint } =
      await undoable(ctx, household, activityId);
    if (checkpoint && !choice) throw Error("Choose whether to keep the current balance");
    if (choice === "keep" && !checkpoint) throw Error("No later balance correction to keep");
    const impact = choice === "keep" ? 0n : -applied;
    const balance = account.balance + impact;
    if (BigInt.asIntN(64, balance) !== balance) throw Error("Balance out of range");
    if (impact) await ctx.db.patch("billAccounts", account._id, { balance });

    // While the hold still stands as paid, so other covered bills are kept.
    if (item.pendingId) await releaseCovered(ctx, write, item.pendingId);

    const { name, notes, date, amount, revision } = state ?? item;
    // Marked removed so correcting the original cannot return the money again.
    const marked = {
      householdId: household._id,
      activityId,
      name,
      notes,
      date,
      amount,
      revision: (revision ?? 0) + 1,
      removed: true,
      reopened: true,
    };
    if (state) await ctx.db.replace("billEntryState", state._id, marked);
    else await ctx.db.insert("billEntryState", marked);

    // A posted hold was released above. Anything else goes back to its series when
    // that still holds it unchanged, and stands alone as a one-off when not.
    if (!item.pendingId && !(await reopenInSeries(ctx, household, item))) {
      const original = originalDate ?? item.occurrence!.date;
      await ctx.db.insert("billPlans", {
        ...item.occurrence!,
        householdId: household._id,
        frequency: "Never",
        revision: 0,
        slot,
        seriesId: planId,
        ...(original !== item.occurrence!.date && { originalDate: original }),
      });
    }
    await appendActivity(
      ctx,
      write,
      {
        name,
        notes,
        date: localToday(household, write.now),
        amount: impact,
        included: false,
        revision: 0,
      },
      {
        actionType: "reversal",
        impact,
        faceAmount: 0n,
        originalId: activityId,
        planId,
        slot,
        originalDate,
        dueDate: item.dueDate ?? occurrence.date,
      },
    );
    await finishWrite(ctx, write, account._id);
    return null;
  },
};
