import { v, type Infer } from "convex/values";
import { mutation, query, type QueryCtx, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireHouseholdMember, requireHouseholdDoc } from "./lib/household_access";
import { assertNotFutureLocalDate } from "./lib/local_date_validation";
import {
  defaultPaydays,
  paydayDate,
  type PaydayRecord,
  type Preferences,
} from "../shared/utils/paydays";
import {
  transactionFields,
  paydayFields,
  paydaySettings,
  planFields,
  editScope,
} from "./lib/bill_fields";
import {
  appendActivity,
  beginWrite,
  finishWrite,
  protection,
  rolloutFor,
  type BillWrite,
} from "./lib/billWrite";
import {
  baselineFor,
  effectivePlan,
  exceptionsFor,
  factsOf,
  MAX_EXCEPTIONS,
  MAX_SLOT_OFFSET,
  occurrenceAt,
  occurrencesFrom,
  originFieldsFor,
  type Baseline,
  type Exception,
} from "./lib/billSeries";
import {
  occurrenceDates,
  scheduleFacts,
  unresolvedOccurrences,
  type SeriesException,
  type SeriesPlan,
} from "../shared/utils/bill-occurrences";
import schema from "./schema";
import { getEffectiveTimeZone } from "../shared/utils/household-time-zone";
import { getLocalDateKey, addLocalDays } from "../shared/utils/local-date";
import { nextBill, type BillPlan, type Schedule } from "../shared/utils/bills";

const MAX_BILL_NAME_LENGTH = 100;
const MAX_BILL_NOTES_LENGTH = 500;
const MAX_BILL_PLANS = 500;
const MAX_PENDING_ENTRIES = 500;
const MAX_PAYDAYS = 2400;
const MAX_REVIEW_PER_SERIES = 120;
const MAX_REVIEW_ITEMS = 1000;
const MAX_BATCH = 50;
const MAX_OBLIGATION_PLANS = 1000;
const DEFAULT_OBLIGATION_PAGE = 200;
const MAX_OBLIGATION_PAGE = 500;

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

async function accountFor(ctx: QueryCtx) {
  const { household, user } = await requireHouseholdMember(ctx);
  const account = await ctx.db
    .query("billAccounts")
    .withIndex("by_household", (q) => q.eq("householdId", household._id))
    .unique();
  return { account, household, user };
}
function preferencesFor(account: Doc<"billAccounts">): Preferences {
  return { ...defaultPaydays, ...account.preferences };
}
function localToday(household: Doc<"households">, now = Date.now()) {
  return getLocalDateKey(now, getEffectiveTimeZone(household, now));
}
function checkDate(date: string) {
  if (!/^20\d\d-\d\d-\d\d$/.test(date) || addLocalDays(date, 0) !== date)
    throw Error("Invalid date");
}
function checkPostingDate(
  household: Doc<"households">,
  date: string,
  now: number,
  futureErrorMessage: string,
) {
  checkDate(date);
  assertNotFutureLocalDate(household, date, now, futureErrorMessage);
}
function validBillText(name: string, notes: string) {
  return (
    name.trim().length > 0 &&
    name.length <= MAX_BILL_NAME_LENGTH &&
    notes.length <= MAX_BILL_NOTES_LENGTH
  );
}
/** Whether `date` is what `anchor` yields in that month, clamped to its last day. */
function fitsAnchor(date: string, anchor: number) {
  const day = Number(date.slice(-2));
  return !date || day === anchor || (day < anchor && addLocalDays(date, 1).endsWith("-01"));
}
function schedule(
  plan: BillPlan,
  today: string,
  previous?: Schedule | null,
  /** Keep the previous month and anchor across a frequency change, if the date still fits it. */
  keepAnchor = false,
): Schedule {
  if (plan.date) checkDate(plan.date);
  if (
    !validBillText(plan.name, plan.notes) ||
    !plan.amount ||
    (plan.payday && (plan.amount < 0n || !plan.date))
  )
    throw Error("Invalid bill");
  if (!plan.date && plan.frequency !== "Monthly" && plan.frequency !== "Never")
    throw Error("Choose a date");
  const unchanged =
    previous &&
    previous.date === plan.date &&
    (previous.frequency === plan.frequency ||
      // Only a month-based schedule clamps; a week-based one just lands on a month end.
      (keepAnchor &&
        previous.frequency !== "Weekly" &&
        previous.frequency !== "Every two weeks" &&
        fitsAnchor(plan.date, previous.anchor)));
  // Clearing a date keeps the month and anchor of the bill being edited.
  const anchor = unchanged ? previous.anchor : Number(plan.date.slice(-2)) || previous?.anchor || 1;
  if (
    plan.frequency === "Twice monthly" &&
    (!plan.secondDay ||
      !Number.isInteger(plan.secondDay) ||
      plan.secondDay <= anchor ||
      plan.secondDay > 31 ||
      anchor > 27)
  )
    throw Error("Invalid second day");
  return {
    ...plan,
    name: plan.name.trim(),
    month: unchanged
      ? previous.month
      : plan.date.slice(0, 7) || previous?.month || today.slice(0, 7),
    anchor,
  };
}
const reference = v.object({
  id: v.id("billPlans"),
  revision: v.number(),
  slot: v.optional(v.number()),
});
function plansFor(ctx: QueryCtx, household: Doc<"households">) {
  return ctx.db
    .query("billPlans")
    .withIndex("by_household_and_closed", (q) =>
      q.eq("householdId", household._id).eq("closed", undefined),
    )
    .take(MAX_BILL_PLANS);
}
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

/** A stored slot's date, derived afresh while the household has not fixed one. */
function slotDate(day: Doc<"billPaydays">, preferences: Preferences) {
  return day.floating && day.amount === undefined ? paydayDate(day.key, preferences) : day.date;
}

