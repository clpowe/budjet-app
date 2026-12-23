import { addLocalDays, formatLocalDate, getNextMonthStart } from "../../shared/utils/local-date";

export type BudgetSource = {
  allowanceCents: bigint;
  budgetHistory?: readonly { since: string; cents: bigint }[];
};

export type SpendingEntry = {
  localDate: string;
  amountCents: bigint;
  deletionJob?: unknown;
};

/** The daily budget in force on a date, so past days keep the budget they had. */
export function dailyBudgetOn(source: BudgetSource, date: string): bigint {
  return (
    source.budgetHistory?.findLast((change) => change.since <= date)?.cents ?? source.allowanceCents
  );
}

export function sumByDate(entries: Iterable<SpendingEntry>): Record<string, bigint> {
  const sums: Record<string, bigint> = {};
  for (const entry of entries) {
    if (entry.deletionJob) continue;
    sums[entry.localDate] = (sums[entry.localDate] ?? 0n) + entry.amountCents;
  }
  return sums;
}

export function monthDays(monthStart: string): string[] {
  const end = getNextMonthStart(monthStart);
  const days: string[] = [];
  for (let date = monthStart; date < end; date = addLocalDays(date, 1)) days.push(date);
  return days;
}

export function previousMonthStart(monthStart: string): string {
  return `${addLocalDays(monthStart, -1).slice(0, 7)}-01`;
}

/** Running totals by day of month. Days after today have no spending yet. */
export function paceRows({
  monthStart,
  today,
  budget,
  sums,
  previousSums = {},
}: {
  monthStart: string;
  today: string;
  budget: BudgetSource;
  sums: Record<string, bigint>;
  previousSums?: Record<string, bigint>;
}) {
  const previousDays = monthDays(previousMonthStart(monthStart));
  const hasPrevious = previousDays.some((date) => previousSums[date]);
  let budgetCents = 0n;
  let spent = 0n;
  let previous = 0n;

  return monthDays(monthStart).map((date, index) => {
    const previousDate = previousDays[index];
    budgetCents += dailyBudgetOn(budget, date);
    spent += sums[date] ?? 0n;
    if (previousDate) previous += previousSums[previousDate] ?? 0n;
    return {
      date,
      day: index + 1,
      budgetCents,
      spentCents: date <= today ? spent : null,
      previousCents: hasPrevious && previousDate ? previous : null,
    };
  });
}

export function weekRows(today: string, budget: BudgetSource, sums: Record<string, bigint>) {
  return Array.from({ length: 7 }, (_, index) => {
    const date = addLocalDays(today, index - 6);
    const spentCents = sums[date] ?? 0n;
    const budgetCents = dailyBudgetOn(budget, date);
    return { date, spentCents, budgetCents, over: spentCents > budgetCents };
  });
}

/** Months before the first recorded spending are dropped; quiet months in between stay. */
export function monthRows(
  totals: readonly { start: string; spentCents: bigint }[],
  today: string,
  budget: BudgetSource,
) {
  const first = totals.findIndex((month) => month.spentCents > 0n);
  if (first < 0) return [];
  return totals.slice(first).map(({ start, spentCents }) => {
    const budgetCents = monthDays(start).reduce(
      (sum, date) => sum + dailyBudgetOn(budget, date),
      0n,
    );
    return {
      start,
      label: formatLocalDate(start, { month: "short" }),
      spentCents,
      budgetCents,
      over: spentCents > budgetCents,
      inProgress: start.slice(0, 7) === today.slice(0, 7),
    };
  });
}
