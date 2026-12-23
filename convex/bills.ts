import { v } from "convex/values";
import { mutation, query, type QueryCtx, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { requireHouseholdMember, requireHouseholdDoc } from "./lib/household_access";
import { assertNotFutureLocalDate } from "./lib/local_date_validation";
import { defaultPaydays, paydayDate, type Preferences } from "../shared/utils/paydays";
import { transactionFields, paydayFields, paydaySettings, planFields } from "./lib/bill_fields";
import schema from "./schema";
import { getEffectiveTimeZone } from "../shared/utils/household-time-zone";
import { getLocalDateKey, addLocalDays } from "../shared/utils/local-date";
import { nextBill, type BillPlan, type Schedule } from "../shared/utils/bills";

const MAX_BILL_NAME_LENGTH = 100;
const MAX_BILL_NOTES_LENGTH = 500;
const MAX_BILL_PLANS = 500;
const MAX_PENDING_ENTRIES = 500;
const MAX_PAYDAYS = 2400;

const planValidator = schema.tables.billPlans.validator.extend({
  _id: v.id("billPlans"),
  _creationTime: v.number(),
});
const activityValidator = schema.tables.billActivity.validator.extend({
  _id: v.id("billActivity"),
  _creationTime: v.number(),
});

async function accountFor(ctx: QueryCtx) {
  const { household } = await requireHouseholdMember(ctx);
  const account = await ctx.db
    .query("billAccounts")
    .withIndex("by_household", (q) => q.eq("householdId", household._id))
    .unique();
  return { account, household };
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
function schedule(plan: BillPlan, today: string, previous?: Schedule | null): Schedule {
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
    previous && previous.date === plan.date && previous.frequency === plan.frequency;
  const anchor = unchanged ? previous.anchor : Number(plan.date.slice(-2)) || 1;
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
    month: unchanged ? previous.month : (plan.date || today).slice(0, 7),
    anchor,
  };
}
const reference = v.object({ id: v.id("billPlans"), revision: v.number() });
function plansFor(ctx: QueryCtx, household: Doc<"households">) {
  return ctx.db
    .query("billPlans")
    .withIndex("by_household", (q) => q.eq("householdId", household._id))
    .take(MAX_BILL_PLANS);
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
    }),
  ),
  handler: async (ctx, { limit }) => {
    const { household, account } = await accountFor(ctx);
    if (!account) return null;
    const plans = await plansFor(ctx, household);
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
    const activity = posted.map((item) => {
      const date = legacyPaydayDate(item);
      if (!date) return item;
      const paydayKey = days.find((day) => day.date === date && day.amount === item.amount)?.key;
      return { ...item, paydayKey };
    });
    const creationTime = Math.floor(account._creationTime);
    const funding = {
      preferences: preferencesFor(account),
      since: getLocalDateKey(creationTime, getEffectiveTimeZone(household, creationTime)),
      records: days.map(({ key, date, amount }) => ({ key, date, amount })),
    };
    return { balance: account.balance, postedBalance, pending, plans, activity, funding };
  },
});

