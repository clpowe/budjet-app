import { v } from "convex/values";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { getEffectiveTimeZone } from "./households";
import { getHouseholdId } from "./lib/helpers";
import { requireHouseholdDoc, requireHouseholdMember } from "./lib/household_access";
import {
  addLocalDays,
  getLocalDateKey,
  getLocalDayBounds,
  getNextLocalDate,
  getNextMonthStart,
} from "../shared/utils/local-date.ts";
import { assertPositiveCents } from "../shared/utils/money-cents";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";

const MAX_EXPENSES_PER_RANGE = 1_000;
const MAX_SPENDING_MONTHS = 12;

const expenseWriteResultValidator = v.object({ success: v.literal(true) });

const expenseDoc = schema.tables.expenses.validator.extend({
  _id: v.id("expenses"),
  _creationTime: v.number(),
});

function validateExpenseLocalDate(
  household: Doc<"households">,
  localDate: string,
  now: number,
): void {
  const timeZone = getEffectiveTimeZone(household, now);
  // Validation only: throws on malformed YYYY-MM-DD or invalid time zone.
  getLocalDayBounds(localDate, timeZone);

  if (localDate > getLocalDateKey(now, timeZone)) {
    throw new Error("Expense date cannot be in the future");
  }
}

async function readExpensesByLocalDate(
  ctx: QueryCtx,
  householdId: Id<"households">,
  startLocalDate: string,
  endExclusiveLocalDate: string,
  includeRemoved = false,
) {
  const rows = await ctx.db
    .query("expenses")
    .withIndex("by_household_and_local_date", (q) =>
      q
        .eq("householdId", householdId)
        .gte("localDate", startLocalDate)
        .lt("localDate", endExclusiveLocalDate),
    )
    .order("desc")
    .take(MAX_EXPENSES_PER_RANGE);
  return includeRemoved ? rows : rows.filter((row) => row.removedAt === undefined);
}

async function getAuthorizedExpense(ctx: MutationCtx, expenseId: Id<"expenses">) {
  const { household, user } = await requireHouseholdMember(ctx);
  const expense = await requireHouseholdDoc(
    ctx,
    "expenses",
    expenseId,
    household._id,
    "Expense not found",
  );

  return { expense, household, user };
}

export const listDailyExpenses = query({
  args: { asOfTimestamp: v.number() },
  returns: v.array(expenseDoc),
  handler: async (ctx, { asOfTimestamp }) => {
    const { household } = await requireHouseholdMember(ctx);
    const timeZone = getEffectiveTimeZone(household, asOfTimestamp);
    const localDate = getLocalDateKey(asOfTimestamp, timeZone);
    return await readExpensesByLocalDate(
      ctx,
      household._id,
      localDate,
      getNextLocalDate(localDate, timeZone),
    );
  },
});

export const listMyExpenses = query({
  args: {
    startLocalDate: v.string(),
    endExclusiveLocalDate: v.string(),
  },
  returns: v.array(expenseDoc),
  handler: async (ctx, args) => {
    const householdId = await getHouseholdId(ctx);

    return await readExpensesByLocalDate(
      ctx,
      householdId,
      args.startLocalDate,
      args.endExclusiveLocalDate,
    );
  },
});

export const createExpense = mutation({
  args: {
    name: v.string(),
    notes: v.string(),
    amountCents: v.int64(),
    localDate: v.string(),
  },
  returns: expenseWriteResultValidator,
  handler: async (ctx, args) => {
    const now = Date.now();
    const { household, user } = await requireHouseholdMember(ctx);

    assertPositiveCents(args.amountCents, "Expense amount");
    validateExpenseLocalDate(household, args.localDate, now);

    await ctx.db.insert("expenses", {
      householdId: household._id,
      name: args.name,
      notes: args.notes,
      amountCents: args.amountCents,
      localDate: args.localDate,
      enteredBy: user._id,
    });

    return { success: true as const };
  },
});

export const updateExpense = mutation({
  args: {
    expenseId: v.id("expenses"),
    name: v.string(),
    notes: v.string(),
    amountCents: v.int64(),
    localDate: v.optional(v.string()),
  },
  returns: expenseWriteResultValidator,
  handler: async (ctx, args) => {
    const now = Date.now();
    const { expenseId, ...fields } = args;
    const { expense, household } = await getAuthorizedExpense(ctx, expenseId);

    if (expense.deletionJob || expense.removedAt !== undefined) {
      throw new Error("Expense removed");
    }

    assertPositiveCents(fields.amountCents, "Expense amount");

    if (fields.localDate !== undefined) {
      validateExpenseLocalDate(household, fields.localDate, now);
    }

    await ctx.db.patch("expenses", expenseId, {
      name: fields.name,
      notes: fields.notes,
      amountCents: fields.amountCents,
      localDate: fields.localDate ?? expense.localDate,
    });

    return { success: true as const };
  },
});

