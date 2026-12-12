/// <reference types="vite-plus/client" />

import { convexTest, type TestConvex } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const march10AtNoonNewYork = Date.UTC(2026, 2, 10, 16);

async function seedHousehold(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", {
      identityKey: "test|owner",
      email: "owner@example.com",
      role: "owner",
      createdAt: 0,
    });
    const householdId = await ctx.db.insert("households", {
      name: "Primary household",
      inviteCode: "PRIMARY",
      ownerId,
      allowanceCents: 5_000n,
      timeZone: "America/New_York",
      createdAt: 0,
    });
    await ctx.db.patch(ownerId, { householdId });

    return { householdId, ownerId };
  });
}

test("summarizes the month's budget, carried-over leftover, savings and the leftover offer", async () => {
  const t = convexTest(schema, modules);
  const seeded = await seedHousehold(t);

  const cameraId = await t.run(async (ctx) => {
    for (const [localDate, totalSpentCents, spentFromSavingsCents] of [
      ["2026-02-28", 1_000n, 0n],
      ["2026-03-05", 4_000n, 1_000n],
      ["2026-03-10", 7_000n, 0n],
      ["2026-03-11", 100_000n, 0n],
    ] as const) {
      await ctx.db.insert("dailyBudgetTotals", {
        householdId: seeded.householdId,
        localDate,
        totalSpentCents,
        spentFromSavingsCents,
        updatedAt: 0,
      });
    }
    for (const [kind, amountCents, localDate] of [
      ["deposit", 20_000n, "2026-03-01"],
      ["budgetLeftover", 2_000n, "2026-03-06"],
    ] as const) {
      await ctx.db.insert("savingsTransfers", {
        householdId: seeded.householdId,
        kind,
        name: kind,
        notes: "",
        amountCents,
        localDate,
        createdBy: seeded.ownerId,
      });
    }

    return await ctx.db.insert("goals", {
      householdId: seeded.householdId,
      name: "Camera",
      estimatedCostCents: 10_000n,
      priority: "high",
      notes: "",
      status: "saving",
      order: 0,
      createdBy: seeded.ownerId,
      updatedBy: seeded.ownerId,
      createdAt: 0,
      updatedAt: 0,
    });
  });

  const summary = await t
    .withIdentity({ tokenIdentifier: "test|owner" })
    .query(api.budget.getHomeSummary, {
      asOfTimestamp: march10AtNoonNewYork,
    });

  // Mar 1–9: 9 × $50 − $30 spent from allowance − $20 moved to savings = $400 carried over.
  expect(summary).toEqual({
    period: { localMonth: "2026-03", localDate: "2026-03-10", dayOfMonth: 10 },
    budget: {
      dailyAllowance: 5_000n,
      carriedOver: 40_000n,
      todayBudget: 45_000n,
      leftToday: 38_000n,
      movedToSavingsThisMonth: 2_000n,
    },
    spending: {
      monthToDate: {
        total: 11_000n,
        fromSavings: 1_000n,
        fromAllowance: 10_000n,
        averageDailyFromAllowance: 1_000n,
      },
      today: { total: 7_000n, fromAllowance: 7_000n },
    },
    // $200 deposited + $20 moved − $10 paid from savings.
    savings: { balance: 21_000n },
    leftoverOffer: { localDate: "2026-03-09", amount: 38_000n, monthEnded: false },
    nextGoal: {
      goalId: cameraId,
      name: "Camera",
      estimatedCost: 10_000n,
      allocated: 10_000n,
      remaining: 0n,
      progressBasisPoints: 10_000,
    },
  });
});

test("marks goal purchases and returns exact savings and allowance cents", async () => {
  const t = convexTest(schema, modules);
  const seeded = await seedHousehold(t);

  await t.run(async (ctx) => {
    const goalId = await ctx.db.insert("goals", {
      householdId: seeded.householdId,
      name: "Camera",
      estimatedCostCents: 12_000n,
      priority: "high",
      notes: "",
      status: "purchased",
      createdBy: seeded.ownerId,
      updatedBy: seeded.ownerId,
      createdAt: 0,
      updatedAt: 0,
    });
    await ctx.db.insert("expenses", {
      householdId: seeded.householdId,
      name: "Camera",
      notes: "",
      amountCents: 12_000n,
      fromSavingsCents: 10_000n,
      goalId,
      localDate: "2026-03-10",
    });
  });

  const transactions = await t
    .withIdentity({ tokenIdentifier: "test|owner" })
    .query(api.expenses.listMonthlyTransactions, {
      asOfTimestamp: march10AtNoonNewYork,
    });

  expect(transactions).toEqual([
    expect.objectContaining({
      type: "expense",
      amountCents: 12_000n,
      fromSavingsCents: 10_000n,
      fromAllowance: 2_000n,
      isGoalPurchase: true,
    }),
  ]);
});
