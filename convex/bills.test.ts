/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";
const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("balance corrections post signed differences for the household and reject stale or unchanged balances", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 2, 11, 2));
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await insertHousehold(ctx, {
      owner: "owner",
      members: ["partner"],
      household: { timeZone: "America/New_York" },
    });
    await insertHousehold(ctx, { owner: "other", inviteCode: "OTHER" });
  });
  const owner = t.withIdentity(testIdentity("owner"));
  const partner = t.withIdentity(testIdentity("partner"));
  const other = t.withIdentity(testIdentity("other"));
  const correction = { previous: 500n, balance: -600n };
  const read = () => owner.query(api.bills.view, { limit: 10 });

  await expect(t.mutation(api.bills.correctBalance, correction)).rejects.toThrow(
    "Not authenticated",
  );
  await owner.mutation(api.bills.openAccount, { balance: 500n, bills: [] });
  await expect(other.mutation(api.bills.correctBalance, correction)).rejects.toThrow(
    "Account not found",
  );
  await other.mutation(api.bills.openAccount, { balance: 700n, bills: [] });
  await expect(other.mutation(api.bills.correctBalance, correction)).rejects.toThrow(
    "Balance changed",
  );
  expect(await other.query(api.bills.view, { limit: 10 })).toMatchObject({ balance: 700n });

  await expect(
    owner.mutation(api.bills.correctBalance, { previous: 500n, balance: 500n }),
  ).rejects.toThrow("Invalid transaction");
  expect((await read())?.activity).toHaveLength(1);
  expect(await partner.mutation(api.bills.correctBalance, correction)).toBeNull();
  await expect(owner.mutation(api.bills.correctBalance, correction)).rejects.toThrow(
    "Balance changed",
  );
  expect(await read()).toMatchObject({
    balance: -600n,
    postedBalance: -600n,
    activity: [
      {
        name: "Balance correction",
        date: "2026-03-10",
        amount: -1100n,
        notes: "",
        revision: 0,
        included: false,
      },
      { name: "Opening balance", amount: 500n },
    ],
  });
  expect(
    await owner.mutation(api.bills.correctBalance, { previous: -600n, balance: 200n }),
  ).toBeNull();
  expect(await read()).toMatchObject({ balance: 200n, postedBalance: 200n });
  expect((await read())?.activity[0]).toMatchObject({ name: "Balance correction", amount: 800n });
});

test("only one of two concurrent corrections against the same balance can post", async () => {
  const t = convexTest(schema, modules);
  await t.run((ctx) => insertHousehold(ctx, { owner: "owner", members: ["partner"] }));
  const owner = t.withIdentity(testIdentity("owner"));
  const partner = t.withIdentity(testIdentity("partner"));
  await owner.mutation(api.bills.openAccount, { balance: 1000n, bills: [] });

  const results = await Promise.allSettled([
    owner.mutation(api.bills.correctBalance, { previous: 1000n, balance: 2000n }),
    partner.mutation(api.bills.correctBalance, { previous: 1000n, balance: 500n }),
  ]);
  expect(results.filter((result) => result.status === "fulfilled")).toEqual([
    { status: "fulfilled", value: null },
  ]);
  const rejected = results.find((result) => result.status === "rejected");
  expect(rejected?.reason).toEqual(
    expect.objectContaining({ message: expect.stringContaining("Balance changed") }),
  );
  const view = await owner.query(api.bills.view, { limit: 10 });
  expect(view?.activity).toHaveLength(2);
  expect([2000n, 500n]).toContain(view?.balance);
  expect(view?.activity[0]).toMatchObject({
    name: "Balance correction",
    amount: view!.balance - 1000n,
  });
});

