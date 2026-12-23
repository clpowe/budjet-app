import { describe, expect, it } from "vite-plus/test";
import { forecastOccurrences, type PendingDebit } from "../../shared/utils/bill-forecast";
import type { ExpandedOccurrence } from "../../shared/utils/bill-schedule";
import { getLocalDateKey } from "../../shared/utils/local-date";
import {
  MAX_OBLIGATION_BATCH_SIZE,
  applyObligationResolutionToForecastInput,
  applyObligationUndoToForecastInput,
  buildObligationBacklog,
  buildResolveObligationsArgs,
  buildUndoObligationArgs,
  classifyObligationDueStatus,
  clearObligationSelection,
  createObligationSelection,
  excludeCoveredObligations,
  findLaterCheckpoints,
  isObligationConflictError,
  isObligationOverdue,
  markObligationWriteConflict,
  obligationKey,
  previewObligationResolution,
  previewObligationUndo,
  reconcileObligationSelection,
  reconfirmObligationSelection,
  resolutionBalanceImpact,
  selectOldestObligations,
  setObligationAction,
  sortObligationsOldestFirst,
  summarizeMonthScheduleVsPrior,
  takeBoundedObligations,
  toggleObligationSelection,
  type BillObligation,
  type ObligationsSnapshot,
  type ReconciliationCheckpoint,
  type UndoableObligationActivity,
} from "../../shared/utils/bill-obligations";

function makeObligation(overrides: Partial<BillObligation> = {}): BillObligation {
  const date = overrides.date ?? "2026-12-01";
  return {
    planId: overrides.planId ?? "plan-rent",
    seriesId: overrides.seriesId ?? "series-rent",
    slot: overrides.slot ?? 0,
    revision: overrides.revision ?? 1,
    originalDate: overrides.originalDate ?? date,
    date,
    name: overrides.name ?? "Rent",
    amount: overrides.amount ?? 100_000n,
  };
}

function makeSnapshot(
  items: readonly BillObligation[],
  overrides: Partial<Omit<ObligationsSnapshot, "items">> = {},
): ObligationsSnapshot {
  return {
    items,
    incomplete: overrides.incomplete ?? false,
    accountVersion: overrides.accountVersion ?? 1,
  };
}

describe("oldest-first backlog, overdue boundaries, and incomplete handling", () => {
  it("orders three missed monthly bills spanning a year boundary oldest-first and retains original dates", () => {
    const nov = makeObligation({
      planId: "plan-rent",
      seriesId: "series-rent",
      slot: 0,
      originalDate: "2026-11-15",
      date: "2026-11-15",
      amount: 120_000n,
    });
    const decMoved = makeObligation({
      planId: "plan-rent",
      seriesId: "series-rent",
      slot: 1,
      originalDate: "2026-12-15",
      date: "2026-12-18",
      amount: 120_000n,
    });
    const jan = makeObligation({
      planId: "plan-rent",
      seriesId: "series-rent",
      slot: 2,
      originalDate: "2027-01-15",
      date: "2027-01-15",
      amount: 125_000n,
    });

    const backlog = buildObligationBacklog(makeSnapshot([jan, nov, decMoved]), {
      today: "2027-02-01",
    });

    expect(backlog.overdue.map((item) => [item.slot, item.originalDate, item.date])).toEqual([
      [0, "2026-11-15", "2026-11-15"],
      [1, "2026-12-15", "2026-12-18"],
      [2, "2027-01-15", "2027-01-15"],
    ]);
    expect(backlog.priorMonths).toHaveLength(3);
    expect(backlog.currentMonthOverdue).toHaveLength(0);
    expect(backlog.totals.overdue).toEqual({
      knownTotal: 365_000n,
      exactTotal: 365_000n,
      knownCount: 3,
      complete: true,
    });
  });

  it("marks a bill overdue only the day after its due date in the household time zone", () => {
    const bill = makeObligation({ date: "2026-12-23" });
    const instant = Date.parse("2026-12-24T02:00:00Z");

    const nyToday = getLocalDateKey(instant, "America/New_York"); // 2026-12-23
    const utcToday = getLocalDateKey(instant, "UTC"); // 2026-12-24

    expect(nyToday).toBe("2026-12-23");
    expect(classifyObligationDueStatus(bill, nyToday)).toBe("due_today");
    expect(isObligationOverdue(bill, nyToday)).toBe(false);

    expect(utcToday).toBe("2026-12-24");
    expect(classifyObligationDueStatus(bill, utcToday)).toBe("overdue");
    expect(isObligationOverdue(bill, utcToday)).toBe(true);

    expect(classifyObligationDueStatus(bill, "2026-12-22")).toBe("upcoming");
  });

  it("never presents an incomplete backlog as complete", () => {
    const items = [
      makeObligation({ slot: 0, date: "2026-10-15", amount: 50_000n }),
      makeObligation({ slot: 1, date: "2026-11-15", amount: 50_000n }),
    ];

    const backlog = buildObligationBacklog(makeSnapshot(items, { incomplete: true }), {
      today: "2026-12-23",
    });

    expect(backlog.incomplete).toBe(true);
    expect(backlog.totals.overdue).toEqual({
      knownTotal: 100_000n,
      exactTotal: null,
      knownCount: 2,
      complete: false,
    });
    expect(backlog.totals.priorMonths.exactTotal).toBeNull();
    expect(backlog.totals.priorMonths.complete).toBe(false);
    expect(backlog.totals.all.exactTotal).toBeNull();
  });

  it("sorts deterministically when effective dates match by originalDate, seriesId, slot, planId", () => {
    const items = [
      makeObligation({
        planId: "p-b",
        seriesId: "s-b",
        slot: 1,
        originalDate: "2026-12-01",
        date: "2026-12-10",
      }),
      makeObligation({
        planId: "p-a",
        seriesId: "s-a",
        slot: 2,
        originalDate: "2026-12-01",
        date: "2026-12-10",
      }),
      makeObligation({
        planId: "p-a",
        seriesId: "s-a",
        slot: 0,
        originalDate: "2026-11-28",
        date: "2026-12-10",
      }),
    ];

    expect(sortObligationsOldestFirst(items).map((item) => obligationKey(item))).toEqual([
      "s-a:0",
      "s-a:2",
      "s-b:1",
    ]);
  });
});

