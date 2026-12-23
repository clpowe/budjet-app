import { expandSchedule, type ForecastPlan, type ExpandedOccurrence } from "./bill-schedule";
import { addLocalDays } from "./local-date";
import { payCalendar, type Funding } from "./paydays";
import { runTimeline } from "./bill-timeline";
import { Temporal } from "./temporal";

export type OccurrenceRef = { seriesId: string; slot: number };

export interface PendingDebit {
  id: string;
  date: string;
  amount: bigint;
  /** True when `balance` already includes this payment, so it is not applied again. */
  reflected: boolean;
  /** The scheduled occurrence this payment settles, so it is not reserved twice. */
  occurrence?: OccurrenceRef;
}

export interface ForecastInput {
  /** The household's effective local date. */
  today: string;
  /** Recorded Bills account balance in cents. */
  balance: bigint;
  pending?: readonly PendingDebit[];
  /** Occurrences already resolved without a pending payment. */
  settled?: readonly OccurrenceRef[];
  funding?: Funding;
  /** Rolling horizon length. Extending it never changes earlier results. */
  months?: number;
}

export type ForecastEventKind = "pending" | "overdue" | "deposit" | "income" | "bill";

export interface ForecastEvent {
  id: string;
  kind: ForecastEventKind;
  /** The day the money moves in the forecast. */
  date: string;
  originalDate: string;
  /** Signed cents. */
  amount: bigint;
  seriesId?: string;
  slot?: number;
  paydayKey?: string;
}

export type TimelineEvent = ForecastEvent & { running: bigint };
export type BalanceSummary = { opening: bigint; closing: bigint; low: bigint };
export type DaySummary = BalanceSummary & { date: string };
export type MonthSummary = BalanceSummary & { month: string; income: bigint; bills: bigint };

export interface PaydaySummary {
  key: string;
  date: string;
  /** Last day before the next payday. */
  until: string;
  deposit: bigint;
  /** Balance immediately before the deposit. */
  before: bigint;
  /** Lowest balance from just after the deposit until just before the next one. */
  low: bigint;
  closing: bigint;
  bills: bigint;
}

export interface Forecast extends BalanceSummary {
  /** Household effective local date this forecast starts on. */
  today: string;
  /** Exclusive end of the horizon. */
  through: string;
  /** Exclusive end of the lookahead window past `through` for final payday windows. */
  lookaheadThrough: string;
  timeline: TimelineEvent[];
  /** Single ordered timeline through `lookaheadThrough`, including post-horizon lookahead events. */
  lookaheadTimeline: TimelineEvent[];
  days: DaySummary[];
  months: MonthSummary[];
  paydays: PaydaySummary[];
  /** Missed, unconfirmed, unskipped paydays. They contribute nothing. */
  awaiting: { key: string; date: string }[];
}

const MAX_MONTHS = 120;
/** Extra months expanded past the horizon so the last payday period is complete. */
const LOOKAHEAD_MONTHS = 2;
const phase = { pending: 0, overdue: 1, deposit: 2, income: 3, bill: 4 } as const;

const occurrenceId = ({ seriesId, slot }: OccurrenceRef) => `${seriesId}:${slot}`;
const absolute = (cents: bigint) => (cents < 0n ? -cents : cents);

function sameOccurrence(a?: OccurrenceRef, b?: OccurrenceRef) {
  if (a === undefined && b === undefined) return true;
  if (a === undefined || b === undefined) return false;
  return a.seriesId === b.seriesId && a.slot === b.slot;
}

function samePending(a: PendingDebit, b: PendingDebit) {
  return (
    a.id === b.id &&
    a.date === b.date &&
    a.amount === b.amount &&
    a.reflected === b.reflected &&
    sameOccurrence(a.occurrence, b.occurrence)
  );
}

function compareEvents(a: ForecastEvent, b: ForecastEvent) {
  return (
    a.date.localeCompare(b.date) ||
    phase[a.kind] - phase[b.kind] ||
    a.originalDate.localeCompare(b.originalDate) ||
    a.id.localeCompare(b.id)
  );
}

function horizon(input: ForecastInput) {
  const months = input.months ?? 12;
  if (!Number.isInteger(months) || months < 1 || months > MAX_MONTHS)
    throw new Error("Forecast months must be between 1 and " + MAX_MONTHS);
  const today = Temporal.PlainDate.from(input.today, { overflow: "reject" });
  const end = today.add({ months });
  // Round mid-month horizons up to the first of the next month so the final month is complete.
  const through = end.day === 1 ? end : end.with({ day: 1 }).add({ months: 1 });
  return {
    through: through.toString(),
    expandThrough: through.add({ months: LOOKAHEAD_MONTHS }).toString(),
  };
}

