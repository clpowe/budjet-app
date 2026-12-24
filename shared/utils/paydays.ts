import { Temporal } from "./temporal";
import { addLocalDays, getNextMonthStart } from "./local-date";

export const defaultPaydays = {
  first: 15,
  second: 31,
  adjust: true,
  cushion: 10_000n,
  deposit: 270_000n,
};
export type Preferences = typeof defaultPaydays;
export type PaydayRecord = {
  key: string;
  date: string;
  /** The recorded actual. Present once confirmed. */
  amount?: bigint;
  /** This slot's override, or once confirmed what was expected then. Absent means the default. */
  expected?: bigint;
  /** Nothing is expected from this slot. */
  skipped?: boolean;
};
export interface Funding {
  preferences: Preferences;
  since: string;
  records: PaydayRecord[];
}

// Federal Reserve Banks stay open on Fridays before Saturday holidays.
// https://www.frbservices.org/about/holiday-schedules/
function closed(day: Temporal.PlainDate) {
  const { month: m, day: d, dayOfWeek: w } = day;
  if (w > 5) return true;
  if (
    w === 1 &&
    (((m === 1 || m === 2) && d >= 15 && d <= 21) ||
      (m === 5 && d + 7 > day.daysInMonth) ||
      (m === 9 && d <= 7) ||
      (m === 10 && d >= 8 && d <= 14))
  )
    return true;
  if (m === 11 && w === 4 && d >= 22 && d <= 28) return true;
  const fixed = ({ 1: 1, 6: 19, 7: 4, 11: 11, 12: 25 } as Record<number, number>)[m];
  return fixed !== undefined && (d === fixed || (w === 1 && d === fixed + 1));
}

export function paydayDate(key: string, settings: Preferences) {
  const start = Temporal.PlainDate.from(key.slice(0, 7) + "-01");
  let date = start.with({ day: key.endsWith("-1") ? settings.first : settings.second });
  if (settings.adjust) while (closed(date)) date = date.subtract({ days: 1 });
  return date.toString();
}

export function payCalendar(funding: Funding, through: string) {
  const records = new Map(funding.records.map((r) => [r.key, r]));
  const slots: PaydayRecord[] = [];
  for (
    let month = funding.since.slice(0, 7) + "-01";
    month <= through;
    month = getNextMonthStart(month)
  ) {
    for (const n of [1, 2]) {
      const key = month.slice(0, 7) + "-" + n;
      const slot = records.get(key) ?? { key, date: paydayDate(key, funding.preferences) };
      if (slot.date >= funding.since || records.has(key)) slots.push(slot);
    }
  }
  return slots.sort((a, b) => a.date.localeCompare(b.date));
}

export interface ProjectedPayday extends PaydayRecord {
  until: string;
  bills: bigint;
  funds: bigint;
  projectedAmount: bigint;
  lowest: bigint;
  late: boolean;
}

// Both inputs are chronological. Confirmed transfers are already in the account balance.
// A skipped slot is dropped, so its bills fall in the period before it.
export function projectPaydays(
  slots: PaydayRecord[],
  events: { date: string; amount: bigint }[],
  balance: bigint,
  today: string,
  depositCents: bigint,
): ProjectedPayday[] {
  const projections: ProjectedPayday[] = [];
  const expected = slots.filter((slot) => !slot.skipped);
  let running = balance;
  let index = 0;
  // The final slot supplies the exclusive end of the last complete pay period.
  for (let i = 0; i + 1 < expected.length; i++) {
    const slot = expected[i]!;
    const next = expected[i + 1]!;
    while (index < events.length && events[index]!.date < slot.date) {
      running += events[index++]!.amount;
    }
    const funds = running;
    let bills = 0n;
    let lowest = funds;
    while (index < events.length && events[index]!.date < next.date) {
      const { amount } = events[index++]!;
      running += amount;
      if (amount < 0n) bills -= amount;
      if (running < lowest) lowest = running;
    }
    const late = slot.date < today;
    const projectedAmount = late ? 0n : (slot.expected ?? depositCents);
    running += projectedAmount;
    projections.push({
      ...slot,
      until: addLocalDays(next.date, -1),
      bills,
      funds,
      projectedAmount,
      lowest: lowest + projectedAmount,
      late,
    });
  }
  return projections;
}

export const PAYDAY_KEY_PATTERN = /^20\d\d-(0[1-9]|1[012])-[12]$/;

// Older confirmations stored the scheduled payday in the notes, without a key.
// Never infer a link from user-editable text on new or previously edited rows.
export function legacyPaydayDate(item: {
  revision?: number;
  name: string;
  amount: bigint;
  notes: string;
}): string | undefined {
  if (item.revision !== undefined || item.name !== "Payday deposit" || item.amount <= 0n) {
    return undefined;
  }
  return /^Payday · (20\d\d-\d\d-\d\d)$/.exec(item.notes)?.[1];
}
