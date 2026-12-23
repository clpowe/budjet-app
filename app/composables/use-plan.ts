import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { computed } from "vue";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { countLocalDays, formatLocalDate, getLocalDateKey } from "../../shared/utils/local-date";
import { formatCents } from "../../shared/utils/money-cents";
import { getGoalGuidance } from "../utils/goal-guidance";
import { readAmount } from "../utils/read-amount";

export type GoalDoc = Doc<"goals">;
export type GoalPriority = GoalDoc["priority"];
export type GoalStatus = GoalDoc["status"];
export type GoalListResult = FunctionReturnType<typeof api.goals.list>;
export type ActiveGoal = GoalListResult["active"][number];
export type GoalDetail = FunctionReturnType<typeof api.goals.getById>;
export type SavingsSummary = FunctionReturnType<typeof api.savings.getSummary>;
export type SavingsEntry = FunctionReturnType<typeof api.savings.listEntries>[number];
export type SavingsHistoryPoint = FunctionReturnType<typeof api.savings.getHistory>[number];
export type ManualSavingsKind = "deposit" | "withdrawal";

export const SAVINGS_HISTORY_DAYS = 90;

export type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

export function getPlanErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export async function runPlanAction<T>(
  action: () => Promise<T>,
  fallback: string,
): Promise<ActionResult<T>> {
  try {
    return { success: true, data: await action() };
  } catch (error) {
    return { success: false, error: getPlanErrorMessage(error, fallback) };
  }
}

export function formatCompactMoney(cents: bigint): string {
  const formatted = formatCents(cents);
  return formatted.endsWith(".00") ? formatted.slice(0, -3) : formatted;
}

export function formatSignedCents(cents: bigint): string {
  if (cents > 0n) return `+${formatCents(cents)}`;
  return formatCents(cents);
}

export function formatSignedCompact(cents: bigint): string {
  if (cents > 0n) return `+${formatCompactMoney(cents)}`;
  return formatCompactMoney(cents);
}

export function centsToInputValue(cents: bigint): string {
  const abs = cents < 0n ? -cents : cents;
  const whole = abs / 100n;
  const frac = abs % 100n;
  if (frac === 0n) return whole.toString();
  return `${whole}.${frac.toString().padStart(2, "0")}`;
}

export function parseDollarInput(raw: string): bigint | undefined {
  return readAmount(raw.replaceAll("$", "").replaceAll(",", ""));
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

function useMutationAction<M extends FunctionReference<"mutation">>(mutation: M, fallback: string) {
  const { mutate } = useConvexMutation(mutation);

  return (args: FunctionArgs<M>): Promise<ActionResult<FunctionReturnType<M>>> =>
    runPlanAction(() => mutate(args), fallback);
}

export function usePlanActions() {
  return {
    createGoal: useMutationAction(api.goals.create, "Could not create this plan."),
    updateGoal: useMutationAction(api.goals.update, "Could not update this plan."),
    changeGoalStatus: useMutationAction(
      api.goals.changeStatus,
      "Could not update this plan's status.",
    ),
    reorderGoals: useMutationAction(api.goals.reorder, "Could not reorder your savings queue."),
    removeGoal: useMutationAction(api.goals.remove, "Could not delete this plan."),
    purchaseGoal: useMutationAction(api.goals.purchase, "Could not record this purchase."),
    correctPurchase: useMutationAction(
      api.goals.correctPurchase,
      "Could not update the purchase amount.",
    ),
    undoPurchase: useMutationAction(api.goals.undoPurchase, "Could not undo this purchase."),
    addSavingsEntry: useMutationAction(api.savings.addEntry, "Could not save this entry."),
    updateSavingsEntry: useMutationAction(api.savings.updateEntry, "Could not update this entry."),
    deleteSavingsEntry: useMutationAction(api.savings.deleteEntry, "Could not delete this entry."),
  };
}

export function usePlanContext() {
  const { household, members, effectiveTimeZone } = useHousehold();
  const todayLocalDate = useHouseholdToday(effectiveTimeZone);

  const memberList = computed(() => members.value ?? []);

  const memberNameById = computed(() => {
    const map = new Map<string, string>();
    for (const member of memberList.value) {
      const trimmed = member.name?.trim();
      const emailPrefix = member.email?.split("@")[0]?.trim();
      map.set(member._id, trimmed || emailPrefix || "Member");
    }
    return map;
  });

  function resolveMemberName(userId?: string | null): string {
    if (!userId) return "Household";
    return memberNameById.value.get(userId) ?? "Household";
  }

  const effectiveToday = computed(
    () => todayLocalDate.value || getLocalDateKey(Date.now(), effectiveTimeZone.value),
  );

  return {
    household,
    members: memberList,
    effectiveTimeZone,
    todayLocalDate: effectiveToday,
    resolveMemberName,
  };
}
