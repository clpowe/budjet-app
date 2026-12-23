import { defineTable } from "convex/server";
import { v } from "convex/values";

export const billRolloutStatusValidator = v.union(
  v.literal("migrating"),
  v.literal("review"),
  v.literal("active"),
  v.literal("paused"),
);

export const billMigrationPhaseValidator = v.union(
  v.literal("init"),
  v.literal("baseline"),
  v.literal("plans"),
  v.literal("pending"),
  v.literal("paydays"),
  v.literal("activity"),
  v.literal("verify"),
  v.literal("complete"),
);

export const billMigrationBaselineStepValidator = v.union(
  v.literal("plans"),
  v.literal("pending"),
  v.literal("paydays"),
  v.literal("activity"),
);

export const billMigrationVerifyStepValidator = v.union(
  v.literal("plans"),
  v.literal("pending"),
  v.literal("paydays"),
  v.literal("activity"),
  v.literal("items"),
  v.literal("decisions"),
);

export const billMigrationSourceKindValidator = v.union(
  v.literal("plan"),
  v.literal("pending"),
  v.literal("payday"),
  v.literal("activity"),
);

export const billMigrationAmbiguityReasonValidator = v.union(
  v.literal("undated_plan"),
  v.literal("past_due_plan"),
  v.literal("implicit_reimbursement"),
  v.literal("invalid_second_day"),
  v.literal("unlinked_pending"),
  v.literal("unmatched_payday_activity"),
  v.literal("overdue_unconfirmed_payday"),
  v.literal("stale_decision_source_changed"),
);

export const billMigrationClassificationValidator = v.union(
  v.literal("verified"),
  v.literal("provisional"),
);

export const billMigrationReviewStatusValidator = v.union(
  v.literal("not_required"),
  v.literal("pending"),
  v.literal("resolved"),
);

export const billMigrationDecisionValidator = v.union(
  v.literal("confirm_start_slot"),
  v.literal("exclude_from_forecast"),
  v.literal("keep_pending_unmatched"),
  v.literal("match_pending_to_series"),
  v.literal("confirm_payday_link"),
  v.literal("keep_standalone_activity"),
);

export const billMigrationSnapshotValidator = v.object({
  balance: v.int64(),
  postedBalance: v.int64(),
  pendingTotal: v.int64(),
  planCount: v.number(),
  pendingCount: v.number(),
  paydayCount: v.number(),
  activityCount: v.number(),
  accountVersion: v.number(),
  capturedAt: v.number(),
});

export const billMigrationBaselineWorkValidator = v.object({
  step: billMigrationBaselineStepValidator,
  cursor: v.union(v.string(), v.null()),
  balance: v.int64(),
  accountVersion: v.number(),
  planCount: v.number(),
  pendingCount: v.number(),
  pendingTotal: v.int64(),
  paydayCount: v.number(),
  activityCount: v.number(),
  startedAt: v.number(),
});

export const billMigrationVerifyWorkValidator = v.object({
  step: billMigrationVerifyStepValidator,
  cursor: v.union(v.string(), v.null()),
  forStatus: billRolloutStatusValidator,
  decisionVersion: v.number(),
  prunePreRollbackOrphans: v.boolean(),
  balance: v.int64(),
  accountVersion: v.number(),
  planCount: v.number(),
  pendingCount: v.number(),
  pendingTotal: v.int64(),
  paydayCount: v.number(),
  activityCount: v.number(),
  migratedPlanCount: v.number(),
  migratedPendingCount: v.number(),
  migratedPaydayCount: v.number(),
  migratedActivityCount: v.number(),
  decisionsCount: v.number(),
  provisionalCount: v.number(),
  unresolvedProvisionalCount: v.number(),
  provisionalTotalCents: v.int64(),
  verifiedCommitmentCents: v.int64(),
  issues: v.array(v.string()),
  startedAt: v.number(),
});

export const billMigrationVerificationValidator = v.object({
  balance: v.int64(),
  postedBalance: v.int64(),
  pendingTotal: v.int64(),
  planCount: v.number(),
  pendingCount: v.number(),
  paydayCount: v.number(),
  activityCount: v.number(),
  migratedPlanCount: v.number(),
  migratedPendingCount: v.number(),
  migratedPaydayCount: v.number(),
  migratedActivityCount: v.number(),
  provisionalCount: v.number(),
  unresolvedProvisionalCount: v.number(),
  provisionalTotalCents: v.int64(),
  verifiedCommitmentCents: v.int64(),
  estimatesIncomplete: v.boolean(),
  ok: v.boolean(),
  issues: v.array(v.string()),
  verifiedAt: v.number(),
  accountVersion: v.optional(v.number()),
  forStatus: v.optional(billRolloutStatusValidator),
  decisionVersion: v.optional(v.number()),
  startedAt: v.optional(v.number()),
});

export const billRolloutFields = {
  householdId: v.id("households"),
  status: billRolloutStatusValidator,
  phase: v.optional(billMigrationPhaseValidator),
  cursor: v.optional(v.union(v.string(), v.null())),
  effectiveDate: v.optional(v.string()),
  startedAt: v.optional(v.number()),
  updatedAt: v.optional(v.number()),
  migratedAt: v.optional(v.number()),
  activatedAt: v.optional(v.number()),
  activatedAccountVersion: v.optional(v.number()),
  activatedActivityCount: v.optional(v.number()),
  pausedAt: v.optional(v.number()),
  pauseReason: v.optional(v.string()),
  pausedAfterWrites: v.optional(v.boolean()),
  rehearsalAttempts: v.optional(v.number()),
  baseline: v.optional(billMigrationSnapshotValidator),
  baselineWork: v.optional(billMigrationBaselineWorkValidator),
  verified: v.optional(billMigrationVerificationValidator),
  verifyWork: v.optional(billMigrationVerifyWorkValidator),
  provisionalCount: v.optional(v.number()),
  unresolvedProvisionalCount: v.optional(v.number()),
  provisionalTotalCents: v.optional(v.int64()),
  verifiedCommitmentCents: v.optional(v.int64()),
  decisionVersion: v.optional(v.number()),
  estimatesIncomplete: v.optional(v.boolean()),
};