test("bills are shared, isolated and only charged once per occurrence", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await insertHousehold(ctx, { owner: "family", members: ["partner"] });
    await insertHousehold(ctx, { owner: "other", inviteCode: "OTHER" });
  });
  const owner = t.withIdentity(testIdentity("family"));
  const partner = t.withIdentity(testIdentity("partner"));
  const other = t.withIdentity(testIdentity("other"));
  const opening = {
    balance: 50000n,
    bills: [{ name: "Power", date: "2024-01-31", amount: -3500n, notes: "", paid: true }],
  };
  await owner.mutation(api.bills.openAccount, opening);
  await expect(partner.mutation(api.bills.openAccount, opening)).rejects.toThrow();
  expect(await other.query(api.bills.view, { limit: 10 })).toBeNull();
  await other.mutation(api.bills.openAccount, { balance: 0n, bills: [] });
  const first = await partner.query(api.bills.view, { limit: 10 });
  expect(first?.balance).toBe(50000n);
  const plan = first!.plans[0]!;
  expect(plan.date).toBe("2024-02-29");
  const confirm = {
    action: {
      type: "confirm" as const,
      ref: { id: plan._id, revision: 0 },
      amount: 3600n,
      date: "2024-02-28",
    },
  };
  await expect(other.mutation(api.bills.change, confirm)).rejects.toThrow();
  await partner.mutation(api.bills.change, confirm);
  await expect(owner.mutation(api.bills.change, confirm)).rejects.toThrow();
  const after = await owner.query(api.bills.view, { limit: 10 });
  expect(after?.balance).toBe(46400n);
  expect(after?.plans[0]).toMatchObject({ date: "2024-03-31", amount: -3500n });
  expect(after?.activity).toHaveLength(3);
  await owner.mutation(api.bills.change, {
    action: { type: "skip", ref: { id: plan._id, revision: 1 } },
  });
  await partner.mutation(api.bills.change, {
    action: { type: "cancel", ref: { id: plan._id, revision: 2 } },
  });
  expect(await owner.query(api.bills.view, { limit: 10 })).toMatchObject({
    balance: 46400n,
    plans: [],
    activity: after?.activity,
  });
});

test("pending amounts affect availability once and stay separate from posted activity", async () => {
  const t = convexTest(schema, modules);
  const { householdId } = await t.run(async (ctx) => {
    await insertHousehold(ctx, { owner: "elsewhere", inviteCode: "ELSE" });
    return insertHousehold(ctx, { owner: "owner" });
  });
  const owner = t.withIdentity(testIdentity("owner"));
  const other = t.withIdentity(testIdentity("elsewhere"));
  await other.mutation(api.bills.openAccount, { balance: 0n, bills: [] });
  await owner.mutation(api.bills.openAccount, { balance: 10000n, bills: [] });
  const [payment, release] = await t.run(async (ctx) => {
    const account = await ctx.db
      .query("billAccounts")
      .withIndex("by_household", (q) => q.eq("householdId", householdId))
      .unique();
    await ctx.db.patch("billAccounts", account!._id, { balance: 7000n });
    const item = { householdId, name: "Utility", date: "2025-02-01" };
    return [
      await ctx.db.insert("billPending", { ...item, amount: -2000n }),
      await ctx.db.insert("billPending", { ...item, amount: -1000n }),
    ] as const;
  });
  const view = () => owner.query(api.bills.view, { limit: 50 });
  expect(await view()).toMatchObject({ balance: 7000n, postedBalance: 10000n });
  const args = { id: payment, postedOn: "2025-02-02" };
  await expect(other.mutation(api.bills.settlePending, args)).rejects.toThrow();
  await owner.mutation(api.bills.settlePending, args);
  await expect(owner.mutation(api.bills.settlePending, args)).rejects.toThrow();
  expect(await view()).toMatchObject({ balance: 7000n, postedBalance: 8000n });
  await owner.mutation(api.bills.settlePending, { id: release, postedOn: null });
  expect(await view()).toMatchObject({ balance: 8000n, postedBalance: 8000n, pending: [] });
  expect((await view())?.activity).toHaveLength(2);
});

test("posted revisions are household scoped, reject stale changes and preserve pending amounts", async () => {
  const t = convexTest(schema, modules);
  const { householdId } = await t.run(async (ctx) => {
    await insertHousehold(ctx, { owner: "other", inviteCode: "ELSE" });
    return insertHousehold(ctx, { owner: "owner", members: ["partner"] });
  });
  const owner = t.withIdentity(testIdentity("owner"));
  const partner = t.withIdentity(testIdentity("partner"));
  const other = t.withIdentity(testIdentity("other"));
  for (const user of [owner, other])
    await user.mutation(api.bills.openAccount, { balance: 10000n, bills: [] });
  const read = () => owner.query(api.bills.view, { limit: 20 });
  const original = { name: "Water", date: "2025-03-01", amount: -2500n, notes: "" };
  const id = await t.run(async (ctx) => {
    const account = await ctx.db
      .query("billAccounts")
      .withIndex("by_household", (q) => q.eq("householdId", householdId))
      .unique();
    await ctx.db.patch(account!._id, { balance: 7000n });
    await ctx.db.insert("billPending", {
      name: "Hold",
      date: original.date,
      amount: -500n,
      householdId,
    });
    return ctx.db.insert("billActivity", { ...original, householdId, included: false });
  });
  const edit = { id, revision: 0, changes: { ...original, amount: 1250n } };
  await expect(other.mutation(api.bills.revisePosted, edit)).rejects.toThrow();
  await expect(
    owner.mutation(api.bills.revisePosted, {
      ...edit,
      changes: { ...original, date: "2099-03-01" },
    }),
  ).rejects.toThrow();
  await partner.mutation(api.bills.revisePosted, edit);
  await expect(
    owner.mutation(api.bills.revisePosted, { id, revision: 0, changes: null }),
  ).rejects.toThrow();
  expect(await read()).toMatchObject({ balance: 10750n, postedBalance: 11250n });
  const remove = { id, revision: 1, changes: null };
  await owner.mutation(api.bills.revisePosted, remove);
  await expect(partner.mutation(api.bills.revisePosted, remove)).rejects.toThrow();
  expect(await read()).toMatchObject({ balance: 9500n, postedBalance: 10000n });
});

