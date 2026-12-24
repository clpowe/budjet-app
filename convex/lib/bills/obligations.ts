import { v, type Infer, type ObjectType } from "convex/values";
import { type QueryCtx, type MutationCtx } from "../../_generated/server";
import { requireHouseholdDoc } from "../household_access";
import { checkDate, localToday } from "../local_date_validation";
import { appendActivity, beginWrite, finishWrite, protection } from "../billWrite";
import {
  baselineFor,
  effectivePlan,
  exceptionsFor,
  MAX_SLOT_OFFSET,
  occurrenceAt,
} from "../billSeries";
import { unresolvedOccurrences } from "../../../shared/utils/bill-occurrences";
import { accountFor, post, protectedReads } from "./shared";
import { fundingFor } from "./funding";
import { resolveSlots } from "./series";
import { adoptReviewed } from "./covered";

const MAX_BATCH = 50;

const MAX_OBLIGATION_PLANS = 1000;

const DEFAULT_OBLIGATION_PAGE = 200;

const MAX_OBLIGATION_PAGE = 500;

const obligationCursor = v.object({
  date: v.string(),
  seriesId: v.id("billPlans"),
  slot: v.number(),
  planId: v.id("billPlans"),
});

const byAge = (a: Infer<typeof obligationCursor>, b: Infer<typeof obligationCursor>) =>
  a.date.localeCompare(b.date) ||
  a.seriesId.localeCompare(b.seriesId) ||
  a.slot - b.slot ||
  a.planId.localeCompare(b.planId);

const obligationsArgs = {
  today: v.string(),
  after: v.optional(obligationCursor),
  limit: v.optional(v.number()),
};
/**
 * Overdue bills, oldest first, independent of any forecast horizon. `incomplete`
 * is true whenever something owed is not in `items`: pass `next` as `after` for
 * the rest. A null `next` with `incomplete` means a series is longer than can be
 * read; resolving its oldest bills brings the others into reach.
 */
export const obligations = {
  args: obligationsArgs,
  returns: v.union(
    v.null(),
    v.object({
      items: v.array(
        v.object({
          planId: v.id("billPlans"),
          seriesId: v.id("billPlans"),
          slot: v.number(),
          revision: v.number(),
          originalDate: v.string(),
          date: v.string(),
          name: v.string(),
          /** Positive cents owed. */
          amount: v.int64(),
        }),
      ),
      incomplete: v.boolean(),
      next: v.union(v.null(), obligationCursor),
      accountVersion: v.number(),
    }),
  ),
  handler: async (ctx: QueryCtx, { today, after, limit }: ObjectType<typeof obligationsArgs>) => {
    checkDate(today);
    const { household, account } = await accountFor(ctx);
    if (!account || !(await protectedReads(ctx, household))) return null;
    const size = limit ?? DEFAULT_OBLIGATION_PAGE;
    if (!Number.isInteger(size) || size < 1 || size > MAX_OBLIGATION_PAGE)
      throw Error("Invalid page size");
    const baseline = await baselineFor(ctx, household);
    const funding = await fundingFor(ctx, household, account, baseline);
    const plans = await ctx.db
      .query("billPlans")
      .withIndex("by_household_and_closed", (q) =>
        q.eq("householdId", household._id).eq("closed", undefined),
      )
      .take(MAX_OBLIGATION_PLANS + 1);
    let truncated = plans.length > MAX_OBLIGATION_PLANS;
    const owed = [];
    for (const stored of plans.slice(0, MAX_OBLIGATION_PLANS)) {
      const plan = baseline ? (await effectivePlan(ctx, baseline, stored))?.plan : stored;
      if (!plan) continue;
      const exceptions = await exceptionsFor(ctx, plan);
      const found = unresolvedOccurrences(plan, exceptions, today, funding);
      truncated ||= found.truncated;
      for (const { slot, originalDate, date, facts } of found.items)
        if (facts.amount < 0n)
          owed.push({
            planId: plan._id,
            seriesId: plan.seriesId ?? plan._id,
            slot,
            revision: plan.revision,
            originalDate,
            date,
            name: facts.name,
            amount: -facts.amount,
          });
    }
    owed.sort(byAge);
    const rest = after ? owed.filter((item) => byAge(item, after) > 0) : owed;
    const items = rest.slice(0, size);
    const last = rest.length > size ? items[items.length - 1]! : null;
    return {
      items,
      incomplete: truncated || last !== null,
      next: last && {
        date: last.date,
        seriesId: last.seriesId,
        slot: last.slot,
        planId: last.planId,
      },
      accountVersion: account.version ?? 0,
    };
  },
};

