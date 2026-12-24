import { v, type ObjectType } from "convex/values";
import { type QueryCtx } from "../../_generated/server";
import { type Doc } from "../../_generated/dataModel";
import { legacyPaydayDate } from "../../../shared/utils/paydays";
import { transactionFields, paydayFields, paydaySettings } from "../bill_fields";
import { rolloutFor } from "../billWrite";
import {
  baselineFor,
  effectivePlan,
  exceptionsFor,
  MAX_SLOT_OFFSET,
  occurrencesFrom,
  type Baseline,
} from "../billSeries";
import { getEffectiveTimeZone } from "../../../shared/utils/household-time-zone";
import { getLocalDateKey } from "../../../shared/utils/local-date";
import { type Schedule } from "../../../shared/utils/bills";
import schema from "../../schema";
import { MAX_BILL_PLANS, MAX_PAYDAYS, accountFor, preferencesFor, entryState } from "./shared";
import { fundingRecords } from "./funding";

const MAX_PENDING_ENTRIES = 500;

const MAX_REVIEW_PER_SERIES = 120;

const MAX_REVIEW_ITEMS = 1000;

const planValidator = schema.tables.billPlans.validator.extend({
  _id: v.id("billPlans"),
  _creationTime: v.number(),
});

const activityValidator = schema.tables.billActivity.validator.extend({
  _id: v.id("billActivity"),
  _creationTime: v.number(),
  /** Set on a corrected row: what it now says. The other fields are as recorded. */
  current: v.optional(v.object({ ...transactionFields, removed: v.boolean() })),
});

const exceptionValidator = schema.tables.billExceptions.validator.extend({
  _id: v.id("billExceptions"),
  _creationTime: v.number(),
});

const checkpointValidator = schema.tables.billCheckpoints.validator.extend({
  _id: v.id("billCheckpoints"),
  _creationTime: v.number(),
});

/**
 * Open series as they should be read: review decisions applied, stored rows
 * untouched. `incomplete` is judged on stored rows, before review drops any: undo
 * can restore one-offs past the cap.
 */
async function forecastPlans(
  ctx: QueryCtx,
  household: Doc<"households">,
  baseline: Baseline | null,
) {
  const rows = await ctx.db
    .query("billPlans")
    .withIndex("by_household_and_closed", (q) =>
      q.eq("householdId", household._id).eq("closed", undefined),
    )
    .take(MAX_BILL_PLANS + 1);
  const incomplete = rows.length > MAX_BILL_PLANS;
  const stored = rows.slice(0, MAX_BILL_PLANS);
  if (!baseline) return { plans: stored, incomplete };
  const plans: Doc<"billPlans">[] = [];
  for (const plan of stored) {
    const effective = await effectivePlan(ctx, baseline, plan);
    if (effective) plans.push(effective.plan);
  }
  return { plans, incomplete };
}

const viewArgs = { limit: v.number() };
export const view = {
  args: viewArgs,
  returns: v.union(
    v.null(),
    v.object({
      balance: v.int64(),
      postedBalance: v.int64(),
      funding: v.object({
        preferences: paydaySettings,
        since: v.string(),
        records: v.array(v.object(paydayFields)),
      }),
      pending: v.array(
        v.object({
          id: v.id("billPending"),
          name: v.string(),
          date: v.string(),
          amount: v.int64(),
        }),
      ),
      plans: v.array(planValidator),
      activity: v.array(activityValidator),
      accountVersion: v.optional(v.number()),
      rollout: v.optional(
        v.union(
          v.literal("legacy"),
          v.literal("migrating"),
          v.literal("review"),
          v.literal("active"),
          v.literal("paused"),
        ),
      ),
      exceptions: v.optional(v.array(exceptionValidator)),
      /** Open series were left out of `plans`, so anything derived from them may understate. */
      plansIncomplete: v.optional(v.boolean()),
    }),
  ),
  handler: async (ctx: QueryCtx, { limit }: ObjectType<typeof viewArgs>) => {
    const { household, account } = await accountFor(ctx);
    if (!account) return null;
    const baseline = await baselineFor(ctx, household);
    const { plans, incomplete } = await forecastPlans(ctx, household, baseline);
    const posted = await ctx.db
      .query("billActivity")
      .withIndex("by_household_and_date", (q) => q.eq("householdId", household._id))
      .order("desc")
      .take(Math.min(limit, 1000));
    const holds = await ctx.db
      .query("billPending")
      .withIndex("by_household", (q) => q.eq("householdId", household._id))
      .take(MAX_PENDING_ENTRIES + 1);
    if (holds.length > MAX_PENDING_ENTRIES) throw Error("Too many pending entries");
    const pending = holds.map(({ _id: id, name, amount, date }) => ({ id, name, amount, date }));
    // The account already includes pending amounts. Only posted entries affect the running ledger.
    const postedBalance =
      account.balance - pending.reduce((total, item) => total + item.amount, 0n);
    const days = await ctx.db
      .query("billPaydays")
      .withIndex("by_household_and_key", (q) => q.eq("householdId", household._id))
      .take(MAX_PAYDAYS + 1);
    if (days.length > MAX_PAYDAYS) throw Error("Too many paydays");
    const rollout = await rolloutFor(ctx, household);
    const exceptions: Doc<"billExceptions">[] = [];
    if (rollout) for (const plan of plans) exceptions.push(...(await exceptionsFor(ctx, plan)));
    const activity = [];
    for (let item of posted) {
      const link = baseline?.links.get(item._id);
      const date = legacyPaydayDate(item);
      if (link) item = { ...item, paydayKey: link.matchedPaydayKey };
      else if (date) {
        const paydayKey = days.find((day) => day.date === date && day.amount === item.amount)?.key;
        item = { ...item, paydayKey };
      }
      const state = rollout ? await entryState(ctx, item._id) : null;
      if (!state) {
        activity.push(item);
        continue;
      }
      const { name, notes, amount, date: on, removed, revision } = state;
      activity.push({
        ...item,
        revision,
        current: { name, notes, amount, date: on, removed },
      });
    }
    const creationTime = Math.floor(account._creationTime);
    const funding = {
      preferences: preferencesFor(account),
      since: getLocalDateKey(creationTime, getEffectiveTimeZone(household, creationTime)),
      records: await fundingRecords(ctx, baseline, days, preferencesFor(account)),
    };
    // Typed optional so clients built against the legacy shape stay valid.
    const protectedState: {
      accountVersion?: number;
      rollout?: "legacy" | "migrating" | "review" | "active" | "paused";
      exceptions?: Doc<"billExceptions">[];
      plansIncomplete?: boolean;
    } = {
      plansIncomplete: incomplete,
      accountVersion: account.version ?? 0,
      rollout: rollout?.status ?? "legacy",
      exceptions,
    };
    return {
      balance: account.balance,
      postedBalance,
      pending,
      plans,
      activity,
      funding,
      ...protectedState,
    };
  },
};

