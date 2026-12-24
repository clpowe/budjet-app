/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import * as billMigrationModule from "./billMigration";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type LegacyFixture = {
  householdId: Id<"households">;
  otherHouseholdId: Id<"households">;
  ownerId: Id<"users">;
  partnerId: Id<"users">;
  cleanPlanId: Id<"billPlans">;
  pastDuePlanId: Id<"billPlans">;
  undatedPlanId: Id<"billPlans">;
  implicitReimbPlanId: Id<"billPlans">;
  pendingId: Id<"billPending">;
  matchedPaydayId: Id<"billPaydays">;
  overduePaydayId: Id<"billPaydays">;
  upcomingPaydayId: Id<"billPaydays">;
  openingActivityId: Id<"billActivity">;
  matchedLegacyPaydayActivityId: Id<"billActivity">;
  unmatchedLegacyPaydayActivityId: Id<"billActivity">;
  normalActivityId: Id<"billActivity">;
};

/**
 * Seeds a realistic nonproduction copy of legacy Bills data (no billRollouts row,
 * no billAccounts.version, legacy preferences without deposit, undated/past-due plans,
 * implicit reimbursement, unlinked pending hold, overdue unconfirmed payday, and
 * legacy payday deposit activity rows with and without a clean payday match).
 */
async function seedLegacyCopy(t: ReturnType<typeof convexTest>): Promise<LegacyFixture> {
  return await t.run(async (ctx) => {
    const primary = await insertHousehold(ctx, {
      owner: "owner",
      members: ["partner"],
      household: { timeZone: "America/New_York" },
    });
    const other = await insertHousehold(ctx, {
      owner: "other",
      inviteCode: "OTHER01",
      household: { timeZone: "America/Los_Angeles" },
    });

    // Legacy account: version absent, preferences missing configurable deposit.
    await ctx.db.insert("billAccounts", {
      householdId: primary.householdId,
      balance: 245_000n,
      preferences: { first: 15, second: 31, cushion: 15_000n, adjust: true },
    });

    // Other household account + data to verify strict isolation.
    await ctx.db.insert("billAccounts", {
      householdId: other.householdId,
      balance: 90_000n,
    });
    await ctx.db.insert("billPlans", {
      householdId: other.householdId,
      name: "Other Rent",
      notes: "",
      amount: -150_000n,
      date: "",
      frequency: "Monthly",
      payday: false,
      month: "2026-10",
      anchor: 1,
      revision: 0,
    });

    // 1. Clean future bill plan (no review required, verifiedStartSlot = "2027-01-01").
    const cleanPlanId = await ctx.db.insert("billPlans", {
      householdId: primary.householdId,
      name: "Mortgage",
      notes: "Autopay",
      amount: -180_000n,
      date: "2027-01-01",
      frequency: "Monthly",
      payday: false,
      month: "2027-01",
      anchor: 1,
      revision: 2,
    });

    // 2. Past-due recurring bill plan (must NOT invent Feb..Dec missed occurrences).
    const pastDuePlanId = await ctx.db.insert("billPlans", {
      householdId: primary.householdId,
      name: "Internet",
      notes: "Legacy past due",
      amount: -8_500n,
      date: "2026-01-15",
      frequency: "Monthly",
      payday: false,
      month: "2026-01",
      anchor: 15,
      revision: 1,
    });

    // 3. Undated monthly bill plan (date: "", relies on month/period in legacy reader).
    const undatedPlanId = await ctx.db.insert("billPlans", {
      householdId: primary.householdId,
      name: "Water",
      notes: "",
      amount: -6_000n,
      date: "",
      frequency: "Monthly",
      payday: false,
      period: 2,
      month: "2026-12",
      anchor: 1,
      revision: 0,
    });

    // 4. Positive non-payday plan without explicit reimbursement boolean (ambiguous).
    const implicitReimbPlanId = await ctx.db.insert("billPlans", {
      householdId: primary.householdId,
      name: "Work travel reimbursement",
      notes: "Pending HR",
      amount: 12_500n,
      date: "2027-01-10",
      frequency: "Monthly",
      payday: false,
      month: "2027-01",
      anchor: 10,
      revision: 0,
    });

    // 5. Legacy pending hold (already included in account.balance = 245_000n, so postedBalance = 250_000n).
    const pendingId = await ctx.db.insert("billPending", {
      householdId: primary.householdId,
      name: "Electric hold",
      date: "2026-12-20",
      amount: -5_000n,
    });

    // 6. Payday records: confirmed matched, overdue unconfirmed (must not invent deposit), upcoming.
    const matchedPaydayId = await ctx.db.insert("billPaydays", {
      householdId: primary.householdId,
      key: "2026-11-2",
      date: "2026-11-30",
      amount: 270_000n,
    });
    const overduePaydayId = await ctx.db.insert("billPaydays", {
      householdId: primary.householdId,
      key: "2026-12-1",
      date: "2026-12-15",
    });
    const upcomingPaydayId = await ctx.db.insert("billPaydays", {
      householdId: primary.householdId,
      key: "2026-12-2",
      date: "2026-12-31",
    });

    // 7. Original activity rows (must never be modified, duplicated, or deleted).
    const openingActivityId = await ctx.db.insert("billActivity", {
      householdId: primary.householdId,
      name: "Opening balance",
      notes: "",
      amount: 100_000n,
      date: "2026-11-01",
      revision: 0,
      included: false,
    });
    const matchedLegacyPaydayActivityId = await ctx.db.insert("billActivity", {
      householdId: primary.householdId,
      name: "Payday deposit",
      notes: "Payday · 2026-11-30",
      amount: 270_000n,
      date: "2026-11-30",
      included: false,
    });
    const unmatchedLegacyPaydayActivityId = await ctx.db.insert("billActivity", {
      householdId: primary.householdId,
      name: "Payday deposit",
      notes: "Payday · 2026-10-15",
      amount: 265_000n,
      date: "2026-10-15",
      included: false,
    });
    const normalActivityId = await ctx.db.insert("billActivity", {
      householdId: primary.householdId,
      name: "Power",
      notes: "Nov bill",
      amount: -120_000n,
      date: "2026-11-18",
      revision: 0,
      included: false,
    });

    return {
      householdId: primary.householdId,
      otherHouseholdId: other.householdId,
      ownerId: primary.ownerId,
      partnerId: primary.memberIds[0]!,
      cleanPlanId,
      pastDuePlanId,
      undatedPlanId,
      implicitReimbPlanId,
      pendingId,
      matchedPaydayId,
      overduePaydayId,
      upcomingPaydayId,
      openingActivityId,
      matchedLegacyPaydayActivityId,
      unmatchedLegacyPaydayActivityId,
      normalActivityId,
    };
  });
}

