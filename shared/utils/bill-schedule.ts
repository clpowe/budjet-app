import { frequencies, type Frequency } from "./bills";
import { LOCAL_DATE_PATTERN } from "./local-date";
import { assertPositiveCents } from "./money-cents";
import { Temporal } from "./temporal";

export type ForecastItemKind = "bill" | "income";

export interface ForecastRecurrence {
  frequency: Frequency;
  /** Anchor day of month (1-31) for Monthly, Yearly, and first day of Twice monthly. Defaults to `plan.date`'s day of month. */
  anchorDay?: number;
  /** Second day of month (1-31, greater than anchor day) required when `frequency` is `"Twice monthly"`. */
  secondDay?: number;
}

export interface ForecastException {
  /** Immutable 0-based occurrence slot index within the series. */
  slot: number;
  /** Moved effective YYYY-MM-DD date for this slot; `originalDate` remains anchored to the recurrence. */
  date?: string;
  /** Positive integer cents override for this slot only. */
  amount?: bigint;
  /** When true, this slot is resolved (paid, already reflected, or skipped) and omitted from expansion. */
  resolved?: boolean;
}

export interface ForecastPlan {
  seriesId: string;
  /** Start/anchor local date (YYYY-MM-DD) for slot 0. */
  date: string;
  /** Positive integer cents amount for each occurrence (sign is implied by `kind`). */
  amount: bigint;
  kind: ForecastItemKind;
  /** Optional recurrence rule; omitted or `frequency: "Never"` produces a single slot 0 occurrence. */
  recurrence?: ForecastRecurrence;
  /** Per-slot overrides (moved date, amount override, or resolved/skipped exclusion). */
  exceptions?: readonly ForecastException[];
}

export interface ExpandedOccurrence {
  seriesId: string;
  slot: number;
  originalDate: string;
  date: string;
  amount: bigint;
  kind: ForecastItemKind;
}

interface NormalizedRecurrence {
  frequency: Frequency;
  anchorDay: number;
  secondDay?: number;
  startsOnSecondHalf: boolean;
  monthStart: Temporal.PlainDate;
}

interface NormalizedException {
  slot: number;
  date?: Temporal.PlainDate;
  dateString?: string;
  amount?: bigint;
  resolved: boolean;
}

const VALID_FREQUENCIES = new Set<string>(frequencies);

