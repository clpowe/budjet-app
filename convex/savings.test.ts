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

async function seedHouseholds(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const primary = await insertHousehold(ctx, {
      owner: "owner",
      members: ["member"],
      inviteCode: "PRIMARY",
    });
    const other = await insertHousehold(ctx, { owner: "other", inviteCode: "OTHER01" });
    return { primary, other };
  });
}

test("summarizes deposits, withdrawals, and purchases independently of daily expenses", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march11);

  const t = convexTest(schema, modules);
  const { primary } = await seedHouseholds(t);
  const asOwner = t.withIdentity(testIdentity("owner"));
  const asMember = t.withIdentity(testIdentity("member"));

  // Daily spending never touches savings.
  await asOwner.mutation(api.expenses.createExpense, {
    name: "Groceries",
    notes: "",
    amountCents: 25_000n,
    localDate: "2026-03-11",
  });

  expect(await asOwner.query(api.savings.getSummary, {})).toEqual({
    balanceCents: 0n,
    availableSavingsCents: 0n,
    depositsCents: 0n,
    withdrawalsCents: 0n,
    purchasesCents: 0n,
  });

  const deposit = await asOwner.mutation(api.savings.addEntry, {
    kind: "deposit",
    label: "  Tax refund  ",
    notes: "  Federal  ",
    amountCents: 50_000n,
    localDate: "2026-03-09",
  });
  expect(deposit).toMatchObject({
    householdId: primary.householdId,
    label: "Tax refund",
    notes: "Federal",
    amountCents: 50_000n,
    kind: "deposit",
    localDate: "2026-03-09",
    enteredBy: primary.ownerId,
  });

  const withdrawal = await asMember.mutation(api.savings.addEntry, {
    kind: "withdrawal",
    label: "Car repair",
    amountCents: 15_000n,
    localDate: "2026-03-10",
  });
  expect(withdrawal.amountCents).toBe(-15_000n);

  const goal = await asOwner.mutation(api.goals.create, {
    name: "Camera",
    estimatedCostCents: 20_000n,
    priority: "high",
    notes: "",
  });
  await asOwner.mutation(api.goals.changeStatus, { goalId: goal._id, status: "saving" });
  await asOwner.mutation(api.goals.purchase, {
    goalId: goal._id,
    actualAmountCents: 12_000n,
    localDate: "2026-03-11",
  });

  expect(await asMember.query(api.savings.getSummary, {})).toEqual({
    balanceCents: 23_000n,
    availableSavingsCents: 23_000n,
    depositsCents: 50_000n,
    withdrawalsCents: 15_000n,
    purchasesCents: 12_000n,
  });

  const entries = await asOwner.query(api.savings.listEntries, { limit: 2 });
  expect(entries.map((entry) => entry.label)).toEqual(["Camera", "Car repair"]);
});

test("clamps availableSavingsCents and history at zero when balance goes negative", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march11);

  const t = convexTest(schema, modules);
  await seedHouseholds(t);
  const asOwner = t.withIdentity(testIdentity("owner"));

  await asOwner.mutation(api.savings.addEntry, {
    kind: "deposit",
    label: "Starter",
    amountCents: 5_000n,
    localDate: "2026-03-08",
  });
  await asOwner.mutation(api.savings.addEntry, {
    kind: "withdrawal",
    label: "Overdraw",
    amountCents: 8_000n,
    localDate: "2026-03-10",
  });

  expect(await asOwner.query(api.savings.getSummary, {})).toEqual({
    balanceCents: -3_000n,
    availableSavingsCents: 0n,
    depositsCents: 5_000n,
    withdrawalsCents: 8_000n,
    purchasesCents: 0n,
  });

  expect(await asOwner.query(api.savings.getHistory, { now: march11, days: 4 })).toEqual([
    { localDate: "2026-03-08", balanceCents: 5_000n },
    { localDate: "2026-03-09", balanceCents: 5_000n },
    { localDate: "2026-03-10", balanceCents: 0n },
    { localDate: "2026-03-11", balanceCents: 0n },
  ]);
});

