/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";

const modules = import.meta.glob("./**/*.ts");
const TODAY = "2026-03-10";

afterEach(() => {
  vi.useRealTimers();
});

/** Three months missed across the year boundary. */
const rent = {
  name: "Rent",
  notes: "",
  amount: -1_000n,
  date: "2025-12-15",
  frequency: "Monthly" as const,
  payday: false,
};

type Action = "paid" | "reflected" | "skip";
type Scope = "this" | "following" | "all";

/** An active household holding 10_000, two members and one outsider. */
async function protectedHousehold() {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 2, 10, 16));
  const t = convexTest(schema, modules);
  const householdId = await t.run(async (ctx) => {
    await insertHousehold(ctx, { owner: "other", inviteCode: "OTHER" });
    const { householdId } = await insertHousehold(ctx, { owner: "owner", members: ["partner"] });
    return householdId;
  });
  const owner = t.withIdentity(testIdentity("owner"));
  const partner = t.withIdentity(testIdentity("partner"));
  const other = t.withIdentity(testIdentity("other"));
  await owner.mutation(api.bills.openAccount, { balance: 10_000n, bills: [] });
  await other.mutation(api.bills.openAccount, { balance: 500n, bills: [] });
  const rolloutId = await t.run((ctx) =>
    ctx.db.insert("billRollouts", { householdId, status: "active" }),
  );
  const view = async () => (await owner.query(api.bills.view, { limit: 100 }))!;
  const owed = async (today = TODAY) =>
    (await owner.query(api.bills.obligations, { today }))!.items;
  const dates = async () => (await owed()).map((item) => item.date);
  let requests = 0;
  const protect = async () => ({
    requestId: `request-${++requests}`,
    accountVersion: (await view()).accountVersion!,
  });
  const create = async (plan: Partial<typeof rent> = {}) => {
    await owner.mutation(api.bills.change, {
      protect: await protect(),
      action: { type: "save", posted: false, plan: { ...rent, ...plan } },
    });
    return (await view()).plans.at(-1)!;
  };
  /** The selection a client would send for the owed items at these positions. */
  const pick = async (...at: number[]) => {
    const items = await owed();
    return at.map((index) => {
      const { planId, slot, revision } = items[index]!;
      return { planId, slot, revision };
    });
  };
  const resolve = async (
    action: Action,
    items: FunctionArgs<typeof api.bills.resolveObligations>["items"],
    by = owner,
  ) => by.mutation(api.bills.resolveObligations, { protect: await protect(), action, items });
  const entries = async (actionType: string) =>
    (await view()).activity.filter((row) => row.actionType === actionType);
  const undo = async (
    activityId: Awaited<ReturnType<typeof entries>>[number]["_id"],
    choice?: "keep" | "reverse",
  ) => owner.mutation(api.bills.undoObligation, { protect: await protect(), activityId, choice });
  const balance = async () => (await view()).balance;
  const edit = async (scope: Scope, slot: number, changes: Partial<typeof rent>) => {
    const plan = (await view()).plans[0]!;
    await owner.mutation(api.bills.change, {
      protect: await protect(),
      action: {
        type: "save",
        posted: false,
        ref: { id: plan._id, revision: plan.revision },
        scope,
        slot,
        plan: { ...rent, date: plan.date, ...changes },
      },
    });
  };
  const dump = () =>
    t.run(async (ctx) => ({
      accounts: await ctx.db.query("billAccounts").collect(),
      plans: await ctx.db.query("billPlans").collect(),
      activity: await ctx.db.query("billActivity").collect(),
      exceptions: await ctx.db.query("billExceptions").collect(),
      states: await ctx.db.query("billEntryState").collect(),
      requests: await ctx.db.query("billRequests").collect(),
    }));
  return {
    t,
    householdId,
    rolloutId,
    owner,
    partner,
    other,
    view,
    owed,
    dates,
    protect,
    create,
    pick,
    resolve,
    entries,
    undo,
    balance,
    edit,
    dump,
  };
}

