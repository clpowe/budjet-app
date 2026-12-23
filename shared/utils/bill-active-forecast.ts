/**
 * Client forecast over the active `api.bills.view` result. Pure: it expands the
 * stored series the same way the server does and writes nothing.
 */
import { forecastOccurrences, type Forecast } from "./bill-forecast";
import {
  applyPaydayAdjustment,
  diffGuidance,
  paydayGuidance,
  type BillAdjustmentPreviewInput,
  type ForecastStatus,
  type GuidancePreviewDelta,
  type PaydayAdjustmentPreviewInput,
  type PaydayGuidance,
} from "./bill-payday-guidance";
import type { ExpandedOccurrence } from "./bill-schedule";
import { isReimbursement } from "./bills";
import {
  scheduleFacts,
  unresolvedOccurrences,
  type SeriesException,
  type SeriesPlan,
} from "./bill-occurrences";
import { addLocalDays } from "./local-date";
import type { Funding } from "./paydays";
import { Temporal } from "./temporal";

/** `api.bills.view` returns at most this many plans, so a full page may be partial. */
export const VIEW_PLAN_LIMIT = 500;

export type ActivePlan = SeriesPlan & {
  _id: string;
  /** Set on an occurrence restored by undo: the series it belongs to. */
  seriesId?: string;
  revision: number;
  closed?: boolean;
};

/** The parts of `api.bills.view` the forecast reads. */
export interface ActiveBillsView {
  /**
   * The recorded balance. Pending payments are already in it, and the server has
   * moved each series past the occurrences they cover, so `pending` is not read.
   */
  balance: bigint;
  funding?: Funding;
  plans: readonly ActivePlan[];
  exceptions?: readonly (SeriesException & { planId: string })[];
  rollout?: string;
  /** Explicit server flag when open plans were truncated before filtering. */
  plansIncomplete?: boolean;
}

export interface ActiveOccurrence {
  /** `seriesId:slot`, the same as the matching timeline event's `id`. */
  id: string;
  /** The stored row and revision a write must name. */
  planId: string;
  revision: number;
  seriesId: string;
  slot: number;
  name: string;
  notes: string;
  originalDate: string;
  date: string;
  /** Signed cents. Negative is a bill. */
  amount: bigint;
  /** Listed, but left out of the forecast until it is posted. */
  reimbursement: boolean;
  /** Due before today and still unresolved. */
  overdue: boolean;
}

export type IncompleteReason =
  /** The account is not on the active rollout, so amounts may be provisional. */
  | "not-active"
  /** More plans may exist than the view returned. */
  | "plan-limit"
  /** A series has more occurrences than could be read. */
  | "series-limit"
  /** A bill has no date and there is no payday calendar to place it. */
  | "unassigned";

export interface ActiveForecast extends Forecast {
  /**
   * Every unresolved occurrence, oldest first, income and reimbursements
   * included. Reaches past `through` so the last payday period is complete.
   */
  occurrences: ActiveOccurrence[];
  /** Overdue bills, oldest first. */
  overdue: ActiveOccurrence[];
  /** Unresolved bills only. Totals are positive cents. */
  selected: {
    month: string;
    /** Bills dated in the month. */
    scheduled: ActiveOccurrence[];
    scheduledTotal: bigint;
    /** Overdue bills from before the month. Never part of `scheduled`. */
    prior: ActiveOccurrence[];
    priorTotal: bigint;
  };
  /** Series that could not be placed on any date. */
  unassigned: ActivePlan[];
  /** Anything here means the figures may understate what is owed. */
  incomplete: IncompleteReason[];
  /** Payday recommendations, today's availability, shortfalls and longer-term risks. */
  guidance: PaydayGuidance;
}

export interface ActiveForecastOptions {
  /** Rolling horizon length, 12 by default. */
  months?: number;
  /** `YYYY-MM` for `selected`. Defaults to today's month. */
  month?: string;
  /** Explicit cushion target in cents. Defaults to `view.funding?.preferences.cushion ?? 0n`. */
  cushion?: bigint;
}

