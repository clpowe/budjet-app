/// <reference types="vite-plus/client" />

import { convexTest, type TestConvex } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { getSavingsSnapshot } from "./lib/savings_account";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";
import { allocateSavings } from "../shared/utils/goal-allocation";
import { previewGoalPurchase } from "../app/utils/goal-allocations";

const modules = import.meta.glob("./**/*.ts");

const serverNow = Date.UTC(2026, 2, 10, 16);
const purchaseLocalDate = "2026-03-10";

afterEach(() => {
  vi.useRealTimers();
});

/** Puts `positionCents` into savings with one deposit (none when zero). */
async function seedSavingsPosition(
  ctx: MutationCtx,
  householdId: Id<"households">,
  createdBy: Id<"users">,
  positionCents: bigint,
) {
  if (positionCents <= 0n) return;

  await ctx.db.insert("savingsTransfers", {
    householdId,
    kind: "deposit",
    name: "Opening deposit",
    notes: "",
    amountCents: positionCents,
    localDate: "2026-03-01",
    createdBy,
  });
}

async function seedPurchaseHouseholds(
  t: TestConvex<typeof schema>,
  { positionCents = 10_000n }: { positionCents?: bigint } = {},
) {
  const allowanceCents = 5_000n;
  return await t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", {
      identityKey: "test|owner",
      email: "owner@example.com",
      role: "owner",
      createdAt: 0,
    });
    const otherOwnerId = await ctx.db.insert("users", {
      identityKey: "test|other",
      email: "other@example.com",
      role: "owner",
      createdAt: 0,
    });

    const householdId = await ctx.db.insert("households", {
      name: "Primary household",
      inviteCode: "PRIMARY",
      ownerId,
      allowanceCents,
      timeZone: "America/New_York",
      createdAt: 0,
    });
    const otherHouseholdId = await ctx.db.insert("households", {
      name: "Other household",
      inviteCode: "OTHER",
      ownerId: otherOwnerId,
      allowanceCents,
      timeZone: "America/New_York",
      createdAt: 0,
    });

    await ctx.db.patch(ownerId, { householdId });
    await ctx.db.patch(otherOwnerId, { householdId: otherHouseholdId });

    const cameraId = await ctx.db.insert("goals", {
      householdId,
      name: "Camera",
      estimatedCostCents: 10_000n,
      priority: "high",
      notes: "",
      status: "saving",
      order: 0,
      createdBy: ownerId,
      updatedBy: ownerId,
      createdAt: 1,
      updatedAt: 1,
    });
    const tripId = await ctx.db.insert("goals", {
      householdId,
      name: "Trip",
      estimatedCostCents: 8_000n,
      priority: "medium",
      notes: "",
      status: "saving",
      order: 1,
      createdBy: ownerId,
      updatedBy: ownerId,
      createdAt: 2,
      updatedAt: 2,
    });

    await ctx.db.insert("goals", {
      householdId: otherHouseholdId,
      name: "Other camera",
      estimatedCostCents: 10_000n,
      priority: "high",
      notes: "",
      status: "saving",
      order: 0,
      createdBy: otherOwnerId,
      updatedBy: otherOwnerId,
      createdAt: 3,
      updatedAt: 3,
    });

    await seedSavingsPosition(ctx, householdId, ownerId, positionCents);

    return {
      householdId,
      otherHouseholdId,
      ownerId,
      otherOwnerId,
      cameraId,
      tripId,
    };
  });
}

type SeededPurchase = Awaited<ReturnType<typeof seedPurchaseHouseholds>>;

