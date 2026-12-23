import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { firstOccurrence, occurrenceOn, reviewedSchedule } from "./lib/billSeries";
import { requireHouseholdDoc, requireHouseholdMember } from "./lib/household_access";
import {
  billMigrationAmbiguityReasonValidator,
  billMigrationBaselineWorkValidator,
  billMigrationClassificationValidator,
  billMigrationDecisionValidator,
  billMigrationPhaseValidator,
  billMigrationReviewStatusValidator,
  billMigrationSnapshotValidator,
  billMigrationSourceKindValidator,
  billMigrationVerificationValidator,
  billMigrationVerifyStepValidator,
  billMigrationVerifyWorkValidator,
  billRolloutFields,
  billRolloutStatusValidator,
} from "./lib/migrationTables";
import { getEffectiveTimeZone } from "../shared/utils/household-time-zone";
import { addLocalDays, getLocalDateKey } from "../shared/utils/local-date";

const DEFAULT_BATCH_SIZE = 50;
const MAX_BATCH_SIZE = 200;
const MAX_NOTES_LENGTH = 500;
const MAX_REQUEST_ID_LENGTH = 100;
const MAX_VERIFICATION_ISSUES = 25;
const MAX_MATCHES_PER_SERIES = 500;

type AmbiguityReason = Infer<typeof billMigrationAmbiguityReasonValidator>;
type SourceKind = Infer<typeof billMigrationSourceKindValidator>;
type MigrationDecision = Infer<typeof billMigrationDecisionValidator>;
type MigrationSnapshot = Infer<typeof billMigrationSnapshotValidator>;
type MigrationVerification = Infer<typeof billMigrationVerificationValidator>;
type RolloutPhase = Infer<typeof billMigrationPhaseValidator>;
type BaselineWork = Infer<typeof billMigrationBaselineWorkValidator>;
type VerifyWork = Infer<typeof billMigrationVerifyWorkValidator>;
type VerifyStep = Infer<typeof billMigrationVerifyStepValidator>;

const PAYDAY_KEY_PATTERN = /^20\d\d-(0[1-9]|1[012])-[12]$/;

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function checkDate(date: string): void {
  if (!/^20\d\d-\d\d-\d\d$/.test(date) || addLocalDays(date, 0) !== date) {
    throw new Error("Invalid date");
  }
}

function checkInt64(value: bigint, message: string): bigint {
  if (BigInt.asIntN(64, value) !== value) {
    throw new Error(message);
  }
  return value;
}

function accountVersionOf(account: Doc<"billAccounts">): number {
  return account.version ?? 0;
}

function localToday(household: Doc<"households">, now: number): string {
  return getLocalDateKey(now, getEffectiveTimeZone(household, now));
}

// Mirrors convex/bills.ts legacyPaydayDate without mutating original activity rows.
function legacyPaydayDate(item: Doc<"billActivity">): string | undefined {
  if (item.revision !== undefined || item.name !== "Payday deposit" || item.amount <= 0n) {
    return undefined;
  }
  return /^Payday · (20\d\d-\d\d-\d\d)$/.exec(item.notes)?.[1];
}

function validateBatchSize(batchSize: number | undefined): number {
  const size = batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(size) || size < 1 || size > MAX_BATCH_SIZE) {
    throw new Error("Invalid batch size");
  }
  return size;
}

function pushIssue(issues: string[], message: string): void {
  if (issues.length >= MAX_VERIFICATION_ISSUES) return;
  if (!issues.includes(message)) {
    issues.push(message);
  }
}

function serializeFingerprint(payload: Record<string, unknown>): string {
  return JSON.stringify(payload, (_key, value: unknown) =>
    typeof value === "bigint" ? `${value}n` : value,
  );
}

function fingerprintPlan(plan: Doc<"billPlans">): string {
  return serializeFingerprint({
    kind: "plan",
    name: plan.name,
    notes: plan.notes,
    amount: plan.amount,
    date: plan.date,
    frequency: plan.frequency,
    payday: plan.payday,
    month: plan.month,
    anchor: plan.anchor,
    secondDay: plan.secondDay ?? null,
    period: plan.period ?? null,
    reimbursement: plan.reimbursement ?? null,
    closed: plan.closed ?? false,
    revision: plan.revision,
  });
}

function fingerprintPending(pending: Doc<"billPending">): string {
  return serializeFingerprint({
    kind: "pending",
    name: pending.name,
    date: pending.date,
    amount: pending.amount,
  });
}

function fingerprintPayday(payday: Doc<"billPaydays">): string {
  return serializeFingerprint({
    kind: "payday",
    key: payday.key,
    date: payday.date,
    amount: payday.amount ?? null,
  });
}

function fingerprintActivity(entry: Doc<"billActivity">): string {
  return serializeFingerprint({
    kind: "activity",
    name: entry.name,
    notes: entry.notes,
    amount: entry.amount,
    date: entry.date,
    paydayKey: entry.paydayKey ?? null,
    revision: entry.revision ?? null,
    included: entry.included,
  });
}

function withStaleReason(reasons: AmbiguityReason[]): AmbiguityReason[] {
  return reasons.includes("stale_decision_source_changed")
    ? reasons
    : [...reasons, "stale_decision_source_changed"];
}

async function getRolloutByHousehold(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
): Promise<Doc<"billRollouts"> | null> {
  return await ctx.db
    .query("billRollouts")
    .withIndex("by_householdId", (q) => q.eq("householdId", householdId))
    .unique();
}

async function getAccountByHousehold(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
): Promise<Doc<"billAccounts"> | null> {
  return await ctx.db
    .query("billAccounts")
    .withIndex("by_household", (q) => q.eq("householdId", householdId))
    .unique();
}

