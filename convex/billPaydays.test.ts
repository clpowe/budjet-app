/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";
import { defaultPaydays, payCalendar, projectPaydays } from "../shared/utils/paydays";

const modules = import.meta.glob("./**/*.ts");
const KEY = "2026-03-1";
/** 2026-03-15 is a Sunday, so the payday moves back to Friday. */
const DATE = "2026-03-13";

afterEach(() => vi.useRealTimers());

/** A household holding 10_000 on the protected writer unless `rollout` says otherwise. */
async function household(rollout: "active" | "paused" | null = "active") {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 2, 13, 16));
  const t = convexTest(schema, modules);
  const householdId = await t.run(async (ctx) => {
    await insertHousehold(ctx, { owner: "other", inviteCode: "OTHER" });
    return (await insertHousehold(ctx, { owner: "owner", members: ["partner"] })).householdId;
  });
  const owner = t.withIdentity(testIdentity("owner"));
  const partner = t.withIdentity(testIdentity("partner"));
  const other = t.withIdentity(testIdentity("other"));
  await owner.mutation(api.bills.openAccount, { balance: 10_000n, bills: [] });
  await other.mutation(api.bills.openAccount, { balance: 500n, bills: [] });
  if (rollout)
    await t.run((ctx) => ctx.db.insert("billRollouts", { householdId, status: rollout }));
  const view = async () => (await owner.query(api.bills.view, { limit: 100 }))!;
  let requests = 0;
  const protect = async () => ({
    requestId: `request-${++requests}`,
    accountVersion: (await view()).accountVersion!,
  });
  type Change = { type: "expect"; amount: bigint | null } | { type: "skip" | "restore" };
  const plan = async (change: Change, key = KEY, expected = DATE) =>
    owner.mutation(api.bills.planPayday, { protect: await protect(), key, expected, change });
  const record = async () => (await view()).funding.records.find((row) => row.key === KEY);
  const confirm = async (amount: bigint, expected = DATE) =>
    owner.mutation(api.bills.updatePayday, {
      protect: await protect(),
      key: KEY,
      expected,
      date: "2026-03-13",
      amount,
    });
  const revise = async (amount: bigint | null) => {
    const row = (await view()).activity.find((item) => item.actionType === "payday_confirm")!;
    await owner.mutation(api.bills.revisePosted, {
      protect: await protect(),
      id: row._id,
      revision: row.revision ?? 0,
      changes:
        amount === null ? null : { name: row.name, notes: row.notes, date: row.date, amount },
    });
  };
  const settings = async (deposit: bigint) =>
    owner.mutation(api.bills.preferences, {
      protect: await protect(),
      settings: { ...defaultPaydays, deposit },
    });
  const dump = () =>
    t.run(async (ctx) => ({
      accounts: await ctx.db.query("billAccounts").collect(),
      paydays: await ctx.db.query("billPaydays").collect(),
      activity: await ctx.db.query("billActivity").collect(),
      requests: await ctx.db.query("billRequests").collect(),
    }));
  return {
    t,
    householdId,
    owner,
    partner,
    other,
    view,
    protect,
    plan,
    record,
    confirm,
    revise,
    settings,
    dump,
  };
}

test("overrides one payday without moving money or changing the default", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n });

  expect((await h.view()).funding.records).toEqual([{ key: KEY, date: DATE, expected: 150_000n }]);
  expect((await h.view()).balance).toBe(10_000n);
  expect((await h.view()).funding.preferences.deposit).toBe(defaultPaydays.deposit);
  expect((await h.view()).activity.find((row) => row.actionType === "payday_expect")).toMatchObject(
    { paydayKey: KEY, amount: 0n, impact: 0n, faceAmount: 150_000n },
  );

  await h.plan({ type: "expect", amount: null });
  expect(await h.record()).toEqual({ key: KEY, date: DATE });
});

test("keeps the expectation beside the actual, whatever the default becomes", async () => {
  const h = await household();
  await h.confirm(120_000n);
  await h.settings(999n);

  expect(await h.record()).toEqual({
    key: KEY,
    date: DATE,
    amount: 120_000n,
    expected: defaultPaydays.deposit,
  });
  expect((await h.view()).balance).toBe(130_000n);
  expect((await h.view()).funding.preferences.deposit).toBe(999n);
  await expect(h.plan({ type: "expect", amount: 1n })).rejects.toThrow("Payday changed");
  await expect(h.plan({ type: "skip" })).rejects.toThrow("Payday changed");
});

test("correcting a deposit keeps the expectation and reversing it restores the override", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n });
  await h.confirm(120_000n);
  await h.revise(130_000n);
  expect(await h.record()).toMatchObject({ amount: 130_000n, expected: 150_000n });
  expect((await h.view()).balance).toBe(140_000n);

  await h.revise(null);
  expect(await h.record()).toEqual({ key: KEY, date: DATE, expected: 150_000n });
  expect((await h.view()).balance).toBe(10_000n);
});

