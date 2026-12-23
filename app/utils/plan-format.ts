import { countLocalDays, formatLocalDate, getLocalDateKey } from "../../shared/utils/local-date";
import { formatCents } from "../../shared/utils/money-cents";
import type { ActiveGoal, GoalPriority } from "../composables/use-plan";
import { getGoalGuidance } from "./goal-guidance";

export function formatSignedCents(cents: bigint): string {
  if (cents > 0n) return `+${formatCents(cents)}`;
  return formatCents(cents);
}

export function formatRankTag(position: number): string {
  return `#${String(position).padStart(2, "0")}`;
}

export function formatPriorityUpper(priority: GoalPriority): string {
  return priority.toUpperCase();
}

export function formatPriorityTitle(priority: GoalPriority): string {
  switch (priority) {
    case "high":
      return "High";
    case "medium":
      return "Medium";
    case "low":
      return "Low";
  }
}

export function computeFundingPercent(basisPoints: number): number {
  if (!Number.isFinite(basisPoints)) return 0;
  return Math.max(0, Math.min(100, Math.round(basisPoints / 100)));
}

export function goalReadiness(
  goal: Pick<ActiveGoal, "remainingCents" | "allocatedCents">,
): "ready" | "partial" | "unfunded" {
  if (goal.remainingCents === 0n) return "ready";
  return goal.allocatedCents > 0n ? "partial" : "unfunded";
}

export function timestampToLocalDate(timestamp: number, timeZone: string): string {
  return getLocalDateKey(timestamp, timeZone);
}

export function formatShortLocalDate(localDate: string): string {
  return formatLocalDate(localDate, { month: "short", day: "numeric" }).toUpperCase();
}

export function formatMediumLocalDate(localDate: string): string {
  return formatLocalDate(localDate, { month: "short", day: "numeric", year: "numeric" });
}

export function formatMonthYearUpper(localDate: string): string {
  if (!localDate) return "";
  return formatLocalDate(localDate, { month: "short", year: "numeric" }).toUpperCase();
}

export function getDaysDelta(todayLocalDate: string, targetLocalDate: string): number {
  if (!todayLocalDate || !targetLocalDate) return 0;
  if (targetLocalDate >= todayLocalDate) {
    return countLocalDays(todayLocalDate, targetLocalDate);
  }
  return -countLocalDays(targetLocalDate, todayLocalDate);
}

export function formatDaysRemainingLabel(todayLocalDate: string, targetLocalDate: string): string {
  const delta = getDaysDelta(todayLocalDate, targetLocalDate);
  if (delta === 0) return "TARGET TODAY";
  if (delta === 1) return "1 DAY LEFT";
  if (delta > 1) return `${delta} DAYS LEFT`;
  if (delta === -1) return "1 DAY PAST TARGET";
  return `${Math.abs(delta)} DAYS PAST TARGET`;
}

export function getGoalTargetDailyCents(params: {
  remainingCents: bigint;
  todayLocalDate: string;
  targetLocalDate?: string;
}): bigint | undefined {
  if (!params.todayLocalDate || !params.targetLocalDate || params.remainingCents <= 0n) {
    return undefined;
  }

  const guidance = getGoalGuidance({
    remainingCents: params.remainingCents,
    todayLocalDate: params.todayLocalDate,
    targetLocalDate: params.targetLocalDate,
    recentDailyPaceCents: 0n,
    recoveryAmountCents: 0n,
    todayOverageAdjustmentCents: 0n,
  });

  return guidance.kind === "target" ? guidance.dailyCents : undefined;
}