describe("current-month scheduled total separation and pending coverage", () => {
  it("keeps current-month scheduled totals separate from prior obligations and excludes pending duplicates", () => {
    const priorNov = makeObligation({
      planId: "p-rent",
      seriesId: "rent",
      slot: 0,
      date: "2026-11-15",
      amount: 100_000n,
    });
    const priorDecCovered = makeObligation({
      planId: "p-rent",
      seriesId: "rent",
      slot: 1,
      date: "2026-12-15",
      amount: 100_000n,
    });
    const janOverdue = makeObligation({
      planId: "p-water",
      seriesId: "water",
      slot: 0,
      date: "2027-01-05",
      amount: 6_500n,
    });

    const scheduledOccurrences: ExpandedOccurrence[] = [
      {
        seriesId: "rent",
        slot: 0,
        originalDate: "2026-11-15",
        date: "2026-11-15",
        amount: 100_000n,
        kind: "bill",
      },
      {
        seriesId: "rent",
        slot: 1,
        originalDate: "2026-12-15",
        date: "2026-12-15",
        amount: 100_000n,
        kind: "bill",
      },
      {
        seriesId: "water",
        slot: 0,
        originalDate: "2027-01-05",
        date: "2027-01-05",
        amount: 6_500n,
        kind: "bill",
      },
      {
        seriesId: "internet",
        slot: 0,
        originalDate: "2027-01-25",
        date: "2027-01-25",
        amount: 8_500n,
        kind: "bill",
      },
      {
        seriesId: "bonus",
        slot: 0,
        originalDate: "2027-01-20",
        date: "2027-01-20",
        amount: 50_000n,
        kind: "income",
      },
    ];

    const pending: PendingDebit[] = [
      {
        id: "pend-dec-rent",
        date: "2026-12-16",
        amount: -100_000n,
        reflected: false,
        occurrence: { seriesId: "rent", slot: 1 },
      },
    ];

    const summary = summarizeMonthScheduleVsPrior({
      today: "2027-01-20",
      backlog: makeSnapshot([priorNov, priorDecCovered, janOverdue], { incomplete: true }),
      scheduledOccurrences,
      pending,
    });

    expect(summary.month).toBe("2027-01");
    // Current-month scheduled total includes ONLY January bills (water + internet), never Nov/Dec rent or income.
    expect(summary.currentMonthScheduled.total).toBe(15_000n);
    expect(summary.currentMonthScheduled.overdueInMonthTotal).toBe(6_500n);
    expect(summary.currentMonthScheduled.remainingInMonthTotal).toBe(8_500n);
    expect(summary.currentMonthScheduled.items.map((item) => item.seriesId)).toEqual([
      "water",
      "internet",
    ]);

    // Prior obligations exclude Dec rent covered by the pending payment and flag incomplete!
    expect(summary.priorObligations.items.map((item) => obligationKey(item))).toEqual(["rent:0"]);
    expect(summary.priorObligations.total).toEqual({
      knownTotal: 100_000n,
      exactTotal: null,
      knownCount: 1,
      complete: false,
    });
    expect(summary.combinedDue).toEqual({
      knownTotal: 115_000n,
      exactTotal: null,
      knownCount: 3,
      complete: false,
    });
  });

  it("prevents double reservation for a pending payment and keeps forecast exact once posted", () => {
    const occurrences: ExpandedOccurrence[] = [
      {
        seriesId: "rent",
        slot: 0,
        originalDate: "2026-12-01",
        date: "2026-12-01",
        amount: 100_000n,
        kind: "bill",
      },
      {
        seriesId: "power",
        slot: 0,
        originalDate: "2026-12-28",
        date: "2026-12-28",
        amount: 15_000n,
        kind: "bill",
      },
    ];

    // Stage 1: Pending payment covers rent:0 (not yet reflected in balance $200k).
    const pending: PendingDebit[] = [
      {
        id: "pend-1",
        date: "2026-12-02",
        amount: -100_000n,
        reflected: false,
        occurrence: { seriesId: "rent", slot: 0 },
      },
    ];
    const coveredCheck = excludeCoveredObligations(
      [makeObligation({ seriesId: "rent", slot: 0, date: "2026-12-01", amount: 100_000n })],
      { pending },
    );
    expect(coveredCheck.active).toEqual([]);
    expect(coveredCheck.coveredByPending).toHaveLength(1);

    const whilePending = forecastOccurrences(
      { today: "2026-12-23", balance: 200_000n, pending, months: 1 },
      occurrences,
    );
    expect(whilePending.closing).toBe(85_000n);
    expect(whilePending.timeline.filter((e) => e.kind === "overdue")).toHaveLength(0);

    // Stage 2: Pending payment posts -> recorded balance drops by $100k, pending cleared, rent:0 settled.
    const afterPosted = forecastOccurrences(
      {
        today: "2026-12-23",
        balance: 100_000n,
        pending: [],
        settled: [{ seriesId: "rent", slot: 0 }],
        months: 1,
      },
      occurrences,
    );
    expect(afterPosted.closing).toBe(85_000n);
    expect(afterPosted.timeline.map((e) => e.id)).toEqual(["power:0"]);
  });
});