test("reversing a deposit that had no override returns the payday to the default", async () => {
  const h = await household();
  await h.confirm(120_000n);
  await h.revise(null);

  expect(await h.record()).toEqual({ key: KEY, date: DATE });
});

test("skips and restores one payday, keeping its override", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n });
  await h.plan({ type: "skip" });

  expect(await h.record()).toEqual({ key: KEY, date: DATE, expected: 150_000n, skipped: true });
  await expect(h.confirm(1n)).rejects.toThrow("Payday skipped");
  await expect(h.plan({ type: "expect", amount: 1n })).rejects.toThrow("Payday skipped");
  await expect(h.plan({ type: "skip" })).rejects.toThrow("Nothing to change");

  await h.plan({ type: "restore" });
  expect(await h.record()).toEqual({ key: KEY, date: DATE, expected: 150_000n });
  expect((await h.view()).activity.map((row) => row.actionType)).toContain("payday_restore");
});

test("reschedules a payday without losing its override", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n });
  await h.owner.mutation(api.bills.updatePayday, {
    protect: await h.protect(),
    key: KEY,
    expected: DATE,
    date: "2026-03-18",
  });

  expect(await h.record()).toEqual({ key: KEY, date: "2026-03-18", expected: 150_000n });
  await expect(h.plan({ type: "skip" })).rejects.toThrow("Payday changed");
  await h.plan({ type: "skip" }, KEY, "2026-03-18");
});

test("applies a retry once and refuses stale, invalid and foreign writes", async () => {
  const h = await household();
  const args = {
    protect: await h.protect(),
    key: KEY,
    expected: DATE,
    change: { type: "skip" as const },
  };
  await h.owner.mutation(api.bills.planPayday, args);
  const after = await h.dump();
  await h.owner.mutation(api.bills.planPayday, args);
  expect(await h.dump()).toEqual(after);

  await expect(
    h.owner.mutation(api.bills.planPayday, { ...args, change: { type: "restore" } }),
  ).rejects.toThrow("Request ID reused");
  await expect(
    h.partner.mutation(api.bills.planPayday, {
      ...args,
      protect: { ...args.protect, requestId: "stale" },
      change: { type: "restore" },
    }),
  ).rejects.toThrow("Account changed");
  await expect(h.plan({ type: "expect", amount: -1n }, "2026-04-1", "2026-04-15")).rejects.toThrow(
    "Invalid deposit",
  );
  await expect(h.plan({ type: "skip" }, "2026-13-1")).rejects.toThrow("Invalid payday");
  // Before the account opened.
  await expect(h.plan({ type: "skip" }, "2026-02-1", "2026-02-13")).rejects.toThrow(
    "Invalid payday",
  );
  await expect(h.t.mutation(api.bills.planPayday, args)).rejects.toThrow();
  expect(await h.dump()).toEqual(after);
  expect((await h.other.query(api.bills.view, { limit: 10 }))?.funding.records).toEqual([]);
});

test("plans paydays only on an active rollout and leaves legacy records as they were", async () => {
  const paused = await household("paused");
  await expect(paused.plan({ type: "skip" })).rejects.toThrow("Bill changes are paused");

  const legacy = await household(null);
  await expect(legacy.plan({ type: "skip" })).rejects.toThrow("Bill review is not active");
  await legacy.owner.mutation(api.bills.updatePayday, {
    key: KEY,
    expected: DATE,
    date: DATE,
    amount: 120_000n,
  });
  expect(await legacy.record()).toEqual({ key: KEY, date: DATE, amount: 120_000n });
});

test("flags plans left out of the view, counting restored one-offs past the cap", async () => {
  const h = await household();
  const add = (count: number) =>
    h.t.run(async (ctx) => {
      for (let i = 0; i < count; i++)
        await ctx.db.insert("billPlans", {
          householdId: h.householdId,
          name: "Restored",
          notes: "",
          amount: -1n,
          date: "2026-03-20",
          frequency: "Never",
          payday: false,
          month: "2026-03",
          anchor: 20,
          revision: 0,
        });
    });
  await add(500);
  expect((await h.view()).plansIncomplete).toBe(false);
  await add(1);
  expect((await h.view()).plansIncomplete).toBe(true);
  expect((await h.view()).plans).toHaveLength(500);
});

const APRIL = "2026-04-1";

/** Moves the first pay day of the month. April 10 and 20, 2026 are both business days. */
async function firstDay(h: Awaited<ReturnType<typeof household>>, first: number) {
  await h.owner.mutation(api.bills.preferences, {
    protect: await h.protect(),
    settings: { ...defaultPaydays, first },
  });
}
const april = async (h: Awaited<ReturnType<typeof household>>) =>
  (await h.view()).funding.records.find((row) => row.key === APRIL);

test.each([
  {
    name: "an amount override, then cleared",
    changes: [
      { type: "expect", amount: 150_000n },
      { type: "expect", amount: null },
    ],
  },
  { name: "a skip, then restored", changes: [{ type: "skip" }, { type: "restore" }] },
] as const)("planning $name leaves the date following the settings", async ({ changes }) => {
  const h = await household();
  await firstDay(h, 10);
  await h.plan(changes[0], APRIL, "2026-04-10");
  await firstDay(h, 20);
  expect((await april(h))?.date).toBe("2026-04-20");

  await expect(h.plan(changes[1], APRIL, "2026-04-10")).rejects.toThrow("Payday changed");
  await h.plan(changes[1], APRIL, "2026-04-20");
  expect(await april(h)).toEqual({ key: APRIL, date: "2026-04-20" });
});