async function getMigrationMeta(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
): Promise<Doc<"billMigrationMeta"> | null> {
  return await ctx.db
    .query("billMigrationMeta")
    .withIndex("by_householdId", (q) => q.eq("householdId", householdId))
    .unique();
}

async function adjustMigrationMeta(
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

async function setMigrationMeta(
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

async function findActiveDecision(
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

async function findMigrationItem(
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

async function loadLiveSource(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
  sourceKind: SourceKind,
  sourceId: string,
): Promise<{ exists: boolean; fingerprint?: string; doc?: unknown }> {
  if (sourceKind === "plan") {
    const id = ctx.db.normalizeId("billPlans", sourceId);
    const doc = id ? await ctx.db.get("billPlans", id) : null;
    if (!doc || doc.householdId !== householdId) return { exists: false };
    return { exists: true, fingerprint: fingerprintPlan(doc), doc };
  }
  if (sourceKind === "pending") {
    const id = ctx.db.normalizeId("billPending", sourceId);
    const doc = id ? await ctx.db.get("billPending", id) : null;
    if (!doc || doc.householdId !== householdId) return { exists: false };
    return { exists: true, fingerprint: fingerprintPending(doc), doc };
  }
  if (sourceKind === "payday") {
    const id = ctx.db.normalizeId("billPaydays", sourceId);
    const doc = id ? await ctx.db.get("billPaydays", id) : null;
    if (!doc || doc.householdId !== householdId) return { exists: false };
    return { exists: true, fingerprint: fingerprintPayday(doc), doc };
  }
  const id = ctx.db.normalizeId("billActivity", sourceId);
  const doc = id ? await ctx.db.get("billActivity", id) : null;
  if (!doc || doc.householdId !== householdId) return { exists: false };
  return { exists: true, fingerprint: fingerprintActivity(doc), doc };
}

function initBaselineWork(account: Doc<"billAccounts">, now: number): BaselineWork {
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

type BoundedPageResult<T> =
  | {
      kind: "items";
      items: T[];
      isDone: boolean;
      continueCursor: string | null;
      paginated: boolean;
    }
  | { kind: "exceeded" };

/**
 * Reads up to `limit` items from an indexed query while respecting Convex's single-`.paginate()`
 * limit per function execution:
 * - When `cursor === null` and the table has `<= limit` rows, `.take(limit + 1)` reads the whole
 *   table in one bounded call without spending the `.paginate()` slot.
 * - When the table exceeds `limit` (or `cursor !== null`), uses at most one `.paginate()` call
 *   when `allowPaginate` is true and `!usedPaginate`.
 */
async function readBoundedPage<T>(
  makeQuery: () => {
    take: (n: number) => Promise<T[]>;
    paginate: (opts: { numItems: number; cursor: string | null }) => Promise<{
      page: T[];
      isDone: boolean;
      continueCursor: string;
    }>;
  },
  cursor: string | null,
  limit: number,
  allowPaginate: boolean,
  usedPaginate: boolean,
): Promise<BoundedPageResult<T>> {
  if (cursor !== null) {
    if (!allowPaginate || usedPaginate) return { kind: "exceeded" };
    const page = await makeQuery().paginate({ numItems: limit, cursor });
    return {
      kind: "items",
      items: page.page,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      paginated: true,
    };
  }

  const probe = await makeQuery().take(limit + 1);
  if (probe.length <= limit) {
    return {
      kind: "items",
      items: probe,
      isDone: true,
      continueCursor: null,
      paginated: false,
    };
  }

  if (!allowPaginate || usedPaginate) return { kind: "exceeded" };
  const page = await makeQuery().paginate({ numItems: limit, cursor: null });
  return {
    kind: "items",
    items: page.page,
    isDone: page.isDone,
    continueCursor: page.isDone ? null : page.continueCursor,
    paginated: true,
  };
}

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

function decisionMatchesSourceFingerprint(
  decision: Doc<"billMigrationReviewDecisions">,
  currentFingerprint: string,
): boolean {
  return (
    decision.sourceFingerprint !== undefined && decision.sourceFingerprint === currentFingerprint
  );
}

function validateDecisionPayload(
  item: Pick<
    Doc<"billMigrationItems">,
    | "sourceKind"
    | "sourceDate"
    | "sourceMonth"
    | "sourceFrequency"
    | "sourceAmountCents"
    | "sourcePaydayFlag"
    | "ambiguityReasons"
  >,
  effectiveDate: string | undefined,
  args: {
    decision: MigrationDecision;
    verifiedStartSlot?: string;
    reimbursement?: boolean;
    matchedSeriesId?: Id<"billPlans">;
    matchedPaydayKey?: string;
    notes?: string;
  },
): void {
  if (args.notes !== undefined && args.notes.length > MAX_NOTES_LENGTH) {
    throw new Error("Notes too long");
  }
  // A stray series reference would be stored and read back as a real match.
  if (args.matchedSeriesId !== undefined && args.decision !== "match_pending_to_series") {
    throw new Error("Only a matched pending entry may reference a series");
  }
  if (
    item.sourceKind === "pending" &&
    args.decision !== "match_pending_to_series" &&
    args.verifiedStartSlot !== undefined
  ) {
    throw new Error("Only a matched pending entry may set an occurrence date");
  }

  if (item.sourceKind === "plan") {
    if (args.decision !== "confirm_start_slot" && args.decision !== "exclude_from_forecast") {
      throw new Error("Invalid review decision for plan");
    }
    if (args.decision === "confirm_start_slot") {
      if (!args.verifiedStartSlot) {
        throw new Error("Verified start slot is required");
      }
      checkDate(args.verifiedStartSlot);
      if (item.sourceDate && args.verifiedStartSlot < item.sourceDate) {
        throw new Error("Verified start slot cannot precede the original plan date");
      }
      // A one-off has no later occurrence, so a later start would silently drop the debt.
      if (
        item.sourceFrequency === "Never" &&
        (item.sourceDate
          ? args.verifiedStartSlot !== item.sourceDate
          : args.verifiedStartSlot.slice(0, 7) !== item.sourceMonth)
      ) {
        throw new Error("A one-off bill can only start on its own date; exclude it instead");
      }
      if (
        args.reimbursement !== undefined &&
        (item.sourceAmountCents <= 0n || item.sourcePaydayFlag)
      ) {
        throw new Error("Only positive non-payday items can be marked as reimbursements");
      }
      if (
        item.ambiguityReasons.includes("implicit_reimbursement") &&
        args.reimbursement === undefined
      ) {
        throw new Error("Specify whether this item is a reimbursement");
      }
    } else if (args.verifiedStartSlot !== undefined) {
      throw new Error("Excluded items must not set a verified start slot");
    }
    return;
  }

  if (item.sourceKind === "pending") {
    if (
      args.decision !== "keep_pending_unmatched" &&
      args.decision !== "match_pending_to_series" &&
      args.decision !== "exclude_from_forecast"
    ) {
      throw new Error("Invalid review decision for pending entry");
    }
    if (args.decision === "match_pending_to_series") {
      if (!args.matchedSeriesId) {
        throw new Error("Matched series is required");
      }
      if (!args.verifiedStartSlot) {
        throw new Error("Verified start slot is required for matched pending entry");
      }
      checkDate(args.verifiedStartSlot);
    }
    return;
  }

  if (item.sourceKind === "payday") {
    if (args.decision !== "exclude_from_forecast" && args.decision !== "confirm_start_slot") {
      throw new Error("Invalid review decision for payday");
    }
    if (args.decision === "confirm_start_slot") {
      if (!args.verifiedStartSlot) {
        throw new Error("Verified start slot is required");
      }
      checkDate(args.verifiedStartSlot);
      if (effectiveDate && args.verifiedStartSlot < effectiveDate) {
        throw new Error("Confirmed payday slot cannot be in the past");
      }
    }
    return;
  }

  if (item.sourceKind === "activity") {
    if (args.decision !== "confirm_payday_link" && args.decision !== "keep_standalone_activity") {
      throw new Error("Invalid review decision for activity entry");
    }
    if (args.decision === "confirm_payday_link") {
      if (!args.matchedPaydayKey || !PAYDAY_KEY_PATTERN.test(args.matchedPaydayKey)) {
        throw new Error("Valid payday key is required");
      }
    }
  }
}

function isPayloadValidForItem(
  item: Pick<
    Doc<"billMigrationItems">,
    | "sourceKind"
    | "sourceDate"
    | "sourceMonth"
    | "sourceFrequency"
    | "sourceAmountCents"
    | "sourcePaydayFlag"
    | "ambiguityReasons"
  >,
  effectiveDate: string | undefined,
  decision: Doc<"billMigrationReviewDecisions">,
): boolean {
  try {
    validateDecisionPayload(item, effectiveDate, {
      decision: decision.decision,
      verifiedStartSlot: decision.verifiedStartSlot,
      reimbursement: decision.reimbursement,
      matchedSeriesId: decision.matchedSeriesId,
      matchedPaydayKey: decision.matchedPaydayKey,
      notes: decision.notes,
    });
    return true;
  } catch {
    return false;
  }
}

async function reconcilePlan(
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

async function reconcilePending(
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

async function reconcilePayday(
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

async function reconcileActivity(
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

function itemCommitmentCents(item: Doc<"billMigrationItems">): bigint {
  if (item.reviewStatus === "pending" || item.excludedFromForecast) return 0n;
  if (item.sourceAmountCents >= 0n) return 0n;
  if (item.sourceKind === "plan") return -item.sourceAmountCents;
  if (item.sourceKind === "pending" && !item.matchedSeriesId) return -item.sourceAmountCents;
  return 0n;
}

/**
 * Returns true when a one-off (`frequency === "Never"`) plan's sole occurrence is covered
 * by a standing matched pending payment so it no longer adds to verified commitments.
 */
async function isOneOffPlanFullyCovered(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
  planItem: Doc<"billMigrationItems">,
): Promise<boolean> {
  if (
    planItem.sourceKind !== "plan" ||
    planItem.sourceFrequency !== "Never" ||
    !planItem.seriesId ||
    planItem.reviewStatus === "pending" ||
    planItem.excludedFromForecast ||
    planItem.sourceAmountCents >= 0n
  ) {
    return false;
  }
  const source = reviewedSchedule(planItem);
  if (!source) return false;
  const matches = await ctx.db
    .query("billMigrationItems")
    .withIndex("by_householdId_and_matchedSeriesId", (q) =>
      q.eq("householdId", householdId).eq("matchedSeriesId", planItem.seriesId!),
    )
    .take(MAX_MATCHES_PER_SERIES + 1);
  for (const m of matches) {
    if (
      m.sourceKind !== "pending" ||
      m.reviewStatus !== "resolved" ||
      m.excludedFromForecast ||
      !m.verifiedStartSlot
    ) {
      continue;
    }
    const pendingId = ctx.db.normalizeId("billPending", m.sourceId);
    if (!pendingId || !(await ctx.db.get("billPending", pendingId))) continue;
    const occ = occurrenceOn(source, m.verifiedStartSlot);
    if (occ && occ.slot === 0) {
      return true;
    }
  }
  return false;
}

/**
 * Revalidates the set of standing pending matches assigned to a series:
 * - Series must be included (not closed, not excluded, not pending review, same revision).
 * - Each match must have the same sign and map to a real occurrence date.
 * - Matches must have unique occurrence slots and form an unbroken run from the reviewed start.
 *
 * During pre-activation migration verification (`demoteInvalid: true`), invalid matches are
 * demoted back to `reviewStatus: "pending"` with `staleDecisionId` while preserving the original
 * decision record. During read-only verification (`demoteInvalid: false`), violations are
 * reported as verification issues.
 */
async function validateSeriesPendingMatches(
  ctx: MutationCtx,
  householdId: Id<"households">,
  plan: Doc<"billPlans">,
  series: Doc<"billMigrationItems">,
  options: { demoteInvalid: boolean; isPreActivation: boolean; now: number; issues: string[] },
): Promise<void> {
  const matchedItems = await ctx.db
    .query("billMigrationItems")
    .withIndex("by_householdId_and_matchedSeriesId", (q) =>
      q.eq("householdId", householdId).eq("matchedSeriesId", plan._id),
    )
    .take(MAX_MATCHES_PER_SERIES + 1);
  if (matchedItems.length === 0) return;

  const standing: Doc<"billMigrationItems">[] = [];
  for (const m of matchedItems) {
    if (m.sourceKind !== "pending" || m.reviewStatus !== "resolved" || m.excludedFromForecast) {
      continue;
    }
    const pendingId = ctx.db.normalizeId("billPending", m.sourceId);
    if (!pendingId || !(await ctx.db.get("billPending", pendingId))) {
      continue;
    }
    standing.push(m);
  }
  if (standing.length === 0) return;

  const source = reviewedSchedule(series);
  const start =
    source && series.verifiedStartSlot
      ? firstOccurrence(source, series.verifiedStartSlot)
      : source
        ? { slot: 0 }
        : null;
  const seriesEligible =
    !plan.closed &&
    !series.excludedFromForecast &&
    series.reviewStatus !== "pending" &&
    series.sourceRevision === plan.revision &&
    source !== null &&
    start !== null;

  const validIds = new Set<Id<"billMigrationItems">>();
  if (seriesEligible && source && start) {
    const bySlot = new Map<number, Doc<"billMigrationItems">[]>();
    for (const m of standing) {
      if (!m.verifiedStartSlot) continue;
      if (series.sourceAmountCents < 0n !== m.sourceAmountCents < 0n) continue;
      const occ = occurrenceOn(source, m.verifiedStartSlot);
      if (!occ || occ.slot < start.slot) continue;
      const list = bySlot.get(occ.slot) ?? [];
      list.push(m);
      bySlot.set(occ.slot, list);
    }

    let expected = start.slot;
    for (;;) {
      const claimers = bySlot.get(expected);
      if (!claimers || claimers.length !== 1) break;
      validIds.add(claimers[0]!._id);
      expected += 1;
    }
  }

  for (const m of standing) {
    if (validIds.has(m._id)) continue;
    if (options.demoteInvalid && options.isPreActivation) {
      await ctx.db.patch("billMigrationItems", m._id, {
        reviewStatus: "pending",
        decisionId: undefined,
        staleDecisionId: m.decisionId ?? m.staleDecisionId,
        matchedSeriesId: undefined,
        verifiedStartSlot: undefined,
        excludedFromForecast: false,
        provisionalAmountCents: absBigInt(m.sourceAmountCents),
        ambiguityReasons: withStaleReason(["unlinked_pending"]),
        updatedAt: options.now,
      });
    } else {
      pushIssue(
        options.issues,
        `Invalid pending match on pending:${m.sourceId} for plan:${String(plan._id)}`,
      );
    }
  }
}

async function advanceBaselineStep(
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

  let remaining = batchSize;
  let processed = 0;
  let usedPaginate = false;
  let completed = false;

  while (remaining > 0 && !completed) {
    if (work.step === "plans") {
      const res = await readBoundedPage(
        () =>
          ctx.db
            .query("billPlans")
            .withIndex("by_household", (q) => q.eq("householdId", householdId)),
        work.cursor,
        remaining,
        true,
        usedPaginate,
      );
      if (res.kind === "exceeded") break;
      work.planCount += res.items.length;
      processed += res.items.length;
      remaining -= res.items.length;
      if (res.paginated) usedPaginate = true;
      if (!res.isDone) {
        work.cursor = res.continueCursor;
        break;
      }
      work.step = "pending";
      work.cursor = null;
      if (usedPaginate) break;
    } else if (work.step === "pending") {
      const res = await readBoundedPage(
        () =>
          ctx.db
            .query("billPending")
            .withIndex("by_household", (q) => q.eq("householdId", householdId)),
        work.cursor,
        remaining,
        true,
        usedPaginate,
      );
      if (res.kind === "exceeded") break;
      for (const pending of res.items) {
        work.pendingCount += 1;
        work.pendingTotal = checkInt64(
          work.pendingTotal + pending.amount,
          "Pending total out of range",
        );
      }
      processed += res.items.length;
      remaining -= res.items.length;
      if (res.paginated) usedPaginate = true;
      if (!res.isDone) {
        work.cursor = res.continueCursor;
        break;
      }
      work.step = "paydays";
      work.cursor = null;
      if (usedPaginate) break;
    } else if (work.step === "paydays") {
      const res = await readBoundedPage(
        () =>
          ctx.db
            .query("billPaydays")
            .withIndex("by_household_and_key", (q) => q.eq("householdId", householdId)),
        work.cursor,
        remaining,
        true,
        usedPaginate,
      );
      if (res.kind === "exceeded") break;
      work.paydayCount += res.items.length;
      processed += res.items.length;
      remaining -= res.items.length;
      if (res.paginated) usedPaginate = true;
      if (!res.isDone) {
        work.cursor = res.continueCursor;
        break;
      }
      work.step = "activity";
      work.cursor = null;
      if (usedPaginate) break;
    } else {
      const res = await readBoundedPage(
        () =>
          ctx.db
            .query("billActivity")
            .withIndex("by_household_and_date", (q) => q.eq("householdId", householdId)),
        work.cursor,
        remaining,
        true,
        usedPaginate,
      );
      if (res.kind === "exceeded") break;
      work.activityCount += res.items.length;
      processed += res.items.length;
      remaining -= res.items.length;
      if (res.paginated) usedPaginate = true;
      if (!res.isDone) {
        work.cursor = res.continueCursor;
        break;
      }
      work.cursor = null;
      completed = true;
    }
  }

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

function baselineMatchesCurrentCount(
  baseline: MigrationSnapshot | undefined,
  work: VerifyWork,
  kind: SourceKind,
): boolean {
  if (!baseline) return false;
  if (kind === "plan") return work.planCount === baseline.planCount;
  if (kind === "pending") return work.pendingCount === baseline.pendingCount;
  if (kind === "payday") return work.paydayCount === baseline.paydayCount;
  return work.activityCount === baseline.activityCount;
}

async function advanceVerificationStep(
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
  let remaining = batchSize;
  let processed = 0;
  let usedPaginate = false;
  let completed = false;
  let exceededSingleBatch = false;

  while (remaining > 0 && !completed) {
    if (work.step === "plans") {
      const res = await readBoundedPage(
        () =>
          ctx.db
            .query("billPlans")
            .withIndex("by_household", (q) => q.eq("householdId", householdId)),
        work.cursor,
        remaining,
        options.allowPaginate,
        usedPaginate,
      );
      if (res.kind === "exceeded") {
        exceededSingleBatch = !options.allowPaginate;
        break;
      }
      for (const plan of res.items) {
        work.planCount += 1;
        const item = await findMigrationItem(ctx, householdId, "plan", String(plan._id));
        if (!item) {
          if (isPreActivation) pushIssue(work.issues, `Unmigrated source plan:${String(plan._id)}`);
          continue;
        }
        if (
          isPreActivation &&
          item.sourceFingerprint !== undefined &&
          item.sourceFingerprint !== fingerprintPlan(plan)
        ) {
          pushIssue(work.issues, `Source row changed after migration for plan:${String(plan._id)}`);
        }
        if (isPreActivation) {
          await validateSeriesPendingMatches(ctx, householdId, plan, item, {
            demoteInvalid: work.prunePreRollbackOrphans,
            isPreActivation,
            now,
            issues: work.issues,
          });
        }
      }
      processed += res.items.length;
      remaining -= res.items.length;
      if (res.paginated) usedPaginate = true;
      if (!res.isDone) {
        work.cursor = res.continueCursor;
        break;
      }
      work.step = "pending";
      work.cursor = null;
      if (usedPaginate) break;
    } else if (work.step === "pending") {
      const res = await readBoundedPage(
        () =>
          ctx.db
            .query("billPending")
            .withIndex("by_household", (q) => q.eq("householdId", householdId)),
        work.cursor,
        remaining,
        options.allowPaginate,
        usedPaginate,
      );
      if (res.kind === "exceeded") {
        exceededSingleBatch = !options.allowPaginate;
        break;
      }
      for (const pending of res.items) {
        work.pendingCount += 1;
        work.pendingTotal = checkInt64(
          work.pendingTotal + pending.amount,
          "Pending total out of range",
        );
        if (isPreActivation) {
          const item = await findMigrationItem(ctx, householdId, "pending", String(pending._id));
          if (!item) {
            pushIssue(work.issues, `Unmigrated source pending:${String(pending._id)}`);
          } else if (
            item.sourceFingerprint !== undefined &&
            item.sourceFingerprint !== fingerprintPending(pending)
          ) {
            pushIssue(
              work.issues,
              `Source row changed after migration for pending:${String(pending._id)}`,
            );
          }
        }
      }
      processed += res.items.length;
      remaining -= res.items.length;
      if (res.paginated) usedPaginate = true;
      if (!res.isDone) {
        work.cursor = res.continueCursor;
        break;
      }
      work.step = "paydays";
      work.cursor = null;
      if (usedPaginate) break;
    } else if (work.step === "paydays") {
      const res = await readBoundedPage(
        () =>
          ctx.db
            .query("billPaydays")
            .withIndex("by_household_and_key", (q) => q.eq("householdId", householdId)),
        work.cursor,
        remaining,
        options.allowPaginate,
        usedPaginate,
      );
      if (res.kind === "exceeded") {
        exceededSingleBatch = !options.allowPaginate;
        break;
      }
      for (const payday of res.items) {
        work.paydayCount += 1;
        if (isPreActivation) {
          const item = await findMigrationItem(ctx, householdId, "payday", String(payday._id));
          if (!item) {
            pushIssue(work.issues, `Unmigrated source payday:${String(payday._id)}`);
          } else if (
            item.sourceFingerprint !== undefined &&
            item.sourceFingerprint !== fingerprintPayday(payday)
          ) {
            pushIssue(
              work.issues,
              `Source row changed after migration for payday:${String(payday._id)}`,
            );
          }
        }
      }
      processed += res.items.length;
      remaining -= res.items.length;
      if (res.paginated) usedPaginate = true;
      if (!res.isDone) {
        work.cursor = res.continueCursor;
        break;
      }
      work.step = "activity";
      work.cursor = null;
      if (usedPaginate) break;
    } else if (work.step === "activity") {
      const res = await readBoundedPage(
        () =>
          ctx.db
            .query("billActivity")
            .withIndex("by_household_and_date", (q) => q.eq("householdId", householdId)),
        work.cursor,
        remaining,
        options.allowPaginate,
        usedPaginate,
      );
      if (res.kind === "exceeded") {
        exceededSingleBatch = !options.allowPaginate;
        break;
      }
      for (const entry of res.items) {
        work.activityCount += 1;
        if (isPreActivation) {
          const item = await findMigrationItem(ctx, householdId, "activity", String(entry._id));
          if (!item) {
            pushIssue(work.issues, `Unmigrated source activity:${String(entry._id)}`);
          } else if (
            item.sourceFingerprint !== undefined &&
            item.sourceFingerprint !== fingerprintActivity(entry)
          ) {
            pushIssue(
              work.issues,
              `Source row changed after migration for activity:${String(entry._id)}`,
            );
          }
        }
      }
      processed += res.items.length;
      remaining -= res.items.length;
      if (res.paginated) usedPaginate = true;
      if (!res.isDone) {
        work.cursor = res.continueCursor;
        break;
      }
      work.step = "items";
      work.cursor = null;
      if (usedPaginate) break;
    } else if (work.step === "items") {
      const res = await readBoundedPage(
        () =>
          ctx.db
            .query("billMigrationItems")
            .withIndex("by_householdId", (q) => q.eq("householdId", householdId)),
        work.cursor,
        remaining,
        options.allowPaginate,
        usedPaginate,
      );
      if (res.kind === "exceeded") {
        exceededSingleBatch = !options.allowPaginate;
        break;
      }
      for (const item of res.items) {
        const live = await loadLiveSource(ctx, householdId, item.sourceKind, item.sourceId);

        // Clean up stale migration items from a prior pre-write rollback when the source row was
        // already absent before this rehearsal's baseline was captured.
        if (
          !live.exists &&
          work.prunePreRollbackOrphans &&
          isPreActivation &&
          baselineMatchesCurrentCount(rollout.baseline, work, item.sourceKind)
        ) {
          await ctx.db.delete("billMigrationItems", item._id);
          await adjustMigrationMeta(ctx, householdId, -1, 0, now);
          continue;
        }

        const dupes = await ctx.db
          .query("billMigrationItems")
          .withIndex("by_householdId_and_sourceKind_and_sourceId", (q) =>
            q
              .eq("householdId", householdId)
              .eq("sourceKind", item.sourceKind)
              .eq("sourceId", item.sourceId),
          )
          .take(2);
        if (dupes.length > 1) {
          pushIssue(
            work.issues,
            `Duplicate migration record for ${item.sourceKind}:${item.sourceId}`,
          );
        }
        if (dupes[0]?._id === item._id) {
          if (item.sourceKind === "plan") work.migratedPlanCount += 1;
          else if (item.sourceKind === "pending") work.migratedPendingCount += 1;
          else if (item.sourceKind === "payday") work.migratedPaydayCount += 1;
          else work.migratedActivityCount += 1;
        }

        if (!live.exists) {
          // After activation, pending holds may legitimately be settled and removed; plans and
          // original activity must never be deleted.
          if (isPreActivation || item.sourceKind !== "pending") {
            pushIssue(
              work.issues,
              `Missing source row for migrated ${item.sourceKind}:${item.sourceId}`,
            );
          }
        }

        if (item.sourceKind === "plan") {
          if (!item.seriesId || String(item.seriesId) !== item.sourceId) {
            pushIssue(
              work.issues,
              `Plan migration item ${item.sourceId} does not reuse source plan id as seriesId`,
            );
          }
          if (item.reviewStatus === "pending" && item.verifiedStartSlot !== undefined) {
            pushIssue(
              work.issues,
              `Unreviewed plan ${item.sourceId} has an invented verifiedStartSlot`,
            );
          }
          if (
            item.reviewStatus === "resolved" &&
            !item.excludedFromForecast &&
            !item.verifiedStartSlot
          ) {
            pushIssue(work.issues, `Resolved plan ${item.sourceId} is missing verifiedStartSlot`);
          }
        }

        if (
          item.sourceKind === "pending" &&
          item.matchedSeriesId !== undefined &&
          item.reviewStatus === "resolved" &&
          !item.excludedFromForecast &&
          live.exists
        ) {
          const targetPlan = await ctx.db.get("billPlans", item.matchedSeriesId);
          if (!targetPlan || targetPlan.householdId !== householdId) {
            pushIssue(work.issues, `Pending match target missing for pending:${item.sourceId}`);
          }
        }

        const activeDecision = await findActiveDecision(
          ctx,
          householdId,
          item.sourceKind,
          item.sourceId,
        );
        if (activeDecision) {
          const sourceUnchanged =
            live.exists &&
            live.fingerprint !== undefined &&
            activeDecision.sourceFingerprint === live.fingerprint;
          if (live.exists && !sourceUnchanged) {
            if (isPreActivation && item.decisionId === activeDecision._id) {
              pushIssue(
                work.issues,
                `Stale review decision inherited by changed source ${item.sourceKind}:${item.sourceId}`,
              );
            }
          } else if (live.exists) {
            const intentionallyDemoted =
              item.reviewStatus === "pending" &&
              item.staleDecisionId === activeDecision._id &&
              item.ambiguityReasons.includes("stale_decision_source_changed");
            if (
              !intentionallyDemoted &&
              (item.reviewStatus !== "resolved" || item.decisionId !== activeDecision._id)
            ) {
              pushIssue(
                work.issues,
                `Persisted review decision not reflected on ${item.sourceKind}:${item.sourceId}`,
              );
            }
          }
        }

        if (item.classification === "provisional") {
          work.provisionalCount += 1;
        }
        if (item.reviewStatus === "pending") {
          work.unresolvedProvisionalCount += 1;
          work.provisionalTotalCents = checkInt64(
            work.provisionalTotalCents + item.provisionalAmountCents,
            "Provisional total out of range",
          );
        }

        let commitment = itemCommitmentCents(item);
        if (
          commitment > 0n &&
          item.sourceKind === "plan" &&
          item.sourceFrequency === "Never" &&
          (await isOneOffPlanFullyCovered(ctx, householdId, item))
        ) {
          commitment = 0n;
        }
        work.verifiedCommitmentCents = checkInt64(
          work.verifiedCommitmentCents + commitment,
          "Verified commitment total out of range",
        );
      }
      processed += res.items.length;
      remaining -= res.items.length;
      if (res.paginated) usedPaginate = true;
      if (!res.isDone) {
        work.cursor = res.continueCursor;
        break;
      }
      work.step = "decisions";
      work.cursor = null;
      if (usedPaginate) break;
    } else {
      const res = await readBoundedPage(
        () =>
          ctx.db
            .query("billMigrationReviewDecisions")
            .withIndex("by_householdId", (q) => q.eq("householdId", householdId)),
        work.cursor,
        remaining,
        options.allowPaginate,
        usedPaginate,
      );
      if (res.kind === "exceeded") {
        exceededSingleBatch = !options.allowPaginate;
        break;
      }
      for (const decision of res.items) {
        work.decisionsCount += 1;
        if (decision.supersededAt !== undefined) continue;
        const dupes = await ctx.db
          .query("billMigrationReviewDecisions")
          .withIndex("by_householdId_and_sourceKind_and_sourceId_and_supersededAt", (q) =>
            q
              .eq("householdId", householdId)
              .eq("sourceKind", decision.sourceKind)
              .eq("sourceId", decision.sourceId)
              .eq("supersededAt", undefined),
          )
          .take(2);
        if (dupes.length > 1) {
          pushIssue(
            work.issues,
            `Duplicate review decision for ${decision.sourceKind}:${decision.sourceId}`,
          );
        }
        const item = await findMigrationItem(
          ctx,
          householdId,
          decision.sourceKind,
          decision.sourceId,
        );
        if (item && item.decisionId !== decision._id && item.staleDecisionId !== decision._id) {
          pushIssue(
            work.issues,
            `Persisted review decision not reflected on ${decision.sourceKind}:${decision.sourceId}`,
          );
        }
      }
      processed += res.items.length;
      remaining -= res.items.length;
      if (res.paginated) usedPaginate = true;
      if (!res.isDone) {
        work.cursor = res.continueCursor;
        break;
      }
      work.cursor = null;
      completed = true;
    }
  }

  if (!completed) {
    return {
      done: false,
      exceededSingleBatch,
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

  if (isPreActivation) {
    const baseline = rollout.baseline;
    if (!baseline) {
      pushIssue(work.issues, "Baseline snapshot missing");
    } else {
      if (account.balance !== baseline.balance) {
        pushIssue(
          work.issues,
          `Balance drift detected: baseline ${baseline.balance}, current ${account.balance}`,
        );
      }
      if (postedBalance !== baseline.postedBalance) {
        pushIssue(
          work.issues,
          `Posted balance drift detected: baseline ${baseline.postedBalance}, current ${postedBalance}`,
        );
      }
      if (work.pendingTotal !== baseline.pendingTotal) {
        pushIssue(
          work.issues,
          `Pending total drift detected: baseline ${baseline.pendingTotal}, current ${work.pendingTotal}`,
        );
      }
      if (work.planCount !== baseline.planCount) {
        pushIssue(
          work.issues,
          `Plan count drift: baseline ${baseline.planCount}, current ${work.planCount}`,
        );
      }
      if (work.pendingCount !== baseline.pendingCount) {
        pushIssue(
          work.issues,
          `Pending count drift: baseline ${baseline.pendingCount}, current ${work.pendingCount}`,
        );
      }
      if (work.paydayCount !== baseline.paydayCount) {
        pushIssue(
          work.issues,
          `Payday count drift: baseline ${baseline.paydayCount}, current ${work.paydayCount}`,
        );
      }
      if (work.activityCount !== baseline.activityCount) {
        pushIssue(
          work.issues,
          `Activity count drift: baseline ${baseline.activityCount}, current ${work.activityCount}`,
        );
      }
      if (currentAccountVersion !== baseline.accountVersion) {
        pushIssue(
          work.issues,
          `Account version changed during migration: baseline ${baseline.accountVersion}, current ${currentAccountVersion}`,
        );
      }
    }
  } else {
    if (
      rollout.activatedAccountVersion !== undefined &&
      currentAccountVersion < rollout.activatedAccountVersion
    ) {
      pushIssue(
        work.issues,
        `Account version regressed: activated ${rollout.activatedAccountVersion}, current ${currentAccountVersion}`,
      );
    }
    if (rollout.baseline && work.activityCount < rollout.baseline.activityCount) {
      pushIssue(
        work.issues,
        `Original activity rows lost: baseline ${rollout.baseline.activityCount}, current ${work.activityCount}`,
      );
    }
  }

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

function isAccountMatchingVerification(
  account: Doc<"billAccounts">,
  verified: MigrationVerification,
): boolean {
  const version = accountVersionOf(account);
  return (
    account.balance === verified.balance &&
    (verified.accountVersion === undefined || verified.accountVersion === version)
  );
}

function isBaselineMatchingAccount(
  account: Doc<"billAccounts">,
  baseline: MigrationSnapshot | undefined,
): boolean {
  if (!baseline) return true;
  return (
    account.balance === baseline.balance && accountVersionOf(account) === baseline.accountVersion
  );
}

function isVerificationFreshForReview(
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

function isNeverActivatedMigrationSession(rollout: Doc<"billRollouts">): boolean {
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

function isVerificationFreshForPaused(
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

function estimatedVerificationWork(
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

async function hasDetectedPostActivationWrites(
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

// ---------------------------------------------------------------------------
// Internal migration orchestration & rollout controls (operator-only)
// ---------------------------------------------------------------------------

export const startMigration = internalMutation({
  args: {
    householdId: v.id("households"),
    effectiveDate: v.optional(v.string()),
    restart: v.optional(v.boolean()),
  },
  returns: v.object({
    rolloutId: v.id("billRollouts"),
    status: billRolloutStatusValidator,
    phase: billMigrationPhaseValidator,
    effectiveDate: v.string(),
    rehearsalAttempts: v.number(),
    baseline: v.optional(billMigrationSnapshotValidator),
  }),
  handler: async (ctx, args) => {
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
});

const batchResultValidator = v.object({
  status: billRolloutStatusValidator,
  phase: billMigrationPhaseValidator,
  cursor: v.union(v.string(), v.null()),
  processed: v.number(),
  done: v.boolean(),
  baseline: v.optional(billMigrationSnapshotValidator),
  verified: v.optional(billMigrationVerificationValidator),
});

export const runMigrationBatch = internalMutation({
  args: {
    householdId: v.id("households"),
    batchSize: v.optional(v.number()),
    scheduleNext: v.optional(v.boolean()),
  },
  returns: batchResultValidator,
  handler: async (ctx, args) => {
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
});

const verifyBatchResultValidator = v.object({
  done: v.boolean(),
  step: v.union(billMigrationVerifyStepValidator, v.literal("complete")),
  cursor: v.union(v.string(), v.null()),
  processed: v.number(),
  verified: v.optional(billMigrationVerificationValidator),
});

export const verifyMigration = internalMutation({
  args: {
    householdId: v.id("households"),
    batchSize: v.optional(v.number()),
    restart: v.optional(v.boolean()),
    scheduleNext: v.optional(v.boolean()),
  },
  returns: verifyBatchResultValidator,
  handler: async (ctx, args) => {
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
});

export const activateRollout = internalMutation({
  args: {
    householdId: v.id("households"),
    requireFreshVerification: v.optional(v.boolean()),
  },
  returns: v.object({
    status: v.literal("active"),
    activatedAt: v.number(),
    activatedAccountVersion: v.number(),
    verified: billMigrationVerificationValidator,
  }),
  handler: async (ctx, args) => {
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
});

export const pauseRollout = internalMutation({
  args: {
    householdId: v.id("households"),
    reason: v.string(),
  },
  returns: v.object({
    status: v.literal("paused"),
    pausedAt: v.number(),
    pauseReason: v.string(),
  }),
  handler: async (ctx, args) => {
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
});

export const resumeRollout = internalMutation({
  args: { householdId: v.id("households") },
  returns: v.object({
    status: v.literal("active"),
    verified: billMigrationVerificationValidator,
  }),
  handler: async (ctx, args) => {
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
});

/**
 * Safe O(1) rollback following plan rules:
 * - Before post-activation writes: disables the new path (deletes `billRollouts`) while retaining
 *   all additive migration records, metadata counters, and persisted review decisions so
 *   re-migration needs no repeat review for unchanged rows.
 * - After post-activation writes: pauses mutations (`status: "paused"`), latches
 *   `pausedAfterWrites`, never restores legacy writers, never erases history, and keeps verified
 *   balance and Activity readable.
 */
export const rollbackRollout = internalMutation({
  args: {
    householdId: v.id("households"),
    reason: v.optional(v.string()),
  },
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
  handler: async (ctx, args) => {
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
});

export const getRolloutStatusInternal = internalQuery({
  args: { householdId: v.id("households") },
  returns: v.union(
    v.null(),
    v.object({
      _id: v.id("billRollouts"),
      _creationTime: v.number(),
      ...billRolloutFields,
    }),
  ),
  handler: async (ctx, args) => {
    return await getRolloutByHousehold(ctx, args.householdId);
  },
});

// ---------------------------------------------------------------------------
// Public gated provisional reads & authenticated one-time review
// ---------------------------------------------------------------------------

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

export const getMigrationStatus = query({
  args: {},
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
  handler: async (ctx) => {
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
});

export const listProvisionalItems = query({
  args: {
    paginationOpts: paginationOptsValidator,
    reviewStatus: v.optional(v.union(v.literal("pending"), v.literal("resolved"))),
  },
  returns: paginationResultValidator(provisionalItemValidator),
  handler: async (ctx, args) => {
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
});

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

export const submitProvisionalReview = mutation({
  args: {
    sourceKind: billMigrationSourceKindValidator,
    sourceId: v.string(),
    decision: billMigrationDecisionValidator,
    verifiedStartSlot: v.optional(v.string()),
    reimbursement: v.optional(v.boolean()),
    matchedSeriesId: v.optional(v.id("billPlans")),
    matchedPaydayKey: v.optional(v.string()),
    notes: v.optional(v.string()),
    requestId: v.optional(v.string()),
  },
  returns: v.object({
    decisionId: v.id("billMigrationReviewDecisions"),
    idempotent: v.boolean(),
    unresolvedProvisionalCount: v.number(),
    provisionalTotalCents: v.int64(),
    verifiedCommitmentCents: v.int64(),
    estimatesIncomplete: v.boolean(),
  }),
  handler: async (ctx, args) => {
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
});
