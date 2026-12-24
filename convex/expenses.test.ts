/// <reference types="vite-plus/client" />

import { convexTest, type TestConvex } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { insertHousehold } from "./test_utils/seed";

const modules = import.meta.glob("./**/*.ts");

const march10 = Date.UTC(2026, 2, 10, 16);
const march10At1159pmNewYork = Date.UTC(2026, 2, 11, 3, 59);
const march11 = Date.UTC(2026, 2, 11, 16);

afterEach(() => {
  vi.useRealTimers();
});

async function seedHouseholds(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const primary = await insertHousehold(ctx, { owner: "owner", inviteCode: "PRIMARY" });
    const other = await insertHousehold(ctx, { owner: "other", inviteCode: "OTHER" });

    return {
      householdId: primary.householdId,
      otherHouseholdId: other.householdId,
      ownerId: primary.ownerId,
      otherOwnerId: other.ownerId,
    };
  });
}

test("creates exact cents in the authenticated household without accepting a household ID", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march10);

  const t = convexTest(schema, modules);
  const seeded = await seedHouseholds(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  await asOwner.mutation(api.expenses.createExpense, {
    name: "Coffee",
    notes: "Morning",
    amountCents: 425n,
    localDate: "2026-03-10",
  });

  const expense = await t.run(async (ctx) => {
    return await ctx.db
      .query("expenses")
      .withIndex("by_household_and_local_date", (q) => q.eq("householdId", seeded.householdId))
      .unique();
  });

  expect(expense).toMatchObject({
    householdId: seeded.householdId,
    name: "Coffee",
    notes: "Morning",
    amountCents: 425n,
    localDate: "2026-03-10",
    enteredBy: seeded.ownerId,
  });
});

test("rejects non-positive expense amounts", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march10);

  const t = convexTest(schema, modules);
  await seedHouseholds(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  await expect(
    asOwner.mutation(api.expenses.createExpense, {
      name: "Free",
      notes: "",
      amountCents: 0n,
      localDate: "2026-03-10",
    }),
  ).rejects.toThrow("Expense amount must be greater than zero");
});

test("rejects unauthenticated and cross-household expense writes", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march10);

  const t = convexTest(schema, modules);
  const seeded = await seedHouseholds(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });
  const asOther = t.withIdentity({ tokenIdentifier: "test|other" });

  await expect(
    t.mutation(api.expenses.createExpense, {
      name: "No session",
      notes: "",
      amountCents: 100n,
      localDate: "2026-03-10",
    }),
  ).rejects.toThrow("Not authenticated");

  const expenseId = await t.run(async (ctx) => {
    return await ctx.db.insert("expenses", {
      name: "Protected",
      notes: "",
      amountCents: 1_000n,
      householdId: seeded.householdId,
      localDate: "2026-03-10",
    });
  });

  await expect(
    asOther.mutation(api.expenses.updateExpense, {
      expenseId,
      name: "Hijacked",
      notes: "",
      amountCents: 1n,
      localDate: "2026-03-10",
    }),
  ).rejects.toThrow("Expense not found");

  await expect(
    asOther.mutation(api.expenses.toggleRemoval, { expenseId, undo: false }),
  ).rejects.toThrow("Expense not found");

  await asOwner.mutation(api.expenses.toggleRemoval, { expenseId, undo: false });
  const removed = await t.run(async (ctx) => await ctx.db.get("expenses", expenseId));
  if (removed?.removedAt === undefined) {
    throw new Error("Expected expense to record removedAt");
  }

  await expect(
    asOther.mutation(api.expenses.toggleRemoval, { expenseId, undo: true }),
  ).rejects.toThrow("Expense not found");

  await expect(
    asOther.mutation(api.expenses.discardRemoved, {
      expenseId,
      removedAt: removed.removedAt,
    }),
  ).rejects.toThrow("Expense not found");

  const expense = await t.run(async (ctx) => await ctx.db.get("expenses", expenseId));
  expect(expense).toMatchObject({ _id: expenseId, removedAt: removed.removedAt });
});

