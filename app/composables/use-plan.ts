import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { computed } from "vue";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { getLocalDateKey } from "../../shared/utils/local-date";
import { getMemberDisplayName } from "../utils/member-name";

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
      map.set(member._id, getMemberDisplayName(member));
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
