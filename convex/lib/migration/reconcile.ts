import { type Doc, type Id } from "../../_generated/dataModel";
import { type MutationCtx, type QueryCtx } from "../../_generated/server";
import { firstOccurrence, occurrenceOn, reviewedSchedule } from "../billSeries";
import { legacyPaydayDate } from "../../../shared/utils/paydays";
import {
  type AmbiguityReason,
  absBigInt,
  adjustMigrationMeta,
  findActiveDecision,
  findMigrationItem,
} from "./shared";
import {
  fingerprintPlan,
  fingerprintPending,
  fingerprintPayday,
  fingerprintActivity,
  withStaleReason,
  decisionMatchesSourceFingerprint,
} from "./sources";
import { isPayloadValidForItem } from "./decisions";

function classifyPlanAmbiguities(plan: Doc<"billPlans">, effectiveDate: string): AmbiguityReason[] {
  if (plan.closed) return [];
  const reasons: AmbiguityReason[] = [];
  if (!plan.date) {
    reasons.push("undated_plan");
  } else if (plan.date < effectiveDate) {
    reasons.push("past_due_plan");
  }
  if (plan.amount > 0n && !plan.payday && plan.reimbursement === undefined) {
    reasons.push("implicit_reimbursement");
  }
  if (
    plan.frequency === "Twice monthly" &&
    (!plan.secondDay ||
      !Number.isInteger(plan.secondDay) ||
      plan.secondDay <= plan.anchor ||
      plan.secondDay > 31 ||
      plan.anchor > 27)
  ) {
    reasons.push("invalid_second_day");
  }
  return reasons;
}

async function upsertMigrationItem(
  ctx: MutationCtx,
  item: Omit<Doc<"billMigrationItems">, "_id" | "_creationTime">,
): Promise<Id<"billMigrationItems">> {
  const existing = await findMigrationItem(ctx, item.householdId, item.sourceKind, item.sourceId);
  if (existing) {
    await ctx.db.replace("billMigrationItems", existing._id, {
      ...item,
      migratedAt: existing.migratedAt,
    });
    return existing._id;
  }
  const id = await ctx.db.insert("billMigrationItems", item);
  await adjustMigrationMeta(ctx, item.householdId, 1, 0, item.updatedAt);
  return id;
}

export async function reconcilePlan(
  ctx: MutationCtx,
  householdId: Id<"households">,
  plan: Doc<"billPlans">,
  effectiveDate: string,
  now: number,
): Promise<void> {
  const sourceId = String(plan._id);
  const sourceFingerprint = fingerprintPlan(plan);
  const baseReasons = classifyPlanAmbiguities(plan, effectiveDate);
  const decision = await findActiveDecision(ctx, householdId, "plan", sourceId);

  const candidateItem = {
    sourceKind: "plan" as const,
    sourceDate: plan.date,
    sourceMonth: plan.month,
    sourceFrequency: plan.frequency,
    sourceAmountCents: plan.amount,
    sourcePaydayFlag: plan.payday,
    ambiguityReasons: baseReasons,
  };

  const decisionValid =
    decision !== null &&
    decisionMatchesSourceFingerprint(decision, sourceFingerprint) &&
    isPayloadValidForItem(candidateItem, effectiveDate, decision);

  const staleDecision = decision !== null && !decisionValid ? decision : null;
  const ambiguityReasons = staleDecision ? withStaleReason(baseReasons) : baseReasons;
  const isProvisional = ambiguityReasons.length > 0 || decision !== null;

  let reviewStatus: "not_required" | "pending" | "resolved";
  let verifiedStartSlot: string | undefined;
  let excludedFromForecast: boolean;
  let reimbursement = plan.reimbursement;
  let provisionalAmountCents = 0n;
  let decisionId: Id<"billMigrationReviewDecisions"> | undefined;
  let staleDecisionId: Id<"billMigrationReviewDecisions"> | undefined;

  if (decision && decisionValid) {
    reviewStatus = "resolved";
    decisionId = decision._id;
    verifiedStartSlot = decision.verifiedStartSlot;
    reimbursement = decision.reimbursement ?? plan.reimbursement;
    excludedFromForecast = decision.decision === "exclude_from_forecast" || reimbursement === true;
    provisionalAmountCents = 0n;
  } else if (ambiguityReasons.length > 0) {
    reviewStatus = "pending";
    staleDecisionId = staleDecision?._id;
    // Never invent a start slot or inherit stale decisions before review.
    verifiedStartSlot = undefined;
    excludedFromForecast = false;
    provisionalAmountCents = absBigInt(plan.amount);
  } else {
    reviewStatus = "not_required";
    verifiedStartSlot = plan.closed ? undefined : plan.date;
    excludedFromForecast = Boolean(plan.closed) || Boolean(plan.reimbursement);
    provisionalAmountCents = 0n;
  }

  await upsertMigrationItem(ctx, {
    householdId,
    sourceKind: "plan",
    sourceId,
    seriesId: plan._id,
    classification: isProvisional ? "provisional" : "verified",
    ambiguityReasons,
    reviewStatus,
    verifiedStartSlot,
    excludedFromForecast,
    reimbursement,
    sourceName: plan.name,
    sourceDate: plan.date,
    sourceAmountCents: plan.amount,
    provisionalAmountCents,
    sourceFrequency: plan.frequency,
    sourceMonth: plan.month,
    sourceAnchor: plan.anchor,
    sourceSecondDay: plan.secondDay,
    sourcePeriod: plan.period,
    sourcePaydayFlag: plan.payday,
    sourceRevision: plan.revision,
    sourceFingerprint,
    decisionId,
    staleDecisionId,
    migratedAt: now,
    updatedAt: now,
  });
}

