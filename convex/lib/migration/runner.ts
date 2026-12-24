import { v, type ObjectType } from "convex/values";
import { internal } from "../../_generated/api";
import { type MutationCtx } from "../../_generated/server";
import {
  billMigrationPhaseValidator,
  billMigrationSnapshotValidator,
  billMigrationVerificationValidator,
  billMigrationVerifyStepValidator,
  billRolloutStatusValidator,
} from "../migrationTables";
import { checkDate, localToday } from "../local_date_validation";
import {
  type MigrationSnapshot,
  type MigrationVerification,
  type RolloutPhase,
  validateBatchSize,
  getRolloutByHousehold,
  getAccountByHousehold,
} from "./shared";
import { reconcilePlan, reconcilePending, reconcilePayday, reconcileActivity } from "./reconcile";
import { initBaselineWork, advanceBaselineStep } from "./baseline";
import { advanceVerificationStep } from "./verification";

const startMigrationArgs = {
  householdId: v.id("households"),
  effectiveDate: v.optional(v.string()),
  restart: v.optional(v.boolean()),
};
export const startMigration = {
  args: startMigrationArgs,
  returns: v.object({
    rolloutId: v.id("billRollouts"),
    status: billRolloutStatusValidator,
    phase: billMigrationPhaseValidator,
    effectiveDate: v.string(),
    rehearsalAttempts: v.number(),
    baseline: v.optional(billMigrationSnapshotValidator),
  }),
  handler: async (ctx: MutationCtx, args: ObjectType<typeof startMigrationArgs>) => {
    const household = await ctx.db.get("households", args.householdId);
    if (!household) throw new Error("Household not found");
    const account = await getAccountByHousehold(ctx, args.householdId);
    if (!account) throw new Error("Account not found");

    const now = Date.now();
    if (args.effectiveDate !== undefined) checkDate(args.effectiveDate);

    const existing = await getRolloutByHousehold(ctx, args.householdId);
    if (existing) {
      if (existing.status === "active") {
        throw new Error("Migration rollout is already active");
      }
      if (existing.status === "paused") {
        if (existing.activatedAt === undefined) {
          throw new Error(
            "Migration rollout is paused before activation; roll back to legacy first",
          );
        }
        throw new Error("Migration rollout is paused; verify and resume instead");
      }
      const effectiveDate =
        args.effectiveDate ?? existing.effectiveDate ?? localToday(household, now);
      const rehearsalAttempts = (existing.rehearsalAttempts ?? 0) + 1;

      if (existing.status === "migrating" && !args.restart) {
        const phase: RolloutPhase =
          existing.phase === undefined || existing.phase === "init" ? "baseline" : existing.phase;
        const baselineWork =
          phase === "baseline"
            ? (existing.baselineWork ?? initBaselineWork(account, now))
            : existing.baselineWork;
        await ctx.db.patch("billRollouts", existing._id, {
          effectiveDate,
          rehearsalAttempts,
          phase,
          baselineWork,
          updatedAt: now,
        });
        return {
          rolloutId: existing._id,
          status: "migrating" as const,
          phase,
          effectiveDate,
          rehearsalAttempts,
          baseline: existing.baseline,
        };
      }

      // Re-rehearsing from review or explicit restart while preserving persisted decisions.
      await ctx.db.patch("billRollouts", existing._id, {
        status: "migrating",
        phase: "baseline",
        cursor: null,
        effectiveDate,
        startedAt: now,
        updatedAt: now,
        rehearsalAttempts,
        baseline: undefined,
        baselineWork: initBaselineWork(account, now),
        verified: undefined,
        verifyWork: undefined,
        estimatesIncomplete: true,
      });
      return {
        rolloutId: existing._id,
        status: "migrating" as const,
        phase: "baseline" as const,
        effectiveDate,
        rehearsalAttempts,
        baseline: undefined,
      };
    }

    const effectiveDate = args.effectiveDate ?? localToday(household, now);
    const rolloutId = await ctx.db.insert("billRollouts", {
      householdId: args.householdId,
      status: "migrating",
      phase: "baseline",
      cursor: null,
      effectiveDate,
      startedAt: now,
      updatedAt: now,
      rehearsalAttempts: 1,
      baselineWork: initBaselineWork(account, now),
      provisionalCount: 0,
      unresolvedProvisionalCount: 0,
      provisionalTotalCents: 0n,
      verifiedCommitmentCents: 0n,
      decisionVersion: 0,
      estimatesIncomplete: true,
    });

    return {
      rolloutId,
      status: "migrating" as const,
      phase: "baseline" as const,
      effectiveDate,
      rehearsalAttempts: 1,
      baseline: undefined,
    };
  },
};