/** The date a review gave this payday, until the household moves or confirms it itself. */
async function reviewedPayday(ctx: QueryCtx, baseline: Baseline | null, day: Doc<"billPaydays">) {
  const item = baseline?.paydays.get(day._id);
  if (!item || day.planned || day.amount !== undefined || day.date !== item.sourceDate) return null;
  // Found by payday, not date: a move is dated when it was made, and moving back onto
  // the reviewed date must not bring the review decision back.
  const moved = await ctx.db
    .query("billActivity")
    .withIndex("by_householdId_and_paydayKey_and_actionType", (q) =>
      q.eq("householdId", day.householdId).eq("paydayKey", day.key).eq("actionType", "payday_move"),
    )
    .first();
  if (moved) return null;
  // Excluded paydays read as a zero deposit, so they never fund the forecast.
  if (item.excludedFromForecast) return { date: day.date, amount: 0n };
  return { date: item.verifiedStartSlot ?? day.date, amount: undefined };
}

/** Deposits a review linked to a payday and that still stand, by payday key. */
async function linkedDeposits(ctx: QueryCtx, baseline: Baseline | null) {
  const deposits = new Map<string, { date: string; amount: bigint }>();
  for (const [sourceId, item] of baseline?.links ?? []) {
    const id = ctx.db.normalizeId("billActivity", sourceId);
    if (!item.matchedPaydayKey || !id) continue;
    const entry = await ctx.db.get("billActivity", id);
    const state = await entryState(ctx, id);
    if (!entry || state?.removed) continue;
    const { date, amount } = state ?? entry;
    deposits.set(item.matchedPaydayKey, { date, amount });
  }
  return deposits;
}

async function fundingRecords(
  ctx: QueryCtx,
  baseline: Baseline | null,
  days: Doc<"billPaydays">[],
  preferences: Preferences,
) {
  const records = new Map<string, PaydayRecord>();
  for (const day of days) {
    const { date, amount } = (await reviewedPayday(ctx, baseline, day)) ?? {
      date: slotDate(day, preferences),
      amount: day.amount,
    };
    const { key, expected, skipped } = day;
    records.set(key, { key, date, amount, expected, skipped });
  }
  // A linked deposit is already in the balance, so its payday must not be projected again.
  // It outranks a reviewed exclusion, but never a stored confirmation.
  for (const [key, deposit] of await linkedDeposits(ctx, baseline))
    if (days.find((day) => day.key === key)?.amount === undefined)
      records.set(key, { key, ...deposit });
  return [...records.values()];
}

// Older confirmations stored the scheduled payday in the notes, without a key.
// Never infer a link from user-editable text on new or previously edited rows.
function legacyPaydayDate(item: Doc<"billActivity">) {
  if (item.revision !== undefined || item.name !== "Payday deposit" || item.amount <= 0n) return;
  return /^Payday · (20\d\d-\d\d-\d\d)$/.exec(item.notes)?.[1];
}