test("rejects future bill postings with distinct messages and honors pending time-zone cutovers", async () => {
  vi.useFakeTimers();
  const cutover = Date.UTC(2026, 2, 11, 3, 45);
  vi.setSystemTime(cutover - 60_000);

  const t = convexTest(schema, modules);
  const { householdId } = await t.run((ctx) =>
    insertHousehold(ctx, {
      owner: "owner",
      household: {
        timeZone: "America/New_York",
        pendingTimeZone: "UTC",
        pendingTimeZoneEffectiveAt: cutover,
      },
    }),
  );
  const owner = t.withIdentity(testIdentity("owner"));
  await owner.mutation(api.bills.openAccount, {
    balance: 10_000n,
    bills: [{ name: "Water", date: "2026-03-10", amount: -1_000n, notes: "", paid: false }],
  });

  const pendingId = await t.run((ctx) =>
    ctx.db.insert("billPending", {
      householdId,
      name: "Card hold",
      date: "2026-03-10",
      amount: -500n,
    }),
  );

  const initial = await owner.query(api.bills.view, { limit: 20 });
  const plan = initial!.plans[0]!;
  const openingId = initial!.activity[0]!._id;

  // Before cutover: 2026-03-11T03:44Z is still 2026-03-10 in America/New_York.
  await expect(
    owner.mutation(api.bills.change, {
      action: {
        type: "save",
        posted: true,
        plan: {
          name: "Posted tomorrow",
          notes: "",
          amount: -200n,
          date: "2026-03-11",
          frequency: "Never",
          payday: false,
        },
      },
    }),
  ).rejects.toThrow("Invalid transaction");

  await expect(
    owner.mutation(api.bills.change, {
      action: {
        type: "confirm",
        ref: { id: plan._id, revision: plan.revision },
        amount: 1_000n,
        date: "2026-03-11",
      },
    }),
  ).rejects.toThrow("Invalid transaction");

  await expect(
    owner.mutation(api.bills.settlePending, { id: pendingId, postedOn: "2026-03-11" }),
  ).rejects.toThrow("Posting date is in the future");

  await expect(
    owner.mutation(api.bills.updatePayday, {
      key: "2026-03-1",
      expected: "2026-03-13",
      date: "2026-03-11",
      amount: 5_000n,
    }),
  ).rejects.toThrow("Invalid deposit");

  await expect(
    owner.mutation(api.bills.revisePosted, {
      id: openingId,
      revision: 0,
      changes: { name: "Opening balance", notes: "", amount: 10_000n, date: "2026-03-11" },
    }),
  ).rejects.toThrow("Invalid transaction");

  // At cutover: effective zone switches to UTC, where 2026-03-11 is today.
  vi.setSystemTime(cutover);

  await owner.mutation(api.bills.settlePending, { id: pendingId, postedOn: "2026-03-11" });
  await owner.mutation(api.bills.change, {
    action: {
      type: "confirm",
      ref: { id: plan._id, revision: plan.revision },
      amount: 1_000n,
      date: "2026-03-11",
    },
  });
  await owner.mutation(api.bills.updatePayday, {
    key: "2026-03-1",
    expected: "2026-03-13",
    date: "2026-03-11",
    amount: 5_000n,
  });
  await owner.mutation(api.bills.revisePosted, {
    id: openingId,
    revision: 0,
    changes: { name: "Opening balance", notes: "", amount: 10_000n, date: "2026-03-11" },
  });

  // 2026-03-12 is still rejected after cutover.
  await expect(
    owner.mutation(api.bills.revisePosted, {
      id: openingId,
      revision: 1,
      changes: { name: "Opening balance", notes: "", amount: 10_000n, date: "2026-03-12" },
    }),
  ).rejects.toThrow("Invalid transaction");
});