const occurrenceRef = v.object({ planId: v.id("billPlans"), slot: v.number() });

const resolveObligationsArgs = {
  protect: protection,
  items: v.array(occurrenceRef.extend({ revision: v.number() })),
  action: v.union(v.literal("paid"), v.literal("reflected"), v.literal("skip")),
};
/**
 * Resolves up to `MAX_BATCH` bills in one transaction, each with its own activity
 * row sharing the request ID. If any item changed, nothing is written and the
 * changed ones are returned.
 */
export const resolveObligations = {
  args: resolveObligationsArgs,
  returns: v.object({
    status: v.union(v.literal("resolved"), v.literal("conflict")),
    conflicts: v.array(occurrenceRef),
  }),
  handler: async (
    ctx: MutationCtx,
    { protect, items, action }: ObjectType<typeof resolveObligationsArgs>,
  ) => {
    const { account, household, user } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const selected = new Set(items.map((item) => `${item.planId}/${item.slot}`));
    if (!items.length || items.length > MAX_BATCH || selected.size !== items.length)
      throw Error("Invalid selection");
    // A retry must not be judged against the state its own first attempt produced.
    const earlier = await ctx.db
      .query("billRequests")
      .withIndex("by_householdId_and_requestId", (q) =>
        q.eq("householdId", household._id).eq("requestId", protect.requestId),
      )
      .unique();
    const targets = [];
    const conflicts: Infer<typeof occurrenceRef>[] = [];
    if (!earlier) {
      const baseline = await baselineFor(ctx, household);
      for (const planId of new Set(items.map((item) => item.planId))) {
        const stored = await requireHouseholdDoc(
          ctx,
          "billPlans",
          planId,
          household._id,
          "Bill not found",
        );
        const reviewed =
          baseline && !stored.closed ? await effectivePlan(ctx, baseline, stored) : null;
        const plan = reviewed?.plan ?? stored;
        const live = !stored.closed && (!baseline || reviewed !== null);
        const exceptions = await exceptionsFor(ctx, plan);
        const picked = [];
        for (const item of items) {
          if (item.planId !== planId) continue;
          const occurrence =
            live &&
            item.revision === plan.revision &&
            item.slot - (plan.slot ?? 0) < MAX_SLOT_OFFSET
              ? occurrenceAt(plan, exceptions, item.slot)
              : null;
          if (!occurrence || occurrence.resolved || occurrence.effective.amount >= 0n)
            conflicts.push({ planId, slot: item.slot });
          else picked.push(occurrence);
        }
        targets.push({ plan, reviewed, exceptions, picked });
      }
      if (conflicts.length) return { status: "conflict" as const, conflicts };
    }
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "resolveObligations",
      args: { items, action, protect },
      protect,
    });
    if (!write) return { status: "resolved" as const, conflicts };
    if (!write.active) throw Error("Bill review is not active");
    const today = localToday(household, write.now);
    let current = account;
    for (const { plan, reviewed, exceptions, picked } of targets) {
      if (reviewed?.changed) await adoptReviewed(ctx, write, reviewed);
      for (const { slot, effective, originalDate } of picked) {
        const entry = { name: effective.name, notes: effective.notes, date: today };
        const audit = {
          planId: plan.seriesId ?? plan._id,
          slot,
          originalDate,
          dueDate: effective.date,
          occurrence: effective,
          faceAmount: effective.amount,
        };
        if (action === "paid") {
          await post(
            ctx,
            write,
            current,
            { ...entry, amount: effective.amount },
            { actionType: "payment", ...audit },
          );
          current = { ...current, balance: current.balance + effective.amount };
        } else
          await appendActivity(
            ctx,
            write,
            { ...entry, amount: 0n, included: false, revision: 0 },
            { actionType: action, impact: 0n, ...audit },
          );
      }
      await resolveSlots(
        ctx,
        plan,
        exceptions,
        picked.map((occurrence) => occurrence.slot),
      );
    }
    await finishWrite(ctx, write, account._id);
    return { status: "resolved" as const, conflicts };
  },
};
