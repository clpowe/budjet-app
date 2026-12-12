import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";

type BudgetMetric = {
  value: number;
  isWithinBudget: boolean;
};

function centsToDollars(value: bigint | undefined): number {
  return Number(value ?? 0n) / 100;
}

function createBudgetMetric(value: number, isWithinBudget: boolean): BudgetMetric {
  return {
    value,
    isWithinBudget,
  };
}

export function useExpenses() {
  const { currentDate } = useDate();

  const dateParams = computed(() => ({ asOfTimestamp: currentDate.value.getTime() }));

  const { data: expenses } = useConvexQuery(api.expenses.listDailyExpenses, dateParams);
  const { mutate: deleteExpense } = useConvexMutation(api.expenses.deleteExpense);

  const { data: summary } = useConvexQuery(api.budget.getHomeSummary, dateParams);

  const dailyAllowanceDollars = computed(() =>
    centsToDollars(summary.value?.budget.dailyAllowance),
  );
  const monthToDateTotalDollars = computed(() =>
    centsToDollars(summary.value?.spending.monthToDate.total),
  );
  const remainingTodayDollars = computed(() => centsToDollars(summary.value?.budget.leftToday));

  const totalToday = computed(() => {
    const value = centsToDollars(summary.value?.spending.today.total);
    const isWithinBudget = value <= centsToDollars(summary.value?.budget.todayBudget);
    return createBudgetMetric(value, isWithinBudget);
  });

  const averageDailySpend = computed(() => {
    const value = centsToDollars(summary.value?.spending.monthToDate.averageDailyFromAllowance);
    const isWithinBudget = value <= dailyAllowanceDollars.value;
    return createBudgetMetric(value, isWithinBudget);
  });

  /** Carried into today from earlier this month; negative after overspending. */
  const variance = computed(() => {
    const value = centsToDollars(summary.value?.budget.carriedOver);
    return createBudgetMetric(value, value >= 0);
  });

  const todayBudget = computed(() => {
    const value = centsToDollars(summary.value?.budget.todayBudget);
    return createBudgetMetric(value, value >= dailyAllowanceDollars.value);
  });

  const removeExpense = (expenseId: Doc<"expenses">["_id"]) => deleteExpense({ expenseId });

  return {
    monthToDateTotalDollars,
    summary,
    expenses,
    totalToday,
    averageDailySpend,
    variance,
    dailyAllowanceDollars,
    remainingTodayDollars,
    todayBudget,
    removeExpense,
  };
}
