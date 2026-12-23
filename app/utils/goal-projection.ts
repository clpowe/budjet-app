import { addLocalDays, countLocalDays } from "../../shared/utils/local-date";

const WINDOW_DAYS = 90;
// One recent windfall should not read as a daily habit.
const MIN_PACE_DAYS = 30;
export const PROJECTION_DAYS = 730;

export type SavingsPace = { netCents: bigint; days: number };

/**
 * Money added minus money withdrawn over the last 90 days. Purchases are left out:
 * buying a goal spends savings, it does not slow down saving.
 */
export function savingsPace({
  entries,
  today,
  truncated = false,
}: {
  entries: readonly { localDate: string; amountCents: bigint; kind: string }[];
  today: string;
  /** True when older entries exist that were not loaded. */
  truncated?: boolean;
}): SavingsPace {
  let start = addLocalDays(today, -(WINDOW_DAYS - 1));
  const oldest = entries.reduce(
    (min, entry) => (entry.localDate < min ? entry.localDate : min),
    today,
  );
  // The oldest loaded day may be incomplete when the list was cut short.
  const known = truncated ? addLocalDays(oldest, 1) : oldest;
  if (known > start) start = known;

  const netCents = entries
    .filter((entry) => entry.kind !== "purchase" && entry.localDate >= start)
    .reduce((sum, entry) => sum + entry.amountCents, 0n);

  return { netCents, days: Math.max(MIN_PACE_DAYS, countLocalDays(start, today) + 1) };
}

export function projectGoals<
  G extends { _id: string; name: string; queuePosition: number; remainingCents: bigint },
>({
  goals,
  availableCents,
  pace,
  today,
}: {
  /** Active goals in queue order; savings fund them from the first down. */
  goals: readonly G[];
  availableCents: bigint;
  pace: SavingsPace;
  today: string;
}) {
  let neededCents = 0n;
  return goals
    .filter((goal) => goal.remainingCents > 0n)
    .map((goal) => {
      neededCents += goal.remainingCents;
      let days: number | null = null;
      if (pace.netCents > 0n) {
        const raw = Number((neededCents * BigInt(pace.days) + pace.netCents - 1n) / pace.netCents);
        if (raw <= PROJECTION_DAYS) days = raw;
      }
      return {
        goal,
        totalCents: availableCents + neededCents,
        /** Null when saving has stalled or the date is over two years out. */
        days,
        readyDate: days === null ? null : addLocalDays(today, days),
      };
    });
}