export const migrationTables = {
  /**
   * Rollout gate per household.
   *
   * - Absence of a row means legacy Bills behavior.
   * - Presence of a row blocks legacy mutations (`migrating`, `review`, `active`, `paused`).
   * - All metadata fields are optional so minimal fixtures (`{ householdId, status: "active" }`)
   *   remain valid in tests.
   */
  billRollouts: defineTable(billRolloutFields)
    .index("by_householdId", ["householdId"])
    .index("by_status", ["status"]),

  /**
   * O(1) persisted migration counters per household, retained across pre-write rollbacks
   * so rollback/control operations never scan unbounded migration or decision tables.
   */
  billMigrationMeta: defineTable({
    householdId: v.id("households"),
    itemsCount: v.number(),
    decisionsCount: v.number(),
    updatedAt: v.number(),
  }).index("by_householdId", ["householdId"]),

  /**
   * Additive reconciled migration ledger keyed by `(householdId, sourceKind, sourceId)`.
   *
   * Reuses `billPlans._id` as the immutable `seriesId` for plans, preserves all original
   * source rows and activity untouched, and keeps provisional amounts separate from
   * verified commitments until one-time review resolves them.
   */
  billMigrationItems: defineTable({
    householdId: v.id("households"),
    sourceKind: billMigrationSourceKindValidator,
    sourceId: v.string(),
    seriesId: v.optional(v.id("billPlans")),
    classification: billMigrationClassificationValidator,
    ambiguityReasons: v.array(billMigrationAmbiguityReasonValidator),
    reviewStatus: billMigrationReviewStatusValidator,
    verifiedStartSlot: v.optional(v.string()),
    excludedFromForecast: v.boolean(),
    reimbursement: v.optional(v.boolean()),
    matchedSeriesId: v.optional(v.id("billPlans")),
    matchedPaydayKey: v.optional(v.string()),
    sourceName: v.string(),
    sourceDate: v.string(),
    sourceAmountCents: v.int64(),
    provisionalAmountCents: v.int64(),
    sourceFrequency: v.optional(v.string()),
    sourceMonth: v.optional(v.string()),
    sourceAnchor: v.optional(v.number()),
    sourceSecondDay: v.optional(v.number()),
    sourcePeriod: v.optional(v.union(v.literal(1), v.literal(2))),
    sourcePaydayFlag: v.optional(v.boolean()),
    sourcePaydayKey: v.optional(v.string()),
    sourceRevision: v.optional(v.number()),
    sourceIncluded: v.optional(v.boolean()),
    sourceFingerprint: v.optional(v.string()),
    decisionId: v.optional(v.id("billMigrationReviewDecisions")),
    staleDecisionId: v.optional(v.id("billMigrationReviewDecisions")),
    migratedAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_householdId", ["householdId"])
    .index("by_householdId_and_sourceKind_and_sourceId", ["householdId", "sourceKind", "sourceId"])
    .index("by_householdId_and_sourceKind", ["householdId", "sourceKind"])
    .index("by_householdId_and_classification", ["householdId", "classification"])
    .index("by_householdId_and_reviewStatus", ["householdId", "reviewStatus"])
    .index("by_householdId_and_matchedSeriesId", ["householdId", "matchedSeriesId"]),

  /**
   * Separate persisted one-time review decisions keyed by `(householdId, sourceKind, sourceId)`.
   *
   * Survives migration retries, interruptions, and rollbacks so unchanged resolved items
   * never require repeat review, while changed sources reject stale decisions and supersede
   * them without deleting historical records.
   */
  billMigrationReviewDecisions: defineTable({
    householdId: v.id("households"),
    sourceKind: billMigrationSourceKindValidator,
    sourceId: v.string(),
    seriesId: v.optional(v.id("billPlans")),
    decision: billMigrationDecisionValidator,
    verifiedStartSlot: v.optional(v.string()),
    reimbursement: v.optional(v.boolean()),
    matchedSeriesId: v.optional(v.id("billPlans")),
    matchedPaydayKey: v.optional(v.string()),
    notes: v.optional(v.string()),
    decidedBy: v.id("users"),
    decidedAt: v.number(),
    requestId: v.optional(v.string()),
    sourceFingerprint: v.optional(v.string()),
    targetFingerprint: v.optional(v.string()),
    supersededAt: v.optional(v.number()),
    supersededBy: v.optional(v.id("billMigrationReviewDecisions")),
    supersedesDecisionId: v.optional(v.id("billMigrationReviewDecisions")),
  })
    .index("by_householdId_and_sourceKind_and_sourceId", ["householdId", "sourceKind", "sourceId"])
    .index("by_householdId_and_sourceKind_and_sourceId_and_supersededAt", [
      "householdId",
      "sourceKind",
      "sourceId",
      "supersededAt",
    ])
    .index("by_householdId_and_requestId", ["householdId", "requestId"])
    .index("by_householdId", ["householdId"]),
};