describe("bounded selection, batch limit 50, and action previews", () => {
  it("enforces the 50-item backend batch limit in selection, slicing, preview, and arg building", () => {
    expect(MAX_OBLIGATION_BATCH_SIZE).toBe(50);

    const seventyFive = Array.from({ length: 75 }, (_, i) =>
      makeObligation({
        planId: `plan-${String(i).padStart(2, "0")}`,
        seriesId: `series-${String(i).padStart(2, "0")}`,
        slot: i,
        date: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
        amount: 1_000n,
      }),
    );
    const snapshot = makeSnapshot(seventyFive, { accountVersion: 4 });

    const bounded = takeBoundedObligations(seventyFive);
    expect(bounded.batch).toHaveLength(50);
    expect(bounded.remaining).toHaveLength(25);
    expect(bounded.truncated).toBe(true);

    let state = createObligationSelection(snapshot, { balance: 100_000n, action: "paid" });
    const bulk = selectOldestObligations(state, snapshot);
    state = bulk.state;

    expect(bulk.limitReached).toBe(true);
    expect(bulk.truncatedCount).toBe(25);
    expect(state.selectedKeys).toHaveLength(50);

    // Attempting to add a 51st item is rejected cleanly.
    const fiftyFirstKey = obligationKey(bounded.remaining[0]!);
    const rejected = toggleObligationSelection(state, snapshot, fiftyFirstKey);
    expect(rejected.limitReached).toBe(true);
    expect(rejected.state.selectedKeys).toHaveLength(50);

    const preview = previewObligationResolution(state);
    expect(preview.selectedCount).toBe(50);
    expect(preview.selectedTotal).toBe(50_000n);
    expect(preview.balanceChange).toBe(-50_000n);
    expect(preview.resultingBalance).toBe(50_000n);
    expect(preview.remainingCapacity).toBe(0);
    expect(preview.exceedsBatchLimit).toBe(false);
    expect(preview.canCommit).toBe(true);

    const built = buildResolveObligationsArgs(state, { requestId: "req-batch-50" });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.args.protect).toEqual({ requestId: "req-batch-50", accountVersion: 4 });
      expect(built.args.items).toHaveLength(50);
      expect(built.args.action).toBe("paid");
    }

    // Defense-in-depth: an artificially over-limit state cannot commit.
    const overLimitState = {
      ...state,
      selectedKeys: [...state.selectedKeys, fiftyFirstKey],
      currentSnapshots: {
        ...state.currentSnapshots,
        [fiftyFirstKey]: bounded.remaining[0]!,
      },
    };
    const overPreview = previewObligationResolution(overLimitState);
    expect(overPreview.exceedsBatchLimit).toBe(true);
    expect(overPreview.overflowCount).toBe(1);
    expect(overPreview.canCommit).toBe(false);
    expect(buildResolveObligationsArgs(overLimitState, { requestId: "req-51" })).toEqual({
      ok: false,
      reason: "batch_limit_exceeded",
    });
  });

  it("previews Mark paid, Already reflected, and Skip and updates forecast reservations accurately", () => {
    const billA = makeObligation({
      planId: "p-a",
      seriesId: "rent",
      slot: 0,
      date: "2026-12-01",
      amount: 30_000n,
    });
    const billB = makeObligation({
      planId: "p-b",
      seriesId: "water",
      slot: 0,
      date: "2026-12-05",
      amount: 10_000n,
    });
    const snapshot = makeSnapshot([billA, billB], { accountVersion: 7 });
    const occurrences: ExpandedOccurrence[] = [
      {
        seriesId: "rent",
        slot: 0,
        originalDate: "2026-12-01",
        date: "2026-12-01",
        amount: 30_000n,
        kind: "bill",
      },
      {
        seriesId: "water",
        slot: 0,
        originalDate: "2026-12-05",
        date: "2026-12-05",
        amount: 10_000n,
        kind: "bill",
      },
      {
        seriesId: "internet",
        slot: 0,
        originalDate: "2026-12-28",
        date: "2026-12-28",
        amount: 5_000n,
        kind: "bill",
      },
    ];
    const baseForecastInput = { today: "2026-12-23", balance: 60_000n, months: 1 };
    const beforeForecast = forecastOccurrences(baseForecastInput, occurrences);
    expect(beforeForecast.closing).toBe(15_000n); // 60k - 30k - 10k - 5k

    let state = createObligationSelection(snapshot, {
      balance: 60_000n,
      action: "paid",
      initialKeys: [obligationKey(billA), obligationKey(billB)],
    });

    // 1. Mark paid: deducts once, removes reservation -> projected close unchanged ($150).
    const paidPreview = previewObligationResolution(state);
    expect(paidPreview).toMatchObject({
      action: "paid",
      selectedCount: 2,
      selectedTotal: 40_000n,
      balanceChange: -40_000n,
      resultingBalance: 20_000n,
      forecastReservationRemoved: 40_000n,
      projectedBalanceDelta: 0n,
      canCommit: true,
    });
    const paidForecast = forecastOccurrences(
      applyObligationResolutionToForecastInput(baseForecastInput, {
        items: paidPreview.items,
        action: "paid",
      }),
      occurrences,
    );
    expect(paidForecast.opening).toBe(20_000n);
    expect(paidForecast.closing).toBe(15_000n);

    // 2. Already reflected: zero balance impact, removes reservation -> projected close rises by $400.
    state = setObligationAction(state, "reflected");
    const reflectedPreview = previewObligationResolution(state);
    expect(reflectedPreview).toMatchObject({
      action: "reflected",
      selectedCount: 2,
      selectedTotal: 40_000n,
      balanceChange: 0n,
      resultingBalance: 60_000n,
      forecastReservationRemoved: 40_000n,
      projectedBalanceDelta: 40_000n,
    });
    const reflectedForecast = forecastOccurrences(
      applyObligationResolutionToForecastInput(baseForecastInput, {
        items: reflectedPreview.items,
        action: "reflected",
      }),
      occurrences,
    );
    expect(reflectedForecast.opening).toBe(60_000n);
    expect(reflectedForecast.closing).toBe(55_000n);

    // 3. Skip: zero balance impact, waives only selected occurrences -> projected close rises by $400.
    state = setObligationAction(state, "skip");
    const skipPreview = previewObligationResolution(state);
    expect(skipPreview).toMatchObject({
      action: "skip",
      balanceChange: 0n,
      resultingBalance: 60_000n,
      projectedBalanceDelta: 40_000n,
    });
    expect(resolutionBalanceImpact([billA, billB], "skip")).toBe(0n);
  });

  it("refuses selecting an obligation covered by a pending payment", () => {
    const bill = makeObligation({ seriesId: "rent", slot: 0, date: "2026-12-01" });
    const snapshot = makeSnapshot([bill]);
    const state = createObligationSelection(snapshot);
    const pending: PendingDebit[] = [
      {
        id: "pend-1",
        date: "2026-12-02",
        amount: -100_000n,
        reflected: false,
        occurrence: { seriesId: "rent", slot: 0 },
      },
    ];

    const updated = toggleObligationSelection(state, snapshot, obligationKey(bill), { pending });
    expect(updated.state.selectedKeys).toEqual([]);
  });

  it("treats missing balance as unknown (never zero), disables commit/arg building, and retains legitimate 0n", () => {
    const bill = makeObligation({
      planId: "p-rent",
      seriesId: "rent",
      slot: 0,
      date: "2026-12-01",
      amount: 30_000n,
    });
    const snapshot = makeSnapshot([bill], { accountVersion: 3 });

    // No recorded balance on state or options: unknown for paid, reflected, and skip.
    let unknownState = createObligationSelection(snapshot, {
      action: "paid",
      initialKeys: [obligationKey(bill)],
    });
    for (const action of ["paid", "reflected", "skip"] as const) {
      unknownState = setObligationAction(unknownState, action);
      const preview = previewObligationResolution(unknownState);
      expect(preview.currentBalance).toBeNull();
      expect(preview.resultingBalance).toBeNull();
      expect(preview.selectedTotal).toBe(30_000n);
      expect(preview.balanceChange).toBe(action === "paid" ? -30_000n : 0n);
      expect(preview.canCommit).toBe(false);
      expect(buildResolveObligationsArgs(unknownState, { requestId: `req-${action}` })).toEqual({
        ok: false,
        reason: "missing_balance",
      });
    }

    // Passing a recorded balance override unlocks preview and arg building (including legitimate 0n).
    unknownState = setObligationAction(unknownState, "paid");
    const overridePreview = previewObligationResolution(unknownState, { currentBalance: 50_000n });
    expect(overridePreview).toMatchObject({
      currentBalance: 50_000n,
      resultingBalance: 20_000n,
      canCommit: true,
    });
    expect(
      buildResolveObligationsArgs(unknownState, {
        requestId: "req-override",
        currentBalance: 50_000n,
      }),
    ).toEqual({
      ok: true,
      args: {
        protect: { requestId: "req-override", accountVersion: 3 },
        items: [{ planId: "p-rent", slot: 0, revision: 1 }],
        action: "paid",
      },
    });
    const zeroOverride = previewObligationResolution(unknownState, { currentBalance: 0n });
    expect(zeroOverride).toMatchObject({
      currentBalance: 0n,
      resultingBalance: -30_000n,
      canCommit: true,
    });
    expect(
      buildResolveObligationsArgs(unknownState, {
        requestId: "req-zero-override",
        currentBalance: 0n,
      }).ok,
    ).toBe(true);

    // Legitimate 0n recorded on state stays valid for all actions.
    let zeroState = createObligationSelection(snapshot, {
      balance: 0n,
      action: "paid",
      initialKeys: [obligationKey(bill)],
    });
    for (const action of ["paid", "reflected", "skip"] as const) {
      zeroState = setObligationAction(zeroState, action);
      const preview = previewObligationResolution(zeroState);
      expect(preview.currentBalance).toBe(0n);
      expect(preview.resultingBalance).toBe(action === "paid" ? -30_000n : 0n);
      expect(preview.canCommit).toBe(true);
      expect(buildResolveObligationsArgs(zeroState, { requestId: `req-zero-${action}` }).ok).toBe(
        true,
      );
    }

    // Earlier validation checks still take precedence over missing_balance.
    const emptyNoBalance = createObligationSelection(snapshot);
    expect(buildResolveObligationsArgs(emptyNoBalance, { requestId: "req-empty" })).toEqual({
      ok: false,
      reason: "empty_selection",
    });
  });
});