export const view = query({
  args: { limit: v.number() },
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
  handler: async (ctx, { limit }) => {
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
});

/**
 * Payments still unresolved at the latest manual balance correction, for the
 * household to review one by one. Reading this resolves nothing.
 */
export const checkpointReview = query({
  args: {},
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
  handler: async (ctx) => {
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
});

function entryState(ctx: QueryCtx, activityId: Id<"billActivity">) {
  return ctx.db
    .query("billEntryState")
    .withIndex("by_activityId", (q) => q.eq("activityId", activityId))
    .unique();
}

export const openAccount = mutation({
  args: {
    protect: v.optional(protection),
    balance: v.int64(),
    bills: v.array(
      v.object({
        name: v.string(),
        notes: v.string(),
        amount: v.int64(),
        date: v.string(),
        paid: v.boolean(),
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { protect, ...args }) => {
    const { balance, bills } = args;
    const { account, household, user } = await accountFor(ctx);
    const write = await beginWrite(ctx, {
      household,
      user,
      account: null,
      operation: "openAccount",
      args: { ...args, protect },
      protect,
    });
    if (!write) return null;
    if (account || bills.length > MAX_BILL_PLANS) throw Error("Cannot open account");
    const householdId = household._id;
    const today = localToday(household, write.now);
    const accountId = await ctx.db.insert("billAccounts", { householdId, balance });
    await appendActivity(
      ctx,
      write,
      {
        name: "Opening balance",
        notes: "",
        amount: balance,
        date: today,
        revision: 0,
        included: false,
      },
      { actionType: "opening", impact: balance },
    );
    for (const { paid, ...bill } of bills) {
      if (bill.amount >= 0n) throw Error("Invalid amount");
      const plan = schedule({ ...bill, frequency: "Monthly", payday: false }, today);
      const pending = paid ? nextBill(plan) : plan;
      const planId =
        pending &&
        (await ctx.db.insert("billPlans", {
          ...pending,
          householdId,
          revision: 0,
          ...(write.active && paid && { slot: 1 }),
        }));
      if (paid)
        await appendActivity(
          ctx,
          write,
          { ...bill, date: today, included: true, revision: 0 },
          {
            actionType: "imported_payment",
            impact: 0n,
            planId: planId ?? undefined,
            slot: 0,
            originalDate: bill.date,
          },
        );
    }
    await finishWrite(ctx, write, accountId);
    return null;
  },
});
/** Moves the recorded balance and appends the matching activity row. */
async function post(
  ctx: MutationCtx,
  write: BillWrite,
  account: Doc<"billAccounts">,
  entry: { name: string; amount: bigint; date: string; notes: string; paydayKey?: string },
  audit: Parameters<typeof appendActivity>[3],
) {
  checkPostingDate(write.household, entry.date, write.now, "Invalid transaction");
  if (!entry.amount) throw Error("Invalid transaction");
  const balance = account.balance + entry.amount;
  if (BigInt.asIntN(64, balance) !== balance) throw Error("Balance out of range");
  await ctx.db.patch("billAccounts", account._id, { balance });
  return await appendActivity(
    ctx,
    write,
    { ...entry, revision: 0, included: false },
    { impact: entry.amount, ...audit },
  );
}
export const correctBalance = mutation({
  args: { protect: v.optional(protection), previous: v.int64(), balance: v.int64() },
  returns: v.null(),
  handler: async (ctx, { protect, ...args }) => {
    const { previous, balance } = args;
    const { account, household, user } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "correctBalance",
      args: { ...args, protect },
      protect,
    });
    if (!write) return null;
    const today = localToday(household, write.now);
    if (previous !== account.balance) throw Error("Balance changed");
    const activityId = await post(
      ctx,
      write,
      account,
      { name: "Balance correction", date: today, notes: "", amount: balance - account.balance },
      { actionType: "balance_correction" },
    );
    if (write.active)
      await ctx.db.insert("billCheckpoints", {
        householdId: household._id,
        activityId,
        previous,
        balance,
        date: today,
        accountVersion: write.version,
        actorId: write.actorId,
        recordedAt: write.now,
      });
    await finishWrite(ctx, write, account._id);
    return null;
  },
});

type ChangeAction =
  | {
      type: "save";
      ref?: Infer<typeof reference>;
      plan: BillPlan;
      posted: boolean;
      scope?: Infer<typeof editScope>;
      slot?: number;
    }
  | { type: "confirm"; ref: Infer<typeof reference>; amount: bigint; date: string }
  | { type: "skip" | "cancel"; ref: Infer<typeof reference> };

/** The legacy writer: a series is its next occurrence, rewritten or deleted in place. */
async function changeLegacy(
  ctx: MutationCtx,
  write: BillWrite,
  account: Doc<"billAccounts">,
  previous: Doc<"billPlans"> | null,
  action: ChangeAction,
) {
  const { household, now } = write;
  const today = localToday(household, now);
  const householdId = household._id;
  if (
    action.type === "save" &&
    (action.slot !== undefined || (action.scope ?? "following") !== "following")
  )
    throw Error("Edit scopes are not available yet");
  let pending: Schedule | null = null;
  if (action.type === "save") {
    pending = schedule(action.plan, today, previous);
    if (action.posted) {
      if (previous) throw Error("Confirm separately");
      const { name, notes, date, amount } = pending;
      await post(ctx, write, account, { name, notes, date, amount }, {});
      pending = nextBill(pending);
    }
  } else if (previous && action.type !== "cancel") {
    if (action.type === "confirm") {
      if (action.amount <= 0n) throw Error("Invalid amount");
      await post(
        ctx,
        write,
        account,
        {
          name: previous.name,
          notes: previous.notes,
          date: action.date,
          amount: previous.amount < 0n ? -action.amount : action.amount,
        },
        {},
      );
    }
    pending = nextBill(factsOf(previous));
  }
  if (previous) {
    if (pending) {
      await ctx.db.replace("billPlans", previous._id, {
        ...pending,
        householdId,
        revision: previous.revision + 1,
      });
    } else await ctx.db.delete("billPlans", previous._id);
  } else if (pending) {
    if ((await plansFor(ctx, household)).length >= MAX_BILL_PLANS) throw Error("Too many plans");
    await ctx.db.insert("billPlans", { ...pending, householdId, revision: 0 });
  }
}

async function createSeries(
  ctx: MutationCtx,
  write: BillWrite,
  account: Doc<"billAccounts">,
  action: Extract<ChangeAction, { type: "save" }>,
) {
  const { household } = write;
  const today = localToday(household, write.now);
  const first = schedule(action.plan, today);
  const pending = action.posted ? nextBill(first) : first;
  let planId: Id<"billPlans"> | undefined;
  if (pending) {
    if ((await plansFor(ctx, household)).length >= MAX_BILL_PLANS) throw Error("Too many plans");
    planId = await ctx.db.insert("billPlans", {
      ...pending,
      householdId: household._id,
      revision: 0,
      slot: action.posted ? 1 : 0,
    });
  }
  const { name, notes, date, amount } = first;
  const occurrence = { planId, slot: 0, originalDate: date, dueDate: date, occurrence: first };
  if (action.posted)
    await post(
      ctx,
      write,
      account,
      { name, notes, date, amount },
      { actionType: "payment", ...occurrence, faceAmount: amount },
    );
  else
    await appendActivity(
      ctx,
      write,
      { name, notes, date: today, amount: 0n, included: false, revision: 0 },
      { actionType: "create", impact: 0n, faceAmount: amount, ...occurrence },
    );
}

/** The series as it stands, for the history of the action about to change it. */
function snapshotOf(plan: Doc<"billPlans">) {
  const {
    _id,
    _creationTime,
    householdId: _householdId,
    closed: _closed,
    seriesId: _seriesId,
    ...fields
  } = plan;
  return { ...fields, slot: plan.slot ?? 0 };
}

/** When the schedule puts a slot, ignoring "this only" moves. */
function scheduledOn(plan: SeriesPlan, exceptions: readonly SeriesException[], slot: number) {
  for (const occurrence of occurrencesFrom(plan, exceptions))
    if (occurrence.slot === slot) {
      const { date, month, period } = occurrence.series;
      return date || `${month}-${period ?? 1}`;
    }
  return null;
}

async function editSeries(
  ctx: MutationCtx,
  write: BillWrite,
  plan: Doc<"billPlans">,
  action: Extract<ChangeAction, { type: "save" }>,
) {
  if (action.posted) throw Error("Confirm separately");
  // Recurring again, it would list the same occurrences as the series it came from.
  if (plan.seriesId && action.plan.frequency !== "Never")
    throw Error("A restored bill stays a one-off. Add a new bill to repeat it");
  const today = localToday(write.household, write.now);
  const cursor = plan.slot ?? 0;
  const scope = action.scope ?? "following";
  const slot = action.slot ?? cursor;
  const exceptions = await exceptionsFor(ctx, plan);
  const target = occurrenceAt(plan, exceptions, slot);
  if (!target) throw Error("Occurrence not found");
  if (scope === "this" && target.resolved) throw Error("Occurrence already resolved");
  // Resolved slots keep their index, so an edit that moves one would hide a different
  // date. Judged on the whole schedule: replacing `from` also drops later splits.
  const assertKeepsResolved = (from: number, saved: Schedule) => {
    const kept = exceptions.filter((row) => row.slot < from);
    const after = from === cursor ? { ...saved, slot: cursor } : plan;
    const rows =
      from === cursor ? kept : [...kept, { slot: from, kind: "following" as const, facts: saved }];
    for (const resolved of plan.resolvedSlots ?? [])
      if (
        resolved >= from &&
        scheduledOn(plan, exceptions, resolved) !== scheduledOn(after, rows, resolved)
      )
        throw Error(
          "A later bill is already resolved and this change would move it. Change the schedule from the bill after it",
        );
  };
  const householdId = plan.householdId;
  const oldest = occurrenceAt(plan, exceptions, cursor)!;
  const cursorOriginal = oldest.originalDate;
  const seriesId = plan.seriesId ?? plan._id;
  // Checked before any insert: one row too many would make the series unreadable.
  const assertRoom = (count: number) => {
    if (count >= MAX_EXCEPTIONS) throw Error("Too many exceptions");
  };
  let saved: Schedule;
  if (scope === "this") {
    const next = action.plan;
    const series = target.series;
    if (
      next.frequency !== series.frequency ||
      next.secondDay !== series.secondDay ||
      next.period !== series.period ||
      next.payday !== series.payday ||
      next.reimbursement !== series.reimbursement
    )
      throw Error("Change the schedule for this and future bills");
    if (next.date) checkDate(next.date);
    if (
      !validBillText(next.name, next.notes) ||
      !next.amount ||
      next.amount < 0n !== series.amount < 0n ||
      Boolean(next.date) !== Boolean(series.date)
    )
      throw Error("Invalid bill");
    saved = {
      ...series,
      name: next.name.trim(),
      notes: next.notes,
      amount: next.amount,
      date: next.date,
    };
    const row = {
      householdId,
      planId: plan._id,
      slot,
      kind: "this" as const,
      originalDate: target.originalDate,
      facts: saved,
    };
    if (target.override) await ctx.db.replace("billExceptions", target.override._id, row);
    else {
      assertRoom(exceptions.length);
      await ctx.db.insert("billExceptions", row);
    }
    await ctx.db.patch("billPlans", plan._id, { revision: plan.revision + 1 });
  } else {
    // "All unresolved" starts at the oldest unresolved slot, whichever one was opened.
    const from = scope === "all" ? cursor : slot;
    const base = scope === "all" ? factsOf(plan) : target.series;
    let next = action.plan;
    let keepDate = false;
    if (scope === "all") {
      // The editor shows the opened occurrence, so its untouched date must not move the
      // oldest one. A new date from a later occurrence could mean either.
      if (next.date === target.series.date || next.date === target.effective.date) {
        next = { ...next, date: base.date };
        keepDate = true;
      } else if (slot !== cursor) throw Error("Change the date from the oldest unpaid bill");
    }
    saved = schedule(next, today, base, keepDate);
    assertKeepsResolved(from, saved);
    // Overrides of unresolved slots are superseded. Resolved slots sit below the cursor.
    for (const row of exceptions)
      if (row.slot >= from) await ctx.db.delete("billExceptions", row._id);
    if (from === cursor)
      await ctx.db.replace("billPlans", plan._id, {
        ...saved,
        householdId,
        revision: plan.revision + 1,
        slot: cursor,
        ...originFieldsFor(oldest.origin, saved),
        ...(plan.seriesId && { seriesId: plan.seriesId }),
        ...(plan.resolvedSlots && { resolvedSlots: plan.resolvedSlots }),
      });
    else {
      assertRoom(exceptions.filter((row) => row.slot < from).length);
      await ctx.db.insert("billExceptions", {
        householdId,
        planId: plan._id,
        slot: from,
        kind: "following",
        originalDate: target.originalDate,
        facts: saved,
      });
      await ctx.db.patch("billPlans", plan._id, { revision: plan.revision + 1 });
    }
  }
  await appendActivity(
    ctx,
    write,
    {
      name: saved.name,
      notes: saved.notes,
      date: today,
      amount: 0n,
      included: false,
      revision: 0,
    },
    {
      actionType: "edit",
      dueDate: saved.date,
      impact: 0n,
      faceAmount: saved.amount,
      planId: seriesId,
      slot: scope === "all" ? cursor : slot,
      originalDate: scope === "all" ? cursorOriginal : target.originalDate,
      scope,
      snapshot: snapshotOf(plan),
    },
  );
}

/** Resolves or cancels the oldest unresolved occurrence of a series. */
async function resolveSeries(
  ctx: MutationCtx,
  write: BillWrite,
  account: Doc<"billAccounts">,
  plan: Doc<"billPlans">,
  action: Exclude<ChangeAction, { type: "save" }>,
) {
  const today = localToday(write.household, write.now);
  const cursor = plan.slot ?? 0;
  const exceptions = await exceptionsFor(ctx, plan);
  const { effective, originalDate } = occurrenceAt(plan, exceptions, cursor)!;
  const audit = {
    planId: plan.seriesId ?? plan._id,
    slot: cursor,
    originalDate,
    dueDate: effective.date,
    occurrence: effective,
    snapshot: snapshotOf(plan),
  };
  if (action.type === "confirm") {
    if (action.amount <= 0n) throw Error("Invalid amount");
    const amount = effective.amount < 0n ? -action.amount : action.amount;
    await post(
      ctx,
      write,
      account,
      { name: effective.name, notes: effective.notes, date: action.date, amount },
      { actionType: "payment", faceAmount: effective.amount, ...audit },
    );
  } else {
    await appendActivity(
      ctx,
      write,
      {
        name: effective.name,
        notes: effective.notes,
        date: today,
        amount: 0n,
        included: false,
        revision: 0,
      },
      { actionType: action.type, impact: 0n, faceAmount: effective.amount, ...audit },
    );
  }
  await resolveSlots(ctx, plan, exceptions, [cursor], action.type === "cancel");
}

/**
 * Marks slots resolved and moves the series to the oldest occurrence still owed.
 * Callers keep every slot below `cursor + MAX_SLOT_OFFSET`, so running out of
 * occurrences here means the series has ended.
 */
async function resolveSlots(
  ctx: MutationCtx,
  plan: Doc<"billPlans">,
  exceptions: Exception[],
  slots: number[],
  cancel = false,
) {
  const cursor = plan.slot ?? 0;
  const done = new Set([...(plan.resolvedSlots ?? []), ...slots]);
  const revision = plan.revision + 1;
  let next;
  if (!cancel)
    for (const occurrence of occurrencesFrom(plan, exceptions))
      if (!done.has(occurrence.slot)) {
        next = occurrence;
        break;
      }
  if (!next) {
    await ctx.db.patch("billPlans", plan._id, { closed: true, revision });
    return;
  }
  const ahead = [...done].filter((slot) => slot > next.slot).sort((a, b) => a - b);
  const resolvedSlots = ahead.length ? ahead : undefined;
  // Patched while the oldest stays owed, which keeps its original schedule untouched.
  if (next.slot === cursor) {
    await ctx.db.patch("billPlans", plan._id, { resolvedSlots, revision });
    return;
  }
  for (const row of exceptions)
    if (row.kind === "following" && row.slot > cursor && row.slot <= next.slot)
      await ctx.db.delete("billExceptions", row._id);
  await ctx.db.replace("billPlans", plan._id, {
    ...next.series,
    householdId: plan.householdId,
    revision,
    slot: next.slot,
    ...originFieldsFor(next.origin, next.series),
    ...(plan.seriesId && { seriesId: plan.seriesId }),
    ...(resolvedSlots && { resolvedSlots }),
  });
}

/**
 * The first write on a reviewed series stores what the household has been
 * seeing, in the same transaction as the change itself. Each occurrence a
 * pending payment covered is recorded, so releasing that payment can restore it.
 */
async function adoptReviewed(
  ctx: MutationCtx,
  write: BillWrite,
  { plan, covered }: NonNullable<Awaited<ReturnType<typeof effectivePlan>>>,
) {
  const { _id, _creationTime, ...fields } = plan;
  await ctx.db.replace("billPlans", _id, fields);
  for (const occurrence of covered)
    await appendActivity(
      ctx,
      write,
      {
        name: occurrence.name,
        notes: "",
        date: localToday(write.household, write.now),
        amount: 0n,
        included: false,
        revision: 0,
      },
      {
        actionType: "payment",
        impact: 0n,
        faceAmount: occurrence.amount,
        planId: _id,
        slot: occurrence.slot,
        originalDate: occurrence.originalDate,
        dueDate: occurrence.dueDate,
        pendingId: occurrence.pendingId,
        occurrence: occurrence.facts,
      },
    );
}

/**
 * Releasing one of several covering payments stores the reviewed series first, so
 * every covered occurrence has its own record and the others stay accounted for.
 * Must run while the released payment is still pending.
 */
async function adoptCovering(ctx: MutationCtx, write: BillWrite, pendingId: Id<"billPending">) {
  const baseline = await baselineFor(ctx, write.household);
  if (!baseline) return;
  for (const [sourceId, matches] of baseline.covered) {
    if (!matches.some((row) => row.item.sourceId === pendingId)) continue;
    const id = ctx.db.normalizeId("billPlans", sourceId);
    const plan = id && (await ctx.db.get("billPlans", id));
    if (!plan || plan.closed) continue;
    const reviewed = await effectivePlan(ctx, baseline, plan);
    // A lone covering payment needs no record: without it the series still owes that date.
    const covered = reviewed?.covered ?? [];
    if (covered.length > 1 && covered.some((row) => row.pendingId === pendingId))
      await adoptReviewed(ctx, write, reviewed!);
  }
}

/**
 * The record of the occurrence a payment covered, once the series has been adopted.
 * Found by the payment, not date: the marker is dated when the series was adopted,
 * which can be before the pending entry's own date.
 */
async function coveredMarker(
  ctx: QueryCtx,
  household: Doc<"households">,
  pendingId: Id<"billPending">,
) {
  return await ctx.db
    .query("billActivity")
    .withIndex("by_householdId_and_pendingId_and_actionType", (q) =>
      q.eq("householdId", household._id).eq("pendingId", pendingId).eq("actionType", "payment"),
    )
    .first();
}

/**
 * The occurrence a posted pending payment accounts for, adopted or not. Null when
 * it covers none, or the bill was since resolved some other way.
 */
async function coveredOccurrence(
  ctx: QueryCtx,
  household: Doc<"households">,
  pendingId: Id<"billPending">,
) {
  const marker = await coveredMarker(ctx, household, pendingId);
  if (marker) {
    const { planId, slot, name, faceAmount: amount } = marker;
    if (!planId || slot === undefined || amount === undefined) return null;
    const date = marker.dueDate ?? marker.originalDate ?? "";
    return {
      planId,
      slot,
      originalDate: marker.originalDate ?? date,
      occurrence: marker.occurrence ?? {
        name,
        notes: "",
        amount,
        date,
        payday: false,
        month: date.slice(0, 7),
        anchor: Number(date.slice(-2)) || 1,
        frequency: "Never" as const,
      },
    };
  }
  const baseline = await baselineFor(ctx, household);
  for (const [sourceId, matches] of baseline?.covered ?? []) {
    const match = matches.find((row) => row.item.sourceId === pendingId);
    if (!match) continue;
    const id = ctx.db.normalizeId("billPlans", sourceId);
    const plan = id && (await ctx.db.get("billPlans", id));
    if (!plan || plan.closed || plan.resolvedSlots?.includes(match.slot)) return null;
    const found = occurrenceAt(plan, await exceptionsFor(ctx, plan), match.slot);
    if (!found) return null;
    return {
      planId: plan.seriesId ?? plan._id,
      slot: match.slot,
      originalDate: found.originalDate,
      occurrence: found.effective,
    };
  }
  return null;
}

/**
 * Owes a covered occurrence again. Must run while the payment still stands, so
 * the other payments covering the series keep their own occurrences.
 */
async function releaseCovered(ctx: MutationCtx, write: BillWrite, pendingId: Id<"billPending">) {
  await adoptCovering(ctx, write, pendingId);
  await restoreCovered(ctx, write, pendingId);
}

/** A released payment owes its occurrence again, after the series has already moved past it. */
async function restoreCovered(ctx: MutationCtx, write: BillWrite, pendingId: Id<"billPending">) {
  const marker = await coveredMarker(ctx, write.household, pendingId);
  if (!marker) {
    await assertNothingCovered(ctx, write, pendingId);
    return;
  }
  if (marker.faceAmount === undefined || marker.slot === undefined)
    throw Error("Covered payment record not found");
  const date = marker.dueDate ?? marker.originalDate ?? "";
  await ctx.db.insert("billPlans", {
    householdId: write.household._id,
    ...(marker.occurrence ?? {
      name: marker.name,
      notes: "",
      amount: marker.faceAmount,
      date,
      payday: false,
      month: (date || marker.date).slice(0, 7),
      anchor: Number(date.slice(-2)) || 1,
    }),
    frequency: "Never",
    revision: 0,
    // The same occurrence of the same series, owed again.
    seriesId: marker.planId,
    slot: marker.slot,
    ...(marker.originalDate !== undefined &&
      marker.originalDate !== date && { originalDate: marker.originalDate }),
  });
}

/**
 * Without a marker, releasing is safe only while the series has not moved past the
 * occurrence the payment covered. Otherwise the debt would silently disappear.
 */
async function assertNothingCovered(ctx: QueryCtx, write: BillWrite, pendingId: Id<"billPending">) {
  const baseline = await baselineFor(ctx, write.household);
  for (const [sourceId, matches] of baseline?.covered ?? []) {
    const match = matches.find((row) => row.item.sourceId === pendingId);
    if (!match) continue;
    const id = ctx.db.normalizeId("billPlans", sourceId);
    const plan = id && (await ctx.db.get("billPlans", id));
    if (!plan || (plan.slot ?? 0) > match.slot) throw Error("Covered payment record not found");
  }
}

export const change = mutation({
  args: {
    protect: v.optional(protection),
    action: v.union(
      v.object({
        type: v.literal("save"),
        ref: v.optional(reference),
        plan: v.object(planFields),
        posted: v.boolean(),
        /** Defaults to "following". */
        scope: v.optional(editScope),
        /** The occurrence opened. Defaults to the oldest unresolved one. */
        slot: v.optional(v.number()),
      }),
      v.object({ type: v.literal("confirm"), ref: reference, amount: v.int64(), date: v.string() }),
      v.object({ type: v.union(v.literal("skip"), v.literal("cancel")), ref: reference }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { protect, action }) => {
    const { account, household, user } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "change",
      args: { action, protect },
      protect,
    });
    if (!write) return null;
    const stored = action.ref
      ? await requireHouseholdDoc(ctx, "billPlans", action.ref.id, household._id, "Bill not found")
      : null;
    const baseline = stored && write.active ? await baselineFor(ctx, household) : null;
    const reviewed =
      stored && !stored.closed && baseline ? await effectivePlan(ctx, baseline, stored) : null;
    if (baseline && stored && !stored.closed && !reviewed) throw Error("Bill not found");
    const previous = reviewed?.plan ?? stored;
    if (
      previous &&
      (previous.closed ||
        previous.revision !== action.ref?.revision ||
        (action.ref.slot !== undefined && action.ref.slot !== (previous.slot ?? 0)))
    )
      throw Error("Bill changed");
    if (reviewed?.changed) await adoptReviewed(ctx, write, reviewed);
    if (!write.active) await changeLegacy(ctx, write, account, previous, action);
    else if (action.type !== "save") await resolveSeries(ctx, write, account, previous!, action);
    else if (previous) await editSeries(ctx, write, previous, action);
    else await createSeries(ctx, write, account, action);
    await finishWrite(ctx, write, account._id);
    return null;
  },
});

export const settlePending = mutation({
  args: {
    protect: v.optional(protection),
    id: v.id("billPending"),
    postedOn: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, { protect, ...args }) => {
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
});

export const preferences = mutation({
  args: { protect: v.optional(protection), settings: paydaySettings },
  returns: v.null(),
  handler: async (ctx, { protect, settings }) => {
    const { account, household, user } = await accountFor(ctx);
    const { first, second, cushion, deposit } = settings;
    if (
      !account ||
      !Number.isInteger(first) ||
      !Number.isInteger(second) ||
      first < 5 ||
      first > 20 ||
      second < 25 ||
      second > 31 ||
      cushion < 0n ||
      deposit <= 0n
    )
      throw Error("Invalid payday settings");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "preferences",
      args: { settings, protect },
      protect,
    });
    if (!write) return null;
    await ctx.db.patch("billAccounts", account._id, { preferences: settings });
    if (write.active)
      await appendActivity(
        ctx,
        write,
        {
          name: "Payday settings",
          notes: "",
          date: localToday(household, write.now),
          amount: 0n,
          included: false,
          revision: 0,
        },
        { actionType: "preferences", impact: 0n, faceAmount: settings.deposit },
      );
    await finishWrite(ctx, write, account._id);
    return null;
  },
});

const PAYDAY_KEY = /^20[0-9]{2}-(0[1-9]|1[012])-[12]$/;

/** A payday slot as the household currently sees it, before a write changes it. */
async function paydaySlot(
  ctx: QueryCtx,
  write: BillWrite,
  account: Doc<"billAccounts">,
  key: string,
) {
  const record = await ctx.db
    .query("billPaydays")
    .withIndex("by_household_and_key", (q) =>
      q.eq("householdId", write.household._id).eq("key", key),
    )
    .unique();
  const baseline = write.active ? await baselineFor(ctx, write.household) : null;
  const reviewed = record ? await reviewedPayday(ctx, baseline, record) : null;
  const preferences = preferencesFor(account);
  return {
    record,
    scheduled:
      reviewed?.date ?? (record ? slotDate(record, preferences) : paydayDate(key, preferences)),
    confirmed: record?.amount !== undefined || (await linkedDeposits(ctx, baseline)).has(key),
  };
}

/**
 * Plans one payday slot: its own expected deposit, or no deposit at all. Moves no
 * money and leaves the default deposit alone.
 */
export const planPayday = mutation({
  args: {
    protect: protection,
    key: v.string(),
    /** The date the caller sees, so a moved payday is not planned blind. */
    expected: v.string(),
    change: v.union(
      /** A null amount returns the slot to the default. */
      v.object({ type: v.literal("expect"), amount: v.union(v.null(), v.int64()) }),
      v.object({ type: v.literal("skip") }),
      v.object({ type: v.literal("restore") }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { protect, ...args }) => {
    const { key, expected, change } = args;
    const { account, household, user } = await accountFor(ctx);
    if (!account || !PAYDAY_KEY.test(key)) throw Error("Invalid payday");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "planPayday",
      args: { ...args, protect },
      protect,
    });
    if (!write) return null;
    if (!write.active) throw Error("Bill review is not active");
    const { record, scheduled, confirmed } = await paydaySlot(ctx, write, account, key);
    if (confirmed || expected !== scheduled) throw Error("Payday changed");
    // A new slot from before the account opened would read as a missed payday.
    const openedAt = Math.floor(account._creationTime);
    const opened = getLocalDateKey(openedAt, getEffectiveTimeZone(household, openedAt));
    if (!record && scheduled < opened) throw Error("Invalid payday");
    let override = record?.expected;
    let skipped = record?.skipped ?? false;
    if (change.type === "expect") {
      if (skipped) throw Error("Payday skipped");
      if (change.amount !== null && change.amount < 0n) throw Error("Invalid deposit");
      const next = change.amount ?? undefined;
      if (next === override) throw Error("Nothing to change");
      override = next;
    } else {
      if (skipped === (change.type === "skip")) throw Error("Nothing to change");
      skipped = change.type === "skip";
    }
    const fields = {
      householdId: household._id,
      key,
      date: scheduled,
      expected: override,
      skipped: skipped || undefined,
      planned: true,
      // Planning an amount or a skip chooses no date.
      floating: record ? record.floating : true,
    };
    if (record) await ctx.db.replace("billPaydays", record._id, fields);
    else await ctx.db.insert("billPaydays", fields);
    await appendActivity(
      ctx,
      write,
      {
        name: "Payday deposit",
        notes: "Payday · " + scheduled,
        date: localToday(household, write.now),
        amount: 0n,
        included: false,
        revision: 0,
        paydayKey: key,
      },
      {
        actionType: `payday_${change.type}`,
        impact: 0n,
        faceAmount: override ?? preferencesFor(account).deposit,
        originalDate: scheduled,
      },
    );
    await finishWrite(ctx, write, account._id);
    return null;
  },
});

export const updatePayday = mutation({
  args: {
    protect: v.optional(protection),
    key: v.string(),
    expected: v.string(),
    date: v.string(),
    amount: v.optional(v.int64()),
  },
  returns: v.null(),
  handler: async (ctx, { protect, ...args }) => {
    const { key, expected, date, amount } = args;
    const { account, household, user } = await accountFor(ctx);
    if (!account || !PAYDAY_KEY.test(key)) throw Error("Invalid payday");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "updatePayday",
      args: { ...args, protect },
      protect,
    });
    if (!write) return null;
    checkDate(date);
    const householdId = household._id;
    const { record, scheduled, confirmed } = await paydaySlot(ctx, write, account, key);
    if (confirmed || expected !== scheduled) throw Error("Payday changed");
    if (record?.skipped) throw Error("Payday skipped");
    const entry = {
      name: "Payday deposit",
      paydayKey: key,
      date,
      notes: "Payday · " + scheduled,
    };
    const audit = { originalDate: scheduled };
    const today = localToday(household, write.now);
    if (amount !== undefined) {
      if (amount < 0n) throw Error("Invalid deposit");
      checkPostingDate(household, date, write.now, "Invalid deposit");
      if (amount > 0n)
        await post(
          ctx,
          write,
          account,
          { ...entry, amount },
          { actionType: "payday_confirm", ...audit },
        );
      else if (write.active)
        await appendActivity(
          ctx,
          write,
          { ...entry, amount, included: false, revision: 0 },
          { actionType: "payday_confirm", impact: 0n, faceAmount: 0n, ...audit },
        );
    } else {
      const day = Number(date.slice(-2));
      if (date.slice(0, 7) !== key.slice(0, 7) || (key.endsWith("-1") ? day > 20 : day < 21))
        throw Error("Choose a date in the same pay period");
      if (write.active)
        await appendActivity(
          ctx,
          write,
          { ...entry, date: today, amount: 0n, included: false, revision: 0 },
          { actionType: "payday_move", impact: 0n, dueDate: date, ...audit },
        );
    }
    const override = record?.expected;
    const fields = {
      householdId,
      key,
      date: amount === undefined ? date : scheduled,
      amount,
      planned: record?.planned,
      // A move fixes the date. A confirmation remembers whether reversing it should float again.
      floating:
        amount === undefined ? undefined : record ? record.floating : write.active || undefined,
      // A move keeps the override. A confirmation locks what was expected at this moment.
      ...(amount === undefined
        ? { expected: override }
        : write.active && {
            expected: override ?? preferencesFor(account).deposit,
            overridden: override === undefined ? undefined : true,
          }),
    };
    if (record) await ctx.db.replace("billPaydays", record._id, fields);
    else await ctx.db.insert("billPaydays", fields);
    await finishWrite(ctx, write, account._id);
    return null;
  },
});

