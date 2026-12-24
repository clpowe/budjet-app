import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v, type ObjectType } from "convex/values";
import { type Doc, type Id } from "../../_generated/dataModel";
import { type MutationCtx, type QueryCtx } from "../../_generated/server";
import { firstOccurrence, occurrenceOn, reviewedSchedule } from "../billSeries";
import { requireHouseholdDoc, requireHouseholdMember } from "../household_access";
import {
  billMigrationAmbiguityReasonValidator,
  billMigrationClassificationValidator,
  billMigrationDecisionValidator,
  billMigrationPhaseValidator,
  billMigrationReviewStatusValidator,
  billMigrationSourceKindValidator,
  billRolloutStatusValidator,
} from "../migrationTables";
import { MAX_REQUEST_ID_LENGTH } from "../../../shared/utils/bill-obligations";
import {
  DEFAULT_BATCH_SIZE,
  MAX_MATCHES_PER_SERIES,
  type MigrationDecision,
  checkInt64,
  getRolloutByHousehold,
  getAccountByHousehold,
  getMigrationMeta,
  adjustMigrationMeta,
  findActiveDecision,
  findMigrationItem,
} from "./shared";
import { fingerprintPlan, fingerprintPayday, loadLiveSource } from "./sources";
import { validateDecisionPayload } from "./decisions";
import { itemCommitmentCents, isOneOffPlanFullyCovered } from "./commitments";
import {
  isAccountMatchingVerification,
  isBaselineMatchingAccount,
  isVerificationFreshForReview,
  estimatedVerificationWork,
} from "./freshness";

const decisionSummaryValidator = v.object({
  _id: v.id("billMigrationReviewDecisions"),
  decision: billMigrationDecisionValidator,
  verifiedStartSlot: v.optional(v.string()),
  reimbursement: v.optional(v.boolean()),
  matchedSeriesId: v.optional(v.id("billPlans")),
  matchedPaydayKey: v.optional(v.string()),
  notes: v.optional(v.string()),
  decidedBy: v.id("users"),
  decidedAt: v.number(),
});

const provisionalItemValidator = v.object({
  _id: v.id("billMigrationItems"),
  _creationTime: v.number(),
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
  sourcePaydayKey: v.optional(v.string()),
  decision: v.union(v.null(), decisionSummaryValidator),
});

const getMigrationStatusArgs = {};
export const getMigrationStatus = {
  args: getMigrationStatusArgs,
  returns: v.union(
    v.null(),
    v.object({
      status: billRolloutStatusValidator,
      phase: v.union(v.null(), billMigrationPhaseValidator),
      effectiveDate: v.union(v.null(), v.string()),
      provisionalCount: v.number(),
      unresolvedProvisionalCount: v.number(),
      provisionalTotalCents: v.int64(),
      verifiedCommitmentCents: v.int64(),
      estimatesIncomplete: v.boolean(),
      canReview: v.boolean(),
      readyToActivate: v.boolean(),
      pauseReason: v.union(v.null(), v.string()),
    }),
  ),
  handler: async (ctx: QueryCtx) => {
    const { household } = await requireHouseholdMember(ctx);
    const rollout = await getRolloutByHousehold(ctx, household._id);
    if (!rollout) return null;
    const account = await getAccountByHousehold(ctx, household._id);
    const meta = await getMigrationMeta(ctx, household._id);

    const unresolvedProvisionalCount = rollout.unresolvedProvisionalCount ?? 0;
    const provisionalCount = rollout.provisionalCount ?? 0;
    const provisionalTotalCents = rollout.provisionalTotalCents ?? 0n;
    const verifiedCommitmentCents =
      rollout.verifiedCommitmentCents ?? rollout.verified?.verifiedCommitmentCents ?? 0n;
    const estimatesIncomplete =
      rollout.status === "migrating" ||
      unresolvedProvisionalCount > 0 ||
      rollout.estimatesIncomplete === true;

    const verificationFresh = account !== null && isVerificationFreshForReview(rollout, account);
    const canInlineVerifyOnActivate =
      account !== null &&
      rollout.status === "review" &&
      rollout.phase === "complete" &&
      rollout.verifyWork === undefined &&
      rollout.verified?.ok === true &&
      isAccountMatchingVerification(account, rollout.verified) &&
      isBaselineMatchingAccount(account, rollout.baseline) &&
      estimatedVerificationWork(rollout, meta) <= DEFAULT_BATCH_SIZE;

    return {
      status: rollout.status,
      phase: rollout.phase ?? null,
      effectiveDate: rollout.effectiveDate ?? null,
      provisionalCount,
      unresolvedProvisionalCount,
      provisionalTotalCents,
      verifiedCommitmentCents,
      estimatesIncomplete,
      canReview: rollout.status === "review",
      readyToActivate:
        rollout.status === "review" &&
        rollout.phase === "complete" &&
        unresolvedProvisionalCount === 0 &&
        rollout.verified?.ok === true &&
        (verificationFresh || canInlineVerifyOnActivate),
      pauseReason: rollout.pauseReason ?? null,
    };
  },
};

