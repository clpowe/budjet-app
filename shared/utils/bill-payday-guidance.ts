/**
 * Pure payday recommendations, today's availability, shortfall explanations and
 * longer-term risk analysis derived from the single ordered forecast timeline.
 */
import type { Forecast, TimelineEvent } from "./bill-forecast";
import { addLocalDays, getNextMonthStart } from "./local-date";
import { paydayDate, type Funding, type PaydayRecord } from "./paydays";

export const GUIDANCE_WINDOW_DAYS = 30;

export type ForecastStatus = "incomplete" | "shortfall" | "below-cushion" | "funded";

export interface PaydayRecommendation {
  key: string;
  date: string;
  scheduledDate: string;
  /** Inclusive start of the 30-day lookahead window (`date`). */
  windowStart: string;
  /** Inclusive end of the 30-day lookahead window (`addLocalDays(date, 29)`). */
  windowEnd: string;
  defaultDeposit: bigint;
  /** One-payday expected override (including `0n`), or `null` when using the default. */
  expectedOverride: bigint | null;
  /** Effective expected deposit used on the timeline (never replaced by `recommended`). */
  expected: bigint;
  /** Balance immediately before this deposit. */
  before: bigint;
  /** Balance immediately after this expected deposit (`before + expected`). */
  after: bigint;
  /** Largest cumulative net need over the 30-day window, excluding this deposit. */
  peakNeed: bigint;
  cushion: bigint;
  /** Nonnegative deposit needed above `before` to cover `peakNeed + cushion`. */
  recommended: bigint;
  /** Nonnegative shortfall between `recommended` and `expected`. */
  fundingGap: bigint;
}

export interface ConfirmedPaydayComparison {
  key: string;
  date: string;
  scheduledDate: string;
  defaultDeposit: bigint;
  /** Expected deposit retained at confirmation, else the current default (legacy rows). */
  expected: bigint;
  /** Confirmed actual deposit (`PaydayRecord.amount`). */
  actual: bigint;
  /** Signed `actual - expected` (negative means actual came in below expectation). */
  variance: bigint;
}

export interface SkippedPayday {
  key: string;
  date: string;
  scheduledDate: string;
}

export interface MissedPayday {
  key: string;
  date: string;
  scheduledDate: string;
  expectedOverride: bigint | null;
  expected: bigint;
}

export interface TodayAvailability {
  /** Recorded Bills account balance (`forecast.opening`). */
  recorded: bigint;
  /** Unreflected pending debits on today's timeline (positive cents). */
  pending: bigint;
  /** Verified overdue bills on today's timeline (positive cents). */
  overdue: bigint;
  /** Unpaid bills due strictly before the next scheduled deposit (positive cents). */
  billsBeforeNextDeposit: bigint;
  /** Total commitments before the next deposit (`pending + overdue + billsBeforeNextDeposit`). */
  commitments: bigint;
  /** Inclusive start of the 30-day availability lookahead (`today`). */
  windowStart: string;
  /** Inclusive end of the 30-day availability lookahead (`addLocalDays(today, 29)`). */
  windowEnd: string;
  nextPaydayKey: string | null;
  nextPaydayDate: string | null;
  /** Peak cumulative net need over the 30-day window starting `today`. */
  peakNeed: bigint;
  /** Additional reserve beyond `commitments`: `max(0n, peakNeed - commitments)`. */
  extraCarryover: bigint;
  /** Explicit cushion subtracted once (never a cash movement). */
  cushion: bigint;
  /** Signed available balance before flooring (`recorded - commitments - extraCarryover - cushion`). */
  rawAvailable: bigint;
  /** Displayed available funds floored at zero. */
  available: bigint;
  /** Nonnegative gap when `rawAvailable < 0n`. */
  gap: bigint;
}

export interface ShortfallTrigger {
  id: string;
  kind: "pending" | "overdue" | "bill";
  date: string;
  originalDate: string;
  /** Signed cents (negative). */
  amount: bigint;
  running: bigint;
  seriesId?: string;
  slot?: number;
  name?: string;
}

