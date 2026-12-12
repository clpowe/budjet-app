import type { FunctionReturnType } from "convex/server";
import type { api } from "@generated/api";
import {
  addLocalDays,
  countLocalDays,
  getNextMonthStart,
  LOCAL_DATE_PATTERN,
} from "~~/shared/utils/local-date";
import { Temporal } from "~~/shared/utils/temporal";

export type LedgerTransaction = FunctionReturnType<
  typeof api.expenses.listMonthlyTransactions
>[number];
export type SpendingPeriod = "day" | "week" | "month";
export type SpendingFunding = "allowance" | "savings";

export const spendingPeriods = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
] as const;

export const fundingLabels = { allowance: "Daily allowance", savings: "Savings" } as const;

export function parseSpendingDate(value: unknown): string | undefined {
  if (typeof value !== "string" || !LOCAL_DATE_PATTERN.test(value)) return;
  try {
    return Temporal.PlainDate.from(value, { overflow: "reject" }).toString();
  } catch {
    return;
  }
}

export function spendingRange(date: string, period: SpendingPeriod) {
  if (period === "month") {
    return { start: `${date.slice(0, 7)}-01`, end: getNextMonthStart(date) };
  }
  const start =
    period === "week" ? addLocalDays(date, 1 - Temporal.PlainDate.from(date).dayOfWeek) : date;
  return { start, end: addLocalDays(start, period === "week" ? 7 : 1) };
}

export function moveSpendingPeriod(date: string, period: SpendingPeriod, direction: -1 | 1) {
  return period === "month"
    ? Temporal.PlainDate.from(date).add({ months: direction }).toString()
    : addLocalDays(date, period === "week" ? direction * 7 : direction);
}

export function spendingLink(
  date: string,
  period: SpendingPeriod,
  options: { funding?: SpendingFunding; entry?: string } = {},
) {
  return { path: "/spending", query: { date, period, ...options } };
}

export function fundingAmount(tx: LedgerTransaction, funding?: SpendingFunding) {
  if (tx.type === "income") return funding ? 0n : tx.amountCents;
  if (funding === "allowance") return tx.fromAllowance;
  if (funding === "savings") return tx.fromSavingsCents;
  return tx.amountCents;
}

export type SpendingDay = {
  date: string;
  allowance: bigint;
  savings: bigint;
  total: bigint;
  count: number;
};

export function summarizeLedger(
  rows: readonly LedgerTransaction[],
  range: { start: string; end: string },
) {
  const days: SpendingDay[] = Array.from(
    { length: countLocalDays(range.start, range.end) },
    (_, index) => ({
      date: addLocalDays(range.start, index),
      allowance: 0n,
      savings: 0n,
      total: 0n,
      count: 0,
    }),
  );
  const byDate = new Map(days.map((day) => [day.date, day]));
  const totals = { allowance: 0n, savings: 0n, total: 0n, count: 0 };

  for (const row of rows) {
    if (row.type !== "expense") continue;
    const day = byDate.get(row.localDate);
    if (!day) continue;
    for (const summary of [day, totals]) {
      summary.allowance += row.fromAllowance;
      summary.savings += row.fromSavingsCents;
      summary.total += row.amountCents;
      summary.count += 1;
    }
  }
  return { days, totals };
}
