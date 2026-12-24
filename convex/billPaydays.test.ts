/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";
import { defaultPaydays } from "../shared/utils/paydays";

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
