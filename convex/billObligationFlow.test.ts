/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";
import {
  buildResolveObligationsArgs,
  createObligationSelection,
  previewObligationResolution,
  reconcileObligationSelection,
  reconfirmObligationSelection,
  selectOldestObligations,
} from "../shared/utils/bill-obligations";

const modules = import.meta.glob("./**/*.ts");
const TODAY = "2026-03-10";

afterEach(() => {
  vi.useRealTimers();
});

const rent = {
  name: "Rent",
  notes: "",
  amount: -1_000n,
  date: "2025-12-15",
  frequency: "Monthly" as const,
  payday: false,
};

/** A reviewed household holding 10_000 with three missed rent payments, two members. */
async function household() {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 2, 10, 16));
  const t = convexTest(schema, modules);
  const householdId = await t.run(async (ctx) => {
    const seeded = await insertHousehold(ctx, { owner: "owner", members: ["partner"] });
    return seeded.householdId;
  });
  const owner = t.withIdentity(testIdentity("owner"));
  const partner = t.withIdentity(testIdentity("partner"));
  await owner.mutation(api.bills.openAccount, { balance: 10_000n, bills: [] });
  // Activate after opening: the legacy writer opens the account, then the rollout gates writes.
  await t.run((ctx) => ctx.db.insert("billRollouts", { householdId, status: "active" }));
  const version = async () => (await owner.query(api.bills.view, { limit: 100 }))!.accountVersion!;
  await owner.mutation(api.bills.change, {
    protect: { requestId: "save-rent", accountVersion: await version() },
    action: { type: "save", posted: false, plan: rent },
  });
  return {
    t,
    owner,
    partner,
    version,
    snapshot: async () => (await owner.query(api.bills.obligations, { today: TODAY }))!,
    view: async () => (await owner.query(api.bills.view, { limit: 100 }))!,
  };
}

test("a changed selection is refreshed, reconfirmed and committed once", async () => {
  const h = await household();
  const first = await h.snapshot();
  expect(first.items.map((item) => item.slot)).toEqual([0, 1, 2]);

  // Owner selects the two oldest bills from the snapshot they can see.
  const selected = selectOldestObligations(
    createObligationSelection(first, { action: "paid", balance: 10_000n }),
    first,
    { count: 2 },
  );
  expect(selected.state.selectedKeys).toHaveLength(2);

  // Partner pays the oldest bill from the same stale snapshot first.
  const [oldest] = first.items;
  await h.partner.mutation(api.bills.resolveObligations, {
    protect: { requestId: "partner-pay", accountVersion: first.accountVersion },
    action: "paid",
    items: [{ planId: oldest!.planId, slot: oldest!.slot, revision: oldest!.revision }],
  });

  // Refresh: the resolved bill is flagged and the selection needs reconfirmation.
  const second = await h.snapshot();
  const refreshed = reconcileObligationSelection(selected.state, second, { nextBalance: 9_000n });
  expect(refreshed.requiresReconfirm).toBe(true);
  expect(refreshed.reconfirmReasons).toContain("item_resolved");
  expect(buildResolveObligationsArgs(refreshed, { requestId: "owner-pay" })).toEqual({
    ok: false,
    reason: "reconfirm_required",
  });

  // Reconfirm: only the still-owed bill remains, and the preview matches the server.
  const state = reconfirmObligationSelection(refreshed);
  const preview = previewObligationResolution(state, { currentBalance: 9_000n });
  expect(preview).toMatchObject({
    selectedCount: 1,
    balanceChange: -1_000n,
    resultingBalance: 8_000n,
    canCommit: true,
  });
  const built = buildResolveObligationsArgs(state, { requestId: "owner-pay" });
  if (!built.ok) throw new Error(built.reason);

  expect(await h.owner.mutation(api.bills.resolveObligations, built.args)).toEqual({
    status: "resolved",
    conflicts: [],
  });
  expect((await h.view()).balance).toBe(8_000n);
  expect((await h.snapshot()).items.map((item) => item.slot)).toEqual([2]);
});

test("undo across a later balance correction needs an explicit choice and restores the bill", async () => {
  const h = await household();
  const snapshot = await h.snapshot();
  const selected = selectOldestObligations(
    createObligationSelection(snapshot, { action: "paid", balance: 10_000n }),
    snapshot,
    { count: 1 },
  ).state;
  const built = buildResolveObligationsArgs(selected, { requestId: "pay-rent" });
  if (!built.ok) throw new Error(built.reason);
  await h.owner.mutation(api.bills.resolveObligations, built.args);

  const payment = (await h.view()).activity.find(
    (row) => row.requestId === "pay-rent" && row.actionType === "payment",
  )!;
  await h.owner.mutation(api.bills.correctBalance, {
    protect: { requestId: "checkpoint", accountVersion: await h.version() },
    previous: 9_000n,
    balance: 5_000n,
  });

  const preview = (await h.owner.query(api.bills.undoPreview, { activityId: payment._id }))!;
  expect(preview).toMatchObject({
    balance: 5_000n,
    applied: -1_000n,
    checkpoint: { balance: 5_000n, date: TODAY },
    reverse: { impact: 1_000n, balance: 6_000n },
    keep: { impact: 0n, balance: 5_000n },
    occurrence: { slot: 0, amount: -1_000n },
  });

  const undo = {
    protect: { requestId: "undo-rent", accountVersion: preview.accountVersion },
    activityId: payment._id,
  };
  await expect(h.owner.mutation(api.bills.undoObligation, undo)).rejects.toThrow("Choose whether");
  await h.owner.mutation(api.bills.undoObligation, { ...undo, choice: "reverse" });

  expect((await h.view()).balance).toBe(6_000n);
  expect((await h.snapshot()).items.map((item) => [item.slot, item.date])).toEqual([
    [0, "2025-12-15"],
    [1, "2026-01-15"],
    [2, "2026-02-15"],
  ]);
});