export const deleteExpense = mutation({
  args: {
    expenseId: v.id("expenses"),
  },
  returns: expenseWriteResultValidator,
  handler: async (ctx, args) => {
    const { expense } = await getAuthorizedExpense(ctx, args.expenseId);

    if (expense.removedAt !== undefined) {
      throw new Error("Expense already removed");
    }

    if (expense.deletionJob) {
      await ctx.scheduler.cancel(expense.deletionJob);
    }

    await ctx.db.delete("expenses", args.expenseId);
    return { success: true as const };
  },
});

export const spendingMonth = query({
  args: { start: v.string() },
  returns: v.object({
    start: v.string(),
    entries: v.array(expenseDoc),
    removed: v.array(expenseDoc),
  }),
  handler: async (ctx, { start }) => {
    const { household } = await requireHouseholdMember(ctx);
    if (!start.endsWith("-01")) throw new Error("Expected month start");
    const rows = await readExpensesByLocalDate(
      ctx,
      household._id,
      start,
      getNextMonthStart(start),
      true,
    );
    const active = rows.filter((row) => !row.deletionJob);
    return {
      start,
      entries: active.filter((row) => row.removedAt === undefined),
      removed: active.filter((row) => row.removedAt !== undefined),
    };
  },
});

export const spendingByMonth = query({
  args: { end: v.string(), months: v.number() },
  returns: v.array(v.object({ start: v.string(), spentCents: v.int64() })),
  handler: async (ctx, { end, months }) => {
    const { household } = await requireHouseholdMember(ctx);
    if (!end.endsWith("-01")) throw new Error("Expected month start");
    if (!Number.isInteger(months) || months < 1 || months > MAX_SPENDING_MONTHS) {
      throw new Error("Months must be between 1 and 12");
    }

    // Walk backwards from the end month, keeping the oldest month first.
    const starts: string[] = [];
    let start = end;
    for (let i = 0; i < months; i++) {
      starts.unshift(start);
      start = addLocalDays(start, -1).slice(0, 7) + "-01";
    }

    return await Promise.all(
      starts.map(async (monthStart) => {
        const rows = await readExpensesByLocalDate(
          ctx,
          household._id,
          monthStart,
          getNextMonthStart(monthStart),
        );
        let spentCents = 0n;
        for (const row of rows) {
          if (row.deletionJob) continue;
          spentCents += row.amountCents;
        }
        return { start: monthStart, spentCents };
      }),
    );
  },
});

// Finish jobs already queued by the previous timed deletion flow.
export const finishRemoval = internalMutation({
  args: { expenseId: v.id("expenses") },
  returns: v.null(),
  handler: async (ctx, { expenseId }) => {
    const expense = await ctx.db.get("expenses", expenseId);
    if (expense?.deletionJob) {
      await ctx.db.delete("expenses", expenseId);
    }
    return null;
  },
});

export const toggleRemoval = mutation({
  args: { expenseId: v.id("expenses"), undo: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { expenseId, undo }) => {
    const { expense } = await getAuthorizedExpense(ctx, expenseId);
    if (expense.deletionJob) {
      if (!undo) return null;
      await ctx.scheduler.cancel(expense.deletionJob);
      await ctx.db.patch("expenses", expenseId, { deletionJob: undefined });
      return null;
    }
    const alreadyRemoved = expense.removedAt !== undefined;
    if (undo !== alreadyRemoved) return null;
    await ctx.db.patch("expenses", expenseId, { removedAt: undo ? undefined : Date.now() });
    return null;
  },
});

export const discardRemoved = mutation({
  args: { expenseId: v.id("expenses"), removedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { expenseId, removedAt }) => {
    const { expense } = await getAuthorizedExpense(ctx, expenseId);
    // Never discard a restored entry or operate on a stale removal.
    if (expense.removedAt !== removedAt) throw new Error("Expense changed");
    await ctx.db.delete("expenses", expenseId);
    return null;
  },
});
