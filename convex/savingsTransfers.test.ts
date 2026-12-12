/// <reference types="vite-plus/client" />

import { convexTest, type TestConvex } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";

const modules = import.meta.glob("./**/*.ts");

/** Noon on 2026-03-10 in New York. Allowance is $55 a day. */
const march10 = Date.UTC(2026, 2, 10, 16);
/** Noon on 2026-04-01 in New York. */
const april1 = Date.UTC(2026, 3, 1, 16);

afterEach(() => {
  vi.useRealTimers();
});

async function seedHouseholds(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const primary = await insertHousehold(ctx, { owner: "owner", inviteCode: "PRIMARY" });
    const other = await insertHousehold(ctx, { owner: "other", inviteCode: "OTHER" });

    return { householdId: primary.householdId, ownerId: primary.ownerId, other };
  });
}

function setup(now = march10) {
  vi.useFakeTimers();
  vi.setSystemTime(now);

  const t = convexTest(schema, modules);
  return {
    t,
    asOwner: t.withIdentity(testIdentity("owner")),
    asOther: t.withIdentity(testIdentity("other")),
  };
}

const gift = { name: "Birthday gift", notes: "From grandma", amountCents: 2_500n };

async function balance(asOwner: ReturnType<typeof setup>["asOwner"], now = march10) {
  return (await asOwner.query(api.savings.getSummary, { now })).balance;
}

async function summary(asOwner: ReturnType<typeof setup>["asOwner"], now = march10) {
  return await asOwner.query(api.budget.getHomeSummary, { asOfTimestamp: now });
}

// ---------------------------------------------------------------------------
// Deposits and withdrawals
// ---------------------------------------------------------------------------

test("a deposit raises savings immediately and a withdrawal lowers them", async () => {
  const { t, asOwner } = setup();
  await seedHouseholds(t);

  await asOwner.mutation(api.savingsTransfers.add, {
    kind: "deposit",
    ...gift,
    localDate: "2026-03-10",
  });
  expect(await balance(asOwner)).toBe(2_500n);

  await asOwner.mutation(api.savingsTransfers.add, {
    kind: "withdrawal",
    name: "Vet bill",
    notes: "",
    amountCents: 1_000n,
    localDate: "2026-03-10",
  });
  expect(await balance(asOwner)).toBe(1_500n);
});

test("a withdrawal can never take savings below zero", async () => {
  const { t, asOwner } = setup();
  await seedHouseholds(t);

  await asOwner.mutation(api.savingsTransfers.add, {
    kind: "deposit",
    ...gift,
    localDate: "2026-03-10",
  });

  await expect(
    asOwner.mutation(api.savingsTransfers.add, {
      kind: "withdrawal",
      name: "Too much",
      notes: "",
      amountCents: 2_501n,
      localDate: "2026-03-10",
    }),
  ).rejects.toThrow("Savings can't go below $0");
  expect(await balance(asOwner)).toBe(2_500n);
});