const listProvisionalItemsArgs = {
  paginationOpts: paginationOptsValidator,
  reviewStatus: v.optional(v.union(v.literal("pending"), v.literal("resolved"))),
};
export const listProvisionalItems = {
  args: listProvisionalItemsArgs,
  returns: paginationResultValidator(provisionalItemValidator),
  handler: async (ctx: QueryCtx, args: ObjectType<typeof listProvisionalItemsArgs>) => {
    const { household } = await requireHouseholdMember(ctx);
    const rollout = await getRolloutByHousehold(ctx, household._id);
    if (!rollout || rollout.status === "migrating") {
      throw new Error("Migration review is not available for this household");
    }

    const result = args.reviewStatus
      ? await ctx.db
          .query("billMigrationItems")
          .withIndex("by_householdId_and_reviewStatus", (q) =>
            q.eq("householdId", household._id).eq("reviewStatus", args.reviewStatus!),
          )
          .paginate(args.paginationOpts)
      : await ctx.db
          .query("billMigrationItems")
          .withIndex("by_householdId_and_classification", (q) =>
            q.eq("householdId", household._id).eq("classification", "provisional"),
          )
          .paginate(args.paginationOpts);

    const page = await Promise.all(
      result.page.map(async (item) => {
        const decisionDoc = item.decisionId
          ? await ctx.db.get("billMigrationReviewDecisions", item.decisionId)
          : null;
        return {
          _id: item._id,
          _creationTime: item._creationTime,
          sourceKind: item.sourceKind,
          sourceId: item.sourceId,
          seriesId: item.seriesId,
          classification: item.classification,
          ambiguityReasons: item.ambiguityReasons,
          reviewStatus: item.reviewStatus,
          verifiedStartSlot: item.verifiedStartSlot,
          excludedFromForecast: item.excludedFromForecast,
          reimbursement: item.reimbursement,
          matchedSeriesId: item.matchedSeriesId,
          matchedPaydayKey: item.matchedPaydayKey,
          sourceName: item.sourceName,
          sourceDate: item.sourceDate,
          sourceAmountCents: item.sourceAmountCents,
          provisionalAmountCents: item.provisionalAmountCents,
          sourceFrequency: item.sourceFrequency,
          sourceMonth: item.sourceMonth,
          sourcePaydayKey: item.sourcePaydayKey,
          decision: decisionDoc
            ? {
                _id: decisionDoc._id,
                decision: decisionDoc.decision,
                verifiedStartSlot: decisionDoc.verifiedStartSlot,
                reimbursement: decisionDoc.reimbursement,
                matchedSeriesId: decisionDoc.matchedSeriesId,
                matchedPaydayKey: decisionDoc.matchedPaydayKey,
                notes: decisionDoc.notes,
                decidedBy: decisionDoc.decidedBy,
                decidedAt: decisionDoc.decidedAt,
              }
            : null,
        };
      }),
    );

    return {
      ...result,
      page,
    };
  },
};

/**
 * A matched payment is already in the balance, so its occurrence must not be reserved again.
 * The forecast can only consume occurrences in order from the series start, so matches must
 * form an unbroken run from there. The series is reviewed first, which fixes that start:
 * no later decision can move it, whatever order the household works in.
 */
