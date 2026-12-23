/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import { test, expect, vi, afterEach } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.useRealTimers();
});

test("shared daily ledger preserves authors, isolates households and supports undo", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 13, 3));
  const t = convexTest(schema, modules);
  const { ownerId } = await t.run(async (ctx) => {
    await insertHousehold(ctx, { owner: "other", inviteCode: "OTHER" });
    return insertHousehold(ctx, { owner: "one", members: ["two"] });
  });
  const one = t.withIdentity(testIdentity("one"));
  const two = t.withIdentity(testIdentity("two"));
  const other = t.withIdentity(testIdentity("other"));
  const args = { start: "2026-12-01" };
  const fields = { amountCents: 6000n, localDate: "2026-12-12", name: "", notes: "" };
  await one.mutation(api.expenses.createExpense, fields);
  const { entries } = await two.query(api.expenses.spendingMonth, args);
  expect(entries).toHaveLength(1);
  expect(entries[0]?.enteredBy).toBe(ownerId);
  const expenseId = entries[0]!._id;
  await expect(
    other.mutation(api.expenses.toggleRemoval, { expenseId, undo: false }),
  ).rejects.toThrow();
  await two.mutation(api.expenses.updateExpense, { expenseId, ...fields, localDate: "2026-12-11" });
  await two.mutation(api.expenses.toggleRemoval, { expenseId, undo: false });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const deleted = await one.query(api.expenses.spendingMonth, args);
  expect(deleted.entries).toHaveLength(0);
  expect(deleted.removed).toHaveLength(1);
  const removal = { expenseId, removedAt: deleted.removed[0]!.removedAt! };
  await expect(other.mutation(api.expenses.discardRemoved, removal)).rejects.toThrow();
  await expect(one.mutation(api.expenses.updateExpense, { expenseId, ...fields })).rejects.toThrow(
    "Expense removed",
  );
  await expect(
    one.mutation(api.expenses.discardRemoved, { expenseId, removedAt: removal.removedAt - 1 }),
  ).rejects.toThrow("Expense changed");
  await two.mutation(api.expenses.toggleRemoval, { expenseId, undo: true });
  await expect(one.mutation(api.expenses.discardRemoved, removal)).rejects.toThrow(
    "Expense changed",
  );
  expect((await one.query(api.expenses.spendingMonth, args)).entries[0]).toMatchObject({
    enteredBy: ownerId,
    localDate: "2026-12-11",
  });
  await two.mutation(api.households.setDailyBudget, { cents: 7000n });
  await one.mutation(api.households.setDailyBudget, { cents: 8000n });
  expect((await two.query(api.households.getMyHousehold, {}))?.budgetHistory).toEqual([
    { since: "", cents: 5500n },
    { since: "2026-12-12", cents: 8000n },
  ]);
  await expect(
    one.mutation(api.expenses.createExpense, { ...fields, localDate: "2026-12-13" }),
  ).rejects.toThrow();
  vi.advanceTimersByTime(1_000);
  await one.mutation(api.expenses.toggleRemoval, { expenseId, undo: false });
  const { removed } = await one.query(api.expenses.spendingMonth, args);
  await expect(one.mutation(api.expenses.discardRemoved, removal)).rejects.toThrow(
    "Expense changed",
  );
  await one.mutation(api.expenses.discardRemoved, { expenseId, removedAt: removed[0]!.removedAt! });
  expect(await t.run((ctx) => ctx.db.get("expenses", expenseId))).toBeNull();
});