test.each(["confirm", "skip"] as const)("%s deletes a one-off plan", async (type) => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 2, 10, 16));

  const t = convexTest(schema, modules);
  await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  const read = () => owner.query(api.bills.view, { limit: 20 });
  await owner.mutation(api.bills.openAccount, { balance: 10_000n, bills: [] });
  await owner.mutation(api.bills.change, {
    action: {
      type: "save",
      posted: false,
      plan: {
        name: "Repair",
        notes: "",
        amount: -100n,
        date: "2026-03-01",
        frequency: "Never",
        payday: false,
      },
    },
  });
  const ref = { id: (await read())!.plans[0]!._id, revision: 0 };
  await owner.mutation(api.bills.change, {
    action: type === "confirm" ? { type, ref, amount: 100n, date: "2026-03-01" } : { type, ref },
  });
  expect(await read()).toMatchObject({
    balance: type === "confirm" ? 9900n : 10_000n,
    plans: [],
  });
});

// ---------------------------------------------------------------------------
// Phase 2: financial integrity on the protected writer
// ---------------------------------------------------------------------------

const monthly = {
  name: "Rent",
  notes: "",
  amount: -1_000n,
  date: "2026-01-31",
  frequency: "Monthly" as const,
  payday: false,
};

/** An "active" household with a 10_000 balance, two members and one outsider. */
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
  const read = async () => (await owner.query(api.bills.view, { limit: 100 }))!;
  let requests = 0;
  const protect = async () => ({
    requestId: `request-${++requests}`,
    accountVersion: (await read()).accountVersion!,
  });
  const create = async (plan: Partial<typeof monthly> = {}) => {
    await owner.mutation(api.bills.change, {
      protect: await protect(),
      action: { type: "save", posted: false, plan: { ...monthly, ...plan } },
    });
    return (await read()).plans.at(-1)!;
  };
  const ref = async (at = 0) => {
    const plan = (await read()).plans[at]!;
    return { id: plan._id, revision: plan.revision };
  };
  /** Everything a financial write can touch, to prove a failure changed nothing. */
  const dump = () =>
    t.run(async (ctx) => ({
      accounts: await ctx.db.query("billAccounts").collect(),
      plans: await ctx.db.query("billPlans").collect(),
      pending: await ctx.db.query("billPending").collect(),
      paydays: await ctx.db.query("billPaydays").collect(),
      activity: await ctx.db.query("billActivity").collect(),
      exceptions: await ctx.db.query("billExceptions").collect(),
      states: await ctx.db.query("billEntryState").collect(),
      checkpoints: await ctx.db.query("billCheckpoints").collect(),
      requests: await ctx.db.query("billRequests").collect(),
    }));
  const hold = (amount = -500n) =>
    t.run((ctx) =>
      ctx.db.insert("billPending", { householdId, name: "Hold", date: "2026-03-01", amount }),
    );
  return {
    t,
    householdId,
    rolloutId,
    owner,
    partner,
    other,
    read,
    protect,
    create,
    ref,
    dump,
    hold,
  };
}

