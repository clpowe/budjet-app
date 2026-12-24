import { v, type ObjectType } from "convex/values";
import { type MutationCtx, type QueryCtx } from "../../_generated/server";
import { billMigrationVerificationValidator, billRolloutFields } from "../migrationTables";
import {
  DEFAULT_BATCH_SIZE,
  MAX_NOTES_LENGTH,
  type MigrationVerification,
  accountVersionOf,
  getRolloutByHousehold,
  getAccountByHousehold,
  getMigrationMeta,
} from "./shared";
import { advanceVerificationStep } from "./verification";
import {
  isAccountMatchingVerification,
  isBaselineMatchingAccount,
  isVerificationFreshForReview,
  isVerificationFreshForPaused,
  hasDetectedPostActivationWrites,
} from "./freshness";

const activateRolloutArgs = {
  householdId: v.id("households"),
  requireFreshVerification: v.optional(v.boolean()),
};
export const activateRollout = {
  args: activateRolloutArgs,
  returns: v.object({
    status: v.literal("active"),
    activatedAt: v.number(),
    activatedAccountVersion: v.number(),
    verified: billMigrationVerificationValidator,
  }),
  handler: async (ctx: MutationCtx, args: ObjectType<typeof activateRolloutArgs>) => {
    const rollout = await getRolloutByHousehold(ctx, args.householdId);
    if (!rollout) throw new Error("Migration rollout not found");
    if (rollout.status !== "review") {
      throw new Error(`Cannot activate rollout from status "${rollout.status}"`);
    }
    if (rollout.phase !== "complete") {
      throw new Error("Migration has not completed all batches");
    }
    if (!rollout.baseline || rollout.baselineWork !== undefined) {
      throw new Error("Baseline snapshot is required before activating rollout");
    }
    const account = await getAccountByHousehold(ctx, args.householdId);
    if (!account) throw new Error("Account not found");

    if (rollout.verifyWork !== undefined) {
      throw new Error(
        "Verification is still in progress; finish verifyMigration before activating",
      );
    }
    if (!rollout.verified) {
      throw new Error("Verification is required before activating rollout");
    }
    if (!rollout.verified.ok) {
      throw new Error(`Integrity verification failed: ${rollout.verified.issues.join("; ")}`);
    }
    if (!isBaselineMatchingAccount(account, rollout.baseline)) {
      throw new Error(
        "Verification is stale; account state drifted from baseline, run verifyMigration before activating",
      );
    }
    if (!isAccountMatchingVerification(account, rollout.verified)) {
      throw new Error(
        "Verification is stale; account state changed, run verifyMigration before activating",
      );
    }
    if ((rollout.unresolvedProvisionalCount ?? 0) > 0) {
      throw new Error("Cannot activate rollout while provisional items remain unreviewed");
    }

    const now = Date.now();
    let verification = rollout.verified;

    if (!isVerificationFreshForReview(rollout, account)) {
      if (args.requireFreshVerification) {
        throw new Error(
          "Verification is stale after decision changes; run verifyMigration before activating",
        );
      }
      // Bounded single-batch verification for small households so existing small fixture flows
      // remain compatible without ever scanning unbounded history in one transaction.
      const inline = await advanceVerificationStep(
        ctx,
        args.householdId,
        account,
        rollout,
        DEFAULT_BATCH_SIZE,
        now,
        { prunePreRollbackOrphans: false, allowPaginate: false, restart: true },
      );
      if (!inline.done) {
        throw new Error(
          "Verification is stale after decision changes; run verifyMigration to completion before activating",
        );
      }
      verification = inline.verification;
      if (!verification.ok) {
        throw new Error(`Integrity verification failed: ${verification.issues.join("; ")}`);
      }
      if (verification.unresolvedProvisionalCount > 0) {
        throw new Error("Cannot activate rollout while provisional items remain unreviewed");
      }
    }

    const activatedAccountVersion = accountVersionOf(account);
    const activeVerification: MigrationVerification = {
      ...verification,
      forStatus: "active",
    };

    await ctx.db.patch("billRollouts", rollout._id, {
      status: "active",
      activatedAt: now,
      activatedAccountVersion,
      activatedActivityCount: activeVerification.activityCount,
      pausedAfterWrites: false,
      verifyWork: undefined,
      verified: activeVerification,
      provisionalCount: activeVerification.provisionalCount,
      unresolvedProvisionalCount: 0,
      provisionalTotalCents: 0n,
      verifiedCommitmentCents: activeVerification.verifiedCommitmentCents,
      estimatesIncomplete: false,
      updatedAt: now,
    });

    return {
      status: "active" as const,
      activatedAt: now,
      activatedAccountVersion,
      verified: activeVerification,
    };
  },
};

