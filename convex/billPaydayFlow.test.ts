/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";
import { activeForecast } from "../shared/utils/bill-active-forecast";
import { defaultPaydays } from "../shared/utils/paydays";

// Phase 4 integration: api.bills.view → activeForecast, through convex-test.

const modules = import.meta.glob("./**/*.ts");
const NOW = Date.UTC(2026, 2, 13, 16); // 2026-03-13 12:00 in New York
const TODAY = "2026-03-13";
/** First slot of March; 2026-03-15 is a Sunday, so it moves back to Friday. */
const KEY = "2026-03-1";
const DATE = "2026-03-13";
/** Second slot of March; 2026-03-31 is a Tuesday. */
const NEXT = "2026-03-2";
const NEXT_DATE = "2026-03-31";
const NEXT_MOVED = "2026-03-30";

afterEach(() => vi.useRealTimers());

/** An active household: owner and partner, a 10_000 balance and an outsider. */
async function household(now = NOW) {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const t = convexTest(schema, modules);
  const householdId = await t.run(async (ctx) => {
    await insertHousehold(ctx, { owner: "other", inviteCode: "OTHER" });
    return (await insertHousehold(ctx, { owner: "owner", members: ["partner"] })).householdId;
  });
  const owner = t.withIdentity(testIdentity("owner"));
  const other = t.withIdentity(testIdentity("other"));
  await owner.mutation(api.bills.openAccount, { balance: 10_000n, bills: [] });
  await other.mutation(api.bills.openAccount, { balance: 500n, bills: [] });
  await t.run((ctx) => ctx.db.insert("billRollouts", { householdId, status: "active" }));

  const view = async () => (await owner.query(api.bills.view, { limit: 100 }))!;
  const forecast = async (today = TODAY) => activeForecast(await view(), today);
  let requests = 0;
  const protect = async () => ({
    requestId: `flow-${++requests}`,
    accountVersion: (await view()).accountVersion!,
  });
  type Change = { type: "expect"; amount: bigint | null } | { type: "skip" | "restore" };
  const plan = async (change: Change, key = KEY, expected = DATE) =>
    owner.mutation(api.bills.planPayday, { protect: await protect(), key, expected, change });
  const confirm = async (amount: bigint, key = KEY, expected = DATE) =>
    owner.mutation(api.bills.updatePayday, {
      protect: await protect(),
      key,
      expected,
      date: expected,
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
  const record = async (key = KEY) => (await view()).funding.records.find((row) => row.key === key);
  const settings = async (deposit: bigint) =>
    owner.mutation(api.bills.preferences, {
      protect: await protect(),
      settings: { ...defaultPaydays, deposit },
    });
  const deposit = async (key: string, today = TODAY) =>
    (await forecast(today)).paydays.find((row) => row.key === key)?.deposit;
  return {
    t,
    owner,
    view,
    forecast,
    protect,
    plan,
    confirm,
    revise,
    record,
    settings,
    deposit,
  };
}

test("default unchanged: with no overrides every future payday takes the default deposit", async () => {
  const h = await household();

  expect((await h.forecast()).opening).toBe(10_000n);
  expect(await h.deposit(NEXT)).toBe(defaultPaydays.deposit);
  expect(await h.deposit(KEY)).toBe(defaultPaydays.deposit);
});

test("confirm below expectation: actual is counted once, the forecast opens on it, no double replay", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n }, KEY, DATE);
  const args = {
    protect: await h.protect(),
    key: KEY,
    expected: DATE,
    date: DATE,
    amount: 120_000n,
  };
  await h.owner.mutation(api.bills.updatePayday, args);
  // Same request ID replayed: must not post a second deposit.
  await h.owner.mutation(api.bills.updatePayday, args);

  expect((await h.view()).balance).toBe(130_000n);
  expect((await h.forecast()).opening).toBe(130_000n);
  expect(await h.record()).toMatchObject({ amount: 120_000n, expected: 150_000n });
  expect(
    (await h.view()).activity.filter((row) => row.actionType === "payday_confirm"),
  ).toHaveLength(1);
  // A confirmed slot is already in the balance, so the forecast does not project it again.
  expect((await h.forecast()).paydays.some((row) => row.key === KEY)).toBe(false);
  // The default for other slots is untouched.
  expect(await h.deposit(NEXT)).toBe(defaultPaydays.deposit);
});