test("each occurrence scope keeps the slot, original date and resolved history", async () => {
  const h = await protectedHousehold();
  const created = await h.create();
  const save = async (scope: "this" | "following" | "all" | undefined, slot: number, plan = {}) =>
    h.owner.mutation(api.bills.change, {
      protect: await h.protect(),
      action: {
        type: "save",
        posted: false,
        ref: await h.ref(),
        scope,
        slot,
        plan: { ...monthly, ...plan },
      },
    });
  const confirm = async (amount: bigint) =>
    h.owner.mutation(api.bills.change, {
      protect: await h.protect(),
      action: { type: "confirm", ref: await h.ref(), amount, date: "2026-03-10" },
    });

  // This only: a moved date and new amount for one slot leave the series alone.
  await save("this", 0, { date: "2026-02-03", amount: -1_100n });
  let view = await h.read();
  expect(view.plans[0]).toMatchObject({ date: "2026-01-31", amount: -1_000n, revision: 1 });
  expect(view.exceptions).toMatchObject([
    {
      slot: 0,
      kind: "this",
      originalDate: "2026-01-31",
      facts: { date: "2026-02-03", amount: -1_100n },
    },
  ]);
  await confirm(1_100n);
  view = await h.read();
  expect(view.plans[0]).toMatchObject({ _id: created._id, slot: 1, date: "2026-02-28" });
  const paid = view.activity.find((row) => row.actionType === "payment")!;
  expect(paid).toMatchObject({
    planId: created._id,
    slot: 0,
    originalDate: "2026-01-31",
    date: "2026-03-10",
    amount: -1_100n,
    impact: -1_100n,
  });

  // This and future (the default) from a later slot keeps the earlier unresolved slot as it was.
  await save(undefined, 3, { date: "2026-04-30", amount: -2_000n });
  view = await h.read();
  expect(view.plans[0]).toMatchObject({ slot: 1, amount: -1_000n });
  expect(view.exceptions).toMatchObject([{ slot: 3, kind: "following" }]);
  await confirm(1_000n);
  expect((await h.read()).plans[0]).toMatchObject({ slot: 2, amount: -1_000n, date: "2026-03-31" });
  await confirm(1_000n);
  view = await h.read();
  expect(view.plans[0]).toMatchObject({ slot: 3, amount: -2_000n, date: "2026-04-30" });
  expect(view.exceptions).toEqual([]);

  // All unresolved: opening a later slot still rewrites from the oldest and drops overrides.
  await save("this", 4, { date: "2026-05-02", amount: -2_500n });
  await save("all", 4, { name: "Lease", date: "2026-05-02", amount: -3_000n });
  view = await h.read();
  expect(view.plans[0]).toMatchObject({
    slot: 3,
    name: "Lease",
    date: "2026-04-30",
    amount: -3_000n,
  });
  expect(view.exceptions).toEqual([]);
  // Resolved history is untouched by every later edit.
  expect((await h.read()).activity.find((row) => row._id === paid._id)).toEqual(paid);
  expect(view.balance).toBe(6_900n);

  await expect(save("this", 2)).rejects.toThrow("Occurrence not found");
  await expect(save("this", 3, { frequency: "Weekly" as never })).rejects.toThrow(
    "Change the schedule",
  );
  await expect(save("this", 3, { amount: 5n })).rejects.toThrow("Invalid bill");
});

/** Every public financial mutation, with arguments that are valid right now. */
async function financialWrites(h: Awaited<ReturnType<typeof protectedHousehold>>) {
  await h.create();
  const pendingId = await h.hold();
  const activityId = (await h.read()).activity.find((row) => row.actionType === undefined)!._id;
  const accountVersion = (await h.read()).accountVersion!;
  const ref = await h.ref();
  const settings = { first: 15, second: 31, adjust: false, cushion: 0n, deposit: 100n };
  type User = typeof h.owner;
  const protect = (requestId: string) => ({ requestId, accountVersion });
  return {
    accountVersion,
    writes: {
      correctBalance: (user: User, requestId?: string) =>
        user.mutation(api.bills.correctBalance, {
          protect: requestId ? protect(requestId) : undefined,
          previous: 10_000n,
          balance: 9_000n,
        }),
      change: (user: User, requestId?: string) =>
        user.mutation(api.bills.change, {
          protect: requestId ? protect(requestId) : undefined,
          action: { type: "confirm", ref, amount: 1_000n, date: "2026-03-10" },
        }),
      settlePending: (user: User, requestId?: string) =>
        user.mutation(api.bills.settlePending, {
          protect: requestId ? protect(requestId) : undefined,
          id: pendingId,
          postedOn: null,
        }),
      preferences: (user: User, requestId?: string) =>
        user.mutation(api.bills.preferences, {
          protect: requestId ? protect(requestId) : undefined,
          settings,
        }),
      updatePayday: (user: User, requestId?: string) =>
        user.mutation(api.bills.updatePayday, {
          protect: requestId ? protect(requestId) : undefined,
          key: "2026-03-1",
          expected: "2026-03-13",
          date: "2026-03-10",
          amount: 5_000n,
        }),
      revisePosted: (user: User, requestId?: string) =>
        user.mutation(api.bills.revisePosted, {
          protect: requestId ? protect(requestId) : undefined,
          id: activityId,
          revision: 0,
          changes: { name: "Opening", notes: "", amount: 10_100n, date: "2026-03-10" },
        }),
    },
  };
}

