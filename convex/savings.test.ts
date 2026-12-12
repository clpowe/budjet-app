/// <reference types="vite-plus/client" />

import { convexTest, type TestConvex } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";

const modules = import.meta.glob("./**/*.ts");

const march10AtNoonNewYork = Date.UTC(2026, 2, 10, 16);

async function seed(t: TestConvex<typeof schema>) {
  return await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
}

async function insertTransfer(
  t: TestConvex<typeof schema>,
  { householdId, ownerId }: { householdId: Id<"households">; ownerId: Id<"users"> },
  kind: Doc<"savingsTransfers">["kind"],
  amountCents: bigint,
  localDate: string,
) {
  await t.run((ctx) =>
    ctx.db.insert("savingsTransfers", {
      householdId,
      kind,
      name: kind,
      notes: "",
      amountCents,
      localDate,
      createdBy: ownerId,
    }),
  );
}

test("savings start empty and are not earned from unspent allowance", async () => {
  const t = convexTest(schema, modules);
  const seeded = await seed(t);
  const asOwner = t.withIdentity(testIdentity("owner"));

  await t.run((ctx) =>
    ctx.db.insert("dailyBudgetTotals", {
      householdId: seeded.householdId,
      localDate: "2026-03-08",
      totalSpentCents: 1_000n,
      spentFromSavingsCents: 0n,
      updatedAt: 0,
    }),
  );

  expect(await asOwner.query(api.savings.getSummary, { now: march10AtNoonNewYork })).toEqual({
    balance: 0n,
  });
  expect(
    await asOwner.query(api.savings.getHistory, { now: march10AtNoonNewYork, days: 30 }),
  ).toEqual([]);
});

test("the balance is deposits plus moved leftover, minus withdrawals and savings-funded purchases", async () => {
  const t = convexTest(schema, modules);
  const seeded = await seed(t);
  const asOwner = t.withIdentity(testIdentity("owner"));

  await insertTransfer(t, seeded, "deposit", 10_000n, "2026-03-07");
  await insertTransfer(t, seeded, "budgetLeftover", 2_000n, "2026-03-08");
  await insertTransfer(t, seeded, "withdrawal", 3_000n, "2026-03-09");
  await t.run((ctx) =>
    ctx.db.insert("dailyBudgetTotals", {
      householdId: seeded.householdId,
      localDate: "2026-03-09",
      totalSpentCents: 6_000n,
      spentFromSavingsCents: 4_000n,
      updatedAt: 0,
    }),
  );

  const summary = await asOwner.query(api.savings.getSummary, { now: march10AtNoonNewYork });
  expect(summary).toEqual({ balance: 5_000n });
});

test("history reports the balance at each day's end from the first transfer and agrees with the summary", async () => {
  const t = convexTest(schema, modules);
  const seeded = await seed(t);
  const asOwner = t.withIdentity(testIdentity("owner"));

  await insertTransfer(t, seeded, "deposit", 10_000n, "2026-03-07");
  await insertTransfer(t, seeded, "budgetLeftover", 2_500n, "2026-03-09");
  await t.run((ctx) =>
    ctx.db.insert("dailyBudgetTotals", {
      householdId: seeded.householdId,
      localDate: "2026-03-08",
      totalSpentCents: 4_000n,
      spentFromSavingsCents: 4_000n,
      updatedAt: 0,
    }),
  );

  const history = await asOwner.query(api.savings.getHistory, {
    now: march10AtNoonNewYork,
    days: 30,
  });
  const summary = await asOwner.query(api.savings.getSummary, { now: march10AtNoonNewYork });

  expect(history).toEqual([
    { localDate: "2026-03-07", balance: 10_000n },
    { localDate: "2026-03-08", balance: 6_000n },
    { localDate: "2026-03-09", balance: 8_500n },
  ]);
  expect(history.at(-1)?.balance).toBe(summary.balance);

  // A deposit today shows in the summary right away, not in history.
  await insertTransfer(t, seeded, "deposit", 500n, "2026-03-10");
  expect(
    await asOwner.query(api.savings.getHistory, { now: march10AtNoonNewYork, days: 30 }),
  ).toEqual(history);
  expect((await asOwner.query(api.savings.getSummary, { now: march10AtNoonNewYork })).balance).toBe(
    9_000n,
  );
});

test("history starts at the window when the first transfer is older", async () => {
  const t = convexTest(schema, modules);
  const seeded = await seed(t);
  const asOwner = t.withIdentity(testIdentity("owner"));

  await insertTransfer(t, seeded, "deposit", 10_000n, "2026-01-01");
  await insertTransfer(t, seeded, "withdrawal", 1_000n, "2026-03-08");

  expect(
    await asOwner.query(api.savings.getHistory, { now: march10AtNoonNewYork, days: 2 }),
  ).toEqual([
    { localDate: "2026-03-08", balance: 9_000n },
    { localDate: "2026-03-09", balance: 9_000n },
  ]);
});

test("planning the first goal no longer starts derived savings", async () => {
  const t = convexTest(schema, modules);
  const seeded = await seed(t);
  const asOwner = t.withIdentity(testIdentity("owner"));

  const goalId = await t.run((ctx) =>
    ctx.db.insert("goals", {
      householdId: seeded.householdId,
      name: "Camera",
      estimatedCostCents: 5_000n,
      priority: "high",
      notes: "",
      status: "idea",
      createdBy: seeded.ownerId,
      updatedBy: seeded.ownerId,
      createdAt: 0,
      updatedAt: 0,
    }),
  );

  await asOwner.mutation(api.goals.changeStatus, { goalId, status: "saving" });

  const household = await t.run((ctx) => ctx.db.get("households", seeded.householdId));
  expect(household?.savingsStartLocalDate).toBeUndefined();
});
