/// <reference types="vite-plus/client" />

import { convexTest, type TestConvex } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";

const modules = import.meta.glob("./**/*.ts");

const march11 = Date.UTC(2026, 2, 11, 16);

afterEach(() => {
  vi.useRealTimers();
});

async function seedGoalHousehold(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const primary = await insertHousehold(ctx, {
      owner: "owner",
      members: ["member"],
      inviteCode: "PRIMARY",
    });
    const other = await insertHousehold(ctx, { owner: "other", inviteCode: "OTHER01" });

    await ctx.db.insert("savingsEntries", {
      householdId: primary.householdId,
      label: "Initial pool",
      notes: "",
      amountCents: 30_000n,
      kind: "deposit",
      localDate: "2026-03-01",
      createdAt: 0,
    });

    const cameraId = await ctx.db.insert("goals", {
      householdId: primary.householdId,
      name: "Camera",
      estimatedCostCents: 20_000n,
      priority: "high",
      notes: "Mirrorless",
      status: "saving",
      order: 0,
      createdBy: primary.ownerId,
      updatedBy: primary.ownerId,
      createdAt: 1,
      updatedAt: 1,
    });

    const tripId = await ctx.db.insert("goals", {
      householdId: primary.householdId,
      name: "Trip",
      estimatedCostCents: 25_000n,
      priority: "medium",
      notes: "",
      status: "saving",
      order: 1,
      createdBy: primary.ownerId,
      updatedBy: primary.ownerId,
      createdAt: 2,
      updatedAt: 2,
    });

    return { primary, other, cameraId, tripId };
  });
}

test("purchases a goal via savingsEntries without creating an expense", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march11);

  const t = convexTest(schema, modules);
  const { primary, cameraId, tripId } = await seedGoalHousehold(t);
  const asMember = t.withIdentity(testIdentity("member"));

  const before = await asMember.query(api.goals.list, {});
  expect(before.availableSavingsCents).toBe(30_000n);
  expect(before.active.map((goal) => [goal._id, goal.queuePosition, goal.allocatedCents])).toEqual([
    [cameraId, 1, 20_000n],
    [tripId, 2, 10_000n],
  ]);

  const result = await asMember.mutation(api.goals.purchase, {
    goalId: cameraId,
    actualAmountCents: 18_500n,
    localDate: "2026-03-11",
  });

  expect(result.status).toBe("ok");
  expect(result.actualCostCents).toBe(18_500n);

  const expenses = await t.run(async (ctx) =>
    ctx.db
      .query("expenses")
      .withIndex("by_household_and_local_date", (q) => q.eq("householdId", primary.householdId))
      .collect(),
  );
  expect(expenses).toEqual([]);

  const entry = await t.run(async (ctx) => ctx.db.get("savingsEntries", result.savingsEntryId));
  expect(entry).toMatchObject({
    householdId: primary.householdId,
    label: "Camera",
    notes: "Mirrorless",
    amountCents: -18_500n,
    kind: "purchase",
    localDate: "2026-03-11",
    goalId: cameraId,
    enteredBy: primary.memberIds[0],
  });

  const after = await asMember.query(api.goals.list, {});
  expect(after.availableSavingsCents).toBe(11_500n);
  expect(after.active.map((goal) => [goal._id, goal.queuePosition, goal.allocatedCents])).toEqual([
    [tripId, 1, 11_500n],
  ]);
  expect(after.purchased[0]).toMatchObject({
    _id: cameraId,
    status: "purchased",
    savingsEntryId: result.savingsEntryId,
    actualCostCents: 18_500n,
  });
});