async function isSavedPendingMatchEligible(
  ctx: MutationCtx,
  householdId: Id<"households">,
  pending: Doc<"billPending">,
  decision: Doc<"billMigrationReviewDecisions">,
): Promise<boolean> {
  if (!decision.matchedSeriesId || !decision.verifiedStartSlot) return false;
  const plan = await ctx.db.get("billPlans", decision.matchedSeriesId);
  if (!plan || plan.householdId !== householdId || plan.closed) return false;
  if (
    decision.targetFingerprint !== undefined &&
    decision.targetFingerprint !== fingerprintPlan(plan)
  ) {
    return false;
  }
  const series = await findMigrationItem(ctx, householdId, "plan", String(plan._id));
  const source = series && reviewedSchedule(series);
  if (
    !series ||
    !source ||
    series.reviewStatus === "pending" ||
    series.excludedFromForecast ||
    series.sourceRevision !== plan.revision ||
    (series.sourceFingerprint !== undefined && series.sourceFingerprint !== fingerprintPlan(plan))
  ) {
    return false;
  }
  if (series.sourceAmountCents < 0n !== pending.amount < 0n) return false;
  const occurrence = occurrenceOn(source, decision.verifiedStartSlot);
  if (!occurrence) return false;
  const start = series.verifiedStartSlot
    ? firstOccurrence(source, series.verifiedStartSlot)
    : { slot: 0 };
  if (!start || occurrence.slot < start.slot) return false;
  return true;
}

export async function reconcilePending(
  ctx: MutationCtx,
  householdId: Id<"households">,
  pending: Doc<"billPending">,
  effectiveDate: string,
  now: number,
): Promise<void> {
  const sourceId = String(pending._id);
  const sourceFingerprint = fingerprintPending(pending);
  const baseReasons: AmbiguityReason[] = ["unlinked_pending"];
  const decision = await findActiveDecision(ctx, householdId, "pending", sourceId);

  const candidateItem = {
    sourceKind: "pending" as const,
    sourceDate: pending.date,
    sourceMonth: undefined,
    sourceFrequency: undefined,
    sourceAmountCents: pending.amount,
    sourcePaydayFlag: undefined,
    ambiguityReasons: baseReasons,
  };

  let decisionValid =
    decision !== null &&
    decisionMatchesSourceFingerprint(decision, sourceFingerprint) &&
    isPayloadValidForItem(candidateItem, effectiveDate, decision);

  if (decision && decisionValid && decision.decision === "match_pending_to_series") {
    decisionValid = await isSavedPendingMatchEligible(ctx, householdId, pending, decision);
  }

  const staleDecision = decision !== null && !decisionValid ? decision : null;
  const ambiguityReasons = staleDecision ? withStaleReason(baseReasons) : baseReasons;

  let reviewStatus: "pending" | "resolved" = "pending";
  let verifiedStartSlot: string | undefined;
  let excludedFromForecast = false;
  let matchedSeriesId: Id<"billPlans"> | undefined;
  let provisionalAmountCents = absBigInt(pending.amount);
  let decisionId: Id<"billMigrationReviewDecisions"> | undefined;
  let staleDecisionId: Id<"billMigrationReviewDecisions"> | undefined;

  if (decision && decisionValid) {
    reviewStatus = "resolved";
    decisionId = decision._id;
    verifiedStartSlot = decision.verifiedStartSlot;
    matchedSeriesId = decision.matchedSeriesId;
    excludedFromForecast = decision.decision === "exclude_from_forecast";
    provisionalAmountCents = 0n;
  } else if (staleDecision) {
    staleDecisionId = staleDecision._id;
  }

  await upsertMigrationItem(ctx, {
    householdId,
    sourceKind: "pending",
    sourceId,
    classification: "provisional",
    ambiguityReasons,
    reviewStatus,
    verifiedStartSlot,
    excludedFromForecast,
    matchedSeriesId,
    sourceName: pending.name,
    sourceDate: pending.date,
    sourceAmountCents: pending.amount,
    provisionalAmountCents,
    sourceFingerprint,
    decisionId,
    staleDecisionId,
    migratedAt: now,
    updatedAt: now,
  });
}