test("lists missed bills oldest first across the year boundary", async () => {
  const h = await protectedHousehold();
  const plan = await h.create();
  await h.create({ name: "Due today", date: TODAY });
  expect(await h.owed()).toEqual(
    ["2025-12-15", "2026-01-15", "2026-02-15"].map((date, slot) => ({
      planId: plan._id,
      seriesId: plan._id,
      slot,
      revision: 0,
      originalDate: date,
      date,
      name: "Rent",
      amount: 1_000n,
    })),
  );
  // Overdue only from the day after the due date.
  expect((await h.owed("2026-03-11")).map((item) => item.name)).toContain("Due today");
});

test("a series longer than can be read is never presented as complete", async () => {
  const h = await protectedHousehold();
  await h.create({ date: "2000-01-07", frequency: "Weekly" as never });
  const result = (await h.owner.query(api.bills.obligations, { today: TODAY, limit: 500 }))!;
  expect(result.incomplete).toBe(true);
});

test("paid deducts once, with one linked entry each, and a retry adds nothing", async () => {
  const h = await protectedHousehold();
  await h.create();
  const args = {
    protect: await h.protect(),
    action: "paid" as const,
    items: await h.pick(0, 2),
  };
  const first = await h.owner.mutation(api.bills.resolveObligations, args);
  const after = await h.dump();
  expect(first).toEqual({ status: "resolved", conflicts: [] });
  expect(await h.owner.mutation(api.bills.resolveObligations, args)).toEqual(first);
  expect(await h.dump()).toEqual(after);
  expect(await h.balance()).toBe(8_000n);
  const paid = await h.entries("payment");
  expect(paid).toHaveLength(2);
  expect(new Set(paid.map((row) => row.requestId))).toEqual(new Set([args.protect.requestId]));
  // Non-contiguous: slot 1 is still the oldest owed.
  expect(await h.dates()).toEqual(["2026-01-15"]);
  expect((await h.view()).plans[0]).toMatchObject({ slot: 1, resolvedSlots: [2] });
  await h.resolve("paid", await h.pick(0));
  expect((await h.view()).plans[0]).toMatchObject({ slot: 3, date: "2026-03-15" });
  expect(await h.balance()).toBe(7_000n);
});

for (const action of ["reflected", "skip"] as const) {
  test(`${action} moves no money, and undoing it creates no credit`, async () => {
    const h = await protectedHousehold();
    await h.create();
    await h.resolve(action, await h.pick(1));
    expect(await h.balance()).toBe(10_000n);
    expect(await h.dates()).toEqual(["2025-12-15", "2026-02-15"]);
    const [entry] = await h.entries(action);
    await h.undo(entry!._id);
    expect(await h.balance()).toBe(10_000n);
    expect((await h.owed()).map((item) => [item.slot, item.date])).toEqual([
      [0, "2025-12-15"],
      [1, "2026-01-15"],
      [2, "2026-02-15"],
    ]);
  });
}

test("undo restores the exact slot and dates through later edits", async () => {
  const h = await protectedHousehold();
  const series = await h.create();
  await h.edit("this", 1, { date: "2026-02-01", amount: -1_100n });
  const moved = (await h.owed()).findIndex((item) => item.slot === 1);
  await h.resolve("paid", await h.pick(moved));
  await h.edit("all", 0, { amount: -2_000n });
  await h.edit("following", 2, { date: "2026-02-15", amount: -3_000n });
  const [entry] = await h.entries("payment");
  await h.undo(entry!._id);
  const restored = (await h.owed()).find((item) => item.slot === 1)!;
  expect(restored).toMatchObject({
    seriesId: series._id,
    date: "2026-02-01",
    originalDate: "2026-01-15",
    amount: 1_100n,
  });
  expect(await h.balance()).toBe(10_000n);

  // Resolve and undo again: the restored row behaves like any other.
  const at = (await h.owed()).findIndex((item) => item.slot === 1);
  await h.resolve("paid", await h.pick(at));
  expect((await h.owed()).some((item) => item.slot === 1)).toBe(false);
  await h.undo((await h.entries("payment"))[0]!._id);
  expect((await h.owed()).filter((item) => item.slot === 1)).toHaveLength(1);
  expect(await h.balance()).toBe(10_000n);
});