export interface ShortfallExplanation {
  firstNegativeDate: string;
  /** Debit events on `firstNegativeDate` in the phase block that went negative. Empty when opening negative. */
  triggeringBills: ShortfallTrigger[];
  /** Positive cents magnitude of the lowest balance in the period (`-low`). */
  largestDeficit: bigint;
  largestDeficitDate: string;
  /** First date `>= firstNegativeDate` in forecast range closing `>= 0n`, or `null` if none. */
  recoveryDate: string | null;
}

export interface PeriodRisk {
  start: string;
  /** Exclusive end date. */
  through: string;
  low: bigint;
  lowDate: string;
  status: ForecastStatus;
  shortfall: ShortfallExplanation | null;
}

export type GuidanceAction =
  | {
      kind: "adjust-expected-deposit";
      paydayKey: string;
      date: string;
      currentExpected: bigint;
      recommended: bigint;
      fundingGap: bigint;
    }
  | {
      kind: "review-bill";
      id: string;
      date: string;
      originalDate: string;
      amount: bigint;
      seriesId?: string;
      slot?: number;
      name?: string;
    }
  | {
      kind: "resolve-missed-payday";
      paydayKey: string;
      date: string;
      expected: bigint;
    };

export interface PaydayGuidance {
  today: string;
  cushion: bigint;
  /** Status of the displayed period (`incomplete` > `shortfall` > `below-cushion` > `funded`). */
  status: ForecastStatus;
  availability: TodayAvailability;
  paydays: PaydayRecommendation[];
  nextPayday: PaydayRecommendation | null;
  confirmed: ConfirmedPaydayComparison[];
  skipped: SkippedPayday[];
  missed: MissedPayday[];
  displayed: PeriodRisk;
  horizon: PeriodRisk;
  /** Risks strictly after today's 30-day window (`[today + 30d, through)`), or `null` if out of horizon. */
  longerTerm: PeriodRisk | null;
  actions: GuidanceAction[];
}

export interface PaydayGuidanceOptions {
  /** Explicit target cushion in integer cents (must be `>= 0n`). */
  cushion: bigint;
  funding?: Funding;
  /** Displayed month `YYYY-MM`. Defaults to `forecast.today.slice(0, 7)`. */
  month?: string;
  incomplete?: readonly string[];
  /** Optional map of event `id` (`seriesId:slot`) to display name. */
  names?: ReadonlyMap<string, string>;
}

export interface PaydayAdjustmentPreviewInput {
  key: string;
  /** New one-payday expected override (including `0n`), or `null` to revert to the household default. */
  expected?: bigint | null;
  /** New effective `YYYY-MM-DD` date for this payday slot only. */
  date?: string;
  /** Skip or unskip this payday slot only. */
  skipped?: boolean;
}

export interface BillAdjustmentPreviewInput {
  planId: string;
  slot: number;
  /** Preview resolving (waiving/marking reflected) this occurrence without mutating state. */
  resolve?: boolean;
  /** Preview moving this occurrence to a new `YYYY-MM-DD` date. */
  date?: string;
  /** Preview changing this occurrence's signed amount in cents (negative for a bill). */
  amount?: bigint;
}

export interface GuidancePreviewDelta {
  availableDelta: bigint;
  rawAvailableDelta: bigint;
  displayedLowDelta: bigint;
  horizonLowDelta: bigint;
  statusBefore: ForecastStatus;
  statusAfter: ForecastStatus;
  resolvesDisplayedShortfall: boolean;
  resolvesHorizonShortfall: boolean;
}

const maxZero = (cents: bigint) => (cents > 0n ? cents : 0n);

function assertCushion(cushion: bigint) {
  if (cushion < 0n) throw new RangeError("Cushion must be non-negative");
}

/** An incomplete forecast is never reported as funded, whatever its low. */
function classifyStatus(
  low: bigint,
  cushion: bigint,
  incomplete: readonly string[],
): ForecastStatus {
  assertCushion(cushion);
  if (incomplete.length) return "incomplete";
  if (low < 0n) return "shortfall";
  return low < cushion ? "below-cushion" : "funded";
}