async function checkPendingMatch(
  ctx: MutationCtx,
  item: Doc<"billMigrationItems">,
  plan: Doc<"billPlans">,
  date: string,
): Promise<Doc<"billMigrationItems">> {
  const series = await findMigrationItem(ctx, item.householdId, "plan", plan._id);
  const source = series && reviewedSchedule(series);
  if (
    !series ||
    !source ||
    series.sourceRevision !== plan.revision ||
    (series.sourceFingerprint !== undefined && series.sourceFingerprint !== fingerprintPlan(plan))
  ) {
    throw new Error("Series changed since migration");
  }
  if (series.reviewStatus === "pending") {
    throw new Error("Review the series before matching a payment to it");
  }
  if (plan.closed || series.excludedFromForecast) {
    throw new Error("Series is not in the forecast");
  }
  if (series.sourceAmountCents < 0n !== item.sourceAmountCents < 0n) {
    throw new Error("Pending entry and series move money in opposite directions");
  }
  const occurrence = occurrenceOn(source, date);
  if (!occurrence) throw new Error("Date is not an occurrence of this series");

  const existingMatches = await ctx.db
    .query("billMigrationItems")
    .withIndex("by_householdId_and_matchedSeriesId", (q) =>
      q.eq("householdId", item.householdId).eq("matchedSeriesId", plan._id),
    )
    .take(MAX_MATCHES_PER_SERIES + 1);
  if (existingMatches.length > MAX_MATCHES_PER_SERIES) {
    throw new Error("Too many pending matches for series");
  }

  const taken = new Set<number>();
  for (const other of existingMatches) {
    if (other._id === item._id || other.sourceKind !== "pending") continue;
    if (other.excludedFromForecast || !other.verifiedStartSlot) continue;
    // A hold settled before this rehearsal no longer claims an occurrence.
    const pendingId = ctx.db.normalizeId("billPending", other.sourceId);
    if (!pendingId || !(await ctx.db.get("billPending", pendingId))) continue;
    const match = occurrenceOn(source, other.verifiedStartSlot);
    if (match) taken.add(match.slot);
  }
  if (taken.has(occurrence.slot)) {
    throw new Error("Another pending entry already matches this occurrence");
  }
  const start = series.verifiedStartSlot
    ? firstOccurrence(source, series.verifiedStartSlot)
    : { slot: 0 };
  let next = start?.slot ?? 0;
  while (taken.has(next)) next++;
  if (occurrence.slot !== next) {
    throw new Error("Match the earliest unpaid occurrence of this series first");
  }
  return series;
}

function decisionMatches(
  existing: Doc<"billMigrationReviewDecisions">,
  args: {
    decision: MigrationDecision;
    verifiedStartSlot?: string;
    reimbursement?: boolean;
    matchedSeriesId?: Id<"billPlans">;
    matchedPaydayKey?: string;
    notes?: string;
  },
): boolean {
  return (
    existing.decision === args.decision &&
    existing.verifiedStartSlot === args.verifiedStartSlot &&
    existing.reimbursement === args.reimbursement &&
    existing.matchedSeriesId === args.matchedSeriesId &&
    existing.matchedPaydayKey === args.matchedPaydayKey &&
    existing.notes === args.notes
  );
}