test("an undone payment cannot be credited again by any other route", async () => {
  const h = await protectedHousehold();
  await h.create();
  await h.resolve("paid", await h.pick(0));
  const [entry] = await h.entries("payment");
  await h.undo(entry!._id);
  await expect(h.undo(entry!._id)).rejects.toThrow("Already undone");
  for (const changes of [null, { name: "Rent", notes: "", amount: -1n, date: TODAY }])
    await expect(
      h.owner.mutation(api.bills.revisePosted, {
        protect: await h.protect(),
        id: entry!._id,
        revision: 1,
        changes,
      }),
    ).rejects.toThrow("Transaction changed");
  const [reversal] = await h.entries("reversal");
  await expect(h.undo(reversal!._id)).rejects.toThrow("cannot be undone");
  expect(await h.balance()).toBe(10_000n);
});

test("undo after the transaction was removed owes the bill without a second credit", async () => {
  const h = await protectedHousehold();
  await h.create();
  await h.resolve("paid", await h.pick(0));
  const [entry] = await h.entries("payment");
  await h.owner.mutation(api.bills.revisePosted, {
    protect: await h.protect(),
    id: entry!._id,
    revision: 0,
    changes: null,
  });
  expect(await h.balance()).toBe(10_000n);
  await h.undo(entry!._id);
  expect(await h.balance()).toBe(10_000n);
  expect(await h.dates()).toHaveLength(3);
});

for (const [choice, expected] of [
  ["keep", 5_000n],
  ["reverse", 6_000n],
] as const) {
  test(`across a later balance correction, ${choice} is explicit and previewed`, async () => {
    const h = await protectedHousehold();
    await h.create();
    await h.resolve("paid", await h.pick(0));
    await h.owner.mutation(api.bills.correctBalance, {
      protect: await h.protect(),
      previous: 9_000n,
      balance: 5_000n,
    });
    const [entry] = await h.entries("payment");
    expect(await h.owner.query(api.bills.undoPreview, { activityId: entry!._id })).toMatchObject({
      balance: 5_000n,
      applied: -1_000n,
      checkpoint: { balance: 5_000n, date: TODAY },
      reverse: { impact: 1_000n, balance: 6_000n },
      keep: { impact: 0n, balance: 5_000n },
      occurrence: { slot: 0, date: "2025-12-15", amount: -1_000n },
    });
    await expect(h.undo(entry!._id)).rejects.toThrow("Choose whether");
    await h.undo(entry!._id, choice);
    expect(await h.balance()).toBe(expected);
    expect(await h.dates()).toHaveLength(3);
  });
}

test("overlapping selections by two members write nothing and name the conflicts", async () => {
  const h = await protectedHousehold();
  await h.create();
  await h.create({ name: "Water", date: "2026-02-01" });
  const items = await h.pick(0, 1);
  const theirs = await h.pick(0, 3);
  await h.resolve("paid", items);
  const before = await h.dump();
  const result = await h.resolve("paid", theirs, h.partner);
  expect(result.status).toBe("conflict");
  expect(result.conflicts).toContainEqual({ planId: theirs[0]!.planId, slot: theirs[0]!.slot });
  expect(await h.dump()).toEqual(before);
});

