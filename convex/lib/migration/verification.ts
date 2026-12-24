import { type Doc, type Id } from "../../_generated/dataModel";
import { type MutationCtx } from "../../_generated/server";
import {
  MAX_VERIFICATION_ISSUES,
  type MigrationVerification,
  type VerifyWork,
  type VerifyStep,
  checkInt64,
  accountVersionOf,
  pushIssue,
  setMigrationMeta,
  findMigrationItem,
} from "./shared";
import {
  fingerprintPlan,
  fingerprintPending,
  fingerprintPayday,
  fingerprintActivity,
} from "./sources";
import { validateSeriesPendingMatches } from "./commitments";
import { pagedStep, runSteps } from "./paging";
import { isNeverActivatedMigrationSession } from "./freshness";
import { checkSource, verifyItem, verifyDecision, checkDrift } from "./verificationChecks";

function initVerifyWork(
  rollout: Doc<"billRollouts">,
  account: Doc<"billAccounts">,
  now: number,
  prunePreRollbackOrphans: boolean,
): VerifyWork {
  return {
    step: "plans",
    cursor: null,
    forStatus: rollout.status,
    decisionVersion: rollout.decisionVersion ?? 0,
    prunePreRollbackOrphans,
    balance: account.balance,
    accountVersion: accountVersionOf(account),
    planCount: 0,
    pendingCount: 0,
    pendingTotal: 0n,
    paydayCount: 0,
    activityCount: 0,
    migratedPlanCount: 0,
    migratedPendingCount: 0,
    migratedPaydayCount: 0,
    migratedActivityCount: 0,
    decisionsCount: 0,
    provisionalCount: 0,
    unresolvedProvisionalCount: 0,
    provisionalTotalCents: 0n,
    verifiedCommitmentCents: 0n,
    issues: [],
    startedAt: now,
  };
}

export async function advanceVerificationStep(
  ctx: MutationCtx,
  householdId: Id<"households">,
  account: Doc<"billAccounts">,
  rollout: Doc<"billRollouts">,
  batchSize: number,
  now: number,
  options: {
    prunePreRollbackOrphans: boolean;
    allowPaginate: boolean;
    restart?: boolean;
  },
): Promise<
  | {
      done: false;
      exceededSingleBatch: boolean;
      step: VerifyStep;
      cursor: string | null;
      processed: number;
      work: VerifyWork;
    }
  | {
      done: true;
      processed: number;
      verification: MigrationVerification;
      decisionsCount: number;
      migratedItemsCount: number;
    }