function peakCumulativeNetNeed(
  rows: readonly TimelineEvent[],
  startIndex: number,
  windowEndExclusive: string,
): bigint {
  let netNeed = 0n;
  let peakNeed = 0n;
  for (let i = startIndex; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.date >= windowEndExclusive) break;
    netNeed -= row.amount;
    if (netNeed > peakNeed) peakNeed = netNeed;
  }
  return peakNeed;
}

function analyzePeriodRisk(
  forecast: Forecast,
  start: string,
  through: string,
  cushion: bigint,
  incomplete: readonly string[],
  names?: ReadonlyMap<string, string>,
): PeriodRisk | null {
  const days = forecast.days.filter((day) => day.date >= start && day.date < through);
  if (!days.length) return null;

  let low = days[0]!.opening;
  let lowDate = days[0]!.date;
  let firstNegativeDay: (typeof days)[number] | undefined;

  for (const day of days) {
    if (day.low < low) {
      low = day.low;
      lowDate = day.date;
    }
    if (!firstNegativeDay && day.low < 0n) firstNegativeDay = day;
  }

  const status = classifyStatus(low, cushion, incomplete);
  if (!firstNegativeDay) {
    return { start, through, low, lowDate, status, shortfall: null };
  }

  const firstNegativeDate = firstNegativeDay.date;
  const triggeringBills: ShortfallTrigger[] = [];
  if (firstNegativeDay.opening >= 0n) {
    const dayEvents = forecast.timeline.filter((row) => row.date === firstNegativeDate);
    const firstNeg = dayEvents.find((row) => row.running < 0n);
    if (firstNeg) {
      const preDeposit = firstNeg.kind === "pending" || firstNeg.kind === "overdue";
      for (const row of dayEvents) {
        const match = preDeposit
          ? row.kind === "pending" || row.kind === "overdue"
          : row.kind === "bill";
        if (!match) continue;
        triggeringBills.push({
          id: row.id,
          kind: row.kind as ShortfallTrigger["kind"],
          date: row.date,
          originalDate: row.originalDate,
          amount: row.amount,
          running: row.running,
          seriesId: row.seriesId,
          slot: row.slot,
          ...(names?.has(row.id) && { name: names.get(row.id) }),
        });
      }
    }
  }

  const recovered = forecast.days.find((day) => day.date >= firstNegativeDate && day.closing >= 0n);

  return {
    start,
    through,
    low,
    lowDate,
    status,
    shortfall: {
      firstNegativeDate,
      triggeringBills,
      largestDeficit: -low,
      largestDeficitDate: lowDate,
      recoveryDate: recovered?.date ?? null,
    },
  };
}