test("a stale account version or a bad selection changes nothing", async () => {
  const h = await protectedHousehold();
  await h.create();
  const items = await h.pick(0);
  const stale = await h.protect();
  await h.create({ name: "Water", date: "2026-02-01" });
  const before = await h.dump();
  await expect(
    h.owner.mutation(api.bills.resolveObligations, { protect: stale, action: "paid", items }),
  ).rejects.toThrow("Account changed");
  for (const selection of [
    [],
    [items[0]!, items[0]!],
    Array.from({ length: 51 }, (_, slot) => ({ ...items[0]!, slot })),
  ])
    await expect(h.resolve("paid", selection)).rejects.toThrow("Invalid selection");
  await expect(h.resolve("paid", items, h.other)).rejects.toThrow("Bill not found");
  expect(await h.dump()).toEqual(before);
});

test("reads and writes are gated by rollout", async () => {
  const h = await protectedHousehold();
  await h.create();
  await h.resolve("skip", await h.pick(0));
  const [entry] = await h.entries("skip");
  const items = await h.pick(0);
  const setStatus = (status: "paused" | "review") =>
    h.t.run((ctx) => ctx.db.patch("billRollouts", h.rolloutId, { status }));

  await setStatus("paused");
  expect(await h.owed()).toHaveLength(2);
  expect(await h.owner.query(api.bills.undoPreview, { activityId: entry!._id })).not.toBeNull();
  await expect(h.resolve("paid", items)).rejects.toThrow("paused");
  await expect(h.undo(entry!._id)).rejects.toThrow("paused");

  await setStatus("review");
  expect(await h.owner.query(api.bills.obligations, { today: TODAY })).toBeNull();
  expect(await h.owner.query(api.bills.undoPreview, { activityId: entry!._id })).toBeNull();
  await expect(h.resolve("paid", items)).rejects.toThrow("paused");

  expect(await h.other.query(api.bills.obligations, { today: TODAY })).toBeNull();
  await expect(
    h.other.mutation(api.bills.resolveObligations, {
      protect: { requestId: "x", accountVersion: 0 },
      action: "skip",
      items,
    }),
  ).rejects.toThrow("Bill not found");
});

/** A migrated monthly bill with one reviewed hold per matched date. */
async function heldHousehold(...heldDates: string[]) {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 2, 10, 16));
  const t = convexTest(schema, modules);
  const { householdId } = await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  await owner.mutation(api.bills.openAccount, { balance: 10_000n, bills: [] });
  const ids = await t.run(async (ctx) => {
    const plan = await ctx.db.insert("billPlans", {
      householdId,
      name: "Power",
      notes: "",
      amount: -300n,
      date: "2026-01-20",
      frequency: "Monthly",
      payday: false,
      month: "2026-01",
      anchor: 20,
      revision: 0,
    });
    const holds = [];
    for (const date of heldDates)
      holds.push(
        await ctx.db.insert("billPending", { householdId, name: "Hold", date, amount: -300n }),
      );
    return { plan, holds };
  });
  await t.mutation(internal.billMigration.startMigration, { householdId });
  for (let batch = 0; batch < 12; batch++)
    if ((await t.mutation(internal.billMigration.runMigrationBatch, { householdId })).done) break;
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: ids.plan,
    decision: "confirm_start_slot",
    verifiedStartSlot: "2026-01-20",
  });
  for (const [at, hold] of ids.holds.entries())
    await owner.mutation(api.billMigration.submitProvisionalReview, {
      sourceKind: "pending",
      sourceId: hold,
      decision: "match_pending_to_series",
      matchedSeriesId: ids.plan,
      verifiedStartSlot: heldDates[at]!,
    });
  await t.mutation(internal.billMigration.activateRollout, { householdId });

  const view = async () => (await owner.query(api.bills.view, { limit: 100 }))!;
  const items = async () => (await owner.query(api.bills.obligations, { today: TODAY }))!.items;
  const owed = async () => (await items()).map((item) => item.date);
  let requests = 0;
  const protect = async () => ({
    requestId: `held-${++requests}`,
    accountVersion: (await view()).accountVersion!,
  });
  const post = async (at: number) => {
    const id = ids.holds[at]!;
    await owner.mutation(api.bills.settlePending, {
      protect: await protect(),
      id,
      postedOn: TODAY,
    });
    return (await view()).activity.find(
      (row) => row.actionType === "pending_post" && row.pendingId === id,
    )!._id;
  };
  const remove = async (id: Awaited<ReturnType<typeof post>>) =>
    owner.mutation(api.bills.revisePosted, {
      protect: await protect(),
      id,
      revision: 0,
      changes: null,
    });
  const undo = async (activityId: Awaited<ReturnType<typeof post>>, choice?: "keep" | "reverse") =>
    owner.mutation(api.bills.undoObligation, { protect: await protect(), activityId, choice });
  /** Pays the oldest bill, which also stores what the holds already cover. */
  const payOldest = async () => {
    const { planId, slot, revision } = (await items())[0]!;
    await owner.mutation(api.bills.resolveObligations, {
      protect: await protect(),
      action: "paid",
      items: [{ planId, slot, revision }],
    });
  };
  return { t, owner, view, owed, protect, post, remove, undo, payOldest };
}