test("expected override is honored by the forecast for a future payday", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n }, NEXT, NEXT_DATE);

  expect(await h.record(NEXT)).toEqual({ key: NEXT, date: NEXT_DATE, expected: 150_000n });
  expect(await h.deposit(NEXT)).toBe(150_000n);
  // Other slots keep the default.
  expect(await h.deposit(KEY)).toBe(defaultPaydays.deposit);
});

test("a changed default does not move an expectation that was set", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n }, NEXT, NEXT_DATE);
  await h.settings(999n);

  expect(await h.record(NEXT)).toEqual({ key: NEXT, date: NEXT_DATE, expected: 150_000n });
  expect(await h.deposit(NEXT)).toBe(150_000n);
  // A slot without an override follows the new default.
  expect(await h.deposit(KEY)).toBe(999n);
});

test("missed payday: unconfirmed and past keeps its expectation and is listed as awaiting", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n }, KEY, DATE);
  vi.setSystemTime(Date.UTC(2026, 2, 20, 16));
  const f = await h.forecast("2026-03-20");

  expect(f.awaiting).toEqual([{ key: KEY, date: DATE }]);
  expect(f.paydays.some((row) => row.key === KEY)).toBe(false);
  expect(await h.record()).toEqual({ key: KEY, date: DATE, expected: 150_000n });
});

test("skipped payday: the forecast projects no deposit for that slot and keeps its expectation", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n }, NEXT, NEXT_DATE);
  await h.plan({ type: "skip" }, NEXT, NEXT_DATE);

  expect(await h.record(NEXT)).toEqual({
    key: NEXT,
    date: NEXT_DATE,
    expected: 150_000n,
    skipped: true,
  });
  expect((await h.forecast()).paydays.some((row) => row.key === NEXT)).toBe(false);
});

test("restoring a skipped payday projects its retained expectation again", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n }, NEXT, NEXT_DATE);
  await h.plan({ type: "skip" }, NEXT, NEXT_DATE);
  await h.plan({ type: "restore" }, NEXT, NEXT_DATE);

  expect(await h.record(NEXT)).toEqual({ key: NEXT, date: NEXT_DATE, expected: 150_000n });
  expect(await h.deposit(NEXT)).toBe(150_000n);
});

test("rescheduled payday: the forecast uses the moved date and keeps the expectation", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n }, NEXT, NEXT_DATE);
  await h.owner.mutation(api.bills.updatePayday, {
    protect: await h.protect(),
    key: NEXT,
    expected: NEXT_DATE,
    date: NEXT_MOVED,
  });

  expect(await h.record(NEXT)).toEqual({ key: NEXT, date: NEXT_MOVED, expected: 150_000n });
  const row = (await h.forecast()).paydays.find((item) => item.key === NEXT);
  expect(row?.date).toBe(NEXT_MOVED);
});

test("rescheduled payday: the forecast deposit is still the retained expectation", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n }, NEXT, NEXT_DATE);
  await h.owner.mutation(api.bills.updatePayday, {
    protect: await h.protect(),
    key: NEXT,
    expected: NEXT_DATE,
    date: NEXT_MOVED,
  });

  expect(await h.deposit(NEXT)).toBe(150_000n);
});

test("correction and reversal: the forecast follows the revised actual, then the retained expectation", async () => {
  const h = await household();
  await h.plan({ type: "expect", amount: 150_000n }, KEY, DATE);
  await h.confirm(120_000n, KEY, DATE);
  await h.revise(130_000n);

  expect(await h.record()).toMatchObject({ amount: 130_000n, expected: 150_000n });
  expect((await h.forecast()).opening).toBe(140_000n);

  await h.revise(null);

  expect(await h.record()).toEqual({ key: KEY, date: DATE, expected: 150_000n });
  expect((await h.forecast()).opening).toBe(10_000n);
  // The reversed slot is unconfirmed again, so it is projected at its retained expectation.
  expect(await h.deposit(KEY)).toBe(150_000n);
});