test("rejects future purchase dates, non-active goals, and cross-household purchases", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march11);

  const t = convexTest(schema, modules);
  const { cameraId } = await seedGoalHousehold(t);
  const asOwner = t.withIdentity(testIdentity("owner"));
  const asOther = t.withIdentity(testIdentity("other"));

  await expect(
    asOwner.mutation(api.goals.purchase, {
      goalId: cameraId,
      actualAmountCents: 10_000n,
      localDate: "2026-03-12",
    }),
  ).rejects.toThrow("Purchase date cannot be in the future");

  await expect(
    asOther.mutation(api.goals.purchase, {
      goalId: cameraId,
      actualAmountCents: 10_000n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Goal not found");

  const idea = await asOwner.mutation(api.goals.create, {
    name: "Idea",
    estimatedCostCents: 5_000n,
    priority: "low",
    notes: "",
  });

  await expect(
    asOwner.mutation(api.goals.purchase, {
      goalId: idea._id,
      actualAmountCents: 5_000n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Only goals being saved for can be purchased");
});

test("corrects and undoes a goal purchase by updating or deleting its savings entry", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march11);

  const t = convexTest(schema, modules);
  const { cameraId, tripId } = await seedGoalHousehold(t);
  const asOwner = t.withIdentity(testIdentity("owner"));

  const bought = await asOwner.mutation(api.goals.purchase, {
    goalId: cameraId,
    actualAmountCents: 20_000n,
    localDate: "2026-03-10",
  });

  const corrected = await asOwner.mutation(api.goals.correctPurchase, {
    goalId: cameraId,
    actualAmountCents: 22_000n,
  });

  expect(corrected).toEqual({
    status: "ok",
    savingsEntryId: bought.savingsEntryId,
    actualCostCents: 22_000n,
  });

  expect(await asOwner.query(api.savings.getSummary, {})).toEqual({
    balanceCents: 8_000n,
    availableSavingsCents: 8_000n,
    depositsCents: 30_000n,
    withdrawalsCents: 0n,
    purchasesCents: 22_000n,
  });

  const detail = await asOwner.query(api.goals.getById, { goalId: cameraId });
  expect(detail).toMatchObject({
    _id: cameraId,
    status: "purchased",
    actualCostCents: 22_000n,
    queuePosition: null,
  });

  await asOwner.mutation(api.goals.undoPurchase, { goalId: cameraId });

  expect(
    await t.run(async (ctx) => ctx.db.get("savingsEntries", bought.savingsEntryId)),
  ).toBeNull();
  expect(await asOwner.query(api.savings.getSummary, {})).toMatchObject({
    balanceCents: 30_000n,
    purchasesCents: 0n,
  });

  const afterUndo = await asOwner.query(api.goals.list, {});
  expect(afterUndo.active.map((goal) => [goal._id, goal.order])).toEqual([
    [tripId, 0],
    [cameraId, 1],
  ]);
  expect(afterUndo.purchased).toEqual([]);
});

test("keeps the purchase intact when undo fails because the active queue is full", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march11);

  const t = convexTest(schema, modules);
  const { primary, cameraId } = await seedGoalHousehold(t);
  const asOwner = t.withIdentity(testIdentity("owner"));

  const bought = await asOwner.mutation(api.goals.purchase, {
    goalId: cameraId,
    actualAmountCents: 10_000n,
    localDate: "2026-03-11",
  });

  await t.run(async (ctx) => {
    for (let order = 1; order < 100; order += 1) {
      await ctx.db.insert("goals", {
        householdId: primary.householdId,
        name: `Active ${order}`,
        estimatedCostCents: 1_000n,
        priority: "low",
        notes: "",
        status: "saving",
        order,
        createdBy: primary.ownerId,
        updatedBy: primary.ownerId,
        createdAt: order,
        updatedAt: order,
      });
    }
  });

  await expect(asOwner.mutation(api.goals.undoPurchase, { goalId: cameraId })).rejects.toThrow(
    "Move an item to Considering or Not now before undoing this purchase",
  );

  expect(
    await t.run(async (ctx) => ctx.db.get("savingsEntries", bought.savingsEntryId)),
  ).not.toBeNull();
  expect(await t.run(async (ctx) => ctx.db.get("goals", cameraId))).toMatchObject({
    status: "purchased",
    savingsEntryId: bought.savingsEntryId,
    actualCostCents: 10_000n,
  });
});

test("rejects invalid calendar purchase dates and honors pending time-zone cutovers", async () => {
  vi.useFakeTimers();
  const cutover = Date.UTC(2026, 2, 11, 3, 45);
  vi.setSystemTime(cutover - 60_000);

  const t = convexTest(schema, modules);
  const { primary, cameraId, tripId } = await seedGoalHousehold(t);
  await t.run(async (ctx) => {
    await ctx.db.patch("households", primary.householdId, {
      timeZone: "America/New_York",
      pendingTimeZone: "UTC",
      pendingTimeZoneEffectiveAt: cutover,
    });
  });

  const asOwner = t.withIdentity(testIdentity("owner"));

  await expect(
    asOwner.mutation(api.goals.purchase, {
      goalId: cameraId,
      actualAmountCents: 10_000n,
      localDate: "2026-02-30",
    }),
  ).rejects.toThrow("Local date is invalid");

  await expect(
    asOwner.mutation(api.goals.purchase, {
      goalId: cameraId,
      actualAmountCents: 10_000n,
      localDate: "2026-3-10",
    }),
  ).rejects.toThrow("Local date must use YYYY-MM-DD format");

  // Before cutover: 2026-03-11T03:44Z is still 2026-03-10 in America/New_York.
  await expect(
    asOwner.mutation(api.goals.purchase, {
      goalId: cameraId,
      actualAmountCents: 10_000n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Purchase date cannot be in the future");

  // At cutover: effective zone switches to UTC, where 2026-03-11 is today.
  vi.setSystemTime(cutover);

  const bought = await asOwner.mutation(api.goals.purchase, {
    goalId: cameraId,
    actualAmountCents: 10_000n,
    localDate: "2026-03-11",
  });
  expect(bought.status).toBe("ok");

  await expect(
    asOwner.mutation(api.goals.purchase, {
      goalId: tripId,
      actualAmountCents: 10_000n,
      localDate: "2026-03-12",
    }),
  ).rejects.toThrow("Purchase date cannot be in the future");
});