function parseLocalDate(value: string, label: string): Temporal.PlainDate {
  if (!LOCAL_DATE_PATTERN.test(value)) {
    throw new Error(`${label} must use YYYY-MM-DD format`);
  }

  try {
    return Temporal.PlainDate.from(value, { overflow: "reject" });
  } catch {
    throw new Error(`${label} is invalid`);
  }
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function assertValidDayOfMonth(day: number, label: string): void {
  if (!Number.isInteger(day) || day < 1 || day > 31) {
    throw new RangeError(`${label} must be an integer between 1 and 31`);
  }
}

function normalizeRecurrence(
  start: Temporal.PlainDate,
  recurrence?: ForecastRecurrence,
): NormalizedRecurrence {
  const frequency: Frequency = recurrence?.frequency ?? "Never";
  if (!VALID_FREQUENCIES.has(frequency)) {
    throw new RangeError(`Unsupported frequency: ${String(frequency)}`);
  }

  const anchorDay = recurrence?.anchorDay ?? start.day;
  assertValidDayOfMonth(anchorDay, "Anchor day");

  const monthStart = start.with({ day: 1 });

  if (frequency === "Twice monthly") {
    const secondDay = recurrence?.secondDay;
    if (secondDay === undefined) {
      throw new RangeError("Twice monthly recurrence requires a secondDay");
    }
    assertValidDayOfMonth(secondDay, "Second day");
    if (secondDay <= anchorDay) {
      throw new RangeError("Second day must be greater than anchor day");
    }

    const clampedSecond = Math.min(secondDay, start.daysInMonth);
    const clampedFirst = Math.min(anchorDay, start.daysInMonth);
    const startsOnSecondHalf = start.day >= clampedSecond && start.day > clampedFirst;

    return {
      frequency,
      anchorDay,
      secondDay,
      startsOnSecondHalf,
      monthStart,
    };
  }

  return {
    frequency,
    anchorDay,
    startsOnSecondHalf: false,
    monthStart,
  };
}

function computeSlotDate(
  start: Temporal.PlainDate,
  recurrence: NormalizedRecurrence,
  slot: number,
): Temporal.PlainDate {
  if (slot === 0 || recurrence.frequency === "Never") {
    return start;
  }

  switch (recurrence.frequency) {
    case "Weekly":
      return start.add({ weeks: slot });
    case "Every two weeks":
      return start.add({ weeks: slot * 2 });
    case "Monthly":
      return recurrence.monthStart
        .add({ months: slot })
        .with({ day: recurrence.anchorDay }, { overflow: "constrain" });
    case "Yearly":
      return recurrence.monthStart
        .add({ years: slot })
        .with({ day: recurrence.anchorDay }, { overflow: "constrain" });
    case "Twice monthly": {
      const index = recurrence.startsOnSecondHalf ? slot + 1 : slot;
      const monthOffset = Math.floor(index / 2);
      const day = index % 2 === 1 ? recurrence.secondDay! : recurrence.anchorDay;
      return recurrence.monthStart
        .add({ months: monthOffset })
        .with({ day }, { overflow: "constrain" });
    }
  }
}

function normalizeExceptions(
  exceptions: readonly ForecastException[] | undefined,
  frequency: Frequency,
): Map<number, NormalizedException> {
  const bySlot = new Map<number, NormalizedException>();
  if (!exceptions) return bySlot;

  for (const exception of exceptions) {
    if (!Number.isSafeInteger(exception.slot) || exception.slot < 0) {
      throw new RangeError("Exception slot must be a non-negative integer");
    }
    if (frequency === "Never" && exception.slot !== 0) {
      throw new RangeError("Non-recurring plan can only have exceptions for slot 0");
    }
    if (bySlot.has(exception.slot)) {
      throw new Error(`Duplicate exception for slot ${exception.slot}`);
    }

    const parsedDate =
      exception.date !== undefined ? parseLocalDate(exception.date, "Exception date") : undefined;
    if (exception.amount !== undefined) {
      assertPositiveCents(exception.amount, "Exception amount");
    }

    bySlot.set(exception.slot, {
      slot: exception.slot,
      date: parsedDate,
      dateString: exception.date,
      amount: exception.amount,
      resolved: exception.resolved === true,
    });
  }

  return bySlot;
}

export function expandSchedule(
  plans: readonly ForecastPlan[],
  throughExclusive: string,
): ExpandedOccurrence[] {
  const horizon = parseLocalDate(throughExclusive, "Horizon date");
  const seenSeriesIds = new Set<string>();
  const occurrences: ExpandedOccurrence[] = [];

  for (const plan of plans) {
    if (plan.seriesId.trim().length === 0) {
      throw new Error("Plan seriesId must not be empty");
    }
    if (seenSeriesIds.has(plan.seriesId)) {
      throw new Error(`Duplicate seriesId: ${plan.seriesId}`);
    }
    seenSeriesIds.add(plan.seriesId);

    if (plan.kind !== "bill" && plan.kind !== "income") {
      throw new RangeError(`Unsupported plan kind: ${String(plan.kind)}`);
    }

    assertPositiveCents(plan.amount, "Plan amount");
    const start = parseLocalDate(plan.date, "Plan date");
    const recurrence = normalizeRecurrence(start, plan.recurrence);
    const exceptionBySlot = normalizeExceptions(plan.exceptions, recurrence.frequency);

    let slot = 0;
    for (; ; slot++) {
      if (slot > 0 && recurrence.frequency === "Never") {
        break;
      }

      const originalDate = computeSlotDate(start, recurrence, slot);
      if (Temporal.PlainDate.compare(originalDate, horizon) >= 0) {
        break;
      }

      const exception = exceptionBySlot.get(slot);
      if (exception?.resolved) {
        continue;
      }

      const effectiveDate = exception?.date ?? originalDate;
      if (Temporal.PlainDate.compare(effectiveDate, horizon) >= 0) {
        continue;
      }

      const originalDateString = originalDate.toString();
      occurrences.push({
        seriesId: plan.seriesId,
        slot,
        originalDate: originalDateString,
        date: exception?.dateString ?? originalDateString,
        amount: exception?.amount ?? plan.amount,
        kind: plan.kind,
      });
    }

    // Include slots whose canonical date is on/after the horizon but moved earlier into range.
    const stoppedAtSlot = slot;
    for (const exception of exceptionBySlot.values()) {
      if (exception.slot < stoppedAtSlot || exception.resolved || !exception.date) {
        continue;
      }
      if (Temporal.PlainDate.compare(exception.date, horizon) >= 0) {
        continue;
      }

      const originalDate = computeSlotDate(start, recurrence, exception.slot);
      occurrences.push({
        seriesId: plan.seriesId,
        slot: exception.slot,
        originalDate: originalDate.toString(),
        date: exception.dateString!,
        amount: exception.amount ?? plan.amount,
        kind: plan.kind,
      });
    }
  }

  occurrences.sort(
    (a, b) =>
      compareStrings(a.date, b.date) ||
      (a.kind === b.kind ? 0 : a.kind === "income" ? -1 : 1) ||
      compareStrings(a.originalDate, b.originalDate) ||
      compareStrings(a.seriesId, b.seriesId) ||
      a.slot - b.slot,
  );

  return occurrences;
}
