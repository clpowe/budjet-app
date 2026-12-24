import { type Infer } from "convex/values";
import { type Doc, type Id } from "../../_generated/dataModel";
import { type MutationCtx, type QueryCtx } from "../../_generated/server";
import {
  billMigrationAmbiguityReasonValidator,
  billMigrationBaselineWorkValidator,
  billMigrationDecisionValidator,
  billMigrationPhaseValidator,
  billMigrationSnapshotValidator,
  billMigrationSourceKindValidator,
  billMigrationVerificationValidator,
  billMigrationVerifyStepValidator,
  billMigrationVerifyWorkValidator,
} from "../migrationTables";

export const DEFAULT_BATCH_SIZE = 50;

const MAX_BATCH_SIZE = 200;

export const MAX_NOTES_LENGTH = 500;

export const MAX_VERIFICATION_ISSUES = 25;

export const MAX_MATCHES_PER_SERIES = 500;

export type AmbiguityReason = Infer<typeof billMigrationAmbiguityReasonValidator>;

export type SourceKind = Infer<typeof billMigrationSourceKindValidator>;

export type MigrationDecision = Infer<typeof billMigrationDecisionValidator>;

export type MigrationSnapshot = Infer<typeof billMigrationSnapshotValidator>;

export type MigrationVerification = Infer<typeof billMigrationVerificationValidator>;

export type RolloutPhase = Infer<typeof billMigrationPhaseValidator>;

export type BaselineWork = Infer<typeof billMigrationBaselineWorkValidator>;

export type VerifyWork = Infer<typeof billMigrationVerifyWorkValidator>;

export type VerifyStep = Infer<typeof billMigrationVerifyStepValidator>;

export function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

export function checkInt64(value: bigint, message: string): bigint {
  if (BigInt.asIntN(64, value) !== value) {
    throw new Error(message);
  }
  return value;
}

export function accountVersionOf(account: Doc<"billAccounts">): number {
  return account.version ?? 0;
}

export function validateBatchSize(batchSize: number | undefined): number {
  const size = batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(size) || size < 1 || size > MAX_BATCH_SIZE) {
    throw new Error("Invalid batch size");
  }
  return size;
}

export function pushIssue(issues: string[], message: string): void {
  if (issues.length >= MAX_VERIFICATION_ISSUES) return;
  if (!issues.includes(message)) {
    issues.push(message);
  }
}

export async function getRolloutByHousehold(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
): Promise<Doc<"billRollouts"> | null> {
  return await ctx.db
    .query("billRollouts")
    .withIndex("by_householdId", (q) => q.eq("householdId", householdId))
    .unique();
}

export async function getAccountByHousehold(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
): Promise<Doc<"billAccounts"> | null> {
  return await ctx.db
    .query("billAccounts")
    .withIndex("by_household", (q) => q.eq("householdId", householdId))
    .unique();
}

export async function getMigrationMeta(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
): Promise<Doc<"billMigrationMeta"> | null> {
  return await ctx.db
    .query("billMigrationMeta")
    .withIndex("by_householdId", (q) => q.eq("householdId", householdId))
    .unique();
}

export async function adjustMigrationMeta(
  ctx: MutationCtx,
  householdId: Id<"households">,
  itemsDelta: number,
  decisionsDelta: number,
  now: number,
): Promise<void> {
  const existing = await getMigrationMeta(ctx, householdId);
  if (existing) {
    await ctx.db.patch("billMigrationMeta", existing._id, {
      itemsCount: Math.max(0, existing.itemsCount + itemsDelta),
      decisionsCount: Math.max(0, existing.decisionsCount + decisionsDelta),
      updatedAt: now,
    });
    return;
  }
  await ctx.db.insert("billMigrationMeta", {
    householdId,
    itemsCount: Math.max(0, itemsDelta),
    decisionsCount: Math.max(0, decisionsDelta),
    updatedAt: now,
  });
}

export async function setMigrationMeta(
  ctx: MutationCtx,
  householdId: Id<"households">,
  itemsCount: number,
  decisionsCount: number,
  now: number,
): Promise<void> {
  const existing = await getMigrationMeta(ctx, householdId);
  if (existing) {
    await ctx.db.patch("billMigrationMeta", existing._id, {
      itemsCount,
      decisionsCount,
      updatedAt: now,
    });
    return;
  }
  await ctx.db.insert("billMigrationMeta", {
    householdId,
    itemsCount,
    decisionsCount,
    updatedAt: now,
  });
}

export async function findActiveDecision(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
  sourceKind: SourceKind,
  sourceId: string,
): Promise<Doc<"billMigrationReviewDecisions"> | null> {
  return await ctx.db
    .query("billMigrationReviewDecisions")
    .withIndex("by_householdId_and_sourceKind_and_sourceId_and_supersededAt", (q) =>
      q
        .eq("householdId", householdId)
        .eq("sourceKind", sourceKind)
        .eq("sourceId", sourceId)
        .eq("supersededAt", undefined),
    )
    .unique();
}

export async function findMigrationItem(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
  sourceKind: SourceKind,
  sourceId: string,
): Promise<Doc<"billMigrationItems"> | null> {
  return await ctx.db
    .query("billMigrationItems")
    .withIndex("by_householdId_and_sourceKind_and_sourceId", (q) =>
      q.eq("householdId", householdId).eq("sourceKind", sourceKind).eq("sourceId", sourceId),
    )
    .unique();
}