async function drainMigrationBatches(
  t: ReturnType<typeof convexTest>,
  householdId: Id<"households">,
  batchSize = 2,
  maxSteps = 200,
) {
  let last = null;
  for (let i = 0; i < maxSteps; i++) {
    last = await t.mutation(internal.billMigration.runMigrationBatch, {
      householdId,
      batchSize,
    });
    if (last.done) return last;
  }
  throw new Error(`Migration did not finish within ${maxSteps} steps: ${JSON.stringify(last)}`);
}

async function drainVerificationBatches(
  t: ReturnType<typeof convexTest>,
  householdId: Id<"households">,
  batchSize = 10,
  maxSteps = 200,
) {
  let last = null;
  for (let i = 0; i < maxSteps; i++) {
    last = await t.mutation(internal.billMigration.verifyMigration, {
      householdId,
      batchSize,
    });
    if (last.done) return last;
  }
  throw new Error(`Verification did not finish within ${maxSteps} steps: ${JSON.stringify(last)}`);
}

test("interrupted rehearsal, gated paginated review, rollback twice with no repeat review, and post-write pause rollback", async () => {
  const t = convexTest(schema, modules);
  const fx = await seedLegacyCopy(t);
  const owner = t.withIdentity(testIdentity("owner"));
  const partner = t.withIdentity(testIdentity("partner"));
  const other = t.withIdentity(testIdentity("other"));

  // Public API must expose only gated status/provisional read/review; lifecycle & activation are internal only.
  const publicExports = Object.entries(billMigrationModule)
    .filter(([, fn]) => (fn as { isPublic?: boolean }).isPublic === true)
    .map(([name]) => name)
    .sort();
  const internalExports = Object.entries(billMigrationModule)
    .filter(([, fn]) => (fn as { isInternal?: boolean }).isInternal === true)
    .map(([name]) => name)
    .sort();
  expect(publicExports).toEqual([
    "getMigrationStatus",
    "listProvisionalItems",
    "submitProvisionalReview",
  ]);
  expect(internalExports).toEqual([
    "activateRollout",
    "getRolloutStatusInternal",
    "pauseRollout",
    "resumeRollout",
    "rollbackRollout",
    "runMigrationBatch",
    "startMigration",
    "verifyMigration",
  ]);

  // Legacy baseline: no rollout row => legacy behavior, public review gated.
  expect(await owner.query(api.billMigration.getMigrationStatus, {})).toBeNull();
  await expect(
    owner.query(api.billMigration.listProvisionalItems, {
      paginationOpts: { numItems: 5, cursor: null },
    }),
  ).rejects.toThrow("Migration review is not available");
  expect(await owner.query(api.bills.view, { limit: 20 })).toMatchObject({
    balance: 245_000n,
    postedBalance: 250_000n,
    rollout: "legacy",
  });

  // -------------------------------------------------------------------------
  // Rehearsal #1: start, interrupt mid-baseline, mid-plans, mid-activity & mid-verify
  // -------------------------------------------------------------------------
  const started1 = await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
    effectiveDate: "2026-12-23",
  });
  expect(started1).toMatchObject({
    status: "migrating",
    phase: "baseline",
    effectiveDate: "2026-12-23",
    rehearsalAttempts: 1,
  });
  expect(started1.baseline).toBeUndefined();

  // While migrating, old mutations are blocked by rollout gate and provisional review is gated.
  await expect(
    owner.mutation(api.bills.correctBalance, { previous: 245_000n, balance: 240_000n }),
  ).rejects.toThrow("Bill changes are paused");
  await expect(
    owner.query(api.billMigration.listProvisionalItems, {
      paginationOpts: { numItems: 5, cursor: null },
    }),
  ).rejects.toThrow("Migration review is not available");
  await expect(
    owner.mutation(api.billMigration.submitProvisionalReview, {
      sourceKind: "plan",
      sourceId: String(fx.pastDuePlanId),
      decision: "confirm_start_slot",
      verifiedStartSlot: "2027-01-15",
    }),
  ).rejects.toThrow("Migration is still in progress");

  // Interrupt #1: process only 1 baseline row (batchSize: 1) and simulate restart/resume.
  const baselineStep1 = await t.mutation(internal.billMigration.runMigrationBatch, {
    householdId: fx.householdId,
    batchSize: 1,
  });
  expect(baselineStep1).toMatchObject({
    status: "migrating",
    phase: "baseline",
    processed: 1,
    done: false,
  });
  expect(baselineStep1.cursor).not.toBeNull();

  const resumedBaseline = await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
  });
  expect(resumedBaseline).toMatchObject({
    status: "migrating",
    phase: "baseline",
    rehearsalAttempts: 2,
  });
  expect(resumedBaseline.baseline).toBeUndefined();

  // Finish baseline in small batches and assert the captured baseline snapshot.
  let current = baselineStep1;
  while (current.phase === "baseline") {
    current = await t.mutation(internal.billMigration.runMigrationBatch, {
      householdId: fx.householdId,
      batchSize: 2,
    });
  }
  expect(current.phase).toBe("plans");
  expect(current.baseline).toMatchObject({
    balance: 245_000n,
    postedBalance: 250_000n,
    pendingTotal: -5_000n,
    planCount: 4,
    pendingCount: 1,
    paydayCount: 3,
    activityCount: 4,
    accountVersion: 0,
  });

  // Interrupt #2: process only 1 plan batch (batchSize: 1) and simulate restart/resume.
  const step1 = await t.mutation(internal.billMigration.runMigrationBatch, {
    householdId: fx.householdId,
    batchSize: 1,
  });
  expect(step1).toMatchObject({ status: "migrating", phase: "plans", processed: 1, done: false });
  expect(step1.cursor).not.toBeNull();

  const resumed1 = await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
  });
  expect(resumed1).toMatchObject({
    status: "migrating",
    phase: "plans",
    rehearsalAttempts: 3,
  });

  // Process until we reach activity phase, then interrupt #3 mid-activity and resume.
  current = step1;
  while (current.phase !== "activity") {
    current = await t.mutation(internal.billMigration.runMigrationBatch, {
      householdId: fx.householdId,
      batchSize: 2,
    });
  }
  const partialActivity = await t.mutation(internal.billMigration.runMigrationBatch, {
    householdId: fx.householdId,
    batchSize: 1,
  });
  expect(partialActivity).toMatchObject({
    status: "migrating",
    phase: "activity",
    processed: 1,
    done: false,
  });

  const resumed2 = await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
  });
  expect(resumed2).toMatchObject({
    status: "migrating",
    phase: "activity",
    rehearsalAttempts: 4,
  });

  // Advance to verify phase, interrupt #4 mid-verification (batchSize: 2), resume and finish.
  current = partialActivity;
  while (current.phase !== "verify") {
    current = await t.mutation(internal.billMigration.runMigrationBatch, {
      householdId: fx.householdId,
      batchSize: 2,
    });
  }
  const partialVerify = await t.mutation(internal.billMigration.runMigrationBatch, {
    householdId: fx.householdId,
    batchSize: 2,
  });
  expect(partialVerify).toMatchObject({
    status: "migrating",
    phase: "verify",
    done: false,
  });
  const resumedVerify = await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
  });
  expect(resumedVerify).toMatchObject({
    status: "migrating",
    phase: "verify",
    rehearsalAttempts: 5,
  });

  // Finish remaining verification batches -> enters review with full verification.
  const completed1 = await drainMigrationBatches(t, fx.householdId, 2);
  expect(completed1.status).toBe("review");
  expect(completed1.phase).toBe("complete");
  expect(completed1.verified).toMatchObject({
    ok: true,
    issues: [],
    balance: 245_000n,
    postedBalance: 250_000n,
    pendingTotal: -5_000n,
    planCount: 4,
    pendingCount: 1,
    paydayCount: 3,
    activityCount: 4,
    migratedPlanCount: 4,
    migratedPendingCount: 1,
    migratedPaydayCount: 3,
    migratedActivityCount: 4,
    // 3 plans (past-due, undated, implicit reimbursement) + 1 pending + 1 overdue payday + 1 unmatched legacy payday activity = 6
    provisionalCount: 6,
    unresolvedProvisionalCount: 6,
    // Provisional magnitude: 8_500 + 6_000 + 12_500 + 5_000 + 0 + 265_000 = 297_000n
    provisionalTotalCents: 297_000n,
    // Only the clean Mortgage plan (-180_000n) is a verified commitment so far.
    verifiedCommitmentCents: 180_000n,
    estimatesIncomplete: true,
  });

  // Activation must be blocked until all provisional items are reviewed.
  await expect(
    t.mutation(internal.billMigration.activateRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("Cannot activate rollout while provisional items remain unreviewed");

  // Gated indexed paginated provisional read: unauth + other household rejected.
  await expect(
    t.query(api.billMigration.listProvisionalItems, {
      paginationOpts: { numItems: 2, cursor: null },
    }),
  ).rejects.toThrow("Not authenticated");
  await expect(
    other.query(api.billMigration.listProvisionalItems, {
      paginationOpts: { numItems: 2, cursor: null },
    }),
  ).rejects.toThrow("Migration review is not available");

  // Paginate across all 6 provisional items with page size 2.
  const collected: {
    sourceKind: string;
    sourceId: string;
    verifiedStartSlot?: string;
    seriesId?: string;
  }[] = [];
  let cursor: string | null = null;
  let pages = 0;
  for (;;) {
    const page: {
      page: {
        sourceKind: string;
        sourceId: string;
        verifiedStartSlot?: string;
        seriesId?: Id<"billPlans">;
      }[];
      isDone: boolean;
      continueCursor: string;
    } = await owner.query(api.billMigration.listProvisionalItems, {
      paginationOpts: { numItems: 2, cursor },
      reviewStatus: "pending" as const,
    });
    pages += 1;
    for (const item of page.page) {
      collected.push({
        sourceKind: item.sourceKind,
        sourceId: item.sourceId,
        verifiedStartSlot: item.verifiedStartSlot,
        seriesId: item.seriesId,
      });
    }
    if (page.isDone) break;
    cursor = page.continueCursor;
  }
  expect(pages).toBeGreaterThanOrEqual(3);
  expect(collected).toHaveLength(6);
  // Every provisional plan reuses its source plan id as immutable seriesId and has NO invented start slot.
  const pastDueItem = collected.find((x) => x.sourceId === String(fx.pastDuePlanId));
  expect(pastDueItem).toMatchObject({
    sourceKind: "plan",
    seriesId: fx.pastDuePlanId,
    verifiedStartSlot: undefined,
  });

  // Review 3 of the 6 provisional items before Rollback #1.
  // 1) Past-due plan: validate rejected without verifiedStartSlot or before original date.
  await expect(
    owner.mutation(api.billMigration.submitProvisionalReview, {
      sourceKind: "plan",
      sourceId: String(fx.pastDuePlanId),
      decision: "confirm_start_slot",
    }),
  ).rejects.toThrow("Verified start slot is required");
  await expect(
    owner.mutation(api.billMigration.submitProvisionalReview, {
      sourceKind: "plan",
      sourceId: String(fx.pastDuePlanId),
      decision: "confirm_start_slot",
      verifiedStartSlot: "2025-12-15",
    }),
  ).rejects.toThrow("cannot precede the original plan date");
  // Cross-household member cannot submit review for primary household.
  await expect(
    other.mutation(api.billMigration.submitProvisionalReview, {
      sourceKind: "plan",
      sourceId: String(fx.pastDuePlanId),
      decision: "confirm_start_slot",
      verifiedStartSlot: "2027-01-15",
    }),
  ).rejects.toThrow("Migration review is not enabled");

  const r1 = await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.pastDuePlanId),
    decision: "confirm_start_slot",
    verifiedStartSlot: "2027-01-15",
    notes: "Start tracking Jan 2027; 2026 already paid",
    requestId: "rev-past-due-1",
  });
  expect(r1).toMatchObject({
    idempotent: false,
    unresolvedProvisionalCount: 5,
    provisionalTotalCents: 288_500n,
    verifiedCommitmentCents: 188_500n,
    estimatesIncomplete: true,
  });

  // Retrying same requestId is idempotent; conflicting decision rejected.
  const r1Retry = await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.pastDuePlanId),
    decision: "confirm_start_slot",
    verifiedStartSlot: "2027-01-15",
    notes: "Start tracking Jan 2027; 2026 already paid",
    requestId: "rev-past-due-1",
  });
  expect(r1Retry).toMatchObject({ decisionId: r1.decisionId, idempotent: true });
  await expect(
    partner.mutation(api.billMigration.submitProvisionalReview, {
      sourceKind: "plan",
      sourceId: String(fx.pastDuePlanId),
      decision: "exclude_from_forecast",
      requestId: "rev-past-due-conflict",
    }),
  ).rejects.toThrow("Item has already been reviewed");

  // 2) Undated plan reviewed by partner with explicit start slot.
  await partner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.undatedPlanId),
    decision: "confirm_start_slot",
    verifiedStartSlot: "2026-12-31",
    requestId: "rev-undated-1",
  });

  // 3) Implicit reimbursement plan: requires explicit reimbursement boolean.
  await expect(
    owner.mutation(api.billMigration.submitProvisionalReview, {
      sourceKind: "plan",
      sourceId: String(fx.implicitReimbPlanId),
      decision: "confirm_start_slot",
      verifiedStartSlot: "2027-01-10",
    }),
  ).rejects.toThrow("Specify whether this item is a reimbursement");
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.implicitReimbPlanId),
    decision: "confirm_start_slot",
    verifiedStartSlot: "2027-01-10",
    reimbursement: true,
    requestId: "rev-reimb-1",
  });

  expect(await owner.query(api.billMigration.getMigrationStatus, {})).toMatchObject({
    status: "review",
    provisionalCount: 6,
    unresolvedProvisionalCount: 3,
    provisionalTotalCents: 270_000n,
    verifiedCommitmentCents: 194_500n,
    estimatesIncomplete: true,
    canReview: true,
    readyToActivate: false,
  });

  // -------------------------------------------------------------------------
  // Rollback #1 (pre-write): disables new path, retains decisions & items
  // -------------------------------------------------------------------------
  const rb1 = await t.mutation(internal.billMigration.rollbackRollout, {
    householdId: fx.householdId,
  });
  expect(rb1).toEqual({
    mode: "disabled_to_legacy",
    status: null,
    retainedDecisionsCount: 3,
    retainedItemsCount: 12,
  });
  expect(await owner.query(api.billMigration.getMigrationStatus, {})).toBeNull();
  expect(await owner.query(api.bills.view, { limit: 20 })).toMatchObject({
    balance: 245_000n,
    postedBalance: 250_000n,
    rollout: "legacy",
  });

  // -------------------------------------------------------------------------
  // Rehearsal #2 (interrupted again): persisted decisions survive -> NO repeat review!
  // -------------------------------------------------------------------------
  await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
    effectiveDate: "2026-12-23",
  });
  // Interrupt mid-plans & resume once more.
  await t.mutation(internal.billMigration.runMigrationBatch, {
    householdId: fx.householdId,
    batchSize: 2,
  });
  await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
  });
  const completed2 = await drainMigrationBatches(t, fx.householdId, 2);
  expect(completed2.status).toBe("review");
  expect(completed2.verified).toMatchObject({
    ok: true,
    issues: [],
    balance: 245_000n,
    postedBalance: 250_000n,
    planCount: 4,
    pendingCount: 1,
    paydayCount: 3,
    activityCount: 4,
    migratedPlanCount: 4,
    migratedPendingCount: 1,
    migratedPaydayCount: 3,
    migratedActivityCount: 4,
    provisionalCount: 6,
    // The 3 earlier decisions were automatically re-applied! No repeat review!
    unresolvedProvisionalCount: 3,
    provisionalTotalCents: 270_000n,
    verifiedCommitmentCents: 194_500n,
    estimatesIncomplete: true,
  });

  // Verify the 3 resolved items are listed under reviewStatus: "resolved" with their decisions.
  const resolvedPage = await owner.query(api.billMigration.listProvisionalItems, {
    paginationOpts: { numItems: 10, cursor: null },
    reviewStatus: "resolved",
  });
  expect(resolvedPage.page).toHaveLength(3);
  expect(resolvedPage.page.find((i) => i.sourceId === String(fx.pastDuePlanId))).toMatchObject({
    reviewStatus: "resolved",
    verifiedStartSlot: "2027-01-15",
    provisionalAmountCents: 0n,
    decision: { decision: "confirm_start_slot", verifiedStartSlot: "2027-01-15" },
  });

  // Finish reviewing the remaining 3 provisional items.
  // 4) Pending hold: match to clean Mortgage series or keep unmatched. Test unmatched here.
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "pending",
    sourceId: String(fx.pendingId),
    decision: "keep_pending_unmatched",
    requestId: "rev-pending-1",
  });
  // 5) Overdue unconfirmed payday: reject past confirm_start_slot, accept exclude_from_forecast.
  await expect(
    owner.mutation(api.billMigration.submitProvisionalReview, {
      sourceKind: "payday",
      sourceId: String(fx.overduePaydayId),
      decision: "confirm_start_slot",
      verifiedStartSlot: "2026-12-15",
    }),
  ).rejects.toThrow("cannot be in the past");
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "payday",
    sourceId: String(fx.overduePaydayId),
    decision: "exclude_from_forecast",
    requestId: "rev-payday-1",
  });
  // 6) Unmatched legacy payday activity: mark standalone.
  const finalReview = await partner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "activity",
    sourceId: String(fx.unmatchedLegacyPaydayActivityId),
    decision: "keep_standalone_activity",
    requestId: "rev-activity-1",
  });
  expect(finalReview).toMatchObject({
    unresolvedProvisionalCount: 0,
    provisionalTotalCents: 0n,
    // Mortgage 180_000 + Internet 8_500 + Water 6_000 + Electric hold 5_000 = 199_500n (reimbursement excluded).
    verifiedCommitmentCents: 199_500n,
    estimatesIncomplete: false,
  });

  expect(await owner.query(api.billMigration.getMigrationStatus, {})).toMatchObject({
    status: "review",
    unresolvedProvisionalCount: 0,
    provisionalTotalCents: 0n,
    verifiedCommitmentCents: 199_500n,
    estimatesIncomplete: false,
    readyToActivate: true,
  });

  // Activate rollout (internal only).
  const activated1 = await t.mutation(internal.billMigration.activateRollout, {
    householdId: fx.householdId,
  });
  expect(activated1).toMatchObject({
    status: "active",
    activatedAccountVersion: 0,
    verified: { ok: true, unresolvedProvisionalCount: 0, balance: 245_000n },
  });

  // Legacy write (without protect) is rejected while active.
  await expect(
    owner.mutation(api.bills.correctBalance, { previous: 245_000n, balance: 240_000n }),
  ).rejects.toThrow("Refresh to make this change");

  // -------------------------------------------------------------------------
  // Rollback #2 (before any active writes): cleanly disables new path & keeps all 6 decisions
  // -------------------------------------------------------------------------
  const rb2 = await t.mutation(internal.billMigration.rollbackRollout, {
    householdId: fx.householdId,
  });
  expect(rb2).toEqual({
    mode: "disabled_to_legacy",
    status: null,
    retainedDecisionsCount: 6,
    retainedItemsCount: 12,
  });

  // Re-run rehearsal #3: all 6 decisions auto-applied => 0 unresolved, ZERO repeat review!
  await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
    effectiveDate: "2026-12-23",
  });
  const completed3 = await drainMigrationBatches(t, fx.householdId, 3);
  expect(completed3.status).toBe("review");
  expect(completed3.verified).toMatchObject({
    ok: true,
    unresolvedProvisionalCount: 0,
    provisionalTotalCents: 0n,
    verifiedCommitmentCents: 199_500n,
    estimatesIncomplete: false,
    activityCount: 4,
    migratedActivityCount: 4,
  });

  // Activate again and perform a real protected write (bumps account.version 0 -> 1).
  await t.mutation(internal.billMigration.activateRollout, { householdId: fx.householdId });
  await owner.mutation(api.bills.correctBalance, {
    previous: 245_000n,
    balance: 240_000n,
    protect: { requestId: "active-write-1", accountVersion: 0 },
  });

  // Post-write rollback: MUST pause instead of deleting rollout (never restore stale legacy writers!).
  const rbPostWrite = await t.mutation(internal.billMigration.rollbackRollout, {
    householdId: fx.householdId,
    reason: "Investigating balance correction",
  });
  expect(rbPostWrite).toEqual({
    mode: "paused_after_writes",
    status: "paused",
    pauseReason: "Investigating balance correction",
  });

  // While paused: both legacy and protected writes are blocked, but verified balance & Activity remain readable!
  await expect(
    owner.mutation(api.bills.correctBalance, { previous: 240_000n, balance: 235_000n }),
  ).rejects.toThrow("Bill changes are paused");
  await expect(
    owner.mutation(api.bills.correctBalance, {
      previous: 240_000n,
      balance: 235_000n,
      protect: { requestId: "active-write-2", accountVersion: 1 },
    }),
  ).rejects.toThrow("Bill changes are paused");
  const pausedView = await owner.query(api.bills.view, { limit: 20 });
  expect(pausedView).toMatchObject({
    balance: 240_000n,
    postedBalance: 245_000n,
    rollout: "paused",
    accountVersion: 1,
  });
  expect(pausedView?.activity).toHaveLength(5);

  // Resume requires fresh paused integrity verification; stale verification is rejected.
  await expect(
    t.mutation(internal.billMigration.resumeRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("Verification is stale");

  const pausedVerify = await drainVerificationBatches(t, fx.householdId, 4);
  expect(pausedVerify.verified).toMatchObject({ ok: true, balance: 240_000n, activityCount: 5 });

  const resumedActive = await t.mutation(internal.billMigration.resumeRollout, {
    householdId: fx.householdId,
  });
  expect(resumedActive).toMatchObject({
    status: "active",
    verified: { ok: true, balance: 240_000n, activityCount: 5 },
  });

  // Original source rows were never mutated or duplicated across 3 rehearsals and 2+ rollbacks.
  const dbCounts = await t.run(async (ctx) => {
    let plans = 0;
    for await (const _ of ctx.db
      .query("billPlans")
      .withIndex("by_household", (q) => q.eq("householdId", fx.householdId)))
      plans++;
    let items = 0;
    for (const kind of ["plan", "pending", "payday", "activity"] as const) {
      for await (const _ of ctx.db
        .query("billMigrationItems")
        .withIndex("by_householdId_and_sourceKind", (q) =>
          q.eq("householdId", fx.householdId).eq("sourceKind", kind),
        ))
        items++;
    }
    let decisions = 0;
    for await (const _ of ctx.db
      .query("billMigrationReviewDecisions")
      .withIndex("by_householdId", (q) => q.eq("householdId", fx.householdId)))
      decisions++;
    const originalActivity = await ctx.db.get("billActivity", fx.unmatchedLegacyPaydayActivityId);
    const originalPlan = await ctx.db.get("billPlans", fx.pastDuePlanId);
    return { plans, items, decisions, originalActivity, originalPlan };
  });
  expect(dbCounts.plans).toBe(4);
  expect(dbCounts.items).toBe(12);
  expect(dbCounts.decisions).toBe(6);
  expect(dbCounts.originalActivity).toMatchObject({
    name: "Payday deposit",
    notes: "Payday · 2026-10-15",
    amount: 265_000n,
    date: "2026-10-15",
  });
  expect(dbCounts.originalPlan).toMatchObject({
    name: "Internet",
    date: "2026-01-15",
    amount: -8_500n,
  });
});