test("keeps a moved date through planning and settings changes", async () => {
  const h = await household();
  await firstDay(h, 10);
  await h.plan({ type: "expect", amount: 1n }, APRIL, "2026-04-10");
  await h.owner.mutation(api.bills.updatePayday, {
    protect: await h.protect(),
    key: APRIL,
    expected: "2026-04-10",
    date: "2026-04-14",
  });
  await h.plan({ type: "skip" }, APRIL, "2026-04-14");
  await firstDay(h, 20);

  expect((await april(h))?.date).toBe("2026-04-14");
});

test("keeps the confirmed date, and follows the settings again once reversed", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n });
  await h.confirm(120_000n);
  await firstDay(h, 10);
  expect((await h.record())?.date).toBe(DATE);

  await h.revise(null);
  expect(await h.record()).toEqual({ key: KEY, date: "2026-03-10", expected: 150_000n });
  await h.confirm(120_000n, "2026-03-10");
});

test("places an undated bill on the derived date of a planned payday", async () => {
  const h = await household();
  await firstDay(h, 10);
  await h.plan({ type: "expect", amount: 1n }, APRIL, "2026-04-10");
  await firstDay(h, 20);
  await h.t.run((ctx) =>
    ctx.db.insert("billPlans", {
      householdId: h.householdId,
      name: "Undated",
      notes: "",
      date: "",
      amount: -5n,
      frequency: "Never",
      payday: false,
      month: "2026-04",
      anchor: 1,
      revision: 0,
    }),
  );
  const owed = async (today: string) =>
    (await h.owner.query(api.bills.obligations, { today }))!.items.map((item) => item.date);

  expect(await owed("2026-04-15")).toEqual([]);
  expect(await owed("2026-04-21")).toEqual(["2026-04-20"]);
});

test("corrects a $0 deposit to the late actual, then reverses it once", async () => {
  const h = await household();
  await h.confirm(0n);
  expect((await h.view()).balance).toBe(10_000n);

  await h.revise(0n);
  await h.revise(120_000n);
  expect(await h.record()).toMatchObject({ amount: 120_000n });
  expect((await h.view()).balance).toBe(130_000n);

  await h.revise(0n);
  expect((await h.view()).balance).toBe(10_000n);
  await expect(h.revise(-1n)).rejects.toThrow("Expected a deposit");

  await h.revise(null);
  expect(await h.record()).toEqual({ key: KEY, date: DATE });
  expect((await h.view()).balance).toBe(10_000n);
  const after = await h.dump();
  await expect(h.revise(null)).rejects.toThrow("Transaction changed");
  expect(await h.dump()).toEqual(after);
});

test("reverses a $0 deposit without moving money, for its own household only", async () => {
  const h = await household();
  await h.confirm(0n);
  const row = (await h.view()).activity.find((item) => item.actionType === "payday_confirm")!;
  const args = {
    protect: await h.protect(),
    id: row._id,
    revision: row.revision ?? 0,
    changes: null,
  };
  await expect(h.other.mutation(api.bills.revisePosted, args)).rejects.toThrow();
  await h.owner.mutation(api.bills.revisePosted, args);
  const after = await h.dump();
  await h.owner.mutation(api.bills.revisePosted, args);

  expect(await h.dump()).toEqual(after);
  expect(await h.record()).toEqual({ key: KEY, date: DATE });
  expect((await h.view()).balance).toBe(10_000n);
  await h.confirm(120_000n);
  expect((await h.view()).balance).toBe(130_000n);
});

test("projects nothing from a missed payday that had an override", () => {
  const projected = projectPaydays(
    [
      { key: "2026-03-1", date: "2026-03-13", expected: 5n },
      { key: "2026-03-2", date: "2026-03-31" },
    ],
    [],
    100n,
    "2026-03-14",
    70n,
  );

  expect(projected[0]).toMatchObject({ late: true, projectedAmount: 0n, lowest: 100n });
});

test("projects each slot's own expectation and leaves skipped slots out", () => {
  const slots = payCalendar(
    {
      preferences: defaultPaydays,
      since: "2026-03-01",
      records: [
        { key: "2026-03-1", date: "2026-03-13", expected: 5n },
        { key: "2026-03-2", date: "2026-03-31", skipped: true },
      ],
    },
    "2026-04-30",
  );
  const projected = projectPaydays(
    slots,
    [{ date: "2026-04-01", amount: -3n }],
    100n,
    "2026-03-01",
    70n,
  );

  expect(projected.map((row) => [row.key, row.projectedAmount, row.bills])).toEqual([
    ["2026-03-1", 5n, 3n],
    ["2026-04-1", 70n, 0n],
  ]);
});