/** Builds the forecast from occurrences that were already expanded past the horizon. */
export function forecastOccurrences(
  input: ForecastInput,
  occurrences: readonly ExpandedOccurrence[],
): Forecast {
  const { today, balance, funding } = input;
  const { through, expandThrough } = horizon(input);
  const events: ForecastEvent[] = [];
  const awaiting: Forecast["awaiting"] = [];

  const handled = new Set((input.settled ?? []).map(occurrenceId));
  const seenPending = new Map<string, PendingDebit>();
  for (const item of input.pending ?? []) {
    if (item.id.trim().length === 0) {
      throw new Error("Pending debit id must not be empty");
    }
    if (item.amount >= 0n) {
      throw new RangeError("Pending debit amount must be negative");
    }
    const existing = seenPending.get(item.id);
    if (existing) {
      if (!samePending(existing, item)) {
        throw new Error(`Conflicting pending debit id: ${item.id}`);
      }
      continue;
    }
    seenPending.set(item.id, item);
    if (item.occurrence) handled.add(occurrenceId(item.occurrence));
    if (item.reflected) continue;
    events.push({
      id: "pending:" + item.id,
      kind: "pending",
      date: today,
      originalDate: item.date,
      amount: item.amount,
    });
  }

  for (const item of occurrences) {
    const id = occurrenceId(item);
    if (handled.has(id) || item.date >= expandThrough) continue;
    // Also guards against the same occurrence being expanded twice.
    handled.add(id);
    const late = item.date < today;
    // Unconfirmed income that is already late is uncertain.
    if (late && item.kind === "income") continue;
    events.push({
      id,
      kind: late ? "overdue" : item.kind,
      date: late ? today : item.date,
      originalDate: item.originalDate,
      amount: item.kind === "bill" ? -absolute(item.amount) : absolute(item.amount),
      seriesId: item.seriesId,
      slot: item.slot,
    });
  }

  if (funding) {
    for (const slot of payCalendar(funding, expandThrough)) {
      // Confirmed and skipped paydays are excluded from projection and awaiting.
      if (slot.amount !== undefined || slot.skipped || slot.date >= expandThrough) continue;
      if (slot.date < today) {
        awaiting.push({ key: slot.key, date: slot.date });
        continue;
      }
      const expected = slot.expected ?? funding.preferences.deposit;
      if (expected < 0n) {
        throw new RangeError("Expected payday deposit must be non-negative");
      }
      events.push({
        id: "payday:" + slot.key,
        kind: "deposit",
        date: slot.date,
        originalDate: slot.date,
        amount: expected,
        paydayKey: slot.key,
      });
    }
  }

  events.sort(compareEvents);
  const all = runTimeline(balance, events);
  const timeline = all.rows.filter((row) => row.date < through);

  const days: DaySummary[] = [];
  const months: MonthSummary[] = [];
  let index = 0;
  let running = balance;
  let lowest = balance;
  for (let date = today; date < through; date = addLocalDays(date, 1)) {
    const day = { date, opening: running, closing: running, low: running };
    const name = date.slice(0, 7);
    let month = months.at(-1);
    if (month?.month !== name) {
      month = {
        month: name,
        opening: running,
        closing: running,
        low: running,
        income: 0n,
        bills: 0n,
      };
      months.push(month);
    }
    while (index < timeline.length && timeline[index]!.date === date) {
      const event = timeline[index++]!;
      running = event.running;
      if (running < day.low) day.low = running;
      if (event.amount > 0n) month.income += event.amount;
      else month.bills -= event.amount;
    }
    day.closing = month.closing = running;
    if (day.low < month.low) month.low = day.low;
    if (day.low < lowest) lowest = day.low;
    days.push(day);
  }

  const paydays: PaydaySummary[] = [];
  const deposits = all.rows.flatMap((row, at) => (row.kind === "deposit" ? [at] : []));
  // A payday without a known successor has no complete period, so it is left out.
  for (let i = 0; i + 1 < deposits.length; i++) {
    const at = deposits[i]!;
    const deposit = all.rows[at]!;
    if (deposit.date >= through) break;
    const next = all.rows[deposits[i + 1]!]!;
    const summary: PaydaySummary = {
      key: deposit.paydayKey!,
      date: deposit.date,
      until: addLocalDays(next.date, -1),
      deposit: deposit.amount,
      before: deposit.running - deposit.amount,
      low: deposit.running,
      closing: deposit.running,
      bills: 0n,
    };
    for (let j = at + 1; j < deposits[i + 1]!; j++) {
      const event = all.rows[j]!;
      summary.closing = event.running;
      if (event.running < summary.low) summary.low = event.running;
      if (event.amount < 0n) summary.bills -= event.amount;
    }
    paydays.push(summary);
  }

  return {
    today,
    through,
    lookaheadThrough: expandThrough,
    opening: balance,
    closing: running,
    low: lowest,
    timeline,
    lookaheadTimeline: all.rows,
    days,
    months,
    paydays,
    awaiting,
  };
}

export function forecastBills(input: ForecastInput & { plans: readonly ForecastPlan[] }): Forecast {
  return forecastOccurrences(input, expandSchedule(input.plans, horizon(input).expandThrough));
}
