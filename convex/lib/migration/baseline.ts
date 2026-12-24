import { type Doc, type Id } from "../../_generated/dataModel";
import { type MutationCtx } from "../../_generated/server";
import { type MigrationSnapshot, type BaselineWork, checkInt64, accountVersionOf } from "./shared";
import { pagedStep, runSteps } from "./paging";

export function initBaselineWork(account: Doc<"billAccounts">, now: number): BaselineWork {
  return {
    step: "plans",
    cursor: null,
    balance: account.balance,
    accountVersion: accountVersionOf(account),
    planCount: 0,
    pendingCount: 0,
    pendingTotal: 0n,
    paydayCount: 0,
    activityCount: 0,
    startedAt: now,
  };
}

export async function advanceBaselineStep(
  ctx: MutationCtx,
  householdId: Id<"households">,
  account: Doc<"billAccounts">,
  rollout: Doc<"billRollouts">,
  batchSize: number,
  now: number,
): Promise<
  | { done: false; cursor: string | null; processed: number; work: BaselineWork }
  | { done: true; processed: number; baseline: MigrationSnapshot }
> {
  const work: BaselineWork = rollout.baselineWork
    ? { ...rollout.baselineWork }
    : initBaselineWork(account, now);

  const { completed, processed } = await runSteps<BaselineWork["step"]>(
    work,
    {
      plans: pagedStep(
        () =>
          ctx.db
            .query("billPlans")
            .withIndex("by_household", (q) => q.eq("householdId", householdId)),
        () => {
          work.planCount += 1;
        },
      ),
      pending: pagedStep(
        () =>
          ctx.db
            .query("billPending")
            .withIndex("by_household", (q) => q.eq("householdId", householdId)),
        (pending) => {
          work.pendingCount += 1;
          work.pendingTotal = checkInt64(
            work.pendingTotal + pending.amount,
            "Pending total out of range",
          );
        },
      ),
      paydays: pagedStep(
        () =>
          ctx.db
            .query("billPaydays")
            .withIndex("by_household_and_key", (q) => q.eq("householdId", householdId)),
        () => {
          work.paydayCount += 1;
        },
      ),
      activity: pagedStep(
        () =>
          ctx.db
            .query("billActivity")
            .withIndex("by_household_and_date", (q) => q.eq("householdId", householdId)),
        () => {
          work.activityCount += 1;
        },
      ),
    },
    batchSize,
    true,
  );

  if (!completed) {
    return { done: false, cursor: work.cursor, processed, work };
  }

  const postedBalance = checkInt64(work.balance - work.pendingTotal, "Posted balance out of range");
  const baseline: MigrationSnapshot = {
    balance: work.balance,
    postedBalance,
    pendingTotal: work.pendingTotal,
    planCount: work.planCount,
    pendingCount: work.pendingCount,
    paydayCount: work.paydayCount,
    activityCount: work.activityCount,
    accountVersion: work.accountVersion,
    capturedAt: now,
  };
  return { done: true, processed, baseline };
}