test("detects balance drift, missing source rows, and deleted history during verification and blocks activation/resume", async () => {
  const t = convexTest(schema, modules);
  const fx = await seedLegacyCopy(t);

  await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
    effectiveDate: "2026-12-23",
  });

  // Run all batches up to verify phase, then tamper with balance before verify runs.
  let step = await t.mutation(internal.billMigration.runMigrationBatch, {
    householdId: fx.householdId,
    batchSize: 10,
  });
  while (step.phase !== "verify") {
    step = await t.mutation(internal.billMigration.runMigrationBatch, {
      householdId: fx.householdId,
      batchSize: 10,
    });
  }

  // Simulate balance drift during migration.
  await t.run(async (ctx) => {
    const account = await ctx.db
      .query("billAccounts")
      .withIndex("by_household", (q) => q.eq("householdId", fx.householdId))
      .unique();
    await ctx.db.patch("billAccounts", account!._id, { balance: 200_000n });
  });

  // Drain verification batches -> must detect balance drift and stay in migrating/verify.
  let failedVerify = await t.mutation(internal.billMigration.runMigrationBatch, {
    householdId: fx.householdId,
    batchSize: 10,
  });
  while (!failedVerify.verified) {
    failedVerify = await t.mutation(internal.billMigration.runMigrationBatch, {
      householdId: fx.householdId,
      batchSize: 10,
    });
  }
  expect(failedVerify.done).toBe(false);
  expect(failedVerify.status).toBe("migrating");
  expect(failedVerify.verified.ok).toBe(false);
  expect(failedVerify.verified.issues.some((i) => i.includes("Balance drift"))).toBe(true);

  // Restore balance -> verification passes in bounded batches and enters review.
  await t.run(async (ctx) => {
    const account = await ctx.db
      .query("billAccounts")
      .withIndex("by_household", (q) => q.eq("householdId", fx.householdId))
      .unique();
    await ctx.db.patch("billAccounts", account!._id, { balance: 245_000n });
  });
  const okVerify = await drainMigrationBatches(t, fx.householdId, 10);
  expect(okVerify.done).toBe(true);
  expect(okVerify.status).toBe("review");

  // Resolve all provisional items and activate, then pause and simulate erased original activity.
  const owner = t.withIdentity(testIdentity("owner"));
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.pastDuePlanId),
    decision: "exclude_from_forecast",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.undatedPlanId),
    decision: "exclude_from_forecast",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.implicitReimbPlanId),
    decision: "exclude_from_forecast",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "pending",
    sourceId: String(fx.pendingId),
    decision: "match_pending_to_series",
    matchedSeriesId: fx.cleanPlanId,
    verifiedStartSlot: "2027-01-01",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "payday",
    sourceId: String(fx.overduePaydayId),
    decision: "exclude_from_forecast",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "activity",
    sourceId: String(fx.unmatchedLegacyPaydayActivityId),
    decision: "confirm_payday_link",
    matchedPaydayKey: "2026-11-2",
  });

  // Matching pending to clean series prevents double counting in verifiedCommitmentCents.
  expect(await owner.query(api.billMigration.getMigrationStatus, {})).toMatchObject({
    verifiedCommitmentCents: 180_000n,
    provisionalTotalCents: 0n,
    unresolvedProvisionalCount: 0,
    readyToActivate: true,
  });

  await t.mutation(internal.billMigration.activateRollout, { householdId: fx.householdId });
  await t.mutation(internal.billMigration.pauseRollout, {
    householdId: fx.householdId,
    reason: "Manual audit pause",
  });

  // Simulate deleted original activity row -> resumeRollout rejects stale verification first,
  // and after fresh bounded verifyMigration detects missing history, resumeRollout STILL fails.
  await t.run(async (ctx) => {
    await ctx.db.delete("billActivity", fx.normalActivityId);
  });
  await expect(
    t.mutation(internal.billMigration.resumeRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("Verification is stale");

  const pausedCheck = await drainVerificationBatches(t, fx.householdId, 5);
  expect(pausedCheck.verified?.ok).toBe(false);
  expect(pausedCheck.verified?.issues.some((i) => i.includes("Original activity rows lost"))).toBe(
    true,
  );
  await expect(
    t.mutation(internal.billMigration.resumeRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("Integrity verification failed");
});

test("rejects changed source silently inheriting stale decisions on rollback and rerun while preserving original rows and decisions", async () => {
  const t = convexTest(schema, modules);
  const fx = await seedLegacyCopy(t);
  const owner = t.withIdentity(testIdentity("owner"));

  // Rehearsal #1: complete and review all 6 provisional items.
  await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
    effectiveDate: "2026-12-23",
  });
  await drainMigrationBatches(t, fx.householdId, 10);

  const planDec1 = await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.pastDuePlanId),
    decision: "confirm_start_slot",
    verifiedStartSlot: "2027-01-15",
    requestId: "stale-plan-1",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.undatedPlanId),
    decision: "confirm_start_slot",
    verifiedStartSlot: "2026-12-31",
    requestId: "stale-undated-1",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.implicitReimbPlanId),
    decision: "confirm_start_slot",
    verifiedStartSlot: "2027-01-10",
    reimbursement: true,
    requestId: "stale-reimb-1",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "pending",
    sourceId: String(fx.pendingId),
    decision: "keep_pending_unmatched",
    requestId: "stale-pending-1",
  });
  const paydayDec1 = await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "payday",
    sourceId: String(fx.overduePaydayId),
    decision: "exclude_from_forecast",
    requestId: "stale-payday-1",
  });
  const actDec1 = await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "activity",
    sourceId: String(fx.unmatchedLegacyPaydayActivityId),
    decision: "keep_standalone_activity",
    requestId: "stale-act-1",
  });

  // Pre-write rollback returns to legacy while retaining all 6 decisions.
  const rb1 = await t.mutation(internal.billMigration.rollbackRollout, {
    householdId: fx.householdId,
  });
  expect(rb1).toMatchObject({ mode: "disabled_to_legacy", retainedDecisionsCount: 6 });

  // Mutate 3 source rows in legacy mode: pastDuePlan (amount changed), overduePayday (confirmed), unmatchedActivity (amount changed).
  await owner.mutation(api.bills.change, {
    action: {
      type: "save",
      ref: { id: fx.pastDuePlanId, revision: 1 },
      posted: false,
      plan: {
        name: "Internet",
        notes: "Updated price in legacy",
        amount: -9_900n,
        date: "2026-01-15",
        frequency: "Monthly",
        payday: false,
      },
    },
  });
  await owner.mutation(api.bills.updatePayday, {
    key: "2026-12-1",
    expected: "2026-12-15",
    date: "2026-12-15",
    amount: 260_000n,
  });
  await owner.mutation(api.bills.revisePosted, {
    id: fx.unmatchedLegacyPaydayActivityId,
    revision: 0,
    changes: {
      name: "Payday deposit",
      notes: "Payday · 2026-10-15",
      amount: 266_000n,
      date: "2026-10-15",
    },
  });

  // Rehearsal #2: unchanged 3 items auto-reapply; changed 3 items MUST NOT inherit stale decisions!
  await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
    effectiveDate: "2026-12-23",
  });
  const rerun = await drainMigrationBatches(t, fx.householdId, 4);
  expect(rerun.status).toBe("review");
  expect(rerun.verified).toMatchObject({
    ok: true,
    unresolvedProvisionalCount: 3,
    estimatesIncomplete: true,
  });

  const pendingItems = await owner.query(api.billMigration.listProvisionalItems, {
    paginationOpts: { numItems: 20, cursor: null },
    reviewStatus: "pending",
  });
  expect(pendingItems.page.map((p) => p.sourceId).sort()).toEqual(
    [
      String(fx.pastDuePlanId),
      String(fx.overduePaydayId),
      String(fx.unmatchedLegacyPaydayActivityId),
    ].sort(),
  );
  for (const item of pendingItems.page) {
    expect(item.decision).toBeNull();
    expect(item.ambiguityReasons).toContain("stale_decision_source_changed");
  }

  // Activation is blocked while changed sources await fresh review.
  await expect(
    t.mutation(internal.billMigration.activateRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("Cannot activate rollout while provisional items remain unreviewed");

  // Reusing the old requestId for the changed item is rejected.
  await expect(
    owner.mutation(api.billMigration.submitProvisionalReview, {
      sourceKind: "plan",
      sourceId: String(fx.pastDuePlanId),
      decision: "confirm_start_slot",
      verifiedStartSlot: "2027-02-15",
      requestId: "stale-plan-1",
    }),
  ).rejects.toThrow("Request ID reused");

  // Re-review the 3 changed items -> supersedes old decisions WITHOUT deleting original decisions.
  const planDec2 = await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.pastDuePlanId),
    decision: "confirm_start_slot",
    verifiedStartSlot: "2027-02-15",
    requestId: "stale-plan-2",
  });
  const paydayDec2 = await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "payday",
    sourceId: String(fx.overduePaydayId),
    decision: "confirm_start_slot",
    verifiedStartSlot: "2026-12-23",
    requestId: "stale-payday-2",
  });
  const actDec2 = await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "activity",
    sourceId: String(fx.unmatchedLegacyPaydayActivityId),
    decision: "keep_standalone_activity",
    requestId: "stale-act-2",
  });

  // Original historical decisions remain intact and linked via supersededBy / supersedesDecisionId.
  const history = await t.run(async (ctx) => ({
    oldPlan: await ctx.db.get("billMigrationReviewDecisions", planDec1.decisionId),
    newPlan: await ctx.db.get("billMigrationReviewDecisions", planDec2.decisionId),
    oldPayday: await ctx.db.get("billMigrationReviewDecisions", paydayDec1.decisionId),
    newPayday: await ctx.db.get("billMigrationReviewDecisions", paydayDec2.decisionId),
    oldAct: await ctx.db.get("billMigrationReviewDecisions", actDec1.decisionId),
    newAct: await ctx.db.get("billMigrationReviewDecisions", actDec2.decisionId),
  }));
  expect(history.oldPlan).toMatchObject({
    verifiedStartSlot: "2027-01-15",
    supersededBy: planDec2.decisionId,
  });
  expect(history.newPlan).toMatchObject({
    verifiedStartSlot: "2027-02-15",
    supersedesDecisionId: planDec1.decisionId,
  });
  expect(history.oldPayday?.supersededBy).toBe(paydayDec2.decisionId);
  expect(history.oldAct?.supersededBy).toBe(actDec2.decisionId);

  // Rollback again with NO further source edits -> Rehearsal #3 auto-applies the NEW decisions cleanly!
  await t.mutation(internal.billMigration.rollbackRollout, { householdId: fx.householdId });
  await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
    effectiveDate: "2026-12-23",
  });
  const rerun2 = await drainMigrationBatches(t, fx.householdId, 5);
  expect(rerun2.status).toBe("review");
  expect(rerun2.verified).toMatchObject({
    ok: true,
    unresolvedProvisionalCount: 0,
    estimatesIncomplete: false,
  });
  expect(
    (await t.mutation(internal.billMigration.activateRollout, { householdId: fx.householdId }))
      .status,
  ).toBe("active");
});