function activeGoalsInOrder<G extends { status: string; order?: number }>(goals: G[]): G[] {
  return goals
    .filter((goal) => goal.status === "saving")
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

async function readSnapshot(
  t: TestConvex<typeof schema>,
  householdId: SeededPurchase["householdId"],
) {
  return await t.run(async (ctx) => {
    const household = await ctx.db.get(householdId);

    if (!household) {
      throw new Error("Expected household");
    }

    const savings = await getSavingsSnapshot(ctx, household, Date.now());
    const expenses = await ctx.db
      .query("expenses")
      .withIndex("by_household_and_local_date", (q) => q.eq("householdId", householdId))
      .collect();
    const rollups = await ctx.db
      .query("dailyBudgetTotals")
      .withIndex("by_household_and_local_date", (q) => q.eq("householdId", householdId))
      .collect();
    const goals = await ctx.db
      .query("goals")
      .withIndex("by_household_and_status", (q) => q.eq("householdId", householdId))
      .collect();

    return { savings, expenses, rollups, goals };
  });
}

test("splits a purchase between savings and the daily allowance and links its expense", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(serverNow);

  const t = convexTest(schema, modules);
  const seeded = await seedPurchaseHouseholds(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  await expect(
    asOwner.mutation(api.goals.purchase, {
      goalId: seeded.cameraId,
      actualAmountCents: 12_000n,
      purchaseLocalDate,
    }),
  ).resolves.toMatchObject({ status: "ok", fromSavings: 10_000n, fromAllowance: 2_000n });

  const snapshot = await readSnapshot(t, seeded.householdId);
  const expense = snapshot.expenses.find((candidate) => candidate.goalId === seeded.cameraId);
  const rollup = snapshot.rollups.find((candidate) => candidate.localDate === purchaseLocalDate);
  const camera = snapshot.goals.find((item) => item._id === seeded.cameraId);
  const trip = snapshot.goals.find((item) => item._id === seeded.tripId);

  expect(snapshot.expenses).toHaveLength(1);
  expect(expense).toMatchObject({
    householdId: seeded.householdId,
    name: "Camera",
    amountCents: 12_000n,
    goalId: seeded.cameraId,
    fromSavingsCents: 10_000n,
  });
  expect(snapshot.savings.balance).toBe(0n);
  expect(camera).toMatchObject({
    status: "purchased",
    purchasedBy: seeded.ownerId,
    purchasedAt: serverNow,
    expenseId: expense?._id,
    updatedBy: seeded.ownerId,
  });
  expect(camera?.order).toBeUndefined();
  expect(trip).toMatchObject({ status: "saving", order: 0 });
  expect(rollup).toMatchObject({ totalSpentCents: 12_000n, spentFromSavingsCents: 10_000n });
});

test("matches the purchase preview when a purchase reduces progress on a later goal", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(serverNow);

  const t = convexTest(schema, modules);
  const seeded = await seedPurchaseHouseholds(t, { positionCents: 20_000n });
  const bikeId = await t.run((ctx) =>
    ctx.db.insert("goals", {
      householdId: seeded.householdId,
      name: "Bike",
      estimatedCostCents: 5_000n,
      priority: "medium",
      notes: "",
      status: "saving",
      order: 2,
      createdBy: seeded.ownerId,
      updatedBy: seeded.ownerId,
      createdAt: 4,
      updatedAt: 4,
    }),
  );

  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });
  const before = await asOwner.query(api.savings.getSummary, { now: serverNow });
  const beforeSnapshot = await readSnapshot(t, seeded.householdId);
  const preview = previewGoalPurchase(
    before.balance,
    activeGoalsInOrder(beforeSnapshot.goals),
    seeded.cameraId,
    12_000n,
  );

  const purchase = await asOwner.mutation(api.goals.purchase, {
    goalId: seeded.cameraId,
    actualAmountCents: 12_000n,
    purchaseLocalDate,
  });
  const after = await asOwner.query(api.savings.getSummary, { now: serverNow });
  const snapshot = await readSnapshot(t, seeded.householdId);
  const allocations = allocateSavings(after.balance, activeGoalsInOrder(snapshot.goals));

  expect(purchase).toMatchObject({ status: "ok", fromSavings: 12_000n, fromAllowance: 0n });
  expect(allocations.map(({ goal, allocatedCents }) => [goal._id, allocatedCents])).toEqual([
    [seeded.tripId, 8_000n],
    [bikeId, 0n],
  ]);
  expect(preview).toMatchObject({
    fromSavings: purchase.fromSavings,
    fromAllowance: purchase.fromAllowance,
    progressLosses: [{ goalId: bikeId, name: "Bike", lostCents: 2_000n, allocatedCentsAfter: 0n }],
  });
});

