import { type Doc, type Id } from "../../_generated/dataModel";
import { type MutationCtx, type QueryCtx } from "../../_generated/server";
import { firstOccurrence, occurrenceOn, reviewedSchedule } from "../billSeries";
import { MAX_MATCHES_PER_SERIES, absBigInt, pushIssue } from "./shared";
import { withStaleReason } from "./sources";

export function itemCommitmentCents(item: Doc<"billMigrationItems">): bigint {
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
export async function isOneOffPlanFullyCovered(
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
export async function validateSeriesPendingMatches(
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