export async function reconcilePayday(
  ctx: MutationCtx,
  householdId: Id<"households">,
  payday: Doc<"billPaydays">,
  effectiveDate: string,
  now: number,
): Promise<void> {
  const sourceId = String(payday._id);
  const sourceFingerprint = fingerprintPayday(payday);
  const baseReasons: AmbiguityReason[] =
    payday.amount === undefined && payday.date < effectiveDate
      ? ["overdue_unconfirmed_payday"]
      : [];
  const decision = await findActiveDecision(ctx, householdId, "payday", sourceId);

  const candidateItem = {
    sourceKind: "payday" as const,
    sourceDate: payday.date,
    sourceMonth: undefined,
    sourceFrequency: undefined,
    sourceAmountCents: payday.amount ?? 0n,
    sourcePaydayFlag: undefined,
    ambiguityReasons: baseReasons,
  };

  const decisionValid =
    decision !== null &&
    decisionMatchesSourceFingerprint(decision, sourceFingerprint) &&
    isPayloadValidForItem(candidateItem, effectiveDate, decision);

  const staleDecision = decision !== null && !decisionValid ? decision : null;
  const ambiguityReasons = staleDecision ? withStaleReason(baseReasons) : baseReasons;
  const isProvisional = ambiguityReasons.length > 0 || decision !== null;

  let reviewStatus: "not_required" | "pending" | "resolved";
  let verifiedStartSlot: string | undefined;
  let excludedFromForecast: boolean;
  let decisionId: Id<"billMigrationReviewDecisions"> | undefined;
  let staleDecisionId: Id<"billMigrationReviewDecisions"> | undefined;

  if (decision && decisionValid) {
    reviewStatus = "resolved";
    decisionId = decision._id;
    verifiedStartSlot = decision.verifiedStartSlot;
    excludedFromForecast = decision.decision === "exclude_from_forecast";
  } else if (ambiguityReasons.length > 0) {
    reviewStatus = "pending";
    staleDecisionId = staleDecision?._id;
    // Overdue unconfirmed deposits are never invented or counted as verified funds.
    verifiedStartSlot = undefined;
    excludedFromForecast = true;
  } else {
    reviewStatus = "not_required";
    verifiedStartSlot = payday.date;
    excludedFromForecast = false;
  }

  await upsertMigrationItem(ctx, {
    householdId,
    sourceKind: "payday",
    sourceId,
    classification: isProvisional ? "provisional" : "verified",
    ambiguityReasons,
    reviewStatus,
    verifiedStartSlot,
    excludedFromForecast,
    sourceName: `Payday ${payday.key}`,
    sourceDate: payday.date,
    sourceAmountCents: payday.amount ?? 0n,
    provisionalAmountCents: 0n,
    sourcePaydayKey: payday.key,
    sourceFingerprint,
    decisionId,
    staleDecisionId,
    migratedAt: now,
    updatedAt: now,
  });
}

