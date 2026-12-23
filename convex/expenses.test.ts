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

test("allows a later timestamp today but rejects creating an expense on a future local date", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march10);

  const t = convexTest(schema, modules);
  await seedHouseholds(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  await expect(
    asOwner.mutation(api.expenses.createExpense, {
      name: "Late dinner",
      notes: "",
      amountCents: 2_000n,
      localDate: "2026-03-10",
    }),
  ).resolves.toEqual({ success: true });

  await expect(
    asOwner.mutation(api.expenses.createExpense, {
      name: "Tomorrow",
      notes: "",
      amountCents: 2_000n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Expense date cannot be in the future");
});

test("rejects moving an existing expense to a future local date", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march10);

  const t = convexTest(schema, modules);
  const seeded = await seedHouseholds(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  await asOwner.mutation(api.expenses.createExpense, {
    name: "Coffee",
    notes: "",
    amountCents: 500n,
    localDate: "2026-03-10",
  });

  const expense = await t.run(async (ctx) => {
    return await ctx.db
      .query("expenses")
      .withIndex("by_household_and_local_date", (q) => q.eq("householdId", seeded.householdId))
      .unique();
  });

  if (!expense) throw new Error("Expected the created expense");

  await expect(
    asOwner.mutation(api.expenses.updateExpense, {
      expenseId: expense._id,
      name: "Coffee tomorrow",
      notes: "",
      amountCents: 600n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Expense date cannot be in the future");

  expect(await t.run(async (ctx) => await ctx.db.get("expenses", expense._id))).toMatchObject({
    name: "Coffee",
    amountCents: 500n,
    localDate: "2026-03-10",
  });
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

test("lists expenses in a local-date range for the caller's household only", async () => {
  const t = convexTest(schema, modules);
  const { householdId, otherHouseholdId } = await seedHouseholds(t);
  await t.run(async (ctx) => {
    await ctx.db.patch("households", householdId, { timeZone: "UTC" });
    const fields = { householdId, amountCents: 800n, notes: "" };
    await ctx.db.insert("expenses", { ...fields, name: "March", localDate: "2026-03-31" });
    await ctx.db.insert("expenses", { ...fields, name: "April", localDate: "2026-04-01" });
    await ctx.db.insert("expenses", {
      ...fields,
      householdId: otherHouseholdId,
      name: "Other household",
      localDate: "2026-03-31",
    });
  });

  const owner = t.withIdentity({ tokenIdentifier: "test|owner" });
  const march = await owner.query(api.expenses.listMyExpenses, {
    startLocalDate: "2026-03-01",
    endExclusiveLocalDate: "2026-04-01",
  });
  expect(march.map((entry) => [entry.name, entry.localDate])).toEqual([["March", "2026-03-31"]]);
});

test("sums spending per month across a year boundary with zero-filled gaps", async () => {
  const t = convexTest(schema, modules);
  const { householdId } = await seedHouseholds(t);
  await t.run(async (ctx) => {
    const fields = { householdId, notes: "" };
    await ctx.db.insert("expenses", {
      ...fields,
      name: "Oct A",
      amountCents: 500n,
      localDate: "2025-10-01",
    });
    await ctx.db.insert("expenses", {
      ...fields,
      name: "Oct B",
      amountCents: 250n,
      localDate: "2025-10-31",
    });
    await ctx.db.insert("expenses", {
      ...fields,
      name: "Dec",
      amountCents: 1_200n,
      localDate: "2025-12-31",
    });
    await ctx.db.insert("expenses", {
      ...fields,
      name: "Jan",
      amountCents: 300n,
      localDate: "2026-01-15",
    });
    await ctx.db.insert("expenses", {
      ...fields,
      name: "Feb",
      amountCents: 999n,
      localDate: "2026-02-01",
    });
  });

  const owner = t.withIdentity({ tokenIdentifier: "test|owner" });
  expect(await owner.query(api.expenses.spendingByMonth, { end: "2026-01-01", months: 4 })).toEqual(
    [
      { start: "2025-10-01", spentCents: 750n },
      { start: "2025-11-01", spentCents: 0n },
      { start: "2025-12-01", spentCents: 1_200n },
      { start: "2026-01-01", spentCents: 300n },
    ],
  );
});

test("spendingByMonth excludes removed expenses and other households", async () => {
  const t = convexTest(schema, modules);
  const { householdId, otherHouseholdId } = await seedHouseholds(t);
  await t.run(async (ctx) => {
    const fields = { notes: "", amountCents: 400n, localDate: "2025-12-10" };
    await ctx.db.insert("expenses", {
      ...fields,
      householdId,
      name: "Kept",
      amountCents: 1_200n,
      localDate: "2025-12-31",
    });
    await ctx.db.insert("expenses", {
      ...fields,
      householdId,
      name: "Removed",
      removedAt: Date.UTC(2026, 0, 2),
    });
    await ctx.db.insert("expenses", {
      ...fields,
      householdId: otherHouseholdId,
      name: "Other household",
      amountCents: 5_000n,
    });
  });

  const owner = t.withIdentity({ tokenIdentifier: "test|owner" });
  expect(await owner.query(api.expenses.spendingByMonth, { end: "2025-12-01", months: 1 })).toEqual(
    [{ start: "2025-12-01", spentCents: 1_200n }],
  );
});

test("spendingByMonth rejects an end that is not a month start or months outside 1 to 12", async () => {
  const t = convexTest(schema, modules);
  await seedHouseholds(t);
  const owner = t.withIdentity({ tokenIdentifier: "test|owner" });

  await expect(
    owner.query(api.expenses.spendingByMonth, { end: "2026-01-15", months: 1 }),
  ).rejects.toThrow("Expected month start");

  for (const months of [0, 13, 1.5]) {
    await expect(
      owner.query(api.expenses.spendingByMonth, { end: "2026-01-01", months }),
    ).rejects.toThrow("Months must be between 1 and 12");
  }
});

test("rejects invalid calendar and malformed local dates on create and update", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march10);

  const t = convexTest(schema, modules);
  const seeded = await seedHouseholds(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  await expect(
    asOwner.mutation(api.expenses.createExpense, {
      name: "Non-leap day",
      notes: "",
      amountCents: 500n,
      localDate: "2026-02-29",
    }),
  ).rejects.toThrow("Local date is invalid");

  await expect(
    asOwner.mutation(api.expenses.createExpense, {
      name: "Bad format",
      notes: "",
      amountCents: 500n,
      localDate: "2026-3-10",
    }),
  ).rejects.toThrow("Local date must use YYYY-MM-DD format");

  await asOwner.mutation(api.expenses.createExpense, {
    name: "Valid",
    notes: "",
    amountCents: 500n,
    localDate: "2026-03-10",
  });

  const expense = await t.run(async (ctx) => {
    return await ctx.db
      .query("expenses")
      .withIndex("by_household_and_local_date", (q) => q.eq("householdId", seeded.householdId))
      .unique();
  });

  if (!expense) throw new Error("Expected the created expense");

  await expect(
    asOwner.mutation(api.expenses.updateExpense, {
      expenseId: expense._id,
      name: "Invalid update",
      notes: "",
      amountCents: 700n,
      localDate: "2026-02-30",
    }),
  ).rejects.toThrow("Local date is invalid");

  expect(await t.run(async (ctx) => await ctx.db.get("expenses", expense._id))).toMatchObject({
    name: "Valid",
    amountCents: 500n,
    localDate: "2026-03-10",
  });
});

test("honors pending household time-zone cutover for expense local-date validation", async () => {
  vi.useFakeTimers();
  const cutover = Date.UTC(2026, 2, 11, 3, 45);
  vi.setSystemTime(cutover - 60_000);

  const t = convexTest(schema, modules);
  const seeded = await seedHouseholds(t);
  await t.run(async (ctx) => {
    await ctx.db.patch("households", seeded.householdId, {
      timeZone: "America/New_York",
      pendingTimeZone: "UTC",
      pendingTimeZoneEffectiveAt: cutover,
    });
  });

  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  // Before cutover: 2026-03-11T03:44Z is still 2026-03-10 in America/New_York.
  await expect(
    asOwner.mutation(api.expenses.createExpense, {
      name: "Too early",
      notes: "",
      amountCents: 500n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Expense date cannot be in the future");

  // At cutover: effective zone switches to UTC, where it is already 2026-03-11.
  vi.setSystemTime(cutover);

  await expect(
    asOwner.mutation(api.expenses.createExpense, {
      name: "After cutover",
      notes: "",
      amountCents: 500n,
      localDate: "2026-03-11",
    }),
  ).resolves.toEqual({ success: true });

  await expect(
    asOwner.mutation(api.expenses.createExpense, {
      name: "Still future in UTC",
      notes: "",
      amountCents: 500n,
      localDate: "2026-03-12",
    }),
  ).rejects.toThrow("Expense date cannot be in the future");
});