test("validates manual entries and isolates households", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march11);

  const t = convexTest(schema, modules);
  await seedHouseholds(t);
  const asOwner = t.withIdentity(testIdentity("owner"));
  const asOther = t.withIdentity(testIdentity("other"));

  await expect(
    asOwner.mutation(api.savings.addEntry, {
      kind: "deposit",
      label: "   ",
      amountCents: 1_000n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Label is required");

  await expect(
    asOwner.mutation(api.savings.addEntry, {
      kind: "deposit",
      label: "Zero",
      amountCents: 0n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Amount must be greater than zero");

  await expect(
    asOwner.mutation(api.savings.addEntry, {
      kind: "deposit",
      label: "Tomorrow",
      amountCents: 1_000n,
      localDate: "2026-03-12",
    }),
  ).rejects.toThrow("Savings entry date cannot be in the future");

  const entry = await asOwner.mutation(api.savings.addEntry, {
    kind: "deposit",
    label: "Side job",
    amountCents: 10_000n,
    localDate: "2026-03-10",
  });

  await expect(
    asOther.mutation(api.savings.updateEntry, {
      entryId: entry._id,
      kind: "deposit",
      label: "Hijack",
      amountCents: 1n,
      localDate: "2026-03-10",
    }),
  ).rejects.toThrow("Savings entry not found");

  await expect(asOther.mutation(api.savings.deleteEntry, { entryId: entry._id })).rejects.toThrow(
    "Savings entry not found",
  );

  expect(await asOther.query(api.savings.listEntries, {})).toEqual([]);

  const updated = await asOwner.mutation(api.savings.updateEntry, {
    entryId: entry._id,
    kind: "withdrawal",
    label: "Reclassified",
    notes: "Fixed",
    amountCents: 4_000n,
    localDate: "2026-03-11",
  });
  expect(updated).toMatchObject({
    kind: "withdrawal",
    label: "Reclassified",
    notes: "Fixed",
    amountCents: -4_000n,
    localDate: "2026-03-11",
  });

  await asOwner.mutation(api.savings.deleteEntry, { entryId: entry._id });
  expect(await asOwner.query(api.savings.listEntries, {})).toEqual([]);
});

test("blocks direct edits and deletes of goal purchase entries in savings", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(march11);

  const t = convexTest(schema, modules);
  await seedHouseholds(t);
  const asOwner = t.withIdentity(testIdentity("owner"));

  const goal = await asOwner.mutation(api.goals.create, {
    name: "Chair",
    estimatedCostCents: 15_000n,
    priority: "medium",
    notes: "",
  });
  await asOwner.mutation(api.goals.changeStatus, { goalId: goal._id, status: "saving" });
  const purchase = await asOwner.mutation(api.goals.purchase, {
    goalId: goal._id,
    actualAmountCents: 14_000n,
    localDate: "2026-03-11",
  });

  await expect(
    asOwner.mutation(api.savings.updateEntry, {
      entryId: purchase.savingsEntryId,
      kind: "withdrawal",
      label: "Manual override",
      amountCents: 1_000n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Goal purchases must be managed from the Goals page");

  await expect(
    asOwner.mutation(api.savings.deleteEntry, { entryId: purchase.savingsEntryId }),
  ).rejects.toThrow("Goal purchases must be managed from the Goals page");
});

test("preserves savings validation precedence, rejects invalid calendar dates, and honors time-zone cutovers", async () => {
  vi.useFakeTimers();
  const cutover = Date.UTC(2026, 2, 11, 3, 45);
  vi.setSystemTime(cutover - 60_000);

  const t = convexTest(schema, modules);
  const { primary } = await seedHouseholds(t);
  await t.run(async (ctx) => {
    await ctx.db.patch("households", primary.householdId, {
      timeZone: "America/New_York",
      pendingTimeZone: "UTC",
      pendingTimeZoneEffectiveAt: cutover,
    });
  });
  const asOwner = t.withIdentity(testIdentity("owner"));

  // Precedence: label -> amount -> calendar date -> future date.
  await expect(
    asOwner.mutation(api.savings.addEntry, {
      kind: "deposit",
      label: "   ",
      amountCents: 0n,
      localDate: "2026-02-30",
    }),
  ).rejects.toThrow("Label is required");

  await expect(
    asOwner.mutation(api.savings.addEntry, {
      kind: "deposit",
      label: "Bonus",
      amountCents: 0n,
      localDate: "2026-02-30",
    }),
  ).rejects.toThrow("Amount must be greater than zero");

  await expect(
    asOwner.mutation(api.savings.addEntry, {
      kind: "deposit",
      label: "Bonus",
      amountCents: 1_000n,
      localDate: "2026-02-30",
    }),
  ).rejects.toThrow("Local date is invalid");

  await expect(
    asOwner.mutation(api.savings.addEntry, {
      kind: "deposit",
      label: "Bonus",
      amountCents: 1_000n,
      localDate: "2026-3-10",
    }),
  ).rejects.toThrow("Local date must use YYYY-MM-DD format");

  // Before cutover: effective zone is America/New_York (still 2026-03-10).
  await expect(
    asOwner.mutation(api.savings.addEntry, {
      kind: "deposit",
      label: "Bonus",
      amountCents: 1_000n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Savings entry date cannot be in the future");

  const entry = await asOwner.mutation(api.savings.addEntry, {
    kind: "deposit",
    label: "Bonus",
    amountCents: 1_000n,
    localDate: "2026-03-10",
  });

  // Same precedence and date validation on updateEntry.
  await expect(
    asOwner.mutation(api.savings.updateEntry, {
      entryId: entry._id,
      kind: "deposit",
      label: "",
      amountCents: 0n,
      localDate: "2026-02-30",
    }),
  ).rejects.toThrow("Label is required");

  await expect(
    asOwner.mutation(api.savings.updateEntry, {
      entryId: entry._id,
      kind: "deposit",
      label: "Bonus",
      amountCents: 0n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Amount must be greater than zero");

  await expect(
    asOwner.mutation(api.savings.updateEntry, {
      entryId: entry._id,
      kind: "deposit",
      label: "Bonus",
      amountCents: 1_000n,
      localDate: "2026-02-29",
    }),
  ).rejects.toThrow("Local date is invalid");

  await expect(
    asOwner.mutation(api.savings.updateEntry, {
      entryId: entry._id,
      kind: "deposit",
      label: "Bonus",
      amountCents: 1_000n,
      localDate: "2026-03-11",
    }),
  ).rejects.toThrow("Savings entry date cannot be in the future");

  // At cutover: effective zone switches to UTC (now 2026-03-11).
  vi.setSystemTime(cutover);

  const updated = await asOwner.mutation(api.savings.updateEntry, {
    entryId: entry._id,
    kind: "deposit",
    label: "Bonus",
    amountCents: 1_000n,
    localDate: "2026-03-11",
  });
  expect(updated.localDate).toBe("2026-03-11");

  await expect(
    asOwner.mutation(api.savings.addEntry, {
      kind: "deposit",
      label: "Tomorrow in UTC",
      amountCents: 1_000n,
      localDate: "2026-03-12",
    }),
  ).rejects.toThrow("Savings entry date cannot be in the future");
});