const pauseRolloutArgs = {
  householdId: v.id("households"),
  reason: v.string(),
};
export const pauseRollout = {
  args: pauseRolloutArgs,
  returns: v.object({
    status: v.literal("paused"),
    pausedAt: v.number(),
    pauseReason: v.string(),
  }),
  handler: async (ctx: MutationCtx, args: ObjectType<typeof pauseRolloutArgs>) => {
    const reason = args.reason.trim();
    if (!reason || reason.length > MAX_NOTES_LENGTH) {
      throw new Error("Pause reason is required");
    }
    const rollout = await getRolloutByHousehold(ctx, args.householdId);
    if (!rollout) throw new Error("Migration rollout not found");
    if (rollout.status !== "active") {
      throw new Error(`Cannot pause rollout from status "${rollout.status}"`);
    }
    const account = await getAccountByHousehold(ctx, args.householdId);

    const now = Date.now();
    const hadWrites =
      (await hasDetectedPostActivationWrites(ctx, args.householdId, rollout, account)) === "writes";
    await ctx.db.patch("billRollouts", rollout._id, {
      status: "paused",
      pausedAt: now,
      pauseReason: reason,
      pausedAfterWrites: rollout.pausedAfterWrites || hadWrites,
      verifyWork: undefined,
      updatedAt: now,
    });
    return {
      status: "paused" as const,
      pausedAt: now,
      pauseReason: reason,
    };
  },
};

const resumeRolloutArgs = { householdId: v.id("households") };
export const resumeRollout = {
  args: resumeRolloutArgs,
  returns: v.object({
    status: v.literal("active"),
    verified: billMigrationVerificationValidator,
  }),
  handler: async (ctx: MutationCtx, args: ObjectType<typeof resumeRolloutArgs>) => {
    const rollout = await getRolloutByHousehold(ctx, args.householdId);
    if (!rollout) throw new Error("Migration rollout not found");
    if (rollout.status !== "paused") {
      throw new Error(`Cannot resume rollout from status "${rollout.status}"`);
    }
    if (
      rollout.activatedAt === undefined ||
      rollout.activatedAccountVersion === undefined ||
      rollout.activatedActivityCount === undefined
    ) {
      throw new Error("Cannot resume rollout that was never activated");
    }
    if (rollout.baseline === undefined || rollout.baselineWork !== undefined) {
      throw new Error("Cannot resume rollout without a completed baseline");
    }
    if (rollout.phase !== "complete" || rollout.migratedAt === undefined) {
      throw new Error("Cannot resume rollout before migration has completed");
    }
    if ((rollout.unresolvedProvisionalCount ?? 0) > 0 || rollout.estimatesIncomplete === true) {
      throw new Error("Cannot resume rollout while provisional items remain unreviewed");
    }
    const account = await getAccountByHousehold(ctx, args.householdId);
    if (!account) throw new Error("Account not found");

    if (rollout.verifyWork !== undefined) {
      throw new Error("Verification is still in progress; finish verifyMigration before resuming");
    }
    if (!isVerificationFreshForPaused(rollout, account) || !rollout.verified) {
      throw new Error("Verification is stale; run verifyMigration before resuming");
    }
    const verification = rollout.verified;
    if (!verification.ok) {
      throw new Error(`Integrity verification failed: ${verification.issues.join("; ")}`);
    }
    if (verification.unresolvedProvisionalCount > 0 || verification.estimatesIncomplete) {
      throw new Error("Cannot resume rollout while provisional items remain unreviewed");
    }

    const now = Date.now();
    const activeVerification: MigrationVerification = {
      ...verification,
      forStatus: "active",
    };

    await ctx.db.patch("billRollouts", rollout._id, {
      status: "active",
      pauseReason: undefined,
      verifyWork: undefined,
      verified: activeVerification,
      provisionalCount: activeVerification.provisionalCount,
      unresolvedProvisionalCount: 0,
      provisionalTotalCents: 0n,
      verifiedCommitmentCents: activeVerification.verifiedCommitmentCents,
      estimatesIncomplete: false,
      updatedAt: now,
    });
    return {
      status: "active" as const,
      verified: activeVerification,
    };
  },
};