for (const route of ["remove", "undo"] as const)
  for (const adopted of [false, true])
    test(`${route} of a posted hold owes its bill again, adopted: ${adopted}`, async () => {
      const h = await heldHousehold("2026-01-20");
      if (adopted) await h.payOldest();
      const posted = await h.post(0);
      const before = (await h.view()).balance;
      await h[route](posted);
      expect((await h.view()).balance).toBe(before + 300n);
      expect(await h.owed()).toEqual(adopted ? ["2026-01-20"] : ["2026-01-20", "2026-02-20"]);
      await expect(h.undo(posted)).rejects.toThrow("Already undone");
    });

test("a pending payment covers its bill before and after it posts", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 2, 10, 16));
  const t = convexTest(schema, modules);
  const { householdId } = await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  await owner.mutation(api.bills.openAccount, { balance: 10_000n, bills: [] });
  const ids = await t.run(async (ctx) => ({
    plan: await ctx.db.insert("billPlans", {
      householdId,
      name: "Power",
      notes: "",
      amount: -300n,
      date: "2026-01-20",
      frequency: "Monthly",
      payday: false,
      month: "2026-01",
      anchor: 20,
      revision: 0,
    }),
    hold: await ctx.db.insert("billPending", {
      householdId,
      name: "Hold",
      date: "2026-01-20",
      amount: -300n,
    }),
  }));
  await t.mutation(internal.billMigration.startMigration, { householdId });
  for (let batch = 0; batch < 12; batch++)
    if ((await t.mutation(internal.billMigration.runMigrationBatch, { householdId })).done) break;
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "plan",
    sourceId: ids.plan,
    decision: "confirm_start_slot",
    verifiedStartSlot: "2026-01-20",
  });
  await owner.mutation(api.billMigration.submitProvisionalReview, {
    sourceKind: "pending",
    sourceId: ids.hold,
    decision: "match_pending_to_series",
    matchedSeriesId: ids.plan,
    verifiedStartSlot: "2026-01-20",
  });
  await t.mutation(internal.billMigration.activateRollout, { householdId });

  const owed = async () =>
    (await owner.query(api.bills.obligations, { today: TODAY }))!.items.map((item) => item.date);
  const view = async () => (await owner.query(api.bills.view, { limit: 100 }))!;
  expect(await owed()).toEqual(["2026-02-20"]);
  await owner.mutation(api.bills.settlePending, {
    protect: { requestId: "post", accountVersion: (await view()).accountVersion! },
    id: ids.hold,
    postedOn: TODAY,
  });
  expect(await owed()).toEqual(["2026-02-20"]);
  const [next] = (await owner.query(api.bills.obligations, { today: TODAY }))!.items;
  await owner.mutation(api.bills.resolveObligations, {
    protect: { requestId: "pay", accountVersion: (await view()).accountVersion! },
    action: "paid",
    items: [{ planId: next!.planId, slot: next!.slot, revision: next!.revision }],
  });
  expect(await owed()).toEqual([]);
  expect((await view()).balance).toBe(9_700n);
});