export interface GuidancePreview {
  before: ActiveForecast;
  after: ActiveForecast;
  delta: GuidancePreviewDelta;
}

/** Months expanded past the horizon, enough to cover the forecast's own lookahead. */
const SPARE_MONTHS = 3;

const total = (items: readonly ActiveOccurrence[]) =>
  items.reduce((sum, item) => sum - item.amount, 0n);

export function activeForecast(
  view: ActiveBillsView,
  today: string,
  {
    months = 12,
    month = today.slice(0, 7),
    cushion = view.funding?.preferences.cushion ?? 0n,
  }: ActiveForecastOptions = {},
): ActiveForecast {
  const { balance, funding } = view;
  const expandThrough = Temporal.PlainDate.from(today)
    .add({ months: months + SPARE_MONTHS })
    .toString();
  const occurrences: ActiveOccurrence[] = [];
  const unassigned: ActivePlan[] = [];
  let truncated = false;

  for (const plan of view.plans) {
    if (plan.closed) continue;
    const exceptions = view.exceptions?.filter((row) => row.planId === plan._id) ?? [];
    const undated = !plan.date || exceptions.some((row) => !row.facts.date);
    if (undated && !funding) {
      unassigned.push(plan);
      continue;
    }
    const found = unresolvedOccurrences(
      plan,
      exceptions,
      expandThrough,
      // Only undated bills read the calendar, and those were set aside above.
      funding!,
    );
    truncated ||= found.truncated;
    const seriesId = plan.seriesId ?? plan._id;
    for (const { slot, originalDate, date, facts } of found.items) {
      if (facts.amount === 0n) continue;
      occurrences.push({
        id: `${seriesId}:${slot}`,
        planId: plan._id,
        revision: plan.revision,
        seriesId,
        slot,
        name: facts.name,
        notes: facts.notes,
        originalDate,
        date,
        amount: facts.amount,
        reimbursement: isReimbursement({
          ...facts,
          reimbursement: facts.reimbursement ?? plan.reimbursement,
        }),
        overdue: facts.amount < 0n && date < today,
      });
    }
  }
  occurrences.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.originalDate.localeCompare(b.originalDate) ||
      a.id.localeCompare(b.id),
  );

  const expanded: ExpandedOccurrence[] = occurrences
    .filter((item) => !item.reimbursement)
    .map(({ seriesId, slot, originalDate, date, amount }) => ({
      seriesId,
      slot,
      originalDate,
      date,
      amount: amount < 0n ? -amount : amount,
      kind: amount < 0n ? "bill" : "income",
    }));
  const forecast = forecastOccurrences({ today, balance, funding, months }, expanded);

  // Trimmed to what the forecast read, so a longer horizon only appends.
  const known = occurrences.filter((item) => item.date < forecast.lookaheadThrough);

  if (month >= forecast.through.slice(0, 7))
    throw new RangeError("Selected month is past the forecast horizon");
  const bills = known.filter((item) => item.amount < 0n);
  const start = `${month}-01`;
  const scheduled = bills.filter((item) => item.date.slice(0, 7) === month);
  const prior = bills.filter((item) => item.overdue && item.date < start);

  const incomplete: IncompleteReason[] = [];
  if (view.rollout !== "active") incomplete.push("not-active");
  if (view.plansIncomplete ?? view.plans.length >= VIEW_PLAN_LIMIT) incomplete.push("plan-limit");
  if (truncated) incomplete.push("series-limit");
  if (unassigned.length) incomplete.push("unassigned");

  const names = new Map(known.map((item) => [item.id, item.name]));
  const guidance = paydayGuidance(forecast, { cushion, funding, month, incomplete, names });

  return {
    ...forecast,
    occurrences: known,
    overdue: bills.filter((item) => item.overdue),
    selected: {
      month,
      scheduled,
      scheduledTotal: total(scheduled),
      prior,
      priorTotal: total(prior),
    },
    unassigned,
    incomplete,
    guidance,
  };
}