const writeNames = [
  "correctBalance",
  "change",
  "settlePending",
  "preferences",
  "updatePayday",
  "revisePosted",
] as const;

test.each(writeNames)("%s applies once for a repeated request", async (name) => {
  const h = await protectedHousehold();
  const { writes, accountVersion } = await financialWrites(h);
  await writes[name](h.owner, "same");
  const after = await h.dump();
  expect((await h.read()).accountVersion).toBe(accountVersion + 1);
  await writes[name](h.owner, "same");
  expect(await h.dump()).toEqual(after);
  // The same request ID from the other member is not a retry.
  await expect(writes[name](h.partner, "same")).rejects.toThrow("Request ID reused");
  await expect(writes[name](h.partner, "different")).rejects.toThrow("Account changed");
  expect(await h.dump()).toEqual(after);
});

test.each(writeNames)("%s lets only one of two racing members through", async (name) => {
  const h = await protectedHousehold();
  const { writes, accountVersion } = await financialWrites(h);
  const results = await Promise.allSettled([
    writes[name](h.owner, "a"),
    writes[name](h.partner, "b"),
  ]);
  expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect((await h.read()).accountVersion).toBe(accountVersion + 1);
  expect((await h.dump()).requests.filter((r) => ["a", "b"].includes(r.requestId))).toHaveLength(1);
});

test.each(writeNames)(
  "%s needs protection, membership and an open rollout, and changes nothing otherwise",
  async (name) => {
    const h = await protectedHousehold();
    const { writes } = await financialWrites(h);
    const before = await h.dump();
    await expect(writes[name](h.owner)).rejects.toThrow("Refresh to make this change");
    await expect(writes[name](h.t as never, "anonymous")).rejects.toThrow("Not authenticated");
    await expect(writes[name](h.other, "outsider")).rejects.toThrow();
    for (const status of ["migrating", "review", "paused"] as const) {
      await h.t.run((ctx) => ctx.db.patch("billRollouts", h.rolloutId, { status }));
      await expect(writes[name](h.owner)).rejects.toThrow("Bill changes are paused");
      await expect(writes[name](h.owner, status)).rejects.toThrow("Bill changes are paused");
    }
    expect((await h.read()).rollout).toBe("paused");
    expect(await h.dump()).toEqual(before);
  },
);

/** Fails the named table's next write, after earlier writes in the mutation ran. */
function failWrites(table: string) {
  type Syscall = (op: string, args: string) => Promise<string>;
  const { Convex } = globalThis as unknown as { Convex: { asyncSyscall: unknown } };
  const getter = Object.getOwnPropertyDescriptor(Convex, "asyncSyscall")!;
  return vi.spyOn(Convex, "asyncSyscall", "get").mockImplementation(() => {
    const syscall = getter.get!.call(Convex) as Syscall;
    return (op: string, args: string) => {
      if (op === "1.0/insert" && (JSON.parse(args) as { table: string }).table === table)
        return Promise.reject(new Error("Injected failure"));
      return syscall(op, args);
    };
  });
}

test.each(writeNames)("%s rolls back entirely when a later write fails", async (name) => {
  const h = await protectedHousehold();
  const { writes } = await financialWrites(h);
  const before = await h.dump();
  // The request record is always the last write.
  const spy = failWrites("billRequests");
  await expect(writes[name](h.owner, "retry")).rejects.toThrow("Injected failure");
  spy.mockRestore();
  expect(await h.dump()).toEqual(before);
  // The same request still works afterwards.
  await writes[name](h.owner, "retry");
  expect(await h.dump()).not.toEqual(before);
});