test("rejects a future date, a zero amount and a signed-out caller", async () => {
  const { t, asOwner } = setup();
  await seedHouseholds(t);

  await expect(
    asOwner.mutation(api.savingsTransfers.add, {
      kind: "deposit",
      ...gift,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Deposit date cannot be in the future");
  await expect(
    asOwner.mutation(api.savingsTransfers.add, {
      kind: "withdrawal",
      ...gift,
      amountCents: 0n,
      localDate: "2026-03-10",
    }),
  ).rejects.toThrow("Withdrawal amount must be greater than zero");
  await expect(
    t.mutation(api.savingsTransfers.add, { kind: "deposit", ...gift, localDate: "2026-03-10" }),
  ).rejects.toThrow("Not authenticated");
});

test("lists only the caller's household transfers, newest first", async () => {
  const { t, asOwner, asOther } = setup();
  await seedHouseholds(t);

  await asOwner.mutation(api.savingsTransfers.add, {
    kind: "deposit",
    ...gift,
    localDate: "2026-03-01",
  });
  await asOwner.mutation(api.savingsTransfers.add, {
    kind: "withdrawal",
    ...gift,
    name: "Shoes",
    amountCents: 500n,
    localDate: "2026-03-09",
  });
  await asOther.mutation(api.savingsTransfers.add, {
    kind: "deposit",
    ...gift,
    name: "Not yours",
    localDate: "2026-03-05",
  });

  const transfers = await asOwner.query(api.savingsTransfers.list, {});
  expect(transfers.map(({ name, kind }) => [name, kind])).toEqual([
    ["Shoes", "withdrawal"],
    ["Birthday gift", "deposit"],
  ]);
});

test("editing or removing a deposit is refused when the money was already used", async () => {
  const { t, asOwner } = setup();
  await seedHouseholds(t);

  const depositId = await asOwner.mutation(api.savingsTransfers.add, {
    kind: "deposit",
    ...gift,
    localDate: "2026-03-09",
  });
  await asOwner.mutation(api.savingsTransfers.add, {
    kind: "withdrawal",
    name: "Shoes",
    notes: "",
    amountCents: 2_000n,
    localDate: "2026-03-10",
  });

  await expect(
    asOwner.mutation(api.savingsTransfers.update, {
      transferId: depositId,
      ...gift,
      amountCents: 1_000n,
      localDate: "2026-03-09",
    }),
  ).rejects.toThrow("Savings can't go below $0");
  await expect(
    asOwner.mutation(api.savingsTransfers.remove, { transferId: depositId }),
  ).rejects.toThrow("Savings can't go below $0");

  await asOwner.mutation(api.savingsTransfers.update, {
    transferId: depositId,
    ...gift,
    amountCents: 4_000n,
    localDate: "2026-03-08",
  });
  expect(await balance(asOwner)).toBe(2_000n);
});

test("another household cannot edit or remove a transfer", async () => {
  const { t, asOwner, asOther } = setup();
  await seedHouseholds(t);

  const transferId = await asOwner.mutation(api.savingsTransfers.add, {
    kind: "deposit",
    ...gift,
    localDate: "2026-03-10",
  });

  await expect(
    asOther.mutation(api.savingsTransfers.update, {
      transferId,
      ...gift,
      amountCents: 1n,
      localDate: "2026-03-10",
    }),
  ).rejects.toThrow("Transfer not found");
  await expect(asOther.mutation(api.savingsTransfers.remove, { transferId })).rejects.toThrow(
    "Transfer not found",
  );
  expect(await balance(asOwner)).toBe(2_500n);
});

test("goal purchases pay from savings only up to the balance", async () => {
  const { t, asOwner } = setup();
  const { householdId, ownerId } = await seedHouseholds(t);

  const goalId = await t.run((ctx) =>
    ctx.db.insert("goals", {
      householdId,
      name: "Camera",
      estimatedCostCents: 5_000n,
      priority: "high",
      notes: "",
      status: "saving",
      order: 0,
      createdBy: ownerId,
      updatedBy: ownerId,
      createdAt: 0,
      updatedAt: 0,
    }),
  );
  await asOwner.mutation(api.savingsTransfers.add, {
    kind: "deposit",
    ...gift,
    amountCents: 3_000n,
    localDate: "2026-03-10",
  });

  const result = await asOwner.mutation(api.goals.purchase, {
    goalId,
    actualAmountCents: 5_000n,
    purchaseLocalDate: "2026-03-10",
  });

  expect(result).toMatchObject({ fromSavings: 3_000n, fromAllowance: 2_000n });
  expect(await balance(asOwner)).toBe(0n);
  // The $20 not covered by savings comes out of today's budget.
  expect((await summary(asOwner)).budget.leftToday).toBe(5_500n * 10n - 2_000n);
});

// ---------------------------------------------------------------------------
// Leftover offer
// ---------------------------------------------------------------------------

async function spend(
  t: TestConvex<typeof schema>,
  householdId: Id<"households">,
  localDate: string,
  cents: bigint,
) {
  await t.run((ctx) =>
    ctx.db.insert("dailyBudgetTotals", {
      householdId,
      localDate,
      totalSpentCents: cents,
      spentFromSavingsCents: 0n,
      updatedAt: 0,
    }),
  );
}

test("moving part of yesterday's leftover adds it to savings and closes the offer", async () => {
  const { t, asOwner } = setup();
  const { householdId } = await seedHouseholds(t);

  // Mar 1–9 spend everything but $30 of Mar 9.
  for (let day = 1; day <= 9; day += 1) {
    await spend(t, householdId, `2026-03-0${day}`, day === 9 ? 2_500n : 5_500n);
  }

  expect((await summary(asOwner)).leftoverOffer).toEqual({
    localDate: "2026-03-09",
    amount: 3_000n,
    monthEnded: false,
  });

  await expect(
    asOwner.mutation(api.savingsTransfers.moveLeftover, {
      forLocalDate: "2026-03-09",
      amountCents: 3_001n,
    }),
  ).rejects.toThrow("You can move at most $30.00");

  await asOwner.mutation(api.savingsTransfers.moveLeftover, {
    forLocalDate: "2026-03-09",
    amountCents: 2_000n,
  });

  const after = await summary(asOwner);
  expect(after.savings.balance).toBe(2_000n);
  expect(after.leftoverOffer).toBeNull();
  expect(after.budget).toMatchObject({
    carriedOver: 1_000n,
    todayBudget: 6_500n,
    movedToSavingsThisMonth: 2_000n,
  });

  const [moved] = await asOwner.query(api.savingsTransfers.list, {});
  expect(moved).toMatchObject({
    kind: "budgetLeftover",
    name: "Leftover from Mar 9",
    amountCents: 2_000n,
    localDate: "2026-03-09",
  });

  await expect(
    asOwner.mutation(api.savingsTransfers.moveLeftover, {
      forLocalDate: "2026-03-09",
      amountCents: 500n,
    }),
  ).rejects.toThrow("This leftover offer is no longer open");
});

test("carrying over keeps the leftover in the budget and closes the offer", async () => {
  const { t, asOwner } = setup();
  await seedHouseholds(t);

  expect((await summary(asOwner)).leftoverOffer).toMatchObject({ localDate: "2026-03-09" });

  await asOwner.mutation(api.savingsTransfers.keepLeftover, { forLocalDate: "2026-03-09" });

  const after = await summary(asOwner);
  expect(after.leftoverOffer).toBeNull();
  expect(after.savings.balance).toBe(0n);
  expect(after.budget.carriedOver).toBe(5_500n * 9n);
});

test("a stale offer date is refused", async () => {
  const { t, asOwner } = setup();
  await seedHouseholds(t);

  await expect(
    asOwner.mutation(api.savingsTransfers.keepLeftover, { forLocalDate: "2026-03-08" }),
  ).rejects.toThrow("This leftover offer is no longer open");
});

test("on the 1st the offer is last month's final leftover and the budget starts fresh", async () => {
  const { t, asOwner } = setup(april1);
  const { householdId } = await seedHouseholds(t);

  // March: 31 × $55 = $1,705, minus $1,700 spent on Mar 31.
  await spend(t, householdId, "2026-03-31", 170_000n);
  await spend(t, householdId, "2026-04-01", 9_000n);

  const first = await summary(asOwner, april1);
  expect(first.leftoverOffer).toEqual({
    localDate: "2026-03-31",
    amount: 500n,
    monthEnded: true,
  });
  expect(first.budget).toMatchObject({ carriedOver: 0n, todayBudget: 5_500n, leftToday: -3_500n });

  await asOwner.mutation(api.savingsTransfers.moveLeftover, {
    forLocalDate: "2026-03-31",
    amountCents: 500n,
  });

  const after = await summary(asOwner, april1);
  expect(after.savings.balance).toBe(500n);
  expect(after.budget.movedToSavingsThisMonth).toBe(0n);
});

test("leftover moved to savings cannot be edited, only removed", async () => {
  const { t, asOwner } = setup();
  await seedHouseholds(t);

  const transferId = await asOwner.mutation(api.savingsTransfers.moveLeftover, {
    forLocalDate: "2026-03-09",
    amountCents: 1_000n,
  });

  await expect(
    asOwner.mutation(api.savingsTransfers.update, {
      transferId,
      ...gift,
      localDate: "2026-03-09",
    }),
  ).rejects.toThrow("Leftover moved to savings can only be removed");

  await asOwner.mutation(api.savingsTransfers.remove, { transferId });
  expect(await balance(asOwner)).toBe(0n);
});
