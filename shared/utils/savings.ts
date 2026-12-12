import { addLocalDays } from "./local-date";
import { assertNonNegativeCents, assertPositiveCents, type Cents } from "./money-cents";

/*
 * Savings are a separate pool that only deliberate actions change:
 *
 *   balance = deposits + leftover moved in − withdrawals − goal purchases paid from savings
 *
 * The balance never goes below zero; writers check it after every change.
 */

export type SavingsTransferKind = "deposit" | "withdrawal" | "budgetLeftover";

/** A transfer's effect on the savings balance: withdrawals are negative. */
export function signedTransferCents(kind: SavingsTransferKind, amountCents: Cents): Cents {
  assertPositiveCents(amountCents, "Transfer amount");
  return kind === "withdrawal" ? -amountCents : amountCents;
}

/** Spending charged to the daily allowance: everything not paid from savings. */
export function spentFromAllowance(totalSpentCents: Cents, fromSavingsCents: Cents): Cents {
  assertNonNegativeCents(totalSpentCents, "Amount spent");
  assertNonNegativeCents(fromSavingsCents, "Paid from savings");

  if (fromSavingsCents > totalSpentCents) {
    throw new RangeError("Paid from savings cannot exceed the amount spent");
  }

  return totalSpentCents - fromSavingsCents;
}

export interface SavingsHistoryInputs {
  /** First day to report. */
  startLocalDate: string;
  todayLocalDate: string;
  /** Balance once the day before `startLocalDate` closed. */
  balanceBeforeStartCents: Cents;
  /** Net change to savings per local date; missing days had none. */
  dailyChangeCents: ReadonlyMap<string, Cents>;
}

export interface SavingsHistoryPoint {
  localDate: string;
  /** Savings balance once this day has closed. */
  balance: Cents;
}

/** Savings balance at the end of each closed day from `startLocalDate` to yesterday. */
export function calculateSavingsHistory({
  startLocalDate,
  todayLocalDate,
  balanceBeforeStartCents,
  dailyChangeCents,
}: SavingsHistoryInputs): SavingsHistoryPoint[] {
  const points: SavingsHistoryPoint[] = [];
  let balance = balanceBeforeStartCents;
  let localDate = startLocalDate;

  while (localDate < todayLocalDate) {
    balance += dailyChangeCents.get(localDate) ?? 0n;
    points.push({ localDate, balance });
    localDate = addLocalDays(localDate, 1);
  }

  return points;
}