const rollbackRolloutArgs = {
  householdId: v.id("households"),
  reason: v.optional(v.string()),
};
/**
 * Safe O(1) rollback following plan rules:
 * - Before post-activation writes: disables the new path (deletes `billRollouts`) while retaining
 *   all additive migration records, metadata counters, and persisted review decisions so
 *   re-migration needs no repeat review for unchanged rows.
 * - After post-activation writes: pauses mutations (`status: "paused"`), latches
 *   `pausedAfterWrites`, never restores legacy writers, never erases history, and keeps verified
 *   balance and Activity readable.
 */
export const rollbackRollout = {
  args: rollbackRolloutArgs,
  returns: v.union(
    v.object({
      mode: v.literal("already_legacy"),
      status: v.null(),
    }),
    v.object({
      mode: v.literal("disabled_to_legacy"),
      status: v.null(),
      retainedDecisionsCount: v.number(),
      retainedItemsCount: v.number(),
    }),
    v.object({
      mode: v.literal("paused_after_writes"),
      status: v.literal("paused"),
      pauseReason: v.string(),
    }),
  ),
  handler: async (ctx: MutationCtx, args: ObjectType<typeof rollbackRolloutArgs>) => {
    const rollout = await getRolloutByHousehold(ctx, args.householdId);
    if (!rollout) {
      return { mode: "already_legacy" as const, status: null };
    }

    const account = await getAccountByHousehold(ctx, args.householdId);
    const now = Date.now();

    const writeState = await hasDetectedPostActivationWrites(
      ctx,
      args.householdId,
      rollout,
      account,
    );

    if (writeState === "unverified") {
      throw new Error(
        "Paused verification is missing or stale; run verifyMigration first before rolling back",
      );
    }

    if (writeState === "writes") {
      const pauseReason = args.reason?.trim() || "Rolled back after post-activation writes";
      await ctx.db.patch("billRollouts", rollout._id, {
        status: "paused",
        pausedAt: now,
        pauseReason,
        pausedAfterWrites: true,
        verifyWork: undefined,
        updatedAt: now,
      });
      return {
        mode: "paused_after_writes" as const,
        status: "paused" as const,
        pauseReason,
      };
    }

    const meta = await getMigrationMeta(ctx, args.householdId);
    const verifiedItemsCount = rollout.verified
      ? rollout.verified.migratedPlanCount +
        rollout.verified.migratedPendingCount +
        rollout.verified.migratedPaydayCount +
        rollout.verified.migratedActivityCount
      : 0;
    const retainedDecisionsCount = meta?.decisionsCount ?? 0;
    const retainedItemsCount = meta?.itemsCount ?? verifiedItemsCount;

    await ctx.db.delete("billRollouts", rollout._id);

    return {
      mode: "disabled_to_legacy" as const,
      status: null,
      retainedDecisionsCount,
      retainedItemsCount,
    };
  },
};

const getRolloutStatusInternalArgs = { householdId: v.id("households") };
export const getRolloutStatusInternal = {
  args: getRolloutStatusInternalArgs,
  returns: v.union(
    v.null(),
    v.object({
      _id: v.id("billRollouts"),
      _creationTime: v.number(),
      ...billRolloutFields,
    }),
  ),
  handler: async (ctx: QueryCtx, args: ObjectType<typeof getRolloutStatusInternalArgs>) => {
    return await getRolloutByHousehold(ctx, args.householdId);
  },
};