export const revisePosted = mutation({
  args: {
    protect: v.optional(protection),
    id: v.id("billActivity"),
    revision: v.number(),
    changes: v.union(v.null(), v.object(transactionFields)),
  },
  returns: v.null(),
  handler: async (ctx, { protect, ...args }) => {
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
});

/** Obligation reads and undo previews exist only for reviewed households. */
async function protectedReads(ctx: QueryCtx, household: Doc<"households">) {
  const status = (await rolloutFor(ctx, household))?.status;
  return status === "active" || status === "paused";
}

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

/**
 * Overdue bills, oldest first, independent of any forecast horizon. `incomplete`
 * is true whenever something owed is not in `items`: pass `next` as `after` for
 * the rest. A null `next` with `incomplete` means a series is longer than can be
 * read; resolving its oldest bills brings the others into reach.
 */
export const obligations = query({
  args: {
    today: v.string(),
    after: v.optional(obligationCursor),
    limit: v.optional(v.number()),
  },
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
  handler: async (ctx, { today, after, limit }) => {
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
});

const occurrenceRef = v.object({ planId: v.id("billPlans"), slot: v.number() });

/**
 * Resolves up to `MAX_BATCH` bills in one transaction, each with its own activity
 * row sharing the request ID. If any item changed, nothing is written and the
 * changed ones are returned.
 */
export const resolveObligations = mutation({
  args: {
    protect: protection,
    items: v.array(occurrenceRef.extend({ revision: v.number() })),
    action: v.union(v.literal("paid"), v.literal("reflected"), v.literal("skip")),
  },
  returns: v.object({
    status: v.union(v.literal("resolved"), v.literal("conflict")),
    conflicts: v.array(occurrenceRef),
  }),
  handler: async (ctx, { protect, items, action }) => {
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
});

/** The latest balance correction still standing after `accountVersion`. */
async function laterCheckpoint(ctx: QueryCtx, household: Doc<"households">, accountVersion = 0) {
  for await (const row of ctx.db
    .query("billCheckpoints")
    .withIndex("by_householdId_and_accountVersion", (q) =>
      q.eq("householdId", household._id).gt("accountVersion", accountVersion),
    )
    .order("desc")) {
    const revised = await entryState(ctx, row.activityId);
    if (revised?.removed) continue;
    return revised
      ? { date: revised.date, balance: row.previous + revised.amount }
      : { date: row.date, balance: row.balance };
  }
  return null;
}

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

/** What places an undated bill: its period's payday, or where the household moved it. */
async function fundingFor(
  ctx: QueryCtx,
  household: Doc<"households">,
  account: Doc<"billAccounts">,
  baseline: Baseline | null,
) {
  const days = await ctx.db
    .query("billPaydays")
    .withIndex("by_household_and_key", (q) => q.eq("householdId", household._id))
    .take(MAX_PAYDAYS + 1);
  if (days.length > MAX_PAYDAYS) throw Error("Too many paydays");
  const preferences = preferencesFor(account);
  return { preferences, records: await fundingRecords(ctx, baseline, days, preferences) };
}

const undoOutcome = v.object({ impact: v.int64(), balance: v.int64() });

export const undoPreview = query({
  args: { activityId: v.id("billActivity") },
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
  handler: async (ctx, { activityId }) => {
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
});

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

/**
 * Appends a reversal and owes the occurrence again: in its own series when that is
 * unchanged, else as a one-off carrying its series, slot and dates.
 */
export const undoObligation = mutation({
  args: {
    protect: protection,
    activityId: v.id("billActivity"),
    /** Required across a later balance correction. */
    choice: v.optional(v.union(v.literal("keep"), v.literal("reverse"))),
  },
  returns: v.null(),
  handler: async (ctx, { protect, ...args }) => {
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
});