> {
  const work: VerifyWork =
    rollout.verifyWork && !options.restart
      ? { ...rollout.verifyWork, issues: [...rollout.verifyWork.issues] }
      : initVerifyWork(rollout, account, now, options.prunePreRollbackOrphans);

  const isPreActivation =
    work.forStatus === "migrating" ||
    work.forStatus === "review" ||
    isNeverActivatedMigrationSession(rollout);
  const { completed, exceeded, processed } = await runSteps<VerifyStep>(
    work,
    {
      plans: pagedStep(
        () =>
          ctx.db
            .query("billPlans")
            .withIndex("by_household", (q) => q.eq("householdId", householdId)),
        async (plan) => {
          work.planCount += 1;
          const item = await findMigrationItem(ctx, householdId, "plan", String(plan._id));
          if (!item) {
            if (isPreActivation)
              pushIssue(work.issues, `Unmigrated source plan:${String(plan._id)}`);
            return;
          }
          if (!isPreActivation) return;
          if (
            item.sourceFingerprint !== undefined &&
            item.sourceFingerprint !== fingerprintPlan(plan)
          ) {
            pushIssue(
              work.issues,
              `Source row changed after migration for plan:${String(plan._id)}`,
            );
          }
          await validateSeriesPendingMatches(ctx, householdId, plan, item, {
            demoteInvalid: work.prunePreRollbackOrphans,
            isPreActivation,
            now,
            issues: work.issues,
          });
        },
      ),
      pending: pagedStep(
        () =>
          ctx.db
            .query("billPending")
            .withIndex("by_household", (q) => q.eq("householdId", householdId)),
        async (pending) => {
          work.pendingCount += 1;
          work.pendingTotal = checkInt64(
            work.pendingTotal + pending.amount,
            "Pending total out of range",
          );
          if (isPreActivation)
            await checkSource(
              ctx,
              householdId,
              work.issues,
              "pending",
              String(pending._id),
              fingerprintPending(pending),
            );
        },
      ),
      paydays: pagedStep(
        () =>
          ctx.db
            .query("billPaydays")
            .withIndex("by_household_and_key", (q) => q.eq("householdId", householdId)),
        async (payday) => {
          work.paydayCount += 1;
          if (isPreActivation)
            await checkSource(
              ctx,
              householdId,
              work.issues,
              "payday",
              String(payday._id),
              fingerprintPayday(payday),
            );
        },
      ),
      activity: pagedStep(
        () =>
          ctx.db
            .query("billActivity")
            .withIndex("by_household_and_date", (q) => q.eq("householdId", householdId)),
        async (entry) => {
          work.activityCount += 1;
          if (isPreActivation)
            await checkSource(
              ctx,
              householdId,
              work.issues,
              "activity",
              String(entry._id),
              fingerprintActivity(entry),
            );
        },
      ),
      items: pagedStep(
        () =>
          ctx.db
            .query("billMigrationItems")
            .withIndex("by_householdId", (q) => q.eq("householdId", householdId)),
        (item) => verifyItem(ctx, householdId, rollout, work, isPreActivation, now, item),
      ),
      decisions: pagedStep(
        () =>
          ctx.db
            .query("billMigrationReviewDecisions")
            .withIndex("by_householdId", (q) => q.eq("householdId", householdId)),
        (decision) => verifyDecision(ctx, householdId, work, decision),
      ),
    },
    batchSize,
    options.allowPaginate,
  );

  if (!completed) {
    return {
      done: false,
      exceededSingleBatch: exceeded && !options.allowPaginate,
      step: work.step,
      cursor: work.cursor,
      processed,
      work,
    };
  }

  const currentAccountVersion = accountVersionOf(account);
  if (account.balance !== work.balance || currentAccountVersion !== work.accountVersion) {
    pushIssue(work.issues, "Account state changed during verification");
  }
  if ((rollout.decisionVersion ?? 0) !== work.decisionVersion) {
    pushIssue(work.issues, "Review decisions changed during verification");
  }

  const postedBalance = checkInt64(
    account.balance - work.pendingTotal,
    "Posted balance out of range",
  );

  checkDrift(work, rollout, account, isPreActivation, postedBalance, currentAccountVersion);

  const migratedItemsCount =
    work.migratedPlanCount +
    work.migratedPendingCount +
    work.migratedPaydayCount +
    work.migratedActivityCount;
  await setMigrationMeta(ctx, householdId, migratedItemsCount, work.decisionsCount, now);

  const verification: MigrationVerification = {
    balance: account.balance,
    postedBalance,
    pendingTotal: work.pendingTotal,
    planCount: work.planCount,
    pendingCount: work.pendingCount,
    paydayCount: work.paydayCount,
    activityCount: work.activityCount,
    migratedPlanCount: work.migratedPlanCount,
    migratedPendingCount: work.migratedPendingCount,
    migratedPaydayCount: work.migratedPaydayCount,
    migratedActivityCount: work.migratedActivityCount,
    provisionalCount: work.provisionalCount,
    unresolvedProvisionalCount: work.unresolvedProvisionalCount,
    provisionalTotalCents: work.provisionalTotalCents,
    verifiedCommitmentCents: work.verifiedCommitmentCents,
    estimatesIncomplete: work.unresolvedProvisionalCount > 0,
    ok: work.issues.length === 0,
    issues: work.issues.slice(0, MAX_VERIFICATION_ISSUES),
    verifiedAt: now,
    accountVersion: currentAccountVersion,
    forStatus: rollout.status,
    decisionVersion: rollout.decisionVersion ?? 0,
    startedAt: work.startedAt,
  };

  return {
    done: true,
    processed,
    verification,
    decisionsCount: work.decisionsCount,
    migratedItemsCount,
  };
}
