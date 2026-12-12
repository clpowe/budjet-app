import { addLocalDays, getLocalDateKey, getLocalDayBounds } from "../../shared/utils/local-date.ts";
import { calculatePurchaseFunding } from "../../shared/utils/goal-allocation";
import { assertPositiveCents } from "../../shared/utils/money-cents";
import {
  calculateSavingsHistory,
  signedTransferCents,
  type SavingsHistoryPoint,
} from "../../shared/utils/savings";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getEffectiveTimeZone } from "../households";
import { applyExpenseDelta, toExpenseFacts } from "./daily_budget_totals";

/*
 * Savings are a separate pool, read from the ledger:
 *
 *   balance = Σ savingsTransfers (deposits and moved leftover in, withdrawals out)
 *             − Σ dailyBudgetTotals.spentFromSavingsCents (goal purchases paid from savings)
 *
 * Nothing is stored as a balance. Every write that can lower savings re-reads the
 * balance afterwards and throws if it went below zero, rolling the mutation back.
 */

type DatabaseCtx = MutationCtx | QueryCtx;

export const SAVINGS_FLOOR_ERROR = "Savings can't go below $0";

export type PurchaseFunding = {
  fromSavings: bigint;
  fromAllowance: bigint;
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

async function sumTransfers(
  ctx: DatabaseCtx,
  householdId: Id<"households">,
  endExclusive?: string,
): Promise<bigint> {
  let totalCents = 0n;

  for await (const transfer of ctx.db
    .query("savingsTransfers")
    .withIndex("by_household_and_local_date", (q) =>
      endExclusive === undefined
        ? q.eq("householdId", householdId)
        : q.eq("householdId", householdId).lt("localDate", endExclusive),
    )) {
    totalCents += signedTransferCents(transfer.kind, transfer.amountCents);
  }

  return totalCents;
}

async function sumSpentFromSavings(
  ctx: DatabaseCtx,
  householdId: Id<"households">,
  endExclusive?: string,
): Promise<bigint> {
  let totalCents = 0n;

  for await (const totals of ctx.db
    .query("dailyBudgetTotals")
    .withIndex("by_household_and_local_date", (q) =>
      endExclusive === undefined
        ? q.eq("householdId", householdId)
        : q.eq("householdId", householdId).lt("localDate", endExclusive),
    )) {
    totalCents += totals.spentFromSavingsCents;
  }

  return totalCents;
}

/** The household's savings balance from the whole ledger. */
export async function readSavingsBalance(
  ctx: DatabaseCtx,
  householdId: Id<"households">,
): Promise<bigint> {
  const [transferredCents, spentCents] = await Promise.all([
    sumTransfers(ctx, householdId),
    sumSpentFromSavings(ctx, householdId),
  ]);

  return transferredCents - spentCents;
}

/** Throws (rolling back the mutation) if savings ended up below zero. */
export async function assertSavingsNotNegative(
  ctx: MutationCtx,
  householdId: Id<"households">,
): Promise<void> {
  if ((await readSavingsBalance(ctx, householdId)) < 0n) {
    throw new Error(SAVINGS_FLOOR_ERROR);
  }
}

export type SavingsSnapshot = {
  balance: bigint;
  timeZone: string;
  /** Household-local today. */
  localDate: string;
};

/**
 * Savings at `now`. Read-only. Pass `excluding` to see the balance as if that
 * expense's savings funding had never been taken.
 */
export async function getSavingsSnapshot(
  ctx: DatabaseCtx,
  household: Doc<"households">,
  now: number,
  { excluding }: { excluding?: { fromSavingsCents: bigint } } = {},
): Promise<SavingsSnapshot> {
  const timeZone = getEffectiveTimeZone(household, now);
  const balance = await readSavingsBalance(ctx, household._id);

  return {
    balance: balance + (excluding?.fromSavingsCents ?? 0n),
    timeZone,
    localDate: getLocalDateKey(now, timeZone),
  };
}

export const MAX_SAVINGS_HISTORY_DAYS = 366;

/**
 * Savings balance at the end of each closed day in the `days` before today,
 * starting from the first transfer. Read-only.
 */
export async function listSavingsHistory(
  ctx: DatabaseCtx,
  household: Doc<"households">,
  now: number,
  days: number,
): Promise<SavingsHistoryPoint[]> {
  if (!Number.isInteger(days) || days < 1 || days > MAX_SAVINGS_HISTORY_DAYS) {
    throw new Error(`History must cover 1 to ${MAX_SAVINGS_HISTORY_DAYS} days`);
  }

  const todayLocalDate = getLocalDateKey(now, getEffectiveTimeZone(household, now));
  const firstTransfer = await ctx.db
    .query("savingsTransfers")
    .withIndex("by_household_and_local_date", (q) => q.eq("householdId", household._id))
    .first();

  // Savings can only be spent after money was put in, so nothing happens before the first transfer.
  if (!firstTransfer) return [];

  const windowStart = addLocalDays(todayLocalDate, -days);
  const startLocalDate =
    windowStart > firstTransfer.localDate ? windowStart : firstTransfer.localDate;
  if (startLocalDate >= todayLocalDate) return [];

  const [transferredBeforeCents, spentBeforeCents, totals] = await Promise.all([
    sumTransfers(ctx, household._id, startLocalDate),
    sumSpentFromSavings(ctx, household._id, startLocalDate),
    ctx.db
      .query("dailyBudgetTotals")
      .withIndex("by_household_and_local_date", (q) =>
        q
          .eq("householdId", household._id)
          .gte("localDate", startLocalDate)
          .lt("localDate", todayLocalDate),
      )
      .take(MAX_SAVINGS_HISTORY_DAYS),
  ]);

  const dailyChangeCents = new Map<string, bigint>();
  const addChange = (localDate: string, cents: bigint) =>
    dailyChangeCents.set(localDate, (dailyChangeCents.get(localDate) ?? 0n) + cents);

  for await (const transfer of ctx.db
    .query("savingsTransfers")
    .withIndex("by_household_and_local_date", (q) =>
      q
        .eq("householdId", household._id)
        .gte("localDate", startLocalDate)
        .lt("localDate", todayLocalDate),
    )) {
    addChange(transfer.localDate, signedTransferCents(transfer.kind, transfer.amountCents));
  }
  for (const total of totals) {
    addChange(total.localDate, -total.spentFromSavingsCents);
  }

  return calculateSavingsHistory({
    startLocalDate,
    todayLocalDate,
    balanceBeforeStartCents: transferredBeforeCents - spentBeforeCents,
    dailyChangeCents,
  });
}

// ---------------------------------------------------------------------------
// Transfers
// ---------------------------------------------------------------------------

export type ManualTransferKind = "deposit" | "withdrawal";

export type TransferFields = {
  name: string;
  notes: string;
  amountCents: bigint;
  localDate: string;
};

const TRANSFER_LABELS: Record<Doc<"savingsTransfers">["kind"], string> = {
  deposit: "Deposit",
  withdrawal: "Withdrawal",
  budgetLeftover: "Leftover move",
};

function assertTransferFields(
  kind: Doc<"savingsTransfers">["kind"],
  fields: TransferFields,
  household: Doc<"households">,
  now: number,
): void {
  const label = TRANSFER_LABELS[kind];
  assertPositiveCents(fields.amountCents, `${label} amount`);

  const timeZone = getEffectiveTimeZone(household, now);
  // Validation only: throws on a malformed date or an invalid time zone.
  getLocalDayBounds(fields.localDate, timeZone);

  if (fields.localDate > getLocalDateKey(now, timeZone)) {
    throw new Error(`${label} date cannot be in the future`);
  }
}

/** Records money added to or taken from savings by hand. A withdrawal cannot overdraw savings. */
export async function addTransfer(
  ctx: MutationCtx,
  {
    household,
    userId,
    kind,
    fields,
    now,
  }: {
    household: Doc<"households">;
    userId: Id<"users">;
    kind: Doc<"savingsTransfers">["kind"];
    fields: TransferFields;
    now: number;
  },
): Promise<Id<"savingsTransfers">> {
  assertTransferFields(kind, fields, household, now);

  const transferId = await ctx.db.insert("savingsTransfers", {
    householdId: household._id,
    kind,
    name: fields.name,
    notes: fields.notes,
    amountCents: fields.amountCents,
    localDate: fields.localDate,
    createdBy: userId,
  });

  if (kind === "withdrawal") await assertSavingsNotNegative(ctx, household._id);

  return transferId;
}

export async function editTransfer(
  ctx: MutationCtx,
  {
    household,
    transfer,
    fields,
    now,
  }: {
    household: Doc<"households">;
    transfer: Doc<"savingsTransfers">;
    fields: TransferFields;
    now: number;
  },
): Promise<void> {
  if (transfer.kind === "budgetLeftover") {
    throw new Error("Leftover moved to savings can only be removed");
  }

  assertTransferFields(transfer.kind, fields, household, now);

  await ctx.db.patch("savingsTransfers", transfer._id, {
    name: fields.name,
    notes: fields.notes,
    amountCents: fields.amountCents,
    localDate: fields.localDate,
  });
  await assertSavingsNotNegative(ctx, household._id);
}

/** Removes a transfer. Removing money that has already been used is refused. */
export async function removeTransfer(
  ctx: MutationCtx,
  { household, transfer }: { household: Doc<"households">; transfer: Doc<"savingsTransfers"> },
): Promise<void> {
  await ctx.db.delete("savingsTransfers", transfer._id);
  await assertSavingsNotNegative(ctx, household._id);
}

// ---------------------------------------------------------------------------
// Goal purchases
// ---------------------------------------------------------------------------

/**
 * Records a purchase of a goal being saved for: inserts the linked expense, pays
 * from savings first (up to the balance), and books it against `localDate`.
 */
export async function recordPurchase(
  ctx: MutationCtx,
  {
    household,
    goal,
    amountCents,
    localDate,
    now,
  }: {
    household: Doc<"households">;
    goal: Doc<"goals">;
    amountCents: bigint;
    localDate: string;
    now: number;
  },
): Promise<PurchaseFunding & { expenseId: Id<"expenses"> }> {
  assertPositiveCents(amountCents, "Actual amount");

  const timeZone = getEffectiveTimeZone(household, now);
  // Validation only: throws on a malformed date or an invalid time zone.
  getLocalDayBounds(localDate, timeZone);

  if (localDate > getLocalDateKey(now, timeZone)) {
    throw new Error("Purchase date cannot be in the future");
  }

  const { balance } = await getSavingsSnapshot(ctx, household, now);
  const funding = calculatePurchaseFunding(amountCents, balance);

  const expenseId = await ctx.db.insert("expenses", {
    householdId: household._id,
    name: goal.name,
    notes: goal.notes,
    amountCents,
    localDate,
    goalId: goal._id,
    fromSavingsCents: funding.fromSavings,
  });

  await applyExpenseDelta(ctx, {
    householdId: household._id,
    after: { localDate, amountCents, fromSavingsCents: funding.fromSavings },
    now,
  });

  return { expenseId, ...funding };
}

/**
 * Changes a purchase's amount. Funding is recomputed from the savings that
 * would be available now had the original purchase never taken any.
 */
export async function correctPurchase(
  ctx: MutationCtx,
  {
    household,
    expense,
    amountCents,
    now,
  }: {
    household: Doc<"households">;
    expense: Doc<"expenses">;
    amountCents: bigint;
    now: number;
  },
): Promise<PurchaseFunding> {
  assertPositiveCents(amountCents, "Actual amount");
  assertLinkedPurchase(expense);

  const before = toExpenseFacts(expense);
  const withoutPurchase = await getSavingsSnapshot(ctx, household, now, { excluding: before });
  const funding = calculatePurchaseFunding(amountCents, withoutPurchase.balance);

  await ctx.db.patch("expenses", expense._id, {
    amountCents,
    fromSavingsCents: funding.fromSavings,
  });
  await applyExpenseDelta(ctx, {
    householdId: household._id,
    before,
    after: {
      localDate: before.localDate,
      amountCents,
      fromSavingsCents: funding.fromSavings,
    },
    now,
  });

  return funding;
}

/** Removes a purchase's expense; its savings funding returns to savings. */
export async function undoPurchase(
  ctx: MutationCtx,
  {
    household,
    expense,
    now,
  }: {
    household: Doc<"households">;
    expense: Doc<"expenses">;
    now: number;
  },
): Promise<void> {
  assertLinkedPurchase(expense);

  await applyExpenseDelta(ctx, {
    householdId: household._id,
    before: toExpenseFacts(expense),
    now,
  });
  await ctx.db.delete("expenses", expense._id);
}

function assertLinkedPurchase(expense: Doc<"expenses">): void {
  if (!expense.goalId) {
    throw new Error("Expense is not a goal purchase");
  }
}

// ---------------------------------------------------------------------------
// Everyday expenses
// ---------------------------------------------------------------------------

export type ExpenseFields = {
  name: string;
  notes: string;
  amountCents: bigint;
  localDate: string;
};

function assertExpenseDayIsNotFuture(localDate: string, now: number, timeZone: string): void {
  if (localDate > getLocalDateKey(now, timeZone)) {
    throw new Error("Expense date cannot be in the future");
  }
}

function assertEverydayExpense(expense: Doc<"expenses">): void {
  if (expense.goalId) {
    throw new Error("Goal purchases must be managed from the Goals page");
  }
}

export async function addExpense(
  ctx: MutationCtx,
  { household, fields, now }: { household: Doc<"households">; fields: ExpenseFields; now: number },
): Promise<{ expenseId: Id<"expenses"> }> {
  assertPositiveCents(fields.amountCents, "Expense amount");

  const timeZone = getEffectiveTimeZone(household, now);
  const { localDate } = fields;
  // Validation only: throws on a malformed date or an invalid time zone.
  getLocalDayBounds(localDate, timeZone);
  assertExpenseDayIsNotFuture(localDate, now, timeZone);

  const expenseId = await ctx.db.insert("expenses", {
    householdId: household._id,
    name: fields.name,
    notes: fields.notes,
    amountCents: fields.amountCents,
    localDate,
  });

  await applyExpenseDelta(ctx, {
    householdId: household._id,
    after: { localDate, amountCents: fields.amountCents, fromSavingsCents: 0n },
    now,
  });

  return { expenseId };
}

export async function editExpense(
  ctx: MutationCtx,
  {
    household,
    expense,
    fields,
    now,
  }: {
    household: Doc<"households">;
    expense: Doc<"expenses">;
    fields: Omit<ExpenseFields, "localDate"> & { localDate?: string };
    now: number;
  },
): Promise<void> {
  assertEverydayExpense(expense);
  assertPositiveCents(fields.amountCents, "Expense amount");
  const timeZone = getEffectiveTimeZone(household, now);
  const before = toExpenseFacts(expense);

  let localDate = before.localDate;
  if (fields.localDate !== undefined && fields.localDate !== before.localDate) {
    // Validation only: throws on a malformed date or an invalid time zone.
    getLocalDayBounds(fields.localDate, timeZone);
    assertExpenseDayIsNotFuture(fields.localDate, now, timeZone);
    localDate = fields.localDate;
  }

  await ctx.db.patch("expenses", expense._id, {
    name: fields.name,
    notes: fields.notes,
    amountCents: fields.amountCents,
    localDate,
  });
  await applyExpenseDelta(ctx, {
    householdId: household._id,
    before,
    after: { localDate, amountCents: fields.amountCents, fromSavingsCents: 0n },
    now,
  });
}

export async function removeExpense(
  ctx: MutationCtx,
  {
    household,
    expense,
    now,
  }: {
    household: Doc<"households">;
    expense: Doc<"expenses">;
    now: number;
  },
): Promise<void> {
  assertEverydayExpense(expense);

  await applyExpenseDelta(ctx, {
    householdId: household._id,
    before: toExpenseFacts(expense),
    now,
  });
  await ctx.db.delete("expenses", expense._id);
}