test("refuses pauseRollout before activation and requires activatedAt, completed baseline, reviewed state, and fresh verification for resumeRollout", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 23, 12));
  const t = convexTest(schema, modules);
  const fx = await seedLegacyCopy(t);
  const owner = t.withIdentity(testIdentity("owner"));

  // Start migration in baseline phase: pauseRollout MUST be refused before activation.
  await t.mutation(internal.billMigration.startMigration, {
    householdId: fx.householdId,
    effectiveDate: "2026-12-23",
  });
  await expect(
    t.mutation(internal.billMigration.pauseRollout, {
      householdId: fx.householdId,
      reason: "Attempt pause during baseline start",
    }),
  ).rejects.toThrow('Cannot pause rollout from status "migrating"');

  // Partial baseline batch: still migrating/baseline -> pauseRollout still refused.
  const b1 = await t.mutation(internal.billMigration.runMigrationBatch, {
    householdId: fx.householdId,
    batchSize: 1,
  });
  expect(b1).toMatchObject({ status: "migrating", phase: "baseline", done: false });
  await expect(
    t.mutation(internal.billMigration.pauseRollout, {
      householdId: fx.householdId,
      reason: "Attempt pause mid-baseline",
    }),
  ).rejects.toThrow('Cannot pause rollout from status "migrating"');

  // Rollout document remains untouched in migrating/baseline with no pause metadata.
  const midBaseline = await t.query(internal.billMigration.getRolloutStatusInternal, {
    householdId: fx.householdId,
  });
  expect(midBaseline).toMatchObject({ status: "migrating", phase: "baseline" });
  expect(midBaseline?.pausedAt).toBeUndefined();
  expect(midBaseline?.pausedAfterWrites).toBeUndefined();

  // Advance into plans phase (post-baseline, still migrating): pauseRollout still refused.
  let step = b1;
  while (step.phase === "baseline") {
    step = await t.mutation(internal.billMigration.runMigrationBatch, {
      householdId: fx.householdId,
      batchSize: 4,
    });
  }
  expect(step).toMatchObject({ status: "migrating", phase: "plans" });
  await expect(
    t.mutation(internal.billMigration.pauseRollout, {
      householdId: fx.householdId,
      reason: "Attempt pause during plans",
    }),
  ).rejects.toThrow('Cannot pause rollout from status "migrating"');

  // Drain to review (6 unresolved provisional items): pauseRollout MUST be refused in review.
  const reviewDone = await drainMigrationBatches(t, fx.householdId, 10);
  expect(reviewDone.status).toBe("review");
  await expect(
    t.mutation(internal.billMigration.pauseRollout, {
      householdId: fx.householdId,
      reason: "Attempt pause during review",
    }),
  ).rejects.toThrow('Cannot pause rollout from status "review"');

  // Resolve all 6 provisional items: still in review (not yet activated) -> pauseRollout still refused.
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.pastDuePlanId),
    decision: "exclude_from_forecast",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.undatedPlanId),
    decision: "exclude_from_forecast",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: String(fx.implicitReimbPlanId),
    decision: "exclude_from_forecast",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "pending",
    sourceId: String(fx.pendingId),
    decision: "keep_pending_unmatched",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "payday",
    sourceId: String(fx.overduePaydayId),
    decision: "exclude_from_forecast",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "activity",
    sourceId: String(fx.unmatchedLegacyPaydayActivityId),
    decision: "keep_standalone_activity",
  });
  await expect(
    t.mutation(internal.billMigration.pauseRollout, {
      householdId: fx.householdId,
      reason: "Attempt pause after review before activation",
    }),
  ).rejects.toThrow('Cannot pause rollout from status "review"');

  // Activate rollout -> now pauseRollout is permitted, and double-pause is refused.
  await t.mutation(internal.billMigration.activateRollout, { householdId: fx.householdId });
  vi.setSystemTime(Date.UTC(2026, 11, 23, 12, 5));
  const paused = await t.mutation(internal.billMigration.pauseRollout, {
    householdId: fx.householdId,
    reason: "Post-activation pause",
  });
  expect(paused.status).toBe("paused");
  await expect(
    t.mutation(internal.billMigration.pauseRollout, {
      householdId: fx.householdId,
      reason: "Second pause while paused",
    }),
  ).rejects.toThrow('Cannot pause rollout from status "paused"');

  // Fresh verification required before resume: stale before verify, rejected while in-progress.
  await expect(
    t.mutation(internal.billMigration.resumeRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("Verification is stale");

  vi.setSystemTime(Date.UTC(2026, 11, 23, 12, 6));
  const partialVerify = await t.mutation(internal.billMigration.verifyMigration, {
    householdId: fx.householdId,
    batchSize: 2,
  });
  expect(partialVerify.done).toBe(false);
  await expect(
    t.mutation(internal.billMigration.resumeRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("Verification is still in progress");

  const fullVerify = await drainVerificationBatches(t, fx.householdId, 10);
  expect(fullVerify.verified).toMatchObject({ ok: true, forStatus: "paused" });

  // Snapshot the valid paused rollout so we can test every resumeRollout precondition guard.
  const validSnapshot = (await t.query(internal.billMigration.getRolloutStatusInternal, {
    householdId: fx.householdId,
  }))!;

  // 1) Missing activatedAt -> resumeRollout rejected.
  await t.run(async (ctx) => {
    await ctx.db.patch("billRollouts", validSnapshot._id, { activatedAt: undefined });
  });
  await expect(
    t.mutation(internal.billMigration.resumeRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("never activated");

  // 2) Missing completed baseline -> resumeRollout rejected.
  await t.run(async (ctx) => {
    await ctx.db.patch("billRollouts", validSnapshot._id, {
      activatedAt: validSnapshot.activatedAt,
      baseline: undefined,
    });
  });
  await expect(
    t.mutation(internal.billMigration.resumeRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("completed baseline");

  // 3) Incomplete baselineWork still present -> resumeRollout rejected.
  await t.run(async (ctx) => {
    await ctx.db.patch("billRollouts", validSnapshot._id, {
      baseline: validSnapshot.baseline,
      baselineWork: {
        step: "plans",
        cursor: null,
        balance: 245_000n,
        accountVersion: 0,
        planCount: 0,
        pendingCount: 0,
        pendingTotal: 0n,
        paydayCount: 0,
        activityCount: 0,
        startedAt: Date.now(),
      },
    });
  });
  await expect(
    t.mutation(internal.billMigration.resumeRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("completed baseline");

  // 4) Unfinished migration phase -> resumeRollout rejected.
  await t.run(async (ctx) => {
    await ctx.db.patch("billRollouts", validSnapshot._id, {
      baselineWork: undefined,
      phase: "verify",
    });
  });
  await expect(
    t.mutation(internal.billMigration.resumeRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("before migration has completed");

  // 5) Unreviewed state on rollout (unresolvedProvisionalCount / estimatesIncomplete) -> rejected.
  await t.run(async (ctx) => {
    await ctx.db.patch("billRollouts", validSnapshot._id, {
      phase: "complete",
      unresolvedProvisionalCount: 1,
      estimatesIncomplete: true,
    });
  });
  await expect(
    t.mutation(internal.billMigration.resumeRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("provisional items remain unreviewed");

  // 6) Verification started before pausedAt -> rejected as stale.
  await t.run(async (ctx) => {
    await ctx.db.patch("billRollouts", validSnapshot._id, {
      unresolvedProvisionalCount: 0,
      estimatesIncomplete: false,
      verified: {
        ...validSnapshot.verified!,
        startedAt: validSnapshot.pausedAt! - 1,
      },
    });
  });
  await expect(
    t.mutation(internal.billMigration.resumeRollout, { householdId: fx.householdId }),
  ).rejects.toThrow("Verification is stale");

  // Restore valid verified state -> resumeRollout succeeds cleanly!
  await t.run(async (ctx) => {
    await ctx.db.patch("billRollouts", validSnapshot._id, {
      verified: validSnapshot.verified,
    });
  });
  const resumed = await t.mutation(internal.billMigration.resumeRollout, {
    householdId: fx.householdId,
  });
  expect(resumed).toMatchObject({ status: "active", verified: { ok: true, forStatus: "active" } });
});

test("rollback before paused verification refuses without latching a zero-write rollout", async () => {
  const t = convexTest(schema, modules);
  const householdId = await t.run(async (ctx) => {
    const { householdId } = await insertHousehold(ctx, {
      owner: "zerowrite",
      inviteCode: "ZERO001",
    });
    await ctx.db.insert("billAccounts", { householdId, balance: 50_000n });
    return householdId;
  });
  await t.mutation(internal.billMigration.startMigration, {
    householdId,
    effectiveDate: "2026-12-23",
  });
  await drainMigrationBatches(t, householdId, 10);
  await t.mutation(internal.billMigration.activateRollout, { householdId });
  await t.mutation(internal.billMigration.pauseRollout, { householdId, reason: "Check" });

  await expect(t.mutation(internal.billMigration.rollbackRollout, { householdId })).rejects.toThrow(
    "run verifyMigration first",
  );
  const rollout = await t.run((ctx) =>
    ctx.db
      .query("billRollouts")
      .withIndex("by_householdId", (q) => q.eq("householdId", householdId))
      .unique(),
  );
  expect(rollout).toMatchObject({
    status: "paused",
    pauseReason: "Check",
    pausedAfterWrites: false,
  });

  await drainVerificationBatches(t, householdId, 10);
  expect(await t.mutation(internal.billMigration.rollbackRollout, { householdId })).toMatchObject({
    mode: "disabled_to_legacy",
    status: null,
  });
});
