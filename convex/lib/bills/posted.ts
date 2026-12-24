import { v, type ObjectType } from "convex/values";
import { type MutationCtx } from "../../_generated/server";
import { requireHouseholdDoc } from "../household_access";
import { localToday } from "../local_date_validation";
import { legacyPaydayDate } from "../../../shared/utils/paydays";
import { transactionFields } from "../bill_fields";
import { appendActivity, beginWrite, finishWrite, protection } from "../billWrite";
import { baselineFor } from "../billSeries";
import { accountFor, checkPostingDate, validBillText, entryState, laterCheckpoint } from "./shared";
import { coveredOccurrence, releaseCovered } from "./covered";

const settlePendingArgs = {
  protect: v.optional(protection),
  id: v.id("billPending"),
  postedOn: v.union(v.string(), v.null()),
};
export const settlePending = {
  args: settlePendingArgs,
  returns: v.null(),
  handler: async (ctx: MutationCtx, { protect, ...args }: ObjectType<typeof settlePendingArgs>) => {
    const { id, postedOn } = args;
    const { account, household, user } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "settlePending",
      args: { ...args, protect },
      protect,
    });
    if (!write) return null;
    const item = await requireHouseholdDoc(
      ctx,
      "billPending",
      id,
      household._id,
      "Pending entry not found",
    );
    const entry = { name: item.name, notes: "", revision: 0, included: false };
    if (postedOn === null) {
      const balance = account.balance - item.amount;
      if (BigInt.asIntN(64, balance) !== balance) throw Error("Balance out of range");
      await ctx.db.patch("billAccounts", account._id, { balance });
      // A release never reached the posted ledger, so only the protected writer records it.
      if (write.active) {
        await releaseCovered(ctx, write, item._id);
        await appendActivity(
          ctx,
          write,
          { ...entry, date: localToday(household, write.now), amount: 0n },
          {
            actionType: "pending_release",
            impact: -item.amount,
            faceAmount: item.amount,
            pendingId: item._id,
            originalDate: item.date,
          },
        );
      }
    } else {
      checkPostingDate(household, postedOn, write.now, "Posting date is in the future");
      await appendActivity(
        ctx,
        write,
        { ...entry, date: postedOn, amount: item.amount },
        {
          actionType: "pending_post",
          impact: 0n,
          faceAmount: item.amount,
          pendingId: item._id,
          originalDate: item.date,
        },
      );
    }
    await ctx.db.delete("billPending", item._id);
    await finishWrite(ctx, write, account._id);
    return null;
  },
};