/** Previews adjusting a single payday slot without mutating `view` or changing defaults. */
export function previewPaydayAdjustment(
  view: ActiveBillsView,
  today: string,
  cushion: bigint,
  adjustment: PaydayAdjustmentPreviewInput,
  options: Omit<ActiveForecastOptions, "cushion"> = {},
): GuidancePreview {
  if (!view.funding)
    throw new Error("Funding settings are required to preview a payday adjustment");
  const before = activeForecast(view, today, { ...options, cushion });
  const after = activeForecast(
    { ...view, funding: applyPaydayAdjustment(view.funding, adjustment) },
    today,
    { ...options, cushion },
  );
  return { before, after, delta: diffGuidance(before.guidance, after.guidance) };
}

/** Previews moving, editing or resolving one bill occurrence without mutating `view`. */
export function previewBillAdjustment(
  view: ActiveBillsView,
  today: string,
  cushion: bigint,
  adjustment: BillAdjustmentPreviewInput,
  options: Omit<ActiveForecastOptions, "cushion"> = {},
): GuidancePreview {
  const plan = view.plans.find((item) => item._id === adjustment.planId);
  if (!plan) throw new Error("Bill plan not found");
  const before = activeForecast(view, today, { ...options, cushion });

  let adjusted: ActiveBillsView;
  if (adjustment.resolve) {
    const resolvedSlots = plan.resolvedSlots?.includes(adjustment.slot)
      ? plan.resolvedSlots
      : [...(plan.resolvedSlots ?? []), adjustment.slot].sort((a, b) => a - b);
    adjusted = {
      ...view,
      plans: view.plans.map((item) =>
        item._id === adjustment.planId ? { ...item, resolvedSlots } : item,
      ),
    };
  } else {
    const existing = view.exceptions?.find(
      (row) =>
        row.planId === adjustment.planId && row.slot === adjustment.slot && row.kind === "this",
    );
    const current = before.occurrences.find(
      (item) => item.planId === adjustment.planId && item.slot === adjustment.slot,
    );
    // The series facts carry the cursor's date, which is wrong for any other slot.
    if (!current && !existing && adjustment.date === undefined)
      throw new Error("Bill occurrence is outside the forecast");
    const base = existing?.facts ?? scheduleFacts(plan);
    if (adjustment.date !== undefined) addLocalDays(adjustment.date, 0);
    const date = adjustment.date ?? current?.date ?? base.date;
    const facts = {
      ...base,
      date,
      month: date ? date.slice(0, 7) : base.month,
      amount: adjustment.amount ?? current?.amount ?? base.amount,
    };
    const nextException = {
      planId: adjustment.planId,
      slot: adjustment.slot,
      kind: "this" as const,
      facts,
    };
    const exceptions = [
      ...(view.exceptions ?? []).filter(
        (row) =>
          !(
            row.planId === adjustment.planId &&
            row.slot === adjustment.slot &&
            row.kind === "this"
          ),
      ),
      nextException,
    ];
    adjusted = { ...view, exceptions };
  }

  const after = activeForecast(adjusted, today, { ...options, cushion });
  return { before, after, delta: diffGuidance(before.guidance, after.guidance) };
}

/** An incomplete forecast is never reported as funded, whatever its low. */
export function forecastStatus(
  low: bigint,
  cushion: bigint,
  incomplete: readonly IncompleteReason[],
): ForecastStatus {
  if (cushion < 0n) throw new RangeError("Cushion must be non-negative");
  if (incomplete.length) return "incomplete";
  if (low < 0n) return "shortfall";
  return low < cushion ? "below-cushion" : "funded";
}