const submitProvisionalReviewArgs = {
  sourceKind: billMigrationSourceKindValidator,
  sourceId: v.string(),
  decision: billMigrationDecisionValidator,
  verifiedStartSlot: v.optional(v.string()),
  reimbursement: v.optional(v.boolean()),
  matchedSeriesId: v.optional(v.id("billPlans")),
  matchedPaydayKey: v.optional(v.string()),
  notes: v.optional(v.string()),
  requestId: v.optional(v.string()),
};
export const submitProvisionalReview = {
  args: submitProvisionalReviewArgs,
  returns: v.object({
    decisionId: v.id("billMigrationReviewDecisions"),
    idempotent: v.boolean(),
    unresolvedProvisionalCount: v.number(),
    provisionalTotalCents: v.int64(),
    verifiedCommitmentCents: v.int64(),
    estimatesIncomplete: v.boolean(),
  }),
  handler: async (ctx: MutationCtx, args: ObjectType<typeof submitProvisionalReviewArgs>) => {
    const { user, household } = await requireHouseholdMember(ctx);
    const rollout = await getRolloutByHousehold(ctx, household._id);
    if (!rollout) throw new Error("Migration review is not enabled for this household");
    if (rollout.status === "migrating") throw new Error("Migration is still in progress");
    if (rollout.status === "active") throw new Error("Migration rollout is already active");
    if (rollout.status === "paused") throw new Error("Migration rollout is paused");

    if (args.requestId !== undefined) {
      if (!args.requestId || args.requestId.length > MAX_REQUEST_ID_LENGTH) {
        throw new Error("Invalid request ID");
      }
    }

    const item = await findMigrationItem(ctx, household._id, args.sourceKind, args.sourceId);
    if (!item) throw new Error("Provisional item not found");
    if (item.classification !== "provisional") {
      throw new Error("Item does not require review");
    }

    const currentVerifiedCommitmentCents =
      rollout.verifiedCommitmentCents ?? rollout.verified?.verifiedCommitmentCents ?? 0n;

    const existingDecision = await findActiveDecision(
      ctx,
      household._id,
      args.sourceKind,
      args.sourceId,
    );

    if (args.requestId !== undefined) {
      const priorByRequest = await ctx.db
        .query("billMigrationReviewDecisions")
        .withIndex("by_householdId_and_requestId", (q) =>
          q.eq("householdId", household._id).eq("requestId", args.requestId!),
        )
        .first();
      if (priorByRequest) {
        if (
          existingDecision &&
          priorByRequest._id === existingDecision._id &&
          item.reviewStatus === "resolved" &&
          item.decisionId === existingDecision._id &&
          decisionMatches(existingDecision, args)
        ) {
          return {
            decisionId: existingDecision._id,
            idempotent: true,
            unresolvedProvisionalCount: rollout.unresolvedProvisionalCount ?? 0,
            provisionalTotalCents: rollout.provisionalTotalCents ?? 0n,
            verifiedCommitmentCents: currentVerifiedCommitmentCents,
            estimatesIncomplete: rollout.estimatesIncomplete ?? false,
          };
        }
        throw new Error("Request ID reused with different decision");
      }
    }

    const replacingStaleDecision =
      existingDecision !== null &&
      item.reviewStatus === "pending" &&
      item.staleDecisionId === existingDecision._id;

    if (existingDecision && !replacingStaleDecision) {
      if (decisionMatches(existingDecision, args)) {
        return {
          decisionId: existingDecision._id,
          idempotent: true,
          unresolvedProvisionalCount: rollout.unresolvedProvisionalCount ?? 0,
          provisionalTotalCents: rollout.provisionalTotalCents ?? 0n,
          verifiedCommitmentCents: currentVerifiedCommitmentCents,
          estimatesIncomplete: rollout.estimatesIncomplete ?? false,
        };
      }
      throw new Error("Item has already been reviewed");
    }

    const live = await loadLiveSource(ctx, household._id, args.sourceKind, args.sourceId);
    if (!live.exists || !live.fingerprint) {
      throw new Error("Source row no longer exists; re-run migration before reviewing");
    }
    if (item.sourceFingerprint !== undefined && item.sourceFingerprint !== live.fingerprint) {
      throw new Error("Source row changed since migration; re-run migration before reviewing");
    }

    validateDecisionPayload(item, rollout.effectiveDate, args);

    let matchedSeriesItem: Doc<"billMigrationItems"> | null = null;
    let targetFingerprint: string | undefined;
    let matchedSeriesWasCovered = false;

    if (args.matchedSeriesId) {
      const plan = await requireHouseholdDoc(
        ctx,
        "billPlans",
        args.matchedSeriesId,
        household._id,
        "Series not found",
      );
      matchedSeriesItem = await checkPendingMatch(ctx, item, plan, args.verifiedStartSlot!);
      targetFingerprint = fingerprintPlan(plan);
      if (matchedSeriesItem.sourceFrequency === "Never") {
        matchedSeriesWasCovered = await isOneOffPlanFullyCovered(
          ctx,
          household._id,
          matchedSeriesItem,
        );
      }
    }

    if (args.matchedPaydayKey) {
      const payday = await ctx.db
        .query("billPaydays")
        .withIndex("by_household_and_key", (q) =>
          q.eq("householdId", household._id).eq("key", args.matchedPaydayKey!),
        )
        .unique();
      if (!payday) throw new Error("Payday not found");
      targetFingerprint = fingerprintPayday(payday);
    }

    const now = Date.now();
    const decisionId = await ctx.db.insert("billMigrationReviewDecisions", {
      householdId: household._id,
      sourceKind: args.sourceKind,
      sourceId: args.sourceId,
      seriesId: item.seriesId,
      decision: args.decision,
      verifiedStartSlot: args.verifiedStartSlot,
      reimbursement: args.reimbursement,
      matchedSeriesId: args.matchedSeriesId,
      matchedPaydayKey: args.matchedPaydayKey,
      notes: args.notes,
      decidedBy: user._id,
      decidedAt: now,
      requestId: args.requestId,
      sourceFingerprint: live.fingerprint,
      targetFingerprint,
      supersedesDecisionId: replacingStaleDecision ? existingDecision._id : undefined,
    });

    if (replacingStaleDecision) {
      await ctx.db.patch("billMigrationReviewDecisions", existingDecision._id, {
        supersededAt: now,
        supersededBy: decisionId,
      });
    }

    await adjustMigrationMeta(ctx, household._id, 0, 1, now);

    const nextExcluded =
      args.decision === "exclude_from_forecast" ||
      (item.sourceKind === "plan" && args.reimbursement === true);
    const nextReimbursement = args.reimbursement ?? item.reimbursement;
    const previousCommitment = itemCommitmentCents(item);

    await ctx.db.patch("billMigrationItems", item._id, {
      reviewStatus: "resolved",
      verifiedStartSlot: args.verifiedStartSlot,
      excludedFromForecast: nextExcluded,
      reimbursement: nextReimbursement,
      matchedSeriesId: args.matchedSeriesId,
      matchedPaydayKey: args.matchedPaydayKey,
      provisionalAmountCents: 0n,
      sourceFingerprint: live.fingerprint,
      decisionId,
      staleDecisionId: undefined,
      updatedAt: now,
    });

    const updatedItem: Doc<"billMigrationItems"> = {
      ...item,
      reviewStatus: "resolved",
      verifiedStartSlot: args.verifiedStartSlot,
      excludedFromForecast: nextExcluded,
      reimbursement: nextReimbursement,
      matchedSeriesId: args.matchedSeriesId,
      matchedPaydayKey: args.matchedPaydayKey,
      provisionalAmountCents: 0n,
      sourceFingerprint: live.fingerprint,
      decisionId,
      staleDecisionId: undefined,
      updatedAt: now,
    };

    let nextCommitmentDelta = itemCommitmentCents(updatedItem) - previousCommitment;

    // Matching a pending payment to the sole occurrence of a one-off bill fully covers it,
    // so the one-off no longer contributes to verified commitments.
    if (
      matchedSeriesItem &&
      matchedSeriesItem.sourceFrequency === "Never" &&
      !matchedSeriesWasCovered
    ) {
      const nowCovered = await isOneOffPlanFullyCovered(ctx, household._id, matchedSeriesItem);
      if (nowCovered) {
        nextCommitmentDelta -= itemCommitmentCents(matchedSeriesItem);
      }
    }

    const unresolvedProvisionalCount = Math.max(0, (rollout.unresolvedProvisionalCount ?? 1) - 1);
    const provisionalTotalCents = checkInt64(
      (rollout.provisionalTotalCents ?? item.provisionalAmountCents) - item.provisionalAmountCents,
      "Provisional total out of range",
    );
    const verifiedCommitmentCents = checkInt64(
      currentVerifiedCommitmentCents + nextCommitmentDelta,
      "Verified commitment total out of range",
    );
    const estimatesIncomplete = unresolvedProvisionalCount > 0;

    // Bump decisionVersion and persist running totals without mutating rollout.verified so
    // stale verification checks detect decision changes.
    await ctx.db.patch("billRollouts", rollout._id, {
      unresolvedProvisionalCount,
      provisionalTotalCents: provisionalTotalCents < 0n ? 0n : provisionalTotalCents,
      verifiedCommitmentCents,
      decisionVersion: (rollout.decisionVersion ?? 0) + 1,
      estimatesIncomplete,
      verifyWork: undefined,
      updatedAt: now,
    });

    return {
      decisionId,
      idempotent: false,
      unresolvedProvisionalCount,
      provisionalTotalCents: provisionalTotalCents < 0n ? 0n : provisionalTotalCents,
      verifiedCommitmentCents,
      estimatesIncomplete,
    };
  },
};
