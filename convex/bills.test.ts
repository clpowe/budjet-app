/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import { test, expect } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";
const modules = import.meta.glob("./**/*.ts");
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

test("payday changes are household scoped, duplicate safe and separate from estimates", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await insertHousehold(ctx, { owner: "owner", members: ["partner"] });
    await insertHousehold(ctx, { owner: "other", inviteCode: "OTHER" });
  });
  const owner = t.withIdentity(testIdentity("owner"));
  const partner = t.withIdentity(testIdentity("partner"));
  const other = t.withIdentity(testIdentity("other"));
  for (const user of [owner, other])
    await user.mutation(api.bills.openAccount, { balance: 5000n, bills: [] });
  const read = () => partner.query(api.bills.view, { limit: 50 });
  const settings = { first: 15, second: 31, adjust: false, cushion: 0n };
  await owner.mutation(api.bills.preferences, { settings });
  expect((await read())?.funding.preferences).toEqual(settings);
  const key = "2026-12-1";
  await partner.mutation(api.bills.updatePayday, {
    key,
    expected: "2026-12-15",
    date: "2026-12-14",
  });
  expect((await read())?.balance).toBe(5000n);
  const args = { key, expected: "2026-12-14", date: "2025-01-01", amount: 6000n };
  await expect(
    owner.mutation(api.bills.updatePayday, { ...args, date: "2099-01-01" }),
  ).rejects.toThrow();
  await owner.mutation(api.bills.updatePayday, args);
  await expect(partner.mutation(api.bills.updatePayday, args)).rejects.toThrow();
  expect((await read())?.balance).toBe(11000n);
  expect((await read())?.activity).toHaveLength(2);
  expect((await other.query(api.bills.view, { limit: 50 }))?.funding.records).toEqual([]);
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

test("revising imported payments never counts them against the opening balance twice", async () => {
  const t = convexTest(schema, modules);
  await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  const fields = { name: "Water", date: "2025-01-01", notes: "", amount: -500n };
  await owner.mutation(api.bills.openAccount, {
    balance: 12500n,
    bills: [{ ...fields, paid: true }],
  });
  const read = () => owner.query(api.bills.view, { limit: 10 });
  const initial = await read();
  const id = initial!.activity.find((row) => row.included)!._id;
  await owner.mutation(api.bills.revisePosted, {
    id,
    revision: 0,
    changes: { ...fields, amount: -750n },
  });
  expect((await read())?.balance).toBe(12500n);
  await owner.mutation(api.bills.revisePosted, { id, revision: 1, changes: null });
  expect(await read()).toMatchObject({ balance: 12500n, plans: initial!.plans });
});

test.each([true, false])(
  "payday links survive renaming and reopen after removal (legacy %s)",
  async (legacy) => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
    const owner = t.withIdentity(testIdentity("owner"));
    const read = () => owner.query(api.bills.view, { limit: 10 });
    await owner.mutation(api.bills.openAccount, { balance: 1000n, bills: [] });
    const deposit = { key: "2025-01-1", expected: "2025-01-15", date: "2025-01-10", amount: 900n };
    await owner.mutation(api.bills.updatePayday, deposit);
    const id = (await read())!.activity.find((row) => row.paydayKey)!._id;
    if (legacy)
      await t.run((ctx) => ctx.db.patch(id, { revision: undefined, paydayKey: undefined }));
    await owner.mutation(api.bills.revisePosted, {
      id,
      revision: 0,
      changes: { name: "January", amount: 500n, notes: "", date: "2025-01-11" },
    });
    expect(await read()).toMatchObject({
      balance: 1500n,
      funding: { records: [{ amount: 500n }] },
    });
    await owner.mutation(api.bills.revisePosted, { id, revision: 1, changes: null });
    expect((await read())?.balance).toBe(1000n);
    await owner.mutation(api.bills.updatePayday, deposit);
    expect((await read())?.balance).toBe(1900n);
  },
);
