import { type Doc, type Id } from "../../_generated/dataModel";
import { type MutationCtx } from "../../_generated/server";
import {
  type SourceKind,
  type MigrationSnapshot,
  type VerifyWork,
  checkInt64,
  pushIssue,
  adjustMigrationMeta,
  findActiveDecision,
  findMigrationItem,
} from "./shared";
import { loadLiveSource } from "./sources";
import { itemCommitmentCents, isOneOffPlanFullyCovered } from "./commitments";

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

/** A source row the migration should already hold an unchanged record of. */
export async function checkSource(
  ctx: MutationCtx,
  householdId: Id<"households">,
  issues: string[],
  kind: SourceKind,
  sourceId: string,
  fingerprint: string,
): Promise<void> {
  const item = await findMigrationItem(ctx, householdId, kind, sourceId);
  if (!item) {
    pushIssue(issues, `Unmigrated source ${kind}:${sourceId}`);
  } else if (item.sourceFingerprint !== undefined && item.sourceFingerprint !== fingerprint) {
    pushIssue(issues, `Source row changed after migration for ${kind}:${sourceId}`);
  }
}

/** Checks one migration record and adds it to the running totals. */
export async function verifyItem(
  ctx: MutationCtx,
  householdId: Id<"households">,
  rollout: Doc<"billRollouts">,
  work: VerifyWork,
  isPreActivation: boolean,
  now: number,
  item: Doc<"billMigrationItems">,
): Promise<void> {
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
    return;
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
    pushIssue(work.issues, `Duplicate migration record for ${item.sourceKind}:${item.sourceId}`);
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
      pushIssue(work.issues, `Missing source row for migrated ${item.sourceKind}:${item.sourceId}`);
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
      pushIssue(work.issues, `Unreviewed plan ${item.sourceId} has an invented verifiedStartSlot`);
    }
    if (item.reviewStatus === "resolved" && !item.excludedFromForecast && !item.verifiedStartSlot) {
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

  const activeDecision = await findActiveDecision(ctx, householdId, item.sourceKind, item.sourceId);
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

export async function verifyDecision(
  ctx: MutationCtx,
  householdId: Id<"households">,
  work: VerifyWork,
  decision: Doc<"billMigrationReviewDecisions">,
): Promise<void> {
  work.decisionsCount += 1;
  if (decision.supersededAt !== undefined) return;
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
  const item = await findMigrationItem(ctx, householdId, decision.sourceKind, decision.sourceId);
  if (item && item.decisionId !== decision._id && item.staleDecisionId !== decision._id) {
    pushIssue(
      work.issues,
      `Persisted review decision not reflected on ${decision.sourceKind}:${decision.sourceId}`,
    );
  }
}

/** Compares the finished counts with the baseline, or with activation once live. */
export function checkDrift(
  work: VerifyWork,
  rollout: Doc<"billRollouts">,
  account: Doc<"billAccounts">,
  isPreActivation: boolean,
  postedBalance: bigint,
  currentAccountVersion: number,
): void {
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
}