const revisePostedArgs = {
  protect: v.optional(protection),
  id: v.id("billActivity"),
  revision: v.number(),
  changes: v.union(v.null(), v.object(transactionFields)),
};
export const revisePosted = {
  args: revisePostedArgs,
  returns: v.null(),
  handler: async (ctx: MutationCtx, { protect, ...args }: ObjectType<typeof revisePostedArgs>) => {
    const { id, revision, changes } = args;
    const { account, household, user } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "revisePosted",
      args: { ...args, protect },
      protect,
    });
    if (!write) return null;
    const item = await requireHouseholdDoc(
      ctx,
      "billActivity",
      id,
      household._id,
      "Transaction not found",
    );
    const state = await entryState(ctx, id);
    // Only the protected writer may touch rows that already carry history.
    if (!write.active && (state || item.originalId)) throw Error("Transaction has history");
    if (item.originalId) throw Error("Correct the original transaction");
    const current = state ?? item;
    if ((current.revision ?? 0) !== revision || state?.removed) throw Error("Transaction changed");
    // A confirmed $0 deposit is still an actual, so a later one must be able to replace it.
    const deposit = write.active && item.actionType === "payday_confirm";
    // Schedule edits, skips and the like never moved money.
    if (!current.amount && item.actionType && item.actionType !== "opening" && !deposit)
      throw Error("Nothing to correct");
    if (changes) {
      checkPostingDate(household, changes.date, write.now, "Invalid transaction");
      if (
        !validBillText(changes.name, changes.notes) ||
        (!changes.amount && !deposit) ||
        (item.included && changes.amount > 0n)
      )
        throw Error("Invalid transaction");
    }

    // A reviewed link, or a reviewed "standalone", replaces whatever the notes suggest.
    const link = write.active ? (await baselineFor(ctx, household))?.links.get(id) : undefined;
    let paydayKey = link ? link.matchedPaydayKey : item.paydayKey;
    const legacyDate = link ? undefined : legacyPaydayDate(item);
    if (paydayKey || legacyDate) {
      const key =
        paydayKey ?? legacyDate!.slice(0, 7) + (Number(legacyDate!.slice(-2)) <= 20 ? "-1" : "-2");
      const day = await ctx.db
        .query("billPaydays")
        .withIndex("by_household_and_key", (q) => q.eq("householdId", household._id).eq("key", key))
        .unique();
      if (day && day.amount === current.amount && (paydayKey || day.date === legacyDate)) {
        if (changes && changes.amount < 0n) throw Error("Expected a deposit");
        // Removing a confirmation reopens the original payday, including any date or
        // amount override. A correction keeps what was expected.
        await ctx.db.patch("billPaydays", day._id, {
          amount: changes?.amount,
          ...(!changes && {
            expected: day.overridden ? day.expected : undefined,
            overridden: undefined,
          }),
        });
        paydayKey = key;
      } else if (link && day?.amount === undefined) {
        // The link alone confirms this payday, so it follows the transaction.
        if (changes && changes.amount < 0n) throw Error("Expected a deposit");
      } else if (paydayKey) throw Error("Payday changed");
    }

    const delta = (changes?.amount ?? 0n) - current.amount;
    // Imported payments already counted in the opening balance are informational.
    const impact = item.included ? 0n : delta;

    // Removing a posted hold owes the bill it covered again.
    const removing = !changes && write.active;
    const { pendingId } = item;
    const covered =
      removing && item.actionType === "pending_post" && pendingId
        ? await coveredOccurrence(ctx, household, pendingId)
        : null;
    const paysOccurrence =
      covered !== null ||
      (item.actionType === "payment" && item.planId !== undefined && item.slot !== undefined);
    // Across a balance correction only undo can ask whether to keep the balance.
    if (
      removing &&
      impact &&
      paysOccurrence &&
      (await laterCheckpoint(ctx, household, item.accountVersion))
    )
      throw Error(
        "The balance was corrected after this payment. Undo it and choose whether to keep the current balance",
      );
    if (covered) await releaseCovered(ctx, write, pendingId!);
    const balance = account.balance + impact;
    if (BigInt.asIntN(64, balance) !== balance) throw Error("Balance out of range");
    if (impact) await ctx.db.patch("billAccounts", account._id, { balance });

    const next = changes && { ...changes, name: changes.name.trim() };
    if (!write.active) {
      if (next)
        await ctx.db.patch("billActivity", id, { ...next, revision: revision + 1, paydayKey });
      else await ctx.db.delete("billActivity", id);
    } else {
      const { name, notes, date, amount } = next ?? current;
      const fields = {
        householdId: household._id,
        activityId: id,
        name,
        notes,
        date,
        amount,
        revision: revision + 1,
        removed: !next,
        ...(covered && { reopened: true }),
      };
      if (state) await ctx.db.replace("billEntryState", state._id, fields);
      else await ctx.db.insert("billEntryState", fields);
      await appendActivity(
        ctx,
        write,
        { name, notes, date, amount: delta, included: item.included, revision: 0, paydayKey },
        {
          actionType: next ? "correction" : "reversal",
          impact,
          faceAmount: next ? amount : 0n,
          originalId: id,
          planId: covered?.planId ?? item.planId,
          slot: covered?.slot ?? item.slot,
          originalDate: covered?.originalDate ?? item.originalDate,
        },
      );
    }
    await finishWrite(ctx, write, account._id);
    return null;
  },
};