export const openAccount = mutation({
  args: {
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
  handler: async (ctx, { balance, bills }) => {
    const { account, household } = await accountFor(ctx);
    if (account || bills.length > MAX_BILL_PLANS) throw Error("Cannot open account");
    const householdId = household._id;
    const today = localToday(household);
    await ctx.db.insert("billAccounts", { householdId, balance });
    await ctx.db.insert("billActivity", {
      householdId,
      name: "Opening balance",
      notes: "",
      amount: balance,
      date: today,
      revision: 0,
      included: false,
    });
    for (const { paid, ...bill } of bills) {
      if (bill.amount >= 0n) throw Error("Invalid amount");
      const plan = schedule({ ...bill, frequency: "Monthly", payday: false }, today);
      if (paid)
        await ctx.db.insert("billActivity", {
          ...bill,
          householdId,
          date: today,
          included: true,
          revision: 0,
        });
      const pending = paid ? nextBill(plan) : plan;
      if (pending) await ctx.db.insert("billPlans", { ...pending, householdId, revision: 0 });
    }
    return null;
  },
});
async function post(
  ctx: MutationCtx,
  household: Doc<"households">,
  account: Doc<"billAccounts">,
  entry: { name: string; amount: bigint; date: string; notes: string; paydayKey?: string },
  now: number,
) {
  checkPostingDate(household, entry.date, now, "Invalid transaction");
  if (!entry.amount) throw Error("Invalid transaction");
  const balance = account.balance + entry.amount;
  if (BigInt.asIntN(64, balance) !== balance) throw Error("Balance out of range");
  await ctx.db.patch("billAccounts", account._id, { balance });
  await ctx.db.insert("billActivity", {
    ...entry,
    householdId: account.householdId,
    revision: 0,
    included: false,
  });
}
export const correctBalance = mutation({
  args: { previous: v.int64(), balance: v.int64() },
  returns: v.null(),
  handler: async (ctx, { previous, balance }) => {
    const { account, household } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const now = Date.now();
    const today = localToday(household, now);
    if (previous !== account.balance) throw Error("Balance changed");
    await post(
      ctx,
      household,
      account,
      {
        name: "Balance correction",
        date: today,
        notes: "",
        amount: balance - account.balance,
      },
      now,
    );
    return null;
  },
});

export const change = mutation({
  args: {
    action: v.union(
      v.object({
        type: v.literal("save"),
        ref: v.optional(reference),
        plan: v.object(planFields),
        posted: v.boolean(),
      }),
      v.object({ type: v.literal("confirm"), ref: reference, amount: v.int64(), date: v.string() }),
      v.object({ type: v.union(v.literal("skip"), v.literal("cancel")), ref: reference }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { action }) => {
    const { account, household } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const now = Date.now();
    const today = localToday(household, now);
    const householdId = household._id;
    const previous = action.ref
      ? await requireHouseholdDoc(ctx, "billPlans", action.ref.id, householdId, "Bill not found")
      : null;
    if (previous && previous.revision !== action.ref?.revision) throw Error("Bill changed");
    let pending: Schedule | null = null;
    if (action.type === "save") {
      pending = schedule(action.plan, today, previous);
      if (action.posted) {
        if (previous) throw Error("Confirm separately");
        const { name, notes, date, amount } = pending;
        await post(ctx, household, account, { name, notes, date, amount }, now);
        pending = nextBill(pending);
      }
    } else if (previous && action.type !== "cancel") {
      if (action.type === "confirm") {
        if (action.amount <= 0n) throw Error("Invalid amount");
        await post(
          ctx,
          household,
          account,
          {
            name: previous.name,
            notes: previous.notes,
            date: action.date,
            amount: previous.amount < 0n ? -action.amount : action.amount,
          },
          now,
        );
      }
      // nextBill copies every input field, so drop system and ownership fields first.
      const {
        _id,
        _creationTime,
        householdId: _householdId,
        revision: _revision,
        ...scheduled
      } = previous;
      pending = nextBill(scheduled);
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
    return null;
  },
});

export const settlePending = mutation({
  args: { id: v.id("billPending"), postedOn: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { id, postedOn }) => {
    const { account, household } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const item = await requireHouseholdDoc(
      ctx,
      "billPending",
      id,
      household._id,
      "Pending entry not found",
    );
    if (postedOn === null) {
      await ctx.db.patch("billAccounts", account._id, { balance: account.balance - item.amount });
    } else {
      checkPostingDate(household, postedOn, Date.now(), "Posting date is in the future");
      await ctx.db.insert("billActivity", {
        householdId: household._id,
        name: item.name,
        date: postedOn,
        amount: item.amount,
        revision: 0,
        included: false,
        notes: "",
      });
    }
    await ctx.db.delete("billPending", item._id);
    return null;
  },
});

export const preferences = mutation({
  args: { settings: paydaySettings },
  returns: v.null(),
  handler: async (ctx, { settings }) => {
    const { account } = await accountFor(ctx);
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
    await ctx.db.patch("billAccounts", account._id, { preferences: settings });
    return null;
  },
});

export const updatePayday = mutation({
  args: { key: v.string(), expected: v.string(), date: v.string(), amount: v.optional(v.int64()) },
  returns: v.null(),
  handler: async (ctx, { key, expected, date, amount }) => {
    const { account, household } = await accountFor(ctx);
    if (!account || !/^20[0-9]{2}-(0[1-9]|1[012])-[12]$/.test(key)) throw Error("Invalid payday");
    checkDate(date);
    const householdId = household._id;
    const record = await ctx.db
      .query("billPaydays")
      .withIndex("by_household_and_key", (q) => q.eq("householdId", householdId).eq("key", key))
      .unique();
    const scheduled = record?.date ?? paydayDate(key, preferencesFor(account));
    if (record?.amount !== undefined || expected !== scheduled) throw Error("Payday changed");
    if (amount !== undefined) {
      const now = Date.now();
      if (amount < 0n) throw Error("Invalid deposit");
      checkPostingDate(household, date, now, "Invalid deposit");
      if (amount > 0n)
        await post(
          ctx,
          household,
          account,
          { name: "Payday deposit", paydayKey: key, amount, date, notes: "Payday · " + scheduled },
          now,
        );
    } else {
      const day = Number(date.slice(-2));
      if (date.slice(0, 7) !== key.slice(0, 7) || (key.endsWith("-1") ? day > 20 : day < 21))
        throw Error("Choose a date in the same pay period");
    }
    const fields = { key, date: amount === undefined ? date : scheduled, amount, householdId };
    if (record) await ctx.db.replace("billPaydays", record._id, fields);
    else await ctx.db.insert("billPaydays", fields);
    return null;
  },
});

export const revisePosted = mutation({
  args: {
    id: v.id("billActivity"),
    revision: v.number(),
    changes: v.union(v.null(), v.object(transactionFields)),
  },
  returns: v.null(),
  handler: async (ctx, { id, revision, changes }) => {
    const { account, household } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const item = await requireHouseholdDoc(
      ctx,
      "billActivity",
      id,
      household._id,
      "Transaction not found",
    );
    if ((item.revision ?? 0) !== revision) throw Error("Transaction changed");
    if (changes) {
      checkPostingDate(household, changes.date, Date.now(), "Invalid transaction");
      if (
        !validBillText(changes.name, changes.notes) ||
        !changes.amount ||
        (item.included && changes.amount > 0n)
      )
        throw Error("Invalid transaction");
    }

    let paydayKey = item.paydayKey;
    const legacyDate = legacyPaydayDate(item);
    if (paydayKey || legacyDate) {
      const key =
        paydayKey ?? legacyDate!.slice(0, 7) + (Number(legacyDate!.slice(-2)) <= 20 ? "-1" : "-2");
      const day = await ctx.db
        .query("billPaydays")
        .withIndex("by_household_and_key", (q) => q.eq("householdId", household._id).eq("key", key))
        .unique();
      if (day && day.amount === item.amount && (paydayKey || day.date === legacyDate)) {
        if (changes && changes.amount < 0n) throw Error("Expected a deposit");
        // Removing a confirmation reopens the original payday, including any date override.
        await ctx.db.patch(day._id, { amount: changes?.amount });
        paydayKey = key;
      } else if (paydayKey) throw Error("Payday changed");
    }

    // Imported payments already counted in the opening balance are informational.
    if (!item.included) {
      const balance = account.balance - item.amount + (changes?.amount ?? 0n);
      if (BigInt.asIntN(64, balance) !== balance) throw Error("Balance out of range");
      await ctx.db.patch(account._id, { balance });
    }
    if (changes) {
      await ctx.db.patch(id, {
        ...changes,
        name: changes.name.trim(),
        revision: revision + 1,
        paydayKey,
      });
    } else await ctx.db.delete(id);
    return null;
  },
});