const checkpointReviewArgs = {};
/**
 * Payments still unresolved at the latest manual balance correction, for the
 * household to review one by one. Reading this resolves nothing.
 */
export const checkpointReview = {
  args: checkpointReviewArgs,
  returns: v.union(
    v.null(),
    v.object({
      checkpoint: checkpointValidator,
      /** True when the list was cut off, so more may be owed than is shown. */
      incomplete: v.boolean(),
      /** Every occurrence due by the checkpoint, oldest first. */
      unresolved: v.array(
        v.object({
          planId: v.id("billPlans"),
          revision: v.number(),
          slot: v.number(),
          name: v.string(),
          originalDate: v.string(),
          date: v.string(),
          /** The only due date an undated bill has. */
          month: v.string(),
          amount: v.int64(),
          /** Later occurrences of this series are also due. */
          more: v.boolean(),
        }),
      ),
      pending: v.array(v.id("billPending")),
    }),
  ),
  handler: async (ctx: QueryCtx) => {
    const { household } = await accountFor(ctx);
    // A reversed correction verified nothing, and a revised one verified its new amount.
    // The stored row and its links stay as recorded.
    let checkpoint: Doc<"billCheckpoints"> | null = null;
    for await (const row of ctx.db
      .query("billCheckpoints")
      .withIndex("by_householdId_and_accountVersion", (q) => q.eq("householdId", household._id))
      .order("desc")) {
      const state = await entryState(ctx, row.activityId);
      if (state?.removed) continue;
      checkpoint = state ? { ...row, date: state.date, balance: row.previous + state.amount } : row;
      break;
    }
    if (!checkpoint) return null;
    const month = checkpoint.date.slice(0, 7);
    const isDue = (item: Schedule) =>
      item.date ? item.date <= checkpoint.date : item.month <= month;
    const unresolved = [];
    const open = await forecastPlans(ctx, household, await baselineFor(ctx, household));
    let { incomplete } = open;
    for (const plan of open.plans) {
      const exceptions = await exceptionsFor(ctx, plan);
      const cursor = plan.slot ?? 0;
      const lastException = Math.max(cursor, ...exceptions.map((row) => row.slot));
      const due = [];
      let cut = false;
      for (const occurrence of occurrencesFrom(plan, exceptions)) {
        const { slot, series, effective, originalDate, resolved } = occurrence;
        // Past the last override the schedule only moves forward.
        if (slot > lastException && !isDue(series)) break;
        if (!resolved && effective.amount < 0n && isDue(effective)) {
          const { name, date, month: dueMonth, amount } = effective;
          if (due.length === MAX_REVIEW_PER_SERIES) cut = true;
          else due.push({ slot, name, originalDate, date, month: dueMonth, amount });
        }
        if (slot - cursor === MAX_SLOT_OFFSET && series.amount < 0n && isDue(series)) cut = true;
        if (cut) break;
      }
      incomplete ||= cut;
      for (const [index, item] of due.entries())
        unresolved.push({
          ...item,
          planId: plan._id,
          revision: plan.revision,
          more: cut || index < due.length - 1,
        });
    }
    unresolved.sort(
      (a, b) =>
        (a.date || a.month).localeCompare(b.date || b.month) ||
        a.planId.localeCompare(b.planId) ||
        a.slot - b.slot,
    );
    if (unresolved.length > MAX_REVIEW_ITEMS) {
      incomplete = true;
      unresolved.length = MAX_REVIEW_ITEMS;
    }
    const holds = await ctx.db
      .query("billPending")
      .withIndex("by_household", (q) => q.eq("householdId", household._id))
      .take(MAX_PENDING_ENTRIES);
    return { checkpoint, incomplete, unresolved, pending: holds.map((item) => item._id) };
  },
};
