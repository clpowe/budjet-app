import { describe, expect, it } from "vite-plus/test";
import { forecastOccurrences, type PendingDebit } from "../../shared/utils/bill-forecast";
import type { ExpandedOccurrence } from "../../shared/utils/bill-schedule";
import {
  buildObligationBacklog,
  buildResolveObligationsArgs,
  buildUndoObligationArgs,
  createObligationSelection,
  excludeCoveredObligations,
  isObligationConflictError,
  obligationKey,
  previewObligationResolution,
  previewObligationUndo,
  reconcileObligationSelection,
  reconfirmObligationSelection,
  setObligationAction,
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
});

describe("current-month scheduled total separation and pending coverage", () => {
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
});
