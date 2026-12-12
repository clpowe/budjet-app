import { addLocalDays, countLocalDays } from "./local-date";
import { assertNonNegativeCents, type Cents } from "./money-cents";

/*
 * The daily budget carries over within a month:
 *
 *   pool(start, end) = Σ days in [start, end) (allowance − spent from allowance − leftover moved to savings)
 *   carried over     = pool(first of this month, today)      (negative after overspending)
 *   today's budget   = allowance + carried over
 *
 * On the 1st the carry-over is back to zero: unmoved leftover is lost and overspending is forgiven.
 * Savings are a separate pool (see `savings.ts`); the budget never reaches into them.
 */

const MAX_POOL_DAYS = 31;

export interface BudgetDays {
  allowanceCents: Cents;
  /** Spending charged to the allowance, by local date. Missing days spent nothing. */
  fromAllowanceByDay: ReadonlyMap<string, Cents>;
  /** Leftover moved to savings, by the local date it came from. Missing days moved nothing. */
  movedByDay: ReadonlyMap<string, Cents>;
}

export interface DailyBudget {
  /** Carried into today from earlier days this month. Negative after overspending. */
  carriedOver: Cents;
  todayBudget: Cents;
  spentToday: Cents;
  leftToday: Cents;
  movedToSavingsThisMonth: Cents;
}

export interface LeftoverOffer {
  /** The closed day the leftover is offered for (yesterday). */
  localDate: string;
  amount: Cents;
  /** True on the 1st: the leftover is last month's and cannot be carried over. */
  monthEnded: boolean;
}

/** `YYYY-MM-01` for a household-local date. */
export function firstOfMonth(localDate: string): string {
  return `${localDate.slice(0, 7)}-01`;
}

/** Budget left from the days in `[startLocalDate, endExclusiveLocalDate)`; at most 31 days. */
export function sumBudgetPool(
  { allowanceCents, fromAllowanceByDay, movedByDay }: BudgetDays,
  startLocalDate: string,
  endExclusiveLocalDate: string,
): Cents {
  assertNonNegativeCents(allowanceCents, "Allowance");

  const dayCount = countLocalDays(startLocalDate, endExclusiveLocalDate);
  if (dayCount > MAX_POOL_DAYS) {
    throw new RangeError(`A budget pool covers at most ${MAX_POOL_DAYS} days`);
  }

  let poolCents = 0n;
  let localDate = startLocalDate;

  for (let day = 0; day < dayCount; day += 1) {
    poolCents +=
      allowanceCents -
      (fromAllowanceByDay.get(localDate) ?? 0n) -
      (movedByDay.get(localDate) ?? 0n);
    localDate = addLocalDays(localDate, 1);
  }

  return poolCents;
}

export function calculateDailyBudget(days: BudgetDays, todayLocalDate: string): DailyBudget {
  const monthStart = firstOfMonth(todayLocalDate);
  const carriedOver = sumBudgetPool(days, monthStart, todayLocalDate);
  const todayBudget = days.allowanceCents + carriedOver;
  const spentToday = days.fromAllowanceByDay.get(todayLocalDate) ?? 0n;

  let movedToSavingsThisMonth = 0n;
  for (const [localDate, movedCents] of days.movedByDay) {
    if (localDate >= monthStart && localDate < todayLocalDate)
      movedToSavingsThisMonth += movedCents;
  }

  return {
    carriedOver,
    todayBudget,
    spentToday,
    leftToday: todayBudget - spentToday,
    movedToSavingsThisMonth,
  };
}

/**
 * Leftover from yesterday that can be moved to savings, or null when there is none.
 * In the same month it never exceeds what is left today, so moving it cannot overdraw today.
 * On the 1st it is last month's final pool, which today's spending cannot touch.
 */
export function calculateLeftoverOffer(
  days: BudgetDays,
  todayLocalDate: string,
): LeftoverOffer | null {
  const yesterday = addLocalDays(todayLocalDate, -1);
  const monthEnded = firstOfMonth(yesterday) !== firstOfMonth(todayLocalDate);

  let amount: Cents;
  if (monthEnded) {
    amount = sumBudgetPool(days, firstOfMonth(yesterday), todayLocalDate);
  } else {
    const { carriedOver, leftToday } = calculateDailyBudget(days, todayLocalDate);
    amount = carriedOver < leftToday ? carriedOver : leftToday;
  }

  return amount > 0n ? { localDate: yesterday, amount, monthEnded } : null;
}