const batchResultValidator = v.object({
  status: billRolloutStatusValidator,
  phase: billMigrationPhaseValidator,
  cursor: v.union(v.string(), v.null()),
  processed: v.number(),
  done: v.boolean(),
  baseline: v.optional(billMigrationSnapshotValidator),
  verified: v.optional(billMigrationVerificationValidator),
});

const runMigrationBatchArgs = {
  householdId: v.id("households"),
  batchSize: v.optional(v.number()),
  scheduleNext: v.optional(v.boolean()),
};
export const runMigrationBatch = {
  args: runMigrationBatchArgs,
  returns: batchResultValidator,
  handler: async (ctx: MutationCtx, args: ObjectType<typeof runMigrationBatchArgs>) => {
    const batchSize = validateBatchSize(args.batchSize);
    const household = await ctx.db.get("households", args.householdId);
    if (!household) throw new Error("Household not found");
    const account = await getAccountByHousehold(ctx, args.householdId);
    if (!account) throw new Error("Account not found");
    const rollout = await getRolloutByHousehold(ctx, args.householdId);
    if (!rollout) throw new Error("Migration rollout not started");
    if (rollout.status !== "migrating") {
      throw new Error(`Cannot run migration batch in status "${rollout.status}"`);
    }

    const now = Date.now();
    const effectiveDate = rollout.effectiveDate ?? localToday(household, now);
    const phase: RolloutPhase = rollout.phase ?? "baseline";
    const cursor = rollout.cursor ?? null;

    let nextPhase: RolloutPhase = phase;
    let nextCursor: string | null = cursor;
    let processed = 0;
    let completedBaseline: MigrationSnapshot | undefined;

    if (phase === "init") {
      nextPhase = "baseline";
      nextCursor = null;
      await ctx.db.patch("billRollouts", rollout._id, {
        phase: nextPhase,
        cursor: nextCursor,
        baselineWork: initBaselineWork(account, now),
        effectiveDate,
        updatedAt: now,
      });
    } else if (phase === "baseline") {
      const result = await advanceBaselineStep(
        ctx,
        args.householdId,
        account,
        rollout,
        batchSize,
        now,
      );
      processed = result.processed;
      if (!result.done) {
        nextPhase = "baseline";
        nextCursor = result.cursor;
        await ctx.db.patch("billRollouts", rollout._id, {
          phase: nextPhase,
          cursor: nextCursor,
          baselineWork: result.work,
          updatedAt: now,
        });
      } else {
        completedBaseline = result.baseline;
        nextPhase = "plans";
        nextCursor = null;
        await ctx.db.patch("billRollouts", rollout._id, {
          phase: nextPhase,
          cursor: nextCursor,
          baseline: result.baseline,
          baselineWork: undefined,
          updatedAt: now,
        });
      }
    } else if (phase === "plans") {
      const page = await ctx.db
        .query("billPlans")
        .withIndex("by_household", (q) => q.eq("householdId", args.householdId))
        .paginate({ numItems: batchSize, cursor });
      for (const plan of page.page) {
        await reconcilePlan(ctx, args.householdId, plan, effectiveDate, now);
      }
      processed = page.page.length;
      if (page.isDone) {
        nextPhase = "pending";
        nextCursor = null;
      } else {
        nextPhase = "plans";
        nextCursor = page.continueCursor;
      }
      await ctx.db.patch("billRollouts", rollout._id, {
        phase: nextPhase,
        cursor: nextCursor,
        updatedAt: now,
      });
    } else if (phase === "pending") {
      const page = await ctx.db
        .query("billPending")
        .withIndex("by_household", (q) => q.eq("householdId", args.householdId))
        .paginate({ numItems: batchSize, cursor });
      for (const pending of page.page) {
        await reconcilePending(ctx, args.householdId, pending, effectiveDate, now);
      }
      processed = page.page.length;
      if (page.isDone) {
        nextPhase = "paydays";
        nextCursor = null;
      } else {
        nextPhase = "pending";
        nextCursor = page.continueCursor;
      }
      await ctx.db.patch("billRollouts", rollout._id, {
        phase: nextPhase,
        cursor: nextCursor,
        updatedAt: now,
      });
    } else if (phase === "paydays") {
      const page = await ctx.db
        .query("billPaydays")
        .withIndex("by_household_and_key", (q) => q.eq("householdId", args.householdId))
        .paginate({ numItems: batchSize, cursor });
      for (const payday of page.page) {
        await reconcilePayday(ctx, args.householdId, payday, effectiveDate, now);
      }
      processed = page.page.length;
      if (page.isDone) {
        nextPhase = "activity";
        nextCursor = null;
      } else {
        nextPhase = "paydays";
        nextCursor = page.continueCursor;
      }
      await ctx.db.patch("billRollouts", rollout._id, {
        phase: nextPhase,
        cursor: nextCursor,
        updatedAt: now,
      });
    } else if (phase === "activity") {
      const page = await ctx.db
        .query("billActivity")
        .withIndex("by_household_and_date", (q) => q.eq("householdId", args.householdId))
        .paginate({ numItems: batchSize, cursor });
      for (const entry of page.page) {
        await reconcileActivity(ctx, args.householdId, entry, effectiveDate, now);
      }
      processed = page.page.length;
      if (page.isDone) {
        nextPhase = "verify";
        nextCursor = null;
      } else {
        nextPhase = "activity";
        nextCursor = page.continueCursor;
      }
      await ctx.db.patch("billRollouts", rollout._id, {
        phase: nextPhase,
        cursor: nextCursor,
        updatedAt: now,
      });
    } else if (phase === "verify" || phase === "complete") {
      const verifyStep = await advanceVerificationStep(
        ctx,
        args.householdId,
        account,
        rollout,
        batchSize,
        now,
        { prunePreRollbackOrphans: true, allowPaginate: true },
      );
      processed = verifyStep.processed;
      if (!verifyStep.done) {
        nextPhase = "verify";
        nextCursor = verifyStep.cursor;
        await ctx.db.patch("billRollouts", rollout._id, {
          phase: nextPhase,
          cursor: nextCursor,
          verifyWork: verifyStep.work,
          updatedAt: now,
        });
      } else {
        const verification = verifyStep.verification;
        if (!verification.ok) {
          await ctx.db.patch("billRollouts", rollout._id, {
            phase: "verify",
            cursor: null,
            verifyWork: undefined,
            verified: verification,
            provisionalCount: verification.provisionalCount,
            unresolvedProvisionalCount: verification.unresolvedProvisionalCount,
            provisionalTotalCents: verification.provisionalTotalCents,
            verifiedCommitmentCents: verification.verifiedCommitmentCents,
            estimatesIncomplete: true,
            updatedAt: now,
          });
          return {
            status: "migrating" as const,
            phase: "verify" as const,
            cursor: null,
            processed,
            done: false,
            verified: verification,
          };
        }

        const reviewVerification: MigrationVerification = {
          ...verification,
          forStatus: "review",
        };
        await ctx.db.patch("billRollouts", rollout._id, {
          status: "review",
          phase: "complete",
          cursor: null,
          verifyWork: undefined,
          migratedAt: rollout.migratedAt ?? now,
          verified: reviewVerification,
          provisionalCount: reviewVerification.provisionalCount,
          unresolvedProvisionalCount: reviewVerification.unresolvedProvisionalCount,
          provisionalTotalCents: reviewVerification.provisionalTotalCents,
          verifiedCommitmentCents: reviewVerification.verifiedCommitmentCents,
          estimatesIncomplete: reviewVerification.estimatesIncomplete,
          updatedAt: now,
        });
        return {
          status: "review" as const,
          phase: "complete" as const,
          cursor: null,
          processed,
          done: true,
          verified: reviewVerification,
        };
      }
    }

    if (args.scheduleNext) {
      await ctx.scheduler.runAfter(0, internal.billMigration.runMigrationBatch, {
        householdId: args.householdId,
        batchSize,
        scheduleNext: true,
      });
    }

    return {
      status: "migrating" as const,
      phase: nextPhase,
      cursor: nextCursor,
      processed,
      done: false,
      baseline: completedBaseline,
    };
  },
};