test("recalculates funding from current server state instead of trusting a stale preview", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(serverNow);

  const t = convexTest(schema, modules);
  const seeded = await seedPurchaseHouseholds(t, {
    positionCents: 15_000n,
  });
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  const before = await asOwner.query(api.savings.getSummary, { now: serverNow });
  const preview = previewGoalPurchase(
    before.balance,
    activeGoalsInOrder((await readSnapshot(t, seeded.householdId)).goals),
    seeded.cameraId,
    12_000n,
  );

  expect(preview).toMatchObject({
    fromSavings: 12_000n,
    fromAllowance: 0n,
  });

  await asOwner.mutation(api.savingsTransfers.add, {
    kind: "withdrawal",
    name: "Car repair",
    notes: "",
    amountCents: 5_000n,
    localDate: "2026-03-10",
  });

  await asOwner.mutation(api.goals.purchase, {
    goalId: seeded.cameraId,
    actualAmountCents: 12_000n,
    purchaseLocalDate,
  });

  const snapshot = await readSnapshot(t, seeded.householdId);
  const purchaseExpense = snapshot.expenses.find((expense) => expense.goalId === seeded.cameraId);

  expect(purchaseExpense).toMatchObject({
    amountCents: 12_000n,
    fromSavingsCents: 10_000n,
  });
  expect((purchaseExpense?.amountCents ?? 0n) - (purchaseExpense?.fromSavingsCents ?? 0n)).toBe(
    2_000n,
  );
  expect(snapshot.savings.balance).toBe(0n);
});

test("serializes competing purchases so the same savings cannot be spent twice", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(serverNow);

  const t = convexTest(schema, modules);
  const seeded = await seedPurchaseHouseholds(t, {
    positionCents: 10_000n,
  });
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  await Promise.all([
    asOwner.mutation(api.goals.purchase, {
      goalId: seeded.cameraId,
      actualAmountCents: 10_000n,
      purchaseLocalDate,
    }),
    asOwner.mutation(api.goals.purchase, {
      goalId: seeded.tripId,
      actualAmountCents: 10_000n,
      purchaseLocalDate,
    }),
  ]);

  const snapshot = await readSnapshot(t, seeded.householdId);
  const purchaseExpenses = snapshot.expenses.filter((expense) => expense.goalId !== undefined);

  expect(purchaseExpenses).toHaveLength(2);
  expect(
    purchaseExpenses.reduce((sum, expense) => sum + (expense.fromSavingsCents ?? 0n), 0n),
  ).toBe(10_000n);
  expect(snapshot.savings.balance).toBe(0n);
  expect(
    snapshot.goals
      .filter((item) => item._id === seeded.cameraId || item._id === seeded.tripId)
      .map((item) => item.status),
  ).toEqual(["purchased", "purchased"]);
});

test("blocks cross-household, future-date, and client-timed purchases", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(serverNow);

  const t = convexTest(schema, modules);
  const seeded = await seedPurchaseHouseholds(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });
  const asOther = t.withIdentity({ tokenIdentifier: "test|other" });

  await expect(
    asOther.mutation(api.goals.purchase, {
      goalId: seeded.cameraId,
      actualAmountCents: 10_000n,
      purchaseLocalDate,
    }),
  ).rejects.toThrow("Goal not found");

  await expect(
    asOwner.mutation(api.goals.purchase, {
      goalId: seeded.cameraId,
      actualAmountCents: 10_000n,
      purchaseLocalDate: "2026-03-11",
    }),
  ).rejects.toThrow();

  await expect(
    asOwner.mutation(api.goals.purchase, {
      goalId: seeded.cameraId,
      actualAmountCents: 10_000n,
      purchaseLocalDate,
      // @ts-expect-error Purchase mutations must never accept client time.
      now: serverNow + 86_400_000,
    }),
  ).rejects.toThrow();

  const snapshot = await readSnapshot(t, seeded.householdId);

  expect(snapshot.expenses).toEqual([]);
  expect(snapshot.savings.balance).toBe(10_000n);
  expect(snapshot.goals.find((item) => item._id === seeded.cameraId)).toMatchObject({
    status: "saving",
  });
});

