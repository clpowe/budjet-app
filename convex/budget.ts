import { v } from "convex/values";
import { query } from "./_generated/server";
import { loadActiveGoalQueue, projectActiveGoalAllocations } from "./lib/active_goal_queue";
import { loadDailyBudget } from "./lib/daily_budget";
import { requireHouseholdMember } from "./lib/household_access";
import { readSavingsBalance } from "./lib/savings_account";
import { savingsSummaryValidator } from "./savings";

const nextGoalSummaryValidator = v.object({
  goalId: v.id("goals"),
  name: v.string(),
  estimatedCost: v.int64(),
  allocated: v.int64(),
  remaining: v.int64(),
  progressBasisPoints: v.number(),
  targetDateMs: v.optional(v.number()),
});

const homeSummaryValidator = v.object({
  period: v.object({
    localMonth: v.string(),
    localDate: v.string(),
    dayOfMonth: v.number(),
  }),
  budget: v.object({
    dailyAllowance: v.int64(),
    /** Carried into today from earlier days this month; negative after overspending. */
    carriedOver: v.int64(),
    todayBudget: v.int64(),
    leftToday: v.int64(),
    movedToSavingsThisMonth: v.int64(),
  }),
  spending: v.object({
    monthToDate: v.object({
      total: v.int64(),
      fromSavings: v.int64(),
      fromAllowance: v.int64(),
      averageDailyFromAllowance: v.int64(),
    }),
    today: v.object({
      total: v.int64(),
      fromAllowance: v.int64(),
    }),
  }),
  savings: savingsSummaryValidator,
  leftoverOffer: v.union(
    v.null(),
    v.object({
      localDate: v.string(),
      amount: v.int64(),
      monthEnded: v.boolean(),
    }),
  ),
  nextGoal: v.union(v.null(), nextGoalSummaryValidator),
});

export const getHomeSummary = query({
  args: {
    asOfTimestamp: v.number(),
  },
  returns: homeSummaryValidator,
  handler: async (ctx, args) => {
    const { household } = await requireHouseholdMember(ctx);

    const [daily, balance, activeItems] = await Promise.all([
      loadDailyBudget(ctx, household, args.asOfTimestamp),
      readSavingsBalance(ctx, household._id),
      loadActiveGoalQueue(ctx, household._id),
    ]);

    const monthToDate = daily.monthRollups.reduce(
      (sum, rollup) => ({
        total: sum.total + rollup.totalSpentCents,
        fromSavings: sum.fromSavings + rollup.spentFromSavingsCents,
        fromAllowance: sum.fromAllowance + (rollup.totalSpentCents - rollup.spentFromSavingsCents),
      }),
      { total: 0n, fromSavings: 0n, fromAllowance: 0n },
    );
    const todayRollup = daily.monthRollups.find((rollup) => rollup.localDate === daily.localDate);
    const dayOfMonth = Number(daily.localDate.slice(8, 10));

    const nextAllocation = projectActiveGoalAllocations(balance, activeItems)[0];
    const nextGoal = nextAllocation
      ? {
          goalId: nextAllocation.goal._id,
          name: nextAllocation.goal.name,
          estimatedCost: nextAllocation.goal.estimatedCostCents,
          allocated: nextAllocation.allocatedCents,
          remaining: nextAllocation.remainingCents,
          progressBasisPoints: nextAllocation.progressBasisPoints,
          ...(nextAllocation.goal.targetDate !== undefined
            ? { targetDateMs: nextAllocation.goal.targetDate }
            : {}),
        }
      : null;

    return {
      period: {
        localMonth: daily.localDate.slice(0, 7),
        localDate: daily.localDate,
        dayOfMonth,
      },
      budget: {
        dailyAllowance: household.allowanceCents,
        carriedOver: daily.budget.carriedOver,
        todayBudget: daily.budget.todayBudget,
        leftToday: daily.budget.leftToday,
        movedToSavingsThisMonth: daily.budget.movedToSavingsThisMonth,
      },
      spending: {
        monthToDate: {
          ...monthToDate,
          averageDailyFromAllowance: monthToDate.fromAllowance / BigInt(dayOfMonth),
        },
        today: {
          total: todayRollup?.totalSpentCents ?? 0n,
          fromAllowance: daily.budget.spentToday,
        },
      },
      savings: { balance },
      leftoverOffer: daily.offer,
      nextGoal,
    };
  },
});