describe("conflict recovery, stale-version preservation, and explicit reconfirmation", () => {
  it("handles two users resolving overlapping selections: preserves remaining items, flags conflicts, and requires explicit reconfirm", () => {
    const rentJan = makeObligation({
      planId: "plan-rent",
      seriesId: "rent",
      slot: 0,
      revision: 1,
      date: "2026-11-15",
      amount: 100_000n,
    });
    const rentFeb = makeObligation({
      planId: "plan-rent",
      seriesId: "rent",
      slot: 1,
      revision: 1,
      date: "2026-12-15",
      amount: 100_000n,
    });
    const water = makeObligation({
      planId: "plan-water",
      seriesId: "water",
      slot: 0,
      revision: 3,
      date: "2026-12-10",
      amount: 8_000n,
    });

    const initialSnapshot = makeSnapshot([rentJan, rentFeb, water], { accountVersion: 10 });
    const selected = createObligationSelection(initialSnapshot, {
      balance: 300_000n,
      action: "paid",
      initialKeys: [obligationKey(rentJan), obligationKey(rentFeb), obligationKey(water)],
    });

    // User A attempts commit at version 10, but User B beat them to rentJan and edited water's amount.
    expect(isObligationConflictError(new Error("Account changed"))).toBe(true);
    expect(isObligationConflictError(new Error("Bill changed"))).toBe(true);
    expect(isObligationConflictError(new Error("Invalid request ID"))).toBe(false);

    const rentFebRefreshed = { ...rentFeb, revision: 2 };
    const waterRefreshed = { ...water, revision: 4, amount: 9_500n };
    const refreshedSnapshot = makeSnapshot([rentFebRefreshed, waterRefreshed], {
      accountVersion: 12,
    });

    const reconciled = reconcileObligationSelection(selected, refreshedSnapshot, {
      nextBalance: 200_000n,
      afterWriteConflict: true,
    });

    // Remaining selections preserved with refreshed revisions/amounts!
    expect(reconciled.selectedKeys).toEqual([obligationKey(water), obligationKey(rentFeb)]);
    expect(reconciled.accountVersion).toBe(12);
    expect(reconciled.requiresReconfirm).toBe(true);
    expect(reconciled.conflicts).toEqual([
      {
        key: "rent:0",
        kind: "resolved",
        previous: rentJan,
      },
      {
        key: "water:0",
        kind: "changed",
        previous: water,
        current: waterRefreshed,
        changedFields: ["revision", "amount"],
      },
      {
        key: "rent:1",
        kind: "changed",
        previous: rentFeb,
        current: rentFebRefreshed,
        changedFields: ["revision"],
      },
    ]);

    // Refreshed preview shows updated totals/balance and blocks commit until explicit reconfirm.
    const refreshedPreview = previewObligationResolution(reconciled);
    expect(refreshedPreview.selectedCount).toBe(2);
    expect(refreshedPreview.selectedTotal).toBe(109_500n);
    expect(refreshedPreview.currentBalance).toBe(200_000n);
    expect(refreshedPreview.resultingBalance).toBe(90_500n);
    expect(refreshedPreview.canCommit).toBe(false);

    expect(buildResolveObligationsArgs(reconciled, { requestId: "req-retry-too-early" })).toEqual({
      ok: false,
      reason: "reconfirm_required",
    });

    // Explicit reconfirm clears conflicts and builds args at accountVersion 12 with refreshed revisions.
    const reconfirmed = reconfirmObligationSelection(reconciled);
    expect(reconfirmed.requiresReconfirm).toBe(false);
    expect(reconfirmed.conflicts).toEqual([]);
    expect(previewObligationResolution(reconfirmed).canCommit).toBe(true);

    const retryArgs = buildResolveObligationsArgs(reconfirmed, { requestId: "req-reconfirmed" });
    expect(retryArgs).toEqual({
      ok: true,
      args: {
        protect: { requestId: "req-reconfirmed", accountVersion: 12 },
        items: [
          { planId: "plan-water", slot: 0, revision: 4 },
          { planId: "plan-rent", slot: 1, revision: 2 },
        ],
        action: "paid",
      },
    });
  });

  it("preserves selections through stale account versions even when selected items did not change, and requires explicit reconfirm", () => {
    const water = makeObligation({
      planId: "plan-water",
      seriesId: "water",
      slot: 0,
      revision: 1,
      date: "2026-12-10",
      amount: 8_000n,
    });
    const v5 = makeSnapshot([water], { accountVersion: 5 });
    const state = createObligationSelection(v5, {
      balance: 50_000n,
      initialKeys: [obligationKey(water)],
    });

    // Another household member changed an unrelated bill: accountVersion 5 -> 6, balance 50k -> 42k.
    const v6 = makeSnapshot([water], { accountVersion: 6 });
    const reconciled = reconcileObligationSelection(state, v6, { nextBalance: 42_000n });

    expect(reconciled.selectedKeys).toEqual(["water:0"]);
    expect(reconciled.conflicts).toEqual([]);
    expect(reconciled.requiresReconfirm).toBe(true);
    expect(reconciled.reconfirmReasons).toContain("account_changed");
    expect(reconciled.reconfirmReasons).toContain("balance_changed");
    expect(buildResolveObligationsArgs(reconciled, { requestId: "req-1" })).toEqual({
      ok: false,
      reason: "reconfirm_required",
    });

    const reconfirmed = reconfirmObligationSelection(reconciled);
    expect(buildResolveObligationsArgs(reconfirmed, { requestId: "req-2" })).toEqual({
      ok: true,
      args: {
        protect: { requestId: "req-2", accountVersion: 6 },
        items: [{ planId: "plan-water", slot: 0, revision: 1 }],
        action: "paid",
      },
    });
  });

  it("preserves earlier unacknowledged conflicts across consecutive refreshes and flags incomplete/pending removals", () => {
    const a = makeObligation({
      planId: "p-a",
      seriesId: "a",
      slot: 0,
      date: "2026-11-01",
      amount: 5_000n,
    });
    const b = makeObligation({
      planId: "p-b",
      seriesId: "b",
      slot: 0,
      date: "2026-11-02",
      amount: 6_000n,
    });
    const c = makeObligation({
      planId: "p-c",
      seriesId: "c",
      slot: 0,
      date: "2026-11-03",
      amount: 7_000n,
    });

    const s1 = makeSnapshot([a, b, c], { accountVersion: 1 });
    let state = createObligationSelection(s1, {
      initialKeys: [obligationKey(a), obligationKey(b), obligationKey(c)],
    });

    // Refresh 1: `a` changes amount; `b` is covered by a new pending payment.
    const aEdited = { ...a, revision: 2, amount: 5_500n };
    state = reconcileObligationSelection(
      state,
      makeSnapshot([aEdited, b, c], { accountVersion: 2 }),
      {
        pending: [
          {
            id: "p-hold",
            date: "2026-11-02",
            amount: -6_000n,
            reflected: false,
            occurrence: { seriesId: "b", slot: 0 },
          },
        ],
      },
    );

    // Refresh 2 before user reconfirms: `c` vanishes in an incomplete snapshot.
    state = reconcileObligationSelection(
      state,
      makeSnapshot([aEdited], { accountVersion: 3, incomplete: true }),
    );

    expect(state.selectedKeys).toEqual(["a:0"]);
    expect(state.conflicts.map((conflict) => [conflict.key, conflict.kind])).toEqual([
      ["a:0", "changed"],
      ["b:0", "covered_by_pending"],
      ["c:0", "missing_in_incomplete"],
    ]);

    // Clearing selection resets conflicts and reconfirmation cleanly.
    const cleared = clearObligationSelection(state);
    expect(cleared.selectedKeys).toEqual([]);
    expect(cleared.conflicts).toEqual([]);
    expect(cleared.requiresReconfirm).toBe(false);
  });

  it("does not trigger reconfirmation when accountVersion changes while nothing is selected", () => {
    const a = makeObligation({ seriesId: "a", slot: 0 });
    const state = createObligationSelection(makeSnapshot([a], { accountVersion: 1 }), {
      balance: 10_000n,
    });
    const reconciled = reconcileObligationSelection(
      state,
      makeSnapshot([a], { accountVersion: 2 }),
      {
        nextBalance: 9_000n,
      },
    );
    expect(reconciled.accountVersion).toBe(2);
    expect(reconciled.requiresReconfirm).toBe(false);
    expect(reconciled.reconfirmReasons).toEqual([]);
  });

  it("invalidates stale balance to unknown when accountVersion changes without nextBalance and blocks toggle/reconfirm/args bypass", () => {
    const bill = makeObligation({
      planId: "plan-rent",
      seriesId: "rent",
      slot: 0,
      revision: 1,
      date: "2026-12-01",
      amount: 1_000n,
    });
    const other = makeObligation({
      planId: "plan-water",
      seriesId: "water",
      slot: 0,
      revision: 1,
      date: "2026-12-05",
      amount: 500n,
    });

    // Select 1_000 at balance 10_000 (v1): preview shows 9_000 and canCommit: true.
    const v1 = makeSnapshot([bill, other], { accountVersion: 1 });
    const initial = createObligationSelection(v1, {
      balance: 10_000n,
      action: "paid",
      initialKeys: ["rent:0"],
    });
    expect(previewObligationResolution(initial)).toMatchObject({
      currentBalance: 10_000n,
      resultingBalance: 9_000n,
      canCommit: true,
    });

    // Balance is corrected on the server to 5_000 (v2), then refreshed without nextBalance.
    const v2 = makeSnapshot([bill, other], { accountVersion: 2 });
    const reconciled = reconcileObligationSelection(initial, v2);
    expect(reconciled.accountVersion).toBe(2);
    expect(reconciled.confirmedAccountVersion).toBe(1);
    expect(reconciled.balance).toBeUndefined();
    expect(reconciled.confirmedBalance).toBe(10_000n);
    expect(reconciled.requiresReconfirm).toBe(true);
    expect(reconciled.reconfirmReasons).toContain("account_changed");
    expect(previewObligationResolution(reconciled)).toMatchObject({
      currentBalance: null,
      resultingBalance: null,
      canCommit: false,
    });
    expect(buildResolveObligationsArgs(reconciled, { requestId: "req-v2-unconfirmed" })).toEqual({
      ok: false,
      reason: "reconfirm_required",
    });
    expect(
      buildResolveObligationsArgs(reconciled, {
        requestId: "req-v2-override-unconfirmed",
        currentBalance: 5_000n,
      }),
    ).toEqual({
      ok: false,
      reason: "reconfirm_required",
    });

    // Reconfirming without a refreshed balance must NOT show stale 9_000 or allow commit.
    const reconfirmedWithoutBalance = reconfirmObligationSelection(reconciled);
    expect(reconfirmedWithoutBalance.balance).toBeUndefined();
    expect(reconfirmedWithoutBalance.confirmedBalance).toBeUndefined();
    expect(previewObligationResolution(reconfirmedWithoutBalance)).toMatchObject({
      currentBalance: null,
      resultingBalance: null,
      canCommit: false,
    });
    expect(
      buildResolveObligationsArgs(reconfirmedWithoutBalance, {
        requestId: "req-v2-no-balance",
      }),
    ).toEqual({
      ok: false,
      reason: "missing_balance",
    });

    // When the real balance (5_000) arrives later at v2, reconfirmation is required before commit.
    const balanceLoadedAfterReconfirm = reconcileObligationSelection(
      reconfirmedWithoutBalance,
      v2,
      { nextBalance: 5_000n },
    );
    expect(balanceLoadedAfterReconfirm.balance).toBe(5_000n);
    expect(balanceLoadedAfterReconfirm.requiresReconfirm).toBe(true);
    expect(balanceLoadedAfterReconfirm.reconfirmReasons).toContain("balance_changed");
    expect(previewObligationResolution(balanceLoadedAfterReconfirm)).toMatchObject({
      currentBalance: 5_000n,
      resultingBalance: 4_000n,
      canCommit: false,
    });
    expect(
      buildResolveObligationsArgs(balanceLoadedAfterReconfirm, {
        requestId: "req-v2-balance-unconfirmed",
      }),
    ).toEqual({
      ok: false,
      reason: "reconfirm_required",
    });

    // Direct refresh with nextBalance: 5_000 after invalidation requires reconfirm and resolves to 4_000.
    const refreshedWithBalance = reconcileObligationSelection(reconciled, v2, {
      nextBalance: 5_000n,
    });
    expect(refreshedWithBalance.balance).toBe(5_000n);
    expect(refreshedWithBalance.requiresReconfirm).toBe(true);
    expect(refreshedWithBalance.reconfirmReasons).toContain("account_changed");
    expect(refreshedWithBalance.reconfirmReasons).toContain("balance_changed");
    const ready = reconfirmObligationSelection(refreshedWithBalance);
    expect(previewObligationResolution(ready)).toMatchObject({
      currentBalance: 5_000n,
      resultingBalance: 4_000n,
      canCommit: true,
    });
    expect(buildResolveObligationsArgs(ready, { requestId: "req-v2-ready" })).toEqual({
      ok: true,
      args: {
        protect: { requestId: "req-v2-ready", accountVersion: 2 },
        items: [{ planId: "plan-rent", slot: 0, revision: 1 }],
        action: "paid",
      },
    });

    // Toggling across a version change without nextBalance cannot retain the stale balance.
    const toggledWithSelection = toggleObligationSelection(initial, v2, "water:0");
    expect(toggledWithSelection.state.balance).toBeUndefined();
    expect(toggledWithSelection.state.requiresReconfirm).toBe(true);
    expect(previewObligationResolution(toggledWithSelection.state)).toMatchObject({
      currentBalance: null,
      resultingBalance: null,
      canCommit: false,
    });
    expect(
      buildResolveObligationsArgs(toggledWithSelection.state, {
        requestId: "req-toggle-stale",
      }),
    ).toEqual({
      ok: false,
      reason: "reconfirm_required",
    });
    expect(
      buildResolveObligationsArgs(reconfirmObligationSelection(toggledWithSelection.state), {
        requestId: "req-toggle-reconfirmed",
      }),
    ).toEqual({
      ok: false,
      reason: "missing_balance",
    });

    // selectOldestObligations across a version change without nextBalance also invalidates balance.
    const oldestWithSelection = selectOldestObligations(initial, v2);
    expect(oldestWithSelection.state.balance).toBeUndefined();
    expect(oldestWithSelection.state.requiresReconfirm).toBe(true);
    expect(
      buildResolveObligationsArgs(reconfirmObligationSelection(oldestWithSelection.state), {
        requestId: "req-oldest-reconfirmed",
      }),
    ).toEqual({
      ok: false,
      reason: "missing_balance",
    });

    // Empty selection across a version change without nextBalance clears stale balance without spurious reconfirm.
    const emptyV1 = createObligationSelection(v1, { balance: 10_000n });
    const emptyV2 = reconcileObligationSelection(emptyV1, v2);
    expect(emptyV2.balance).toBeUndefined();
    expect(emptyV2.confirmedBalance).toBeUndefined();
    expect(emptyV2.requiresReconfirm).toBe(false);
    const toggledAfterEmpty = toggleObligationSelection(emptyV1, v2, "rent:0");
    expect(toggledAfterEmpty.state.balance).toBeUndefined();
    expect(previewObligationResolution(toggledAfterEmpty.state)).toMatchObject({
      currentBalance: null,
      resultingBalance: null,
      canCommit: false,
    });
    expect(
      buildResolveObligationsArgs(toggledAfterEmpty.state, { requestId: "req-empty-toggle" }),
    ).toEqual({
      ok: false,
      reason: "missing_balance",
    });
    const oldestAfterEmpty = selectOldestObligations(emptyV1, v2);
    expect(oldestAfterEmpty.state.balance).toBeUndefined();
    expect(
      buildResolveObligationsArgs(oldestAfterEmpty.state, { requestId: "req-empty-oldest" }),
    ).toEqual({
      ok: false,
      reason: "missing_balance",
    });

    // Same-version refresh without nextBalance retains known balance, and explicit nextBalance: 0n is kept across version changes.
    const sameVersionRefresh = reconcileObligationSelection(initial, v1);
    expect(sameVersionRefresh.balance).toBe(10_000n);
    expect(sameVersionRefresh.requiresReconfirm).toBe(false);
    const zeroAtV2 = reconcileObligationSelection(initial, v2, { nextBalance: 0n });
    expect(zeroAtV2.balance).toBe(0n);
    expect(zeroAtV2.requiresReconfirm).toBe(true);
    expect(zeroAtV2.reconfirmReasons).toContain("balance_changed");
    const zeroSameVersion = reconcileObligationSelection(zeroAtV2, v2);
    expect(zeroSameVersion.balance).toBe(0n);
  });

  it("flags resolveObligations server conflict payloads immediately and refines them after refresh", () => {
    const rent = makeObligation({
      planId: "plan-rent",
      seriesId: "rent",
      slot: 0,
      revision: 1,
      date: "2026-11-15",
      amount: 100_000n,
    });
    const water = makeObligation({
      planId: "plan-water",
      seriesId: "water",
      slot: 0,
      revision: 1,
      date: "2026-12-05",
      amount: 8_000n,
    });

    const initial = createObligationSelection(makeSnapshot([rent, water], { accountVersion: 10 }), {
      balance: 200_000n,
      initialKeys: ["rent:0", "water:0"],
    });

    // Backend returns { status: "conflict", conflicts: [{ planId: "plan-rent", slot: 0 }] }.
    const flagged = markObligationWriteConflict(initial, [{ planId: "plan-rent", slot: 0 }]);
    expect(flagged.requiresReconfirm).toBe(true);
    expect(flagged.selectedKeys).toEqual(["rent:0", "water:0"]);
    expect(flagged.conflicts).toEqual([{ key: "rent:0", kind: "write_conflict", previous: rent }]);
    expect(previewObligationResolution(flagged).canCommit).toBe(false);

    // Refresh reveals rent:0 was resolved and water:0 is still open.
    const refreshed = reconcileObligationSelection(
      flagged,
      makeSnapshot([water], { accountVersion: 11 }),
      { nextBalance: 100_000n, serverConflicts: [{ planId: "plan-rent", slot: 0 }] },
    );
    expect(refreshed.selectedKeys).toEqual(["water:0"]);
    expect(refreshed.conflicts).toEqual([{ key: "rent:0", kind: "resolved", previous: rent }]);
    expect(refreshed.requiresReconfirm).toBe(true);
    expect(refreshed.reconfirmReasons).toContain("write_conflict");

    const ready = reconfirmObligationSelection(refreshed);
    expect(buildResolveObligationsArgs(ready, { requestId: "req-after-conflict" })).toEqual({
      ok: true,
      args: {
        protect: { requestId: "req-after-conflict", accountVersion: 11 },
        items: [{ planId: "plan-water", slot: 0, revision: 1 }],
        action: "paid",
      },
    });
  });
});