test("undoes a purchase, reverses its rollup, and restores the item at the queue bottom", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(serverNow);

  const t = convexTest(schema, modules);
  const seeded = await seedPurchaseHouseholds(t, {
    positionCents: 10_000n,
  });
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  await asOwner.mutation(api.goals.purchase, {
    goalId: seeded.cameraId,
    actualAmountCents: 12_000n,
    purchaseLocalDate,
  });

  const purchased = await readSnapshot(t, seeded.householdId);
  const originalExpense = purchased.expenses.find((expense) => expense.goalId === seeded.cameraId);

  if (!originalExpense) {
    throw new Error("Expected the linked purchase expense");
  }

  await asOwner.mutation(api.goals.undoPurchase, { goalId: seeded.cameraId });

  const undone = await readSnapshot(t, seeded.householdId);
  const camera = undone.goals.find((item) => item._id === seeded.cameraId);
  const trip = undone.goals.find((item) => item._id === seeded.tripId);
  const rollup = undone.rollups.find((candidate) => candidate.localDate === purchaseLocalDate);

  expect(undone.expenses).toEqual([]);
  expect(rollup).toMatchObject({
    totalSpentCents: 0n,
    spentFromSavingsCents: 0n,
  });
  expect(undone.savings.balance).toBe(10_000n);
  expect(trip).toMatchObject({
    status: "saving",
    order: 0,
  });
  expect(camera).toMatchObject({
    status: "saving",
    order: 1,
    updatedBy: seeded.ownerId,
  });
  expect(camera?.purchasedBy).toBeUndefined();
  expect(camera?.purchasedAt).toBeUndefined();
  expect(camera?.expenseId).toBeUndefined();
});

const march12AtNoonNewYork = Date.UTC(2026, 2, 12, 16);

async function purchaseCameraOnMarch10(t: TestConvex<typeof schema>) {
  vi.useFakeTimers();
  vi.setSystemTime(serverNow);

  const seeded = await seedPurchaseHouseholds(t, { positionCents: 10_000n });
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  // $120 against a $100 savings: $100 from savings, $20 from allowance on March 10.
  await asOwner.mutation(api.goals.purchase, {
    goalId: seeded.cameraId,
    actualAmountCents: 12_000n,
    purchaseLocalDate,
  });

  return { seeded, asOwner };
}

test("correcting a past purchase recomputes funding without it and corrects the closed day", async () => {
  const t = convexTest(schema, modules);
  const { seeded, asOwner } = await purchaseCameraOnMarch10(t);

  vi.setSystemTime(march12AtNoonNewYork);

  const result = await asOwner.mutation(api.goals.correctPurchase, {
    goalId: seeded.cameraId,
    actualAmountCents: 8_000n,
  });

  // Without the purchase the savings would be back to $100, so the corrected $80
  // is fully savings-funded.
  expect(result).toMatchObject({
    status: "ok",
    fromSavings: 8_000n,
    fromAllowance: 0n,
  });

  const corrected = await readSnapshot(t, seeded.householdId);

  expect(corrected.rollups.find((rollup) => rollup.localDate === purchaseLocalDate)).toMatchObject({
    totalSpentCents: 8_000n,
    spentFromSavingsCents: 8_000n,
  });
  expect(corrected.savings.balance).toBe(2_000n);
});

test("undoing a closed-day purchase after a time-zone change reverses its original day", async () => {
  const t = convexTest(schema, modules);
  const { seeded, asOwner } = await purchaseCameraOnMarch10(t);

  // The purchase is stamped at midnight New York (05:00 UTC), which is still
  // March 9 in Honolulu. It must stay on March 10.
  await t.run(async (ctx) => {
    await ctx.db.patch("households", seeded.householdId, { timeZone: "Pacific/Honolulu" });
  });
  vi.setSystemTime(march12AtNoonNewYork);

  await expect(
    asOwner.mutation(api.goals.undoPurchase, { goalId: seeded.cameraId }),
  ).resolves.toEqual({ status: "ok" });

  const undone = await readSnapshot(t, seeded.householdId);

  expect(undone.expenses).toEqual([]);
  expect(undone.rollups.find((rollup) => rollup.localDate === "2026-03-09")).toBeUndefined();
  expect(undone.rollups.find((rollup) => rollup.localDate === purchaseLocalDate)).toMatchObject({
    totalSpentCents: 0n,
    spentFromSavingsCents: 0n,
  });
  // The $100 taken from savings is back, as if never bought.
  expect(undone.savings.balance).toBe(10_000n);
});