export function paydayGuidance(
  forecast: Forecast,
  {
    cushion,
    funding,
    month = forecast.today.slice(0, 7),
    incomplete = [],
    names,
  }: PaydayGuidanceOptions,
): PaydayGuidance {
  assertCushion(cushion);
  const rows = forecast.lookaheadTimeline;
  const recordByKey = new Map<string, PaydayRecord>(
    (funding?.records ?? []).map((record) => [record.key, record]),
  );
  const compareRecords = (a: PaydayRecord, b: PaydayRecord) =>
    a.date.localeCompare(b.date) || a.key.localeCompare(b.key);

  const paydays: PaydayRecommendation[] = [];
  for (let at = 0; at < rows.length; at++) {
    const deposit = rows[at]!;
    if (deposit.kind !== "deposit") continue;
    if (deposit.date >= forecast.through) break;
    const key = deposit.paydayKey!;
    const record = recordByKey.get(key);
    const windowStart = deposit.date;
    const windowEndExclusive = addLocalDays(windowStart, GUIDANCE_WINDOW_DAYS);
    const windowEnd = addLocalDays(windowStart, GUIDANCE_WINDOW_DAYS - 1);
    const peakNeed = peakCumulativeNetNeed(rows, at + 1, windowEndExclusive);
    const before = deposit.running - deposit.amount;
    const expected = deposit.amount;
    const recommended = maxZero(peakNeed + cushion - before);
    const fundingGap = maxZero(recommended - expected);
    paydays.push({
      key,
      date: deposit.date,
      scheduledDate: funding ? paydayDate(key, funding.preferences) : deposit.date,
      windowStart,
      windowEnd,
      defaultDeposit: funding ? funding.preferences.deposit : expected,
      expectedOverride: record?.expected ?? null,
      expected,
      before,
      after: deposit.running,
      peakNeed,
      cushion,
      recommended,
      fundingGap,
    });
  }

  const nextDepositIndex = rows.findIndex((row) => row.kind === "deposit");
  const nextDeposit = nextDepositIndex >= 0 ? rows[nextDepositIndex]! : null;
  let pending = 0n;
  let overdue = 0n;
  let billsBeforeNextDeposit = 0n;
  const commitLimit = nextDepositIndex >= 0 ? nextDepositIndex : rows.length;
  for (let i = 0; i < commitLimit; i++) {
    const row = rows[i]!;
    if (row.kind === "pending") pending -= row.amount;
    else if (row.kind === "overdue") overdue -= row.amount;
    else if (row.kind === "bill" && nextDepositIndex >= 0) billsBeforeNextDeposit -= row.amount;
  }
  const commitments = pending + overdue + billsBeforeNextDeposit;
  const todayWindowEndExclusive = addLocalDays(forecast.today, GUIDANCE_WINDOW_DAYS);
  const todayPeakNeed = peakCumulativeNetNeed(rows, 0, todayWindowEndExclusive);
  const extraCarryover = maxZero(todayPeakNeed - commitments);
  const rawAvailable = forecast.opening - commitments - extraCarryover - cushion;
  const availability: TodayAvailability = {
    recorded: forecast.opening,
    pending,
    overdue,
    billsBeforeNextDeposit,
    commitments,
    windowStart: forecast.today,
    windowEnd: addLocalDays(forecast.today, GUIDANCE_WINDOW_DAYS - 1),
    nextPaydayKey: nextDeposit?.paydayKey ?? null,
    nextPaydayDate: nextDeposit?.date ?? null,
    peakNeed: todayPeakNeed,
    extraCarryover,
    cushion,
    rawAvailable,
    available: maxZero(rawAvailable),
    gap: rawAvailable < 0n ? -rawAvailable : 0n,
  };

  const confirmed: ConfirmedPaydayComparison[] = funding
    ? [...funding.records]
        .filter((record) => record.amount !== undefined)
        .sort(compareRecords)
        .map((record) => {
          const defaultDeposit = funding.preferences.deposit;
          const expected = record.expected ?? defaultDeposit;
          const actual = record.amount!;
          return {
            key: record.key,
            date: record.date,
            scheduledDate: paydayDate(record.key, funding.preferences),
            defaultDeposit,
            expected,
            actual,
            variance: actual - expected,
          };
        })
    : [];

  const skipped: SkippedPayday[] = funding
    ? [...funding.records]
        .filter((record) => record.skipped && record.amount === undefined)
        .sort(compareRecords)
        .map((record) => ({
          key: record.key,
          date: record.date,
          scheduledDate: paydayDate(record.key, funding.preferences),
        }))
    : [];

  const missed: MissedPayday[] = forecast.awaiting.map((slot) => {
    const record = recordByKey.get(slot.key);
    const expectedOverride = record?.expected ?? null;
    const expected = record?.expected ?? funding?.preferences.deposit ?? 0n;
    return {
      key: slot.key,
      date: slot.date,
      scheduledDate: funding ? paydayDate(slot.key, funding.preferences) : slot.date,
      expectedOverride,
      expected,
    };
  });

  const horizon = analyzePeriodRisk(
    forecast,
    forecast.today,
    forecast.through,
    cushion,
    incomplete,
    names,
  )!;
  const hasMonth = forecast.months.some((item) => item.month === month);
  const displayed = hasMonth
    ? analyzePeriodRisk(
        forecast,
        month === forecast.today.slice(0, 7) ? forecast.today : `${month}-01`,
        getNextMonthStart(`${month}-01`),
        cushion,
        incomplete,
        names,
      )!
    : horizon;
  const longerTermStart = addLocalDays(forecast.today, GUIDANCE_WINDOW_DAYS);
  const longerTerm =
    longerTermStart < forecast.through
      ? analyzePeriodRisk(forecast, longerTermStart, forecast.through, cushion, incomplete, names)
      : null;

  const actions: GuidanceAction[] = [];
  for (const slot of missed) {
    actions.push({
      kind: "resolve-missed-payday",
      paydayKey: slot.key,
      date: slot.date,
      expected: slot.expected,
    });
  }
  for (const payday of paydays) {
    if (payday.fundingGap > 0n) {
      actions.push({
        kind: "adjust-expected-deposit",
        paydayKey: payday.key,
        date: payday.date,
        currentExpected: payday.expected,
        recommended: payday.recommended,
        fundingGap: payday.fundingGap,
      });
    }
  }
  const seenBills = new Set<string>();
  const triggers = [
    ...(displayed.shortfall?.triggeringBills ?? []),
    ...(horizon.shortfall?.triggeringBills ?? []),
    ...(longerTerm?.shortfall?.triggeringBills ?? []),
  ];
  for (const trigger of triggers) {
    if (seenBills.has(trigger.id)) continue;
    seenBills.add(trigger.id);
    actions.push({
      kind: "review-bill",
      id: trigger.id,
      date: trigger.date,
      originalDate: trigger.originalDate,
      amount: trigger.amount,
      seriesId: trigger.seriesId,
      slot: trigger.slot,
      ...(trigger.name !== undefined && { name: trigger.name }),
    });
  }

  return {
    today: forecast.today,
    cushion,
    status: displayed.status,
    availability,
    paydays,
    nextPayday: paydays[0] ?? null,
    confirmed,
    skipped,
    missed,
    displayed,
    horizon,
    longerTerm,
    actions,
  };
}