describe("zero-impact undo and reconciliation checkpoint choices", () => {
  const checkpointBefore: ReconciliationCheckpoint = {
    activityId: "cp-old",
    date: "2026-12-01",
    previous: 40_000n,
    balance: 50_000n,
    accountVersion: 3,
  };
  const checkpointRemoved: ReconciliationCheckpoint = {
    activityId: "cp-reversed",
    date: "2026-12-18",
    previous: 50_000n,
    balance: 55_000n,
    accountVersion: 12,
    removed: true,
  };
  const checkpointLater: ReconciliationCheckpoint = {
    activityId: "cp-later",
    date: "2026-12-20",
    previous: 38_000n,
    balance: 45_000n,
    accountVersion: 15,
  };

  const paidActivity: UndoableObligationActivity = {
    activityId: "act-paid",
    name: "Rent",
    actionType: "payment",
    impact: -12_000n,
    faceAmount: -15_000n, // differs from applied impact to prove only applied impact is reversed
    accountVersion: 10,
    dueDate: "2026-12-05",
    originalDate: "2026-12-01",
    seriesId: "rent",
    slot: 0,
  };

  it("reverses only the balance impact actually applied when no active later checkpoint exists", () => {
    const checkpoints = [checkpointBefore, checkpointRemoved];
    expect(findLaterCheckpoints(paidActivity.accountVersion, checkpoints)).toEqual([]);

    const preview = previewObligationUndo({
      activity: paidActivity,
      currentBalance: 38_000n,
      checkpoints,
    });

    expect(preview).toMatchObject({
      activityId: "act-paid",
      appliedImpact: -12_000n,
      isZeroImpact: false,
      hasLaterCheckpoint: false,
      requiresCheckpointChoice: false,
      choices: null,
      balanceChange: 12_000n, // strictly -impact, NOT faceAmount (15_000n)
      resultingBalance: 50_000n,
      restoredDate: "2026-12-05",
      restoredOriginalDate: "2026-12-01",
      restoredOccurrence: { seriesId: "rent", slot: 0 },
      canCommit: true,
    });

    expect(
      buildUndoObligationArgs({
        activity: paidActivity,
        currentBalance: 38_000n,
        accountVersion: 14,
        requestId: "undo-1",
        checkpoints,
      }),
    ).toEqual({
      ok: true,
      args: {
        protect: { requestId: "undo-1", accountVersion: 14 },
        activityId: "act-paid",
      },
    });

    // Without a later checkpoint, `"keep"` is not applicable (no silent balance correction).
    expect(
      buildUndoObligationArgs({
        activity: paidActivity,
        currentBalance: 38_000n,
        accountVersion: 14,
        requestId: "undo-keep-invalid",
        checkpoints,
        choice: "keep",
      }),
    ).toEqual({
      ok: false,
      reason: "checkpoint_choice_not_applicable",
    });

    // Restoring into forecast re-adds the outstanding reservation and reverses balance impact.
    const occurrences: ExpandedOccurrence[] = [
      {
        seriesId: "rent",
        slot: 0,
        originalDate: "2026-12-01",
        date: "2026-12-05",
        amount: 12_000n,
        kind: "bill",
      },
    ];
    const restoredInput = applyObligationUndoToForecastInput(
      {
        today: "2026-12-23",
        balance: 38_000n,
        settled: [{ seriesId: "rent", slot: 0 }],
        months: 1,
      },
      { preview },
    );
    const restoredForecast = forecastOccurrences(restoredInput, occurrences);
    expect(restoredForecast.opening).toBe(50_000n);
    expect(restoredForecast.timeline[0]?.kind).toBe("overdue");
    expect(restoredForecast.closing).toBe(38_000n);
  });

  it("never creates a credit on zero-impact undo (reflected or skip), even across a later checkpoint", () => {
    const reflectedActivity: UndoableObligationActivity = {
      activityId: "act-reflected",
      name: "Internet",
      actionType: "reflected",
      impact: 0n,
      faceAmount: -8_000n,
      accountVersion: 10,
      dueDate: "2026-12-03",
      originalDate: "2026-12-03",
      seriesId: "internet",
      slot: 2,
    };

    const preview = previewObligationUndo({
      activity: reflectedActivity,
      currentBalance: 45_000n,
      checkpoints: [checkpointLater],
    });

    expect(preview).toMatchObject({
      isZeroImpact: true,
      hasLaterCheckpoint: true,
      requiresCheckpointChoice: false,
      choices: null,
      balanceChange: 0n,
      resultingBalance: 45_000n,
      restoredDate: "2026-12-03",
      restoredOriginalDate: "2026-12-03",
      restoredOccurrence: { seriesId: "internet", slot: 2 },
      canCommit: true,
    });

    // Even if a caller passes choice: "reverse", zero-impact undo strips it and never creates a credit.
    expect(
      buildUndoObligationArgs({
        activity: reflectedActivity,
        currentBalance: 45_000n,
        accountVersion: 16,
        requestId: "undo-zero",
        checkpoints: [checkpointLater],
        choice: "reverse",
      }),
    ).toEqual({
      ok: true,
      args: {
        protect: { requestId: "undo-zero", accountVersion: 16 },
        activityId: "act-reflected",
      },
    });
  });

  it("explicitly offers and previews both Keep current balance and Reverse applied change across a later checkpoint", () => {
    const checkpoints = [checkpointBefore, checkpointRemoved, checkpointLater];

    // Before choosing: both outcomes are previewed and commit is blocked.
    const unchosen = previewObligationUndo({
      activity: paidActivity,
      currentBalance: 45_000n,
      checkpoints,
    });
    expect(unchosen.requiresCheckpointChoice).toBe(true);
    expect(unchosen.latestCheckpoint).toEqual(checkpointLater);
    expect(unchosen.balanceChange).toBeNull();
    expect(unchosen.resultingBalance).toBeNull();
    expect(unchosen.canCommit).toBe(false);
    expect(unchosen.choices).toEqual({
      keep: {
        choice: "keep",
        balanceChange: 0n,
        resultingBalance: 45_000n,
        restoresOutstanding: true,
      },
      reverse: {
        choice: "reverse",
        balanceChange: 12_000n,
        resultingBalance: 57_000n,
        restoresOutstanding: true,
      },
    });
    expect(
      buildUndoObligationArgs({
        activity: paidActivity,
        currentBalance: 45_000n,
        accountVersion: 16,
        requestId: "undo-missing-choice",
        checkpoints,
      }),
    ).toEqual({
      ok: false,
      reason: "checkpoint_choice_required",
    });

    // Choice 1: Keep current balance
    const keepPreview = previewObligationUndo({
      activity: paidActivity,
      currentBalance: 45_000n,
      checkpoints,
      selectedChoice: "keep",
    });
    expect(keepPreview.balanceChange).toBe(0n);
    expect(keepPreview.resultingBalance).toBe(45_000n);
    expect(keepPreview.canCommit).toBe(true);
    expect(
      buildUndoObligationArgs({
        activity: paidActivity,
        currentBalance: 45_000n,
        accountVersion: 16,
        requestId: "undo-keep",
        checkpoints,
        choice: "keep",
      }),
    ).toEqual({
      ok: true,
      args: {
        protect: { requestId: "undo-keep", accountVersion: 16 },
        activityId: "act-paid",
        choice: "keep",
      },
    });

    // Choice 2: Reverse applied change
    const reversePreview = previewObligationUndo({
      activity: paidActivity,
      currentBalance: 45_000n,
      checkpoints,
      selectedChoice: "reverse",
    });
    expect(reversePreview.balanceChange).toBe(12_000n);
    expect(reversePreview.resultingBalance).toBe(57_000n);
    expect(reversePreview.canCommit).toBe(true);
    expect(
      buildUndoObligationArgs({
        activity: paidActivity,
        currentBalance: 45_000n,
        accountVersion: 16,
        requestId: "undo-reverse",
        checkpoints,
        choice: "reverse",
      }),
    ).toEqual({
      ok: true,
      args: {
        protect: { requestId: "undo-reverse", accountVersion: 16 },
        activityId: "act-paid",
        choice: "reverse",
      },
    });
  });

  it("refuses undoing an activity that was already reversed", () => {
    const alreadyUndone: UndoableObligationActivity = {
      ...paidActivity,
      alreadyReversed: true,
    };
    const preview = previewObligationUndo({
      activity: alreadyUndone,
      currentBalance: 50_000n,
    });
    expect(preview.canCommit).toBe(false);
    expect(
      buildUndoObligationArgs({
        activity: alreadyUndone,
        currentBalance: 50_000n,
        accountVersion: 16,
        requestId: "undo-dup",
      }),
    ).toEqual({
      ok: false,
      reason: "already_reversed",
    });
  });

  it("handles undated bill activities (empty string or omitted dates) in undo preview and arg building", () => {
    const undatedEmpty: UndoableObligationActivity = {
      activityId: "act-undated",
      name: "Undated Bill",
      actionType: "payment",
      impact: -5_000n,
      accountVersion: 10,
      dueDate: "",
      originalDate: "",
      seriesId: "undated",
      slot: 0,
    };

    const emptyPreview = previewObligationUndo({
      activity: undatedEmpty,
      currentBalance: 20_000n,
    });
    expect(emptyPreview).toMatchObject({
      restoredDate: null,
      restoredOriginalDate: null,
      restoredOccurrence: { seriesId: "undated", slot: 0 },
      balanceChange: 5_000n,
      resultingBalance: 25_000n,
      canCommit: true,
    });
    expect(
      buildUndoObligationArgs({
        activity: undatedEmpty,
        currentBalance: 20_000n,
        accountVersion: 11,
        requestId: "undo-undated",
      }),
    ).toEqual({
      ok: true,
      args: {
        protect: { requestId: "undo-undated", accountVersion: 11 },
        activityId: "act-undated",
      },
    });

    const undatedWithOriginal = previewObligationUndo({
      activity: { ...undatedEmpty, dueDate: "", originalDate: "2026-12-01" },
      currentBalance: 20_000n,
    });
    expect(undatedWithOriginal.restoredOriginalDate).toBe("2026-12-01");
    expect(undatedWithOriginal.restoredDate).toBe("2026-12-01");

    const undatedOmitted = previewObligationUndo({
      activity: {
        ...undatedEmpty,
        impact: 0n,
        dueDate: undefined,
        originalDate: undefined,
      },
      currentBalance: 20_000n,
    });
    expect(undatedOmitted).toMatchObject({
      isZeroImpact: true,
      restoredDate: null,
      restoredOriginalDate: null,
      balanceChange: 0n,
      resultingBalance: 20_000n,
      canCommit: true,
    });

    expect(() =>
      previewObligationUndo({
        activity: { ...undatedEmpty, dueDate: "2026-02-30" },
        currentBalance: 20_000n,
      }),
    ).toThrow(/invalid/i);
    expect(() =>
      previewObligationUndo({
        activity: { ...undatedEmpty, dueDate: "   " },
        currentBalance: 20_000n,
      }),
    ).toThrow(/YYYY-MM-DD/i);
  });
});