const verifyBatchResultValidator = v.object({
  done: v.boolean(),
  step: v.union(billMigrationVerifyStepValidator, v.literal("complete")),
  cursor: v.union(v.string(), v.null()),
  processed: v.number(),
  verified: v.optional(billMigrationVerificationValidator),
});

const verifyMigrationArgs = {
  householdId: v.id("households"),
  batchSize: v.optional(v.number()),
  restart: v.optional(v.boolean()),
  scheduleNext: v.optional(v.boolean()),
};
export const verifyMigration = {
  args: verifyMigrationArgs,
  returns: verifyBatchResultValidator,
  handler: async (ctx: MutationCtx, args: ObjectType<typeof verifyMigrationArgs>) => {
    const batchSize = validateBatchSize(args.batchSize);
    const rollout = await getRolloutByHousehold(ctx, args.householdId);
    if (!rollout) throw new Error("Migration rollout not found");
    const account = await getAccountByHousehold(ctx, args.householdId);
    if (!account) throw new Error("Account not found");

    const now = Date.now();
    const restart =
      args.restart === true ||
      (rollout.verifyWork !== undefined && rollout.verifyWork.forStatus !== rollout.status);

    const stepResult = await advanceVerificationStep(
      ctx,
      args.householdId,
      account,
      rollout,
      batchSize,
      now,
      { prunePreRollbackOrphans: false, allowPaginate: true, restart },
    );

    if (!stepResult.done) {
      await ctx.db.patch("billRollouts", rollout._id, {
        verifyWork: stepResult.work,
        updatedAt: now,
      });
      if (args.scheduleNext) {
        await ctx.scheduler.runAfter(0, internal.billMigration.verifyMigration, {
          householdId: args.householdId,
          batchSize,
          scheduleNext: true,
        });
      }
      return {
        done: false,
        step: stepResult.step,
        cursor: stepResult.cursor,
        processed: stepResult.processed,
      };
    }

    const verification = stepResult.verification;
    await ctx.db.patch("billRollouts", rollout._id, {
      verifyWork: undefined,
      verified: verification,
      provisionalCount: verification.provisionalCount,
      unresolvedProvisionalCount: verification.unresolvedProvisionalCount,
      provisionalTotalCents: verification.provisionalTotalCents,
      verifiedCommitmentCents: verification.verifiedCommitmentCents,
      estimatesIncomplete: verification.estimatesIncomplete,
      updatedAt: now,
    });

    return {
      done: true,
      step: "complete" as const,
      cursor: null,
      processed: stepResult.processed,
      verified: verification,
    };
  },
};