/** Purely clones `funding` with a single-payday preview adjustment (never changes defaults). */
export function applyPaydayAdjustment(
  funding: Funding,
  adjustment: PaydayAdjustmentPreviewInput,
): Funding {
  if (typeof adjustment.expected === "bigint" && adjustment.expected < 0n) {
    throw new RangeError("Expected payday deposit must be non-negative");
  }
  const existing = funding.records.find((record) => record.key === adjustment.key);
  const next: PaydayRecord = existing
    ? { ...existing }
    : { key: adjustment.key, date: paydayDate(adjustment.key, funding.preferences) };
  if (adjustment.date !== undefined) {
    addLocalDays(adjustment.date, 0);
    next.date = adjustment.date;
  }
  if (adjustment.skipped !== undefined) next.skipped = adjustment.skipped || undefined;
  if (adjustment.expected === null) delete next.expected;
  else if (adjustment.expected !== undefined) next.expected = adjustment.expected;

  const records = existing
    ? funding.records.map((record) => (record.key === adjustment.key ? next : record))
    : [...funding.records, next];
  return { ...funding, records };
}

export function diffGuidance(before: PaydayGuidance, after: PaydayGuidance): GuidancePreviewDelta {
  return {
    availableDelta: after.availability.available - before.availability.available,
    rawAvailableDelta: after.availability.rawAvailable - before.availability.rawAvailable,
    displayedLowDelta: after.displayed.low - before.displayed.low,
    horizonLowDelta: after.horizon.low - before.horizon.low,
    statusBefore: before.status,
    statusAfter: after.status,
    resolvesDisplayedShortfall:
      before.displayed.shortfall !== null && after.displayed.shortfall === null,
    resolvesHorizonShortfall: before.horizon.shortfall !== null && after.horizon.shortfall === null,
  };
}