test("corrections and reversals append, leaving the original row as recorded", async () => {
  const h = await protectedHousehold();
  const plan = await h.create();
  await h.owner.mutation(api.bills.change, {
    protect: await h.protect(),
    action: {
      type: "confirm",
      ref: { id: plan._id, revision: 0 },
      amount: 1_000n,
      date: "2026-03-09",
    },
  });
  const original = (await h.read()).activity.find((row) => row.actionType === "payment")!;
  const revise = async (revision: number, amount: bigint | null) =>
    h.partner.mutation(api.bills.revisePosted, {
      protect: await h.protect(),
      id: original._id,
      revision,
      changes:
        amount === null ? null : { name: "Rent", notes: "fixed", amount, date: "2026-03-08" },
    });
  await revise(0, -1_200n);
  await expect(revise(0, -1_300n)).rejects.toThrow("Transaction changed");
  await revise(1, null);
  await expect(revise(2, -1n)).rejects.toThrow("Transaction changed");

  const view = await h.read();
  expect(view.balance).toBe(10_000n);
  expect((await h.t.run((ctx) => ctx.db.get(original._id)))!).toMatchObject({
    amount: -1_000n,
    date: "2026-03-09",
  });
  expect(view.activity.find((row) => row._id === original._id)).toMatchObject({
    amount: -1_000n,
    revision: 2,
    current: { removed: true },
  });
  const appended = view.activity.filter((row) => row.originalId === original._id);
  expect(appended.map((row) => [row.actionType, row.amount, row.impact])).toEqual(
    expect.arrayContaining([
      ["correction", -200n, -200n],
      ["reversal", 1_200n, 1_200n],
    ]),
  );
  for (const row of appended) {
    expect(row).toMatchObject({
      planId: plan._id,
      slot: 0,
      actorId: expect.any(String),
      recordedAt: Date.now(),
    });
    await expect(
      h.owner.mutation(api.bills.revisePosted, {
        protect: await h.protect(),
        id: row._id,
        revision: 0,
        changes: null,
      }),
    ).rejects.toThrow("Correct the original transaction");
  }
  // The posted ledger still sums to the recorded balance.
  const ledger = view.activity.reduce((sum, row) => sum + (row.included ? 0n : row.amount), 0n);
  expect(ledger).toBe(view.postedBalance);
});

/**
 * A legacy household taken through migration, review and activation, so the
 * decisions under test are the ones the real review persists.
 */
async function reviewedHousehold(holdDate = "2026-03-09") {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 2, 10, 16));
  const t = convexTest(schema, modules);
  const { householdId } = await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  await owner.mutation(api.bills.openAccount, { balance: 10_000n, bills: [] });
  const ids = await t.run(async (ctx) => {
    const plan = (name: string, amount: bigint, date: string) =>
      ctx.db.insert("billPlans", {
        householdId,
        name,
        notes: "",
        amount,
        date,
        frequency: "Monthly",
        payday: false,
        month: date.slice(0, 7),
        anchor: Number(date.slice(-2)),
        revision: 0,
      });
    const day = (key: string, date: string) =>
      ctx.db.insert("billPaydays", { householdId, key, date });
    return {
      rent: await plan("Rent", -1_000n, "2026-01-31"),
      gym: await plan("Gym", -50n, "2026-02-01"),
      insurance: await plan("Insurance", -300n, "2026-03-20"),
      work: await plan("Work refund", 200n, "2026-04-01"),
      hold: await ctx.db.insert("billPending", {
        householdId,
        name: "Insurance hold",
        date: holdDate,
        amount: -300n,
      }),
      february: await day("2026-02-2", "2026-02-27"),
      march: await day("2026-03-1", "2026-03-06"),
      deposit: await ctx.db.insert("billActivity", {
        householdId,
        name: "Payday deposit",
        notes: "Payday · 2026-03-05",
        amount: 1_500n,
        date: "2026-03-05",
        included: false,
      }),
    };
  });
  await t.mutation(internal.billMigration.startMigration, { householdId });
  for (let batch = 0; batch < 12; batch++) {
    const result = await t.mutation(internal.billMigration.runMigrationBatch, { householdId });
    if (result.done) break;
  }
  const review = (args: FunctionArgs<typeof api.billMigration.submitProvisionalReview>) =>
    owner.mutation(api.billMigration.submitProvisionalReview, args);
  await review({
    sourceKind: "plan",
    sourceId: ids.rent,
    decision: "confirm_start_slot",
    verifiedStartSlot: "2026-03-31",
  });
  await review({ sourceKind: "plan", sourceId: ids.gym, decision: "exclude_from_forecast" });
  await review({
    sourceKind: "plan",
    sourceId: ids.work,
    decision: "confirm_start_slot",
    verifiedStartSlot: "2026-04-01",
    reimbursement: true,
  });
  await review({
    sourceKind: "pending",
    sourceId: ids.hold,
    decision: "match_pending_to_series",
    matchedSeriesId: ids.insurance,
    verifiedStartSlot: "2026-03-20",
  });
  for (const sourceId of [ids.february, ids.march])
    await review({ sourceKind: "payday", sourceId, decision: "exclude_from_forecast" });
  await review({
    sourceKind: "activity",
    sourceId: ids.deposit,
    decision: "confirm_payday_link",
    matchedPaydayKey: "2026-03-1",
  });
  const rows = () =>
    t.run(async (ctx) => ({
      plans: await ctx.db.query("billPlans").collect(),
      pending: await ctx.db.query("billPending").collect(),
      paydays: await ctx.db.query("billPaydays").collect(),
      activity: await ctx.db.query("billActivity").collect(),
      accounts: await ctx.db.query("billAccounts").collect(),
      requests: await ctx.db.query("billRequests").collect(),
    }));
  const before = await rows();
  await t.mutation(internal.billMigration.activateRollout, { householdId });
  const read = async () => (await owner.query(api.bills.view, { limit: 100 }))!;
  const bill = async (name: string) => (await read()).plans.find((plan) => plan.name === name)!;
  const ref = async (name: string) => {
    const { _id: id, revision, slot } = await bill(name);
    return { id, revision, slot };
  };
  let requests = 0;
  const protect = async () => ({
    requestId: `reviewed-${++requests}`,
    accountVersion: (await read()).accountVersion!,
  });
  return { t, householdId, owner, ids, rows, before, read, bill, ref, protect };
}