describe("validation guards", () => {
  it("rejects non-positive obligation amounts, invalid dates, duplicate keys, and invalid batch sizes", () => {
    expect(() =>
      buildObligationBacklog(makeSnapshot([makeObligation({ amount: 0n })]), {
        today: "2026-12-23",
      }),
    ).toThrow(/greater than zero/i);

    expect(() =>
      buildObligationBacklog(makeSnapshot([makeObligation({ amount: -100n })]), {
        today: "2026-12-23",
      }),
    ).toThrow(/greater than zero/i);

    expect(() =>
      buildObligationBacklog(
        makeSnapshot([
          makeObligation({ seriesId: "dup", slot: 0 }),
          makeObligation({ planId: "plan-2", seriesId: "dup", slot: 0 }),
        ]),
        { today: "2026-12-23" },
      ),
    ).toThrow(/duplicate obligation key/i);

    expect(() =>
      createObligationSelection(makeSnapshot([makeObligation()]), { maxBatchSize: 51 }),
    ).toThrow(/between 1 and 50/i);

    expect(() => isObligationOverdue(makeObligation({ date: "2026-02-30" }), "2026-12-23")).toThrow(
      /invalid/i,
    );

    const state = createObligationSelection(makeSnapshot([makeObligation()]), {
      initialKeys: ["series-rent:0"],
    });
    expect(buildResolveObligationsArgs(state, { requestId: "   " })).toEqual({
      ok: false,
      reason: "invalid_request_id",
    });
  });
});
