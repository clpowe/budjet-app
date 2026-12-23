/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";
import { monthlyPace } from "../shared/utils/monthly-pace";

const modules = import.meta.glob("./**/*.ts");

const MARCH_16_NOON_EDT = Date.UTC(2026, 2, 16, 16);
const MONTH_START = "2026-03-01";
const NEXT_MONTH_START = "2026-04-01";

afterEach(() => {
  vi.useRealTimers();
});

test("bills writes and spending, savings, goal, and allowance writes stay independent", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(MARCH_16_NOON_EDT);

  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await insertHousehold(ctx, {
      owner: "owner",
      members: ["partner"],
      household: {
        timeZone: "America/New_York",
        allowanceCents: 6_000n,
      },
    });
  });

  const owner = t.withIdentity(testIdentity("owner"));
  const partner = t.withIdentity(testIdentity("partner"));

  // Seed nonempty spending, savings, goal, and allowance state via public APIs.
  await owner.mutation(api.expenses.createExpense, {
    name: "Groceries",
    notes: "Weekly run",
    amountCents: 12_500n,
    localDate: "2026-03-10",
  });
  await partner.mutation(api.expenses.createExpense, {
    name: "Coffee",
    notes: "",
    amountCents: 650n,
    localDate: "2026-03-14",
  });

  const savingsDeposit = await owner.mutation(api.savings.addEntry, {
    kind: "deposit",
    label: "Bonus",
    notes: "Q1",
    amountCents: 50_000n,
    localDate: "2026-03-05",
  });
  await partner.mutation(api.savings.addEntry, {
    kind: "withdrawal",
    label: "Car service",
    notes: "Oil change",
    amountCents: 10_000n,
    localDate: "2026-03-08",
  });

  const activeGoal = await owner.mutation(api.goals.create, {
    name: "Vacuum",
    estimatedCostCents: 25_000n,
    priority: "high",
    notes: "Replace broken unit",
  });
  await owner.mutation(api.goals.changeStatus, {
    goalId: activeGoal._id,
    status: "saving",
  });

  // Open an existing nonactivated bills account with a scheduled bill.
  await owner.mutation(api.bills.openAccount, {
    balance: 250_000n,
    bills: [
      {
        name: "Rent",
        notes: "Apartment",
        amount: -150_000n,
        date: "2026-03-01",
        paid: false,
      },
    ],
  });

  const readNonBillState = async () => {
    const [
      household,
      spendingMonth,
      spendingByMonth,
      expensesList,
      savingsSummary,
      savingsHistory,
      savingsEntries,
      goalsList,
    ] = await Promise.all([
      owner.query(api.households.getMyHousehold, {}),
      owner.query(api.expenses.spendingMonth, { start: MONTH_START }),
      owner.query(api.expenses.spendingByMonth, { end: MONTH_START, months: 2 }),
      owner.query(api.expenses.listMyExpenses, {
        startLocalDate: MONTH_START,
        endExclusiveLocalDate: NEXT_MONTH_START,
      }),
      owner.query(api.savings.getSummary, {}),
      owner.query(api.savings.getHistory, { now: MARCH_16_NOON_EDT, days: 16 }),
      owner.query(api.savings.listEntries, { limit: 20 }),
      owner.query(api.goals.list, {}),
    ]);
    const spentCents = spendingByMonth[spendingByMonth.length - 1]!.spentCents;
    const pace = monthlyPace(
      Array.from({ length: 31 }, () => household!.allowanceCents),
      16,
      spentCents,
    );
    return {
      allowanceCents: household!.allowanceCents,
      budgetHistory: household!.budgetHistory,
      spendingMonth,
      spendingByMonth,
      expensesList,
      savingsSummary,
      savingsHistory,
      savingsEntries,
      goalsList,
      pace,
    };
  };

  const nonBillBefore = await readNonBillState();
  expect(nonBillBefore.allowanceCents).toBe(6_000n);
  expect(nonBillBefore.spendingMonth.entries).toHaveLength(2);
  expect(nonBillBefore.spendingByMonth[1]!.spentCents).toBe(13_150n);
  expect(nonBillBefore.savingsSummary).toMatchObject({
    balanceCents: 40_000n,
    availableSavingsCents: 40_000n,
    depositsCents: 50_000n,
    withdrawalsCents: 10_000n,
    purchasesCents: 0n,
  });
  expect(nonBillBefore.goalsList.active).toHaveLength(1);

  // Direction 1: bills postings, confirmations, payday updates, and corrections.
  const initialBills = await owner.query(api.bills.view, { limit: 50 });
  const rentPlan = initialBills!.plans[0]!;

  await owner.mutation(api.bills.change, {
    action: {
      type: "save",
      posted: true,
      plan: {
        name: "Internet",
        notes: "Fiber",
        amount: -8_000n,
        date: "2026-03-12",
        frequency: "Monthly",
        payday: false,
      },
    },
  });

  await partner.mutation(api.bills.change, {
    action: {
      type: "confirm",
      ref: { id: rentPlan._id, revision: rentPlan.revision },
      amount: 152_000n,
      date: "2026-03-02",
    },
  });

  await owner.mutation(api.bills.preferences, {
    settings: {
      first: 15,
      second: 31,
      adjust: false,
      cushion: 15_000n,
      deposit: 200_000n,
    },
  });

  await owner.mutation(api.bills.updatePayday, {
    key: "2026-03-1",
    expected: "2026-03-15",
    date: "2026-03-15",
    amount: 195_000n,
  });

  // Balance before manual correction: 250_000 - 8_000 - 152_000 + 195_000 = 285_000
  await owner.mutation(api.bills.correctBalance, {
    previous: 285_000n,
    balance: 280_000n,
  });

  const billsBeforeRevision = await owner.query(api.bills.view, { limit: 50 });
  const internetActivity = billsBeforeRevision!.activity.find((row) => row.name === "Internet")!;

  await partner.mutation(api.bills.revisePosted, {
    id: internetActivity._id,
    revision: internetActivity.revision ?? 0,
    changes: {
      name: "Internet",
      notes: "Corrected bill amount",
      amount: -8_500n,
      date: "2026-03-12",
    },
  });

  const billsSnapshot = await owner.query(api.bills.view, { limit: 50 });
  expect(billsSnapshot).toMatchObject({
    balance: 279_500n,
    postedBalance: 279_500n,
  });
  expect(billsSnapshot!.activity).toHaveLength(5);

  const nonBillAfter = await readNonBillState();
  expect(nonBillAfter).toEqual(nonBillBefore);

  // Direction 2: spending, savings, goal, and allowance writes leave bills unchanged.
  const existingExpense = nonBillAfter.expensesList.find((row) => row.name === "Groceries")!;
  const coffeeExpense = nonBillAfter.expensesList.find((row) => row.name === "Coffee")!;

  await owner.mutation(api.expenses.createExpense, {
    name: "Lunch",
    notes: "Cafe",
    amountCents: 2_400n,
    localDate: "2026-03-16",
  });
  await owner.mutation(api.expenses.updateExpense, {
    expenseId: existingExpense._id,
    name: "Groceries",
    notes: "Updated total",
    amountCents: 14_000n,
    localDate: "2026-03-10",
  });
  await partner.mutation(api.expenses.toggleRemoval, {
    expenseId: coffeeExpense._id,
    undo: false,
  });

  await owner.mutation(api.savings.addEntry, {
    kind: "deposit",
    label: "Side project",
    notes: "",
    amountCents: 12_000n,
    localDate: "2026-03-16",
  });
  await owner.mutation(api.savings.updateEntry, {
    entryId: savingsDeposit._id,
    kind: "deposit",
    label: "Bonus",
    notes: "Adjusted Q1",
    amountCents: 55_000n,
    localDate: "2026-03-05",
  });

  await owner.mutation(api.goals.purchase, {
    goalId: activeGoal._id,
    actualAmountCents: 23_000n,
    localDate: "2026-03-16",
  });
  await owner.mutation(api.goals.correctPurchase, {
    goalId: activeGoal._id,
    actualAmountCents: 24_000n,
  });

  await owner.mutation(api.households.setDailyBudget, { cents: 7_500n });

  const nonBillFinal = await readNonBillState();
  expect(nonBillFinal.allowanceCents).toBe(7_500n);
  expect(nonBillFinal.budgetHistory).toEqual([
    { since: "", cents: 6_000n },
    { since: "2026-03-16", cents: 7_500n },
  ]);
  expect(nonBillFinal.spendingByMonth[1]!.spentCents).toBe(16_400n);
  expect(nonBillFinal.savingsSummary).toEqual({
    balanceCents: 33_000n,
    availableSavingsCents: 33_000n,
    depositsCents: 67_000n,
    withdrawalsCents: 10_000n,
    purchasesCents: 24_000n,
  });
  expect(nonBillFinal.goalsList.active).toHaveLength(0);
  expect(nonBillFinal.goalsList.purchased).toHaveLength(1);

  expect(await owner.query(api.bills.view, { limit: 50 })).toEqual(billsSnapshot);
  expect(await partner.query(api.bills.view, { limit: 50 })).toEqual(billsSnapshot);

  await t.run(async (ctx) => {
    const household = await ctx.db.query("households").unique();
    await ctx.db.insert("billRollouts", { householdId: household!._id, status: "active" });
  });
  const active = await owner.query(api.bills.view, { limit: 50 });
  const correction = {
    previous: 279_500n,
    balance: 280_000n,
    protect: { requestId: "independence-checkpoint", accountVersion: active!.accountVersion! },
  };
  await partner.mutation(api.bills.correctBalance, correction);
  await partner.mutation(api.bills.correctBalance, correction);
  const corrected = await owner.query(api.bills.view, { limit: 50 });
  expect(corrected?.balance).toBe(280_000n);
  expect(corrected?.activity).toHaveLength(active!.activity.length + 1);
  expect(await readNonBillState()).toEqual(nonBillFinal);
});