test.each([
  ["posted before any edit", "2026-03-10", false, undefined],
  ["backdated long before the hold", "2026-01-01", false, undefined],
  ["posted after an edit", "2026-03-10", true, undefined],
  ["released before any edit", null, false, undefined],
  ["released after an edit", null, true, undefined],
  ["future dated, released after an edit", null, true, "2026-03-20"],
])("a matched pending payment %s is counted exactly once", async (_name, postedOn, edit, held) => {
  const h = await reviewedHousehold(held);
  if (edit) {
    const plan = await h.bill("Insurance");
    await h.owner.mutation(api.bills.change, {
      protect: await h.protect(),
      action: {
        type: "save",
        ref: await h.ref("Insurance"),
        posted: false,
        plan: {
          name: plan.name,
          notes: "edited",
          amount: plan.amount,
          date: plan.date,
          frequency: plan.frequency,
          payday: false,
        },
      },
    });
  }
  await h.owner.mutation(api.bills.settlePending, {
    protect: await h.protect(),
    id: h.ids.hold,
    postedOn,
  });
  const owed = (await h.read()).plans
    .filter((plan) => plan.name === "Insurance")
    .map((plan) => plan.date)
    .sort();
  if (postedOn) expect(owed).toEqual(["2026-04-20"]);
  else expect(owed).toEqual(edit ? ["2026-03-20", "2026-04-20"] : ["2026-03-20"]);
});

test("rolling back before any write returns the untouched legacy schedule", async () => {
  const h = await reviewedHousehold();
  await h.t.mutation(internal.billMigration.rollbackRollout, { householdId: h.householdId });
  expect(await h.bill("Rent")).toMatchObject({ date: "2026-01-31" });
  expect((await h.read()).plans).toHaveLength(4);
  expect(await h.rows()).toEqual(h.before);
});

/** Turns the reviewed hold into a series edit, which records the covered occurrence. */
async function editInsurance(h: Awaited<ReturnType<typeof reviewedHousehold>>) {
  const { name, amount, date, frequency } = await h.bill("Insurance");
  await h.owner.mutation(api.bills.change, {
    protect: await h.protect(),
    action: {
      type: "save",
      ref: await h.ref("Insurance"),
      posted: false,
      plan: { name, notes: "edited", amount, date, frequency, payday: false },
    },
  });
}

test("a released occurrence keeps its series, slot and original date", async () => {
  const h = await reviewedHousehold("2026-03-20");
  await editInsurance(h);
  await h.owner.mutation(api.bills.settlePending, {
    protect: await h.protect(),
    id: h.ids.hold,
    postedOn: null,
  });
  expect((await h.read()).balance).toBe(10_300n);
  const restored = (await h.read()).plans.find((plan) => plan.date === "2026-03-20")!;
  expect(restored).toMatchObject({ seriesId: h.ids.insurance, slot: 0, amount: -300n });
  await h.owner.mutation(api.bills.change, {
    protect: await h.protect(),
    action: {
      type: "confirm",
      ref: { id: restored._id, revision: restored.revision, slot: 0 },
      amount: 300n,
      date: "2026-03-10",
    },
  });
  expect((await h.read()).activity).toContainEqual(
    expect.objectContaining({
      actionType: "payment",
      amount: -300n,
      planId: h.ids.insurance,
      slot: 0,
      originalDate: "2026-03-20",
    }),
  );
});