async function matchLegacyPaydayActivity(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
  entry: Doc<"billActivity">,
): Promise<{ ambiguous: boolean; matchedPaydayKey?: string }> {
  if (entry.paydayKey) {
    return { ambiguous: false, matchedPaydayKey: entry.paydayKey };
  }
  const legacyDate = legacyPaydayDate(entry);
  if (!legacyDate) {
    return { ambiguous: false };
  }
  const month = legacyDate.slice(0, 7);
  const matches: Doc<"billPaydays">[] = [];
  for (const period of ["1", "2"] as const) {
    const key = `${month}-${period}`;
    const candidate = await ctx.db
      .query("billPaydays")
      .withIndex("by_household_and_key", (q) => q.eq("householdId", householdId).eq("key", key))
      .unique();
    if (candidate && candidate.date === legacyDate && candidate.amount === entry.amount) {
      matches.push(candidate);
    }
  }
  if (matches.length === 1) {
    return { ambiguous: false, matchedPaydayKey: matches[0]!.key };
  }
  return { ambiguous: true };
}

export async function reconcileActivity(
  ctx: MutationCtx,
  householdId: Id<"households">,
  entry: Doc<"billActivity">,
  effectiveDate: string,
  now: number,
): Promise<void> {
  const sourceId = String(entry._id);
  const sourceFingerprint = fingerprintActivity(entry);
  const match = await matchLegacyPaydayActivity(ctx, householdId, entry);
  const baseReasons: AmbiguityReason[] = match.ambiguous ? ["unmatched_payday_activity"] : [];
  const decision = await findActiveDecision(ctx, householdId, "activity", sourceId);

  const candidateItem = {
    sourceKind: "activity" as const,
    sourceDate: entry.date,
    sourceMonth: undefined,
    sourceFrequency: undefined,
    sourceAmountCents: entry.amount,
    sourcePaydayFlag: undefined,
    ambiguityReasons: baseReasons,
  };

  let decisionValid =
    decision !== null &&
    decisionMatchesSourceFingerprint(decision, sourceFingerprint) &&
    isPayloadValidForItem(candidateItem, effectiveDate, decision);

  if (decision && decisionValid && decision.decision === "confirm_payday_link") {
    const targetPayday = decision.matchedPaydayKey
      ? await ctx.db
          .query("billPaydays")
          .withIndex("by_household_and_key", (q) =>
            q.eq("householdId", householdId).eq("key", decision.matchedPaydayKey!),
          )
          .unique()
      : null;
    if (
      !targetPayday ||
      (decision.targetFingerprint !== undefined &&
        decision.targetFingerprint !== fingerprintPayday(targetPayday))
    ) {
      decisionValid = false;
    }
  }

  const staleDecision = decision !== null && !decisionValid ? decision : null;
  const ambiguityReasons = staleDecision ? withStaleReason(baseReasons) : baseReasons;
  const isProvisional = ambiguityReasons.length > 0 || decision !== null;

  let reviewStatus: "not_required" | "pending" | "resolved";
  let matchedPaydayKey = match.matchedPaydayKey;
  let provisionalAmountCents = 0n;
  let decisionId: Id<"billMigrationReviewDecisions"> | undefined;
  let staleDecisionId: Id<"billMigrationReviewDecisions"> | undefined;

  if (decision && decisionValid) {
    reviewStatus = "resolved";
    decisionId = decision._id;
    matchedPaydayKey = decision.matchedPaydayKey;
    provisionalAmountCents = 0n;
  } else if (ambiguityReasons.length > 0) {
    reviewStatus = "pending";
    staleDecisionId = staleDecision?._id;
    provisionalAmountCents = absBigInt(entry.amount);
  } else {
    reviewStatus = "not_required";
    provisionalAmountCents = 0n;
  }

  await upsertMigrationItem(ctx, {
    householdId,
    sourceKind: "activity",
    sourceId,
    classification: isProvisional ? "provisional" : "verified",
    ambiguityReasons,
    reviewStatus,
    excludedFromForecast: false,
    matchedPaydayKey,
    sourceName: entry.name,
    sourceDate: entry.date,
    sourceAmountCents: entry.amount,
    provisionalAmountCents,
    sourcePaydayKey: entry.paydayKey,
    sourceRevision: entry.revision,
    sourceIncluded: entry.included,
    sourceFingerprint,
    decisionId,
    staleDecisionId,
    migratedAt: now,
    updatedAt: now,
  });
}
