/**
 * Occurrence expansion for a stored bill series. Pure, so the server's
 * obligations, writes and the client forecast read one schedule the same way.
 */
import { nextBill, type Schedule } from "./bills";
import { paydayDate, type Funding } from "./paydays";

/** Bounds how far past the oldest unresolved occurrence a series is read. */
export const MAX_SLOT_OFFSET = 600;

export interface SeriesPlan extends Schedule {
  /** The oldest unresolved slot. Absent means 0. */
  slot?: number;
  originalDate?: string;
  origin?: Pick<Schedule, "date" | "month" | "anchor" | "frequency" | "secondDay">;
  /** Slots above `slot` already paid, reflected or skipped. */
  resolvedSlots?: readonly number[];
}

export interface SeriesException {
  slot: number;
  kind: "this" | "following";
  facts: Schedule;
}

export type UndatedFunding = Pick<Funding, "preferences" | "records">;

/** Strips ownership and state so only the schedule facts remain. */
export function scheduleFacts(plan: SeriesPlan): Schedule {
  const { name, notes, amount, date, month, anchor, frequency, payday } = plan;
  const { reimbursement, period, secondDay } = plan;
  return {
    name,
    notes,
    amount,
    date,
    month,
    anchor,
    frequency,
    payday,
    ...(reimbursement !== undefined && { reimbursement }),
    ...(period !== undefined && { period }),
    ...(secondDay !== undefined && { secondDay }),
  };
}

/** The recurrence the oldest unresolved slot and those after it were first scheduled on. */
function originOf(plan: SeriesPlan): Schedule {
  const facts = scheduleFacts(plan);
  if (plan.origin) return { ...facts, ...plan.origin };
  const date = plan.originalDate;
  return date === undefined ? facts : { ...facts, date, month: date.slice(0, 7) || facts.month };
}

/**
 * Occurrences from the oldest unresolved slot on, up to `MAX_SLOT_OFFSET` past it,
 * including resolved ones (flagged). `series` is what the schedule says for the
 * slot, `effective` applies its "this only" override, and `originalDate` is where
 * the slot was first scheduled, which neither kind of edit moves. `origin` is that
 * first schedule at the slot, or null for slots it never reached.
 */
export function* occurrencesFrom<E extends SeriesException>(
  plan: SeriesPlan,
  exceptions: readonly E[],
) {
  const cursor = plan.slot ?? 0;
  const resolved = new Set(plan.resolvedSlots);
  const find = (at: number, kind: SeriesException["kind"]) =>
    exceptions.find((row) => row.slot === at && row.kind === kind);
  let series: Schedule = scheduleFacts(plan);
  let origin: Schedule | null = originOf(plan);
  for (let slot = cursor; slot - cursor <= MAX_SLOT_OFFSET; slot++) {
    if (slot > cursor) {
      const next: Schedule | null = find(slot, "following")?.facts ?? nextBill(series);
      if (!next) return;
      series = next;
      // Walked beside the series, so no later edit moves it.
      origin = origin && nextBill(origin);
    }
    const override = find(slot, "this");
    const originalDate: string = origin ? origin.date : series.date;
    yield {
      slot,
      series,
      effective: override?.facts ?? series,
      origin,
      originalDate,
      override,
      resolved: resolved.has(slot),
    };
  }
}

/** An undated bill is due on its period's payday, which the household can move. */
export function occurrenceDates(originalDate: string, facts: Schedule, funding: UndatedFunding) {
  if (facts.date) return { date: facts.date, originalDate };
  const key = `${facts.month}-${facts.period ?? 1}`;
  const scheduled = paydayDate(key, funding.preferences);
  return {
    date: funding.records.find((record) => record.key === key)?.date ?? scheduled,
    originalDate: originalDate || scheduled,
  };
}

/**
 * Every unresolved occurrence due before `through`, moved ones included. Amounts
 * keep their sign. `truncated` means the series has more than could be read.
 */
export function unresolvedOccurrences(
  plan: SeriesPlan,
  exceptions: readonly SeriesException[],
  through: string,
  funding: UndatedFunding,
) {
  const cursor = plan.slot ?? 0;
  const lastException = Math.max(cursor, ...exceptions.map((row) => row.slot));
  const items: { slot: number; originalDate: string; date: string; facts: Schedule }[] = [];
  let truncated = false;
  for (const { slot, series, effective, originalDate, resolved } of occurrencesFrom(
    plan,
    exceptions,
  )) {
    const scheduled = occurrenceDates("", series, funding).date;
    // Past the last override the schedule only moves forward.
    if (slot > lastException && scheduled >= through) break;
    const dates = occurrenceDates(originalDate, effective, funding);
    if (!resolved && dates.date < through) items.push({ slot, ...dates, facts: effective });
    if (slot - cursor === MAX_SLOT_OFFSET && scheduled < through) truncated = true;
  }
  return { items, truncated };
}
