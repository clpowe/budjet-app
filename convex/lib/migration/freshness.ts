import { type Doc, type Id } from "../../_generated/dataModel";
import { type MutationCtx, type QueryCtx } from "../../_generated/server";
import { type MigrationSnapshot, type MigrationVerification, accountVersionOf } from "./shared";

export function isAccountMatchingVerification(
  account: Doc<"billAccounts">,
  verified: MigrationVerification,
): boolean {
  const version = accountVersionOf(account);
  return (
    account.balance === verified.balance &&
    (verified.accountVersion === undefined || verified.accountVersion === version)
  );
}

export function isBaselineMatchingAccount(
  account: Doc<"billAccounts">,
  baseline: MigrationSnapshot | undefined,
): boolean {
  if (!baseline) return true;
  return (
    account.balance === baseline.balance && accountVersionOf(account) === baseline.accountVersion
  );
}

export function isVerificationFreshForReview(
  rollout: Doc<"billRollouts">,
  account: Doc<"billAccounts">,
): boolean {
  const verified = rollout.verified;
  if (!verified || !verified.ok) return false;
  if (rollout.verifyWork !== undefined) return false;
  if (verified.forStatus !== undefined && verified.forStatus !== "review") return false;
  if (!isAccountMatchingVerification(account, verified)) return false;
  if (!isBaselineMatchingAccount(account, rollout.baseline)) return false;
  if ((verified.decisionVersion ?? 0) !== (rollout.decisionVersion ?? 0)) return false;
  return true;
}

export function isNeverActivatedMigrationSession(rollout: Doc<"billRollouts">): boolean {
  if (rollout.status !== "paused") return false;
  if (
    rollout.activatedAt !== undefined ||
    rollout.activatedAccountVersion !== undefined ||
    rollout.activatedActivityCount !== undefined
  ) {
    return false;
  }
  if (rollout.verified?.forStatus === "active") {
    return false;
  }
  return (
    rollout.startedAt !== undefined &&
    rollout.phase !== undefined &&
    (rollout.baseline !== undefined || rollout.baselineWork !== undefined)
  );
}

export function isVerificationFreshForPaused(
  rollout: Doc<"billRollouts">,
  account: Doc<"billAccounts">,
): boolean {
  const verified = rollout.verified;
  if (!verified) return false;
  if (rollout.verifyWork !== undefined) return false;
  if (verified.forStatus !== "paused") return false;
  if (verified.startedAt === undefined) return false;
  if (rollout.pausedAt !== undefined && verified.startedAt < rollout.pausedAt) return false;
  if (!isAccountMatchingVerification(account, verified)) return false;
  if ((verified.decisionVersion ?? 0) !== (rollout.decisionVersion ?? 0)) return false;
  return true;
}

export function estimatedVerificationWork(
  rollout: Doc<"billRollouts">,
  meta: Doc<"billMigrationMeta"> | null,
): number {
  const verified = rollout.verified;
  if (!verified) return Infinity;
  const sourceRows =
    verified.planCount + verified.pendingCount + verified.paydayCount + verified.activityCount;
  const migratedRows =
    meta?.itemsCount ??
    verified.migratedPlanCount +
      verified.migratedPendingCount +
      verified.migratedPaydayCount +
      verified.migratedActivityCount;
  const decisions = meta?.decisionsCount ?? rollout.decisionVersion ?? 0;
  return sourceRows + migratedRows + decisions;
}

export async function hasDetectedPostActivationWrites(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
  rollout: Doc<"billRollouts">,
  account: Doc<"billAccounts"> | null,
): Promise<"none" | "writes" | "unverified"> {
  if (rollout.status !== "active" && rollout.status !== "paused") {
    return "none";
  }
  if (isNeverActivatedMigrationSession(rollout)) {
    const preSnapshot = rollout.baseline ?? rollout.baselineWork;
    if (!account || !preSnapshot) {
      return "writes";
    }
    if (accountVersionOf(account) !== preSnapshot.accountVersion) {
      return "writes";
    }
    if (account.balance !== preSnapshot.balance) {
      return "writes";
    }
    if (
      rollout.verified !== undefined &&
      (rollout.verified.balance !== preSnapshot.balance ||
        (rollout.verified.accountVersion !== undefined &&
          rollout.verified.accountVersion !== preSnapshot.accountVersion))
    ) {
      return "writes";
    }
    if (
      rollout.baseline !== undefined &&
      rollout.verified !== undefined &&
      rollout.verified.activityCount !== rollout.baseline.activityCount
    ) {
      return "writes";
    }
    const postStartCheckpoint = await ctx.db
      .query("billCheckpoints")
      .withIndex("by_householdId_and_accountVersion", (q) =>
        q.eq("householdId", householdId).gt("accountVersion", preSnapshot.accountVersion),
      )
      .first();
    return postStartCheckpoint !== null ? "writes" : "none";
  }
  if (rollout.pausedAfterWrites) {
    return "writes";
  }
  if (
    rollout.activatedAt === undefined ||
    rollout.activatedAccountVersion === undefined ||
    rollout.activatedActivityCount === undefined ||
    !account
  ) {
    // Without a proven zero-write activation baseline, never re-enable legacy writers.
    return "writes";
  }
  if (accountVersionOf(account) !== rollout.activatedAccountVersion) {
    return "writes";
  }
  if (rollout.verified !== undefined && account.balance !== rollout.verified.balance) {
    return "writes";
  }
  if (rollout.baseline !== undefined && account.balance !== rollout.baseline.balance) {
    return "writes";
  }
  if (
    rollout.verified !== undefined &&
    rollout.verified.activityCount !== rollout.activatedActivityCount
  ) {
    return "writes";
  }
  const postActivationCheckpoint = await ctx.db
    .query("billCheckpoints")
    .withIndex("by_householdId_and_accountVersion", (q) =>
      q.eq("householdId", householdId).gt("accountVersion", rollout.activatedAccountVersion!),
    )
    .first();
  if (postActivationCheckpoint !== null) {
    return "writes";
  }
  if (rollout.status === "paused") {
    // Once paused after activation, require fresh paused verification confirming zero writes
    // before ever permitting legacy re-enablement. Not having verified yet proves nothing
    // about writes, so it must not latch pausedAfterWrites.
    if (!isVerificationFreshForPaused(rollout, account)) {
      return "unverified";
    }
    if (!rollout.verified?.ok) {
      return "writes";
    }
  }
  return "none";
}