test("updates day and deletes expenses cleanly", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march11);

  const t = convexTest(schema, modules);
  const seeded = await seedHouseholds(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  await asOwner.mutation(api.expenses.createExpense, {
    name: "Groceries",
    notes: "",
    amountCents: 1_200n,
    localDate: "2026-03-10",
  });

  const expense = await t.run(async (ctx) => {
    return await ctx.db
      .query("expenses")
      .withIndex("by_household_and_local_date", (q) => q.eq("householdId", seeded.householdId))
      .unique();
  });

  if (!expense) throw new Error("Expected the created expense");

  await asOwner.mutation(api.expenses.updateExpense, {
    expenseId: expense._id,
    name: "Groceries",
    notes: "Updated",
    amountCents: 1_500n,
    localDate: "2026-03-11",
  });

  expect(
    await asOwner.query(api.expenses.listMyExpenses, {
      startLocalDate: "2026-03-10",
      endExclusiveLocalDate: "2026-03-11",
    }),
  ).toEqual([]);
  expect(
    await asOwner.query(api.expenses.listMyExpenses, {
      startLocalDate: "2026-03-11",
      endExclusiveLocalDate: "2026-03-12",
    }),
  ).toEqual([
    expect.objectContaining({
      _id: expense._id,
      amountCents: 1_500n,
      notes: "Updated",
      localDate: "2026-03-11",
    }),
  ]);

  await asOwner.mutation(api.expenses.toggleRemoval, { expenseId: expense._id, undo: false });
  const removed = await t.run(async (ctx) => await ctx.db.get("expenses", expense._id));
  if (removed?.removedAt === undefined) {
    throw new Error("Expected expense to record removedAt");
  }

  expect(
    await asOwner.query(api.expenses.listMyExpenses, {
      startLocalDate: "2026-03-11",
      endExclusiveLocalDate: "2026-03-12",
    }),
  ).toEqual([]);

  await asOwner.mutation(api.expenses.discardRemoved, {
    expenseId: expense._id,
    removedAt: removed.removedAt,
  });
  expect(await t.run(async (ctx) => await ctx.db.get("expenses", expense._id))).toBeNull();
});

test("editing an expense after a time-zone change keeps it on its original local day", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march10At1159pmNewYork);

  const t = convexTest(schema, modules);
  const seeded = await seedHouseholds(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  // 23:59 on March 10 in New York is already March 11 in UTC.
  await asOwner.mutation(api.expenses.createExpense, {
    name: "Late dinner",
    notes: "",
    amountCents: 2_000n,
    localDate: "2026-03-10",
  });

  await t.run(async (ctx) => {
    await ctx.db.patch("households", seeded.householdId, { timeZone: "UTC" });
  });

  const expense = await t.run(async (ctx) => {
    return await ctx.db
      .query("expenses")
      .withIndex("by_household_and_local_date", (q) => q.eq("householdId", seeded.householdId))
      .unique();
  });

  if (!expense) throw new Error("Expected the created expense");

  expect(expense.localDate).toBe("2026-03-10");

  await asOwner.mutation(api.expenses.updateExpense, {
    expenseId: expense._id,
    name: "Late dinner",
    notes: "with tip",
    amountCents: 2_500n,
  });

  expect(
    await asOwner.query(api.expenses.listMyExpenses, {
      startLocalDate: "2026-03-10",
      endExclusiveLocalDate: "2026-03-11",
    }),
  ).toEqual([
    expect.objectContaining({ localDate: "2026-03-10", notes: "with tip", amountCents: 2_500n }),
  ]);
  expect(
    await asOwner.query(api.expenses.listMyExpenses, {
      startLocalDate: "2026-03-11",
      endExclusiveLocalDate: "2026-03-12",
    }),
  ).toEqual([]);

  await asOwner.mutation(api.expenses.updateExpense, {
    expenseId: expense._id,
    name: "Late dinner",
    notes: "with tip",
    amountCents: 2_500n,
    localDate: "2026-03-11",
  });

  expect(
    await asOwner.query(api.expenses.listMyExpenses, {
      startLocalDate: "2026-03-10",
      endExclusiveLocalDate: "2026-03-11",
    }),
  ).toEqual([]);
  expect(
    await asOwner.query(api.expenses.listMyExpenses, {
      startLocalDate: "2026-03-11",
      endExclusiveLocalDate: "2026-03-12",
    }),
  ).toEqual([expect.objectContaining({ localDate: "2026-03-11", amountCents: 2_500n })]);
});
