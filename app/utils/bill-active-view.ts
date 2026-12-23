/** Pure presentation helpers for the reviewed-household Bills view. */
import type {
  ActiveForecast,
  ActiveOccurrence,
  IncompleteReason,
} from "../../shared/utils/bill-active-forecast";
import type { BillObligation } from "../../shared/utils/bill-obligations";
import type { ForecastStatus } from "../../shared/utils/bill-payday-guidance";
import { scheduleFacts, type SeriesPlan } from "../../shared/utils/bill-occurrences";
import type { Schedule } from "../../shared/utils/bills";
import { addLocalDays } from "../../shared/utils/local-date";
import { formatCents } from "../../shared/utils/money-cents";
import { dateLabel } from "./bill-format";

export function toObligation<TPlanId extends string>(
  item: ActiveOccurrence,
): BillObligation<TPlanId> {
  return {
    planId: item.planId as TPlanId,
    seriesId: item.seriesId,
    slot: item.slot,
    revision: item.revision,
    originalDate: item.originalDate,
    date: item.date,
    name: item.name,
    amount: -item.amount,
  };
}

/** Everything that can be resolved now: the server's backlog first, then forecast bills. */
export function resolvableBills<TPlanId extends string>(
  backlog: readonly BillObligation<TPlanId>[],
  occurrences: readonly ActiveOccurrence[],
): BillObligation<TPlanId>[] {
  const byKey = new Map<string, BillObligation<TPlanId>>();
  for (const item of occurrences)
    if (item.amount < 0n && !item.reimbursement && item.originalDate && item.date)
      byKey.set(`${item.seriesId}:${item.slot}`, toObligation<TPlanId>(item));
  for (const item of backlog) byKey.set(`${item.seriesId}:${item.slot}`, item);
  return [...byKey.values()];
}

export const incompleteText: Record<IncompleteReason | "backlog", string> = {
  "not-active": "Changes are paused, so amounts may be provisional.",
  "plan-limit": "There are more scheduled entries than can be shown.",
  "series-limit": "A repeating entry has more occurrences than can be read.",
  unassigned: "A bill has no due date that can be placed.",
  backlog: "More bills are owed than are listed.",
};

export interface StatusView {
  status: ForecastStatus | "stale" | "unavailable";
  tone: "over" | "watch" | "on-track" | "neutral";
  badge: string;
  title: string;
  detail: string;
}

/** One status, most important first. Stale or incomplete figures are never funded. */
/**
 * The shortfall the household has to act on: the selected month's, or one within
 * the next 30 days that falls outside it.
 */
export function urgentShortfall({ guidance, days }: Pick<ActiveForecast, "guidance" | "days">) {
  if (guidance.displayed.shortfall) return guidance.displayed.shortfall;
  const ahead = guidance.horizon.shortfall;
  const end = addLocalDays(guidance.today, 30);
  if (!ahead || ahead.firstNegativeDate >= end) return null;
  // Only the window's own low: a deeper one months away is not due yet.
  const near = days.filter((day) => day.date >= guidance.today && day.date < end);
  const worst = near.reduce((low, day) => (day.low < low.low ? day : low));
  return { ...ahead, largestDeficit: -worst.low, largestDeficitDate: worst.date };
}

export function statusView({
  forecast,
  backlogIncomplete,
  stale,
  today,
}: {
  forecast: ActiveForecast | null;
  backlogIncomplete: boolean;
  /** Why the figures may be out of date, or empty. */
  stale: string;
  today: string;
}): StatusView {
  if (!forecast)
    return {
      status: "unavailable",
      tone: "neutral",
      badge: "NO ESTIMATE",
      title: "Forecast unavailable",
      detail: "Your recorded balance and Activity are still correct.",
    };
  if (stale)
    return {
      status: "stale",
      tone: "neutral",
      badge: "OUT OF DATE",
      title: "Estimate may be out of date",
      detail: stale,
    };
  const { guidance, incomplete } = forecast;
  const reasons = [...incomplete, ...(backlogIncomplete ? (["backlog"] as const) : [])];
  if (reasons.length)
    return {
      status: "incomplete",
      tone: "neutral",
      badge: "INCOMPLETE",
      title: "Estimate incomplete",
      detail: reasons.map((reason) => incompleteText[reason]).join(" "),
    };
  const { low, lowDate } = guidance.displayed;
  const shortfall = urgentShortfall(forecast);
  if (shortfall)
    return {
      status: "shortfall",
      tone: "over",
      badge: "SHORTFALL",
      title: `${formatCents(shortfall.largestDeficit)} short`,
      detail: `Balance goes negative ${dateLabel(shortfall.firstNegativeDate, today)}.`,
    };
  if (guidance.status === "below-cushion")
    return {
      status: "below-cushion",
      tone: "watch",
      badge: "BELOW MINIMUM",
      title: `${formatCents(guidance.cushion - low)} under your minimum`,
      detail: `Lowest ${formatCents(low)} on ${dateLabel(lowDate, today)}.`,
    };
  return {
    status: "funded",
    tone: "on-track",
    badge: "FUNDED",
    title: "Bills are covered",
    detail: `Lowest ${formatCents(low)} on ${dateLabel(lowDate, today)}.`,
  };
}

/** The series as it reads at `slot`, which "this bill only" edits must not change. */
export function seriesFactsAt(
  plan: SeriesPlan,
  exceptions: readonly { planId: string; slot: number; kind: string; facts: Schedule }[],
  planId: string,
  slot: number,
): Schedule {
  const following = exceptions
    .filter((row) => row.planId === planId && row.kind === "following" && row.slot <= slot)
    .sort((a, b) => b.slot - a.slot)[0];
  return following?.facts ?? scheduleFacts(plan);
}

export const actionLabels: Record<string, string> = {
  opening: "Opening balance",
  create: "Added",
  edit: "Schedule edited",
  payment: "Marked paid",
  reflected: "Already reflected",
  skip: "Skipped",
  cancel: "Removed",
  pending_post: "Pending posted",
  pending_release: "Pending released",
  balance_correction: "Balance correction",
  correction: "Correction",
  reversal: "Undone or removed",
  preferences: "Payday settings",
  payday_confirm: "Deposit confirmed",
  payday_move: "Payday moved",
  payday_expect: "Expected deposit changed",
  payday_skip: "Payday skipped",
  payday_restore: "Payday restored",
};

/** Records written by one bulk action sit together. */
export function groupByRequest<T extends { _id: string; requestId?: string; actionType?: string }>(
  items: readonly T[],
): { key: string; items: T[] }[] {
  const groups: { key: string; items: T[] }[] = [];
  const byRequest = new Map<string, T[]>();
  for (const item of items) {
    const batched =
      item.requestId &&
      (item.actionType === "payment" ||
        item.actionType === "reflected" ||
        item.actionType === "skip");
    const key = batched ? `${item.requestId}:${item.actionType}` : item._id;
    const existing = byRequest.get(key);
    if (existing) existing.push(item);
    else {
      const next = [item];
      byRequest.set(key, next);
      groups.push({ key, items: next });
    }
  }
  return groups;
}
