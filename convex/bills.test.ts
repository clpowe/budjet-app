/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { defaultPaydays, paydayDate } from "../shared/utils/paydays";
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

test("a correction whose delta overflows int64 rolls back the balance", async () => {
  const t = convexTest(schema, modules);
  await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  const previous = -(2n ** 63n);
  await owner.mutation(api.bills.openAccount, { balance: previous, bills: [] });
  await expect(owner.mutation(api.bills.correctBalance, { previous, balance: 0n })).rejects.toThrow(
    "does not fit into a 64-bit signed integer",
  );
  expect(await owner.query(api.bills.view, { limit: 10 })).toMatchObject({
    balance: previous,
    activity: [{ name: "Opening balance", amount: previous }],
  });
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

test("plans and posted revisions share pre-trim text limits and keep their own errors", async () => {
  const t = convexTest(schema, modules);
  await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  await owner.mutation(api.bills.openAccount, { balance: 1000n, bills: [] });
  const read = () => owner.query(api.bills.view, { limit: 10 });
  const entry = { name: " " + "a".repeat(99), notes: " ".repeat(500), date: "2025-01-01" };
  const opening = (await read())!.activity[0]!;
  const save = (fields: typeof entry) =>
    owner.mutation(api.bills.change, {
      action: {
        type: "save",
        posted: false,
        plan: { ...fields, amount: -50n, frequency: "Monthly", payday: false },
      },
    });
  const revise = (fields: typeof entry) =>
    owner.mutation(api.bills.revisePosted, {
      id: opening._id,
      revision: opening.revision ?? 0,
      changes: { ...fields, amount: opening.amount },
    });
  for (const fields of [
    { ...entry, name: " " },
    { ...entry, name: entry.name + " " },
    { ...entry, notes: entry.notes + " " },
  ]) {
    await expect(save(fields)).rejects.toThrow("Invalid bill");
    await expect(revise(fields)).rejects.toThrow("Invalid transaction");
  }
  await save(entry);
  await revise(entry);
  const savedText = { name: entry.name.trim(), notes: entry.notes };
  expect(await read()).toMatchObject({ plans: [savedText], activity: [savedText] });
});

test("opening and saving plans accept 500 plans but reject further additions atomically", async () => {
  const t = convexTest(schema, modules);
  await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  const entry = { name: "Utility", notes: "", date: "2025-01-01", amount: -200n };
  const bills = Array.from({ length: 500 }, () => ({ ...entry, paid: false }));
  const opening = { balance: 1000n, bills };
  await expect(
    owner.mutation(api.bills.openAccount, { ...opening, bills: [...bills, bills[0]!] }),
  ).rejects.toThrow("Cannot open account");
  await owner.mutation(api.bills.openAccount, opening);
  const read = () => owner.query(api.bills.view, { limit: 10 });
  const full = await read();
  expect(full?.plans).toHaveLength(500);
  const plan = { ...entry, frequency: "Monthly" as const, payday: false };
  await expect(
    owner.mutation(api.bills.change, { action: { type: "save", plan, posted: true } }),
  ).rejects.toThrow("Too many plans");
  expect(await read()).toEqual(full);

  const first = full!.plans[0]!;
  const ref = { id: first._id, revision: first.revision };
  await owner.mutation(api.bills.change, { action: { type: "cancel", ref } });
  await owner.mutation(api.bills.change, { action: { type: "save", plan, posted: false } });
  expect((await read())?.plans).toHaveLength(500);
});

test("view accepts 500 pending entries and 2400 paydays and detects each overflow", async () => {
  const t = convexTest(schema, modules);
  const { householdId } = await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  await owner.mutation(api.bills.openAccount, { balance: 1000n, bills: [] });
  const hold = { householdId, name: "Hold", date: "2025-01-01", amount: -1n };
  await t.run(async (ctx) => {
    for (let i = 0; i < 500; i++) await ctx.db.insert("billPending", hold);
    for (let i = 0; i < 2400; i++) {
      const year = 2000 + Math.floor(i / 24);
      const month = String(1 + (Math.floor(i / 2) % 12)).padStart(2, "0");
      const period = (i % 2) + 1;
      await ctx.db.insert("billPaydays", {
        householdId,
        key: `${year}-${month}-${period}`,
        date: `${year}-${month}-${period === 1 ? "15" : "28"}`,
      });
    }
  });
  const read = () => owner.query(api.bills.view, { limit: 10 });
  const view = await read();
  expect(view?.pending).toHaveLength(500);
  expect(view?.funding.records).toHaveLength(2400);
  const extraHold = await t.run((ctx) => ctx.db.insert("billPending", hold));
  await expect(read()).rejects.toThrow("Too many pending entries");
  await t.run(async (ctx) => {
    await ctx.db.delete(extraHold);
    await ctx.db.insert("billPaydays", { householdId, key: "2100-01-1", date: "2100-01-15" });
  });
  await expect(read()).rejects.toThrow("Too many paydays");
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
  const settings = { first: 15, second: 31, adjust: false, cushion: 0n, deposit: 185_050n };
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

test("payday deposit defaults for older accounts and rejects amounts that are not positive", async () => {
  const t = convexTest(schema, modules);
  const { householdId } = await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  await owner.mutation(api.bills.openAccount, { balance: 5000n, bills: [] });
  const read = async () => (await owner.query(api.bills.view, { limit: 10 }))?.funding.preferences;
  expect((await read())?.deposit).toBe(270_000n);

  // Settings saved before the deposit became configurable have no deposit field.
  const older = { first: 10, second: 28, adjust: false, cushion: 500n };
  await t.run(async (ctx) => {
    const account = await ctx.db
      .query("billAccounts")
      .withIndex("by_household", (q) => q.eq("householdId", householdId))
      .unique();
    await ctx.db.patch("billAccounts", account!._id, { preferences: older });
  });
  expect(await read()).toEqual({ ...older, deposit: 270_000n });

  for (const deposit of [0n, -1n])
    await expect(
      owner.mutation(api.bills.preferences, { settings: { ...older, deposit } }),
    ).rejects.toThrow("Invalid payday settings");
  expect(await read()).toEqual({ ...older, deposit: 270_000n });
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
    const key = "2025-01-1";
    const scheduled = "2025-01-14";
    await owner.mutation(api.bills.updatePayday, { key, expected: "2025-01-15", date: scheduled });
    const deposit = { key, expected: scheduled, date: "2025-01-10", amount: 900n };
    await owner.mutation(api.bills.updatePayday, deposit);
    const id = (await read())!.activity.find((row) => row.paydayKey)!._id;
    if (legacy) {
      await t.run((ctx) =>
        ctx.db.patch(id, { revision: undefined, paydayKey: undefined, amount: 901n }),
      );
      expect((await read())?.activity.find((row) => row._id === id)?.paydayKey).toBeUndefined();
      await t.run((ctx) => ctx.db.patch(id, { amount: deposit.amount }));
    }
    expect((await read())?.activity.find((row) => row._id === id)?.paydayKey).toBe(deposit.key);
    if (legacy) expect((await t.run((ctx) => ctx.db.get(id)))?.paydayKey).toBeUndefined();
    await owner.mutation(api.bills.revisePosted, {
      id,
      revision: 0,
      changes: { name: "January", amount: 500n, notes: "", date: "2025-01-11" },
    });
    expect(await read()).toMatchObject({
      balance: 1500n,
      funding: { records: [{ amount: 500n }] },
    });
    expect((await t.run((ctx) => ctx.db.get(id)))?.paydayKey).toBe(deposit.key);
    await owner.mutation(api.bills.revisePosted, { id, revision: 1, changes: null });
    expect(await read()).toMatchObject({
      balance: 1000n,
      funding: { records: [{ key, date: scheduled }] },
    });
    await owner.mutation(api.bills.updatePayday, deposit);
    expect((await read())?.balance).toBe(1900n);
  },
);

test("keeps 20xx and calendar date checks while allowing future schedules and payday overrides", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 2, 10, 16));

  const t = convexTest(schema, modules);
  const { householdId } = await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  const read = () => owner.query(api.bills.view, { limit: 20 });

  await owner.mutation(api.bills.openAccount, {
    balance: 20_000n,
    bills: [{ name: "Annual domain", date: "2027-06-15", amount: -1_500n, notes: "", paid: false }],
  });

  // Valid future schedule save (not posted) is allowed.
  await owner.mutation(api.bills.change, {
    action: {
      type: "save",
      posted: false,
      plan: {
        name: "Future insurance",
        notes: "",
        amount: -8_000n,
        date: "2027-07-01",
        frequency: "Monthly",
        payday: false,
      },
    },
  });

  // Valid future payday date override (no deposit amount) is allowed.
  await owner.mutation(api.bills.updatePayday, {
    key: "2027-08-1",
    expected: "2027-08-13",
    date: "2027-08-12",
  });

  const view = await read();
  expect(view?.plans.map((p) => [p.name, p.date])).toEqual([
    ["Annual domain", "2027-06-15"],
    ["Future insurance", "2027-07-01"],
  ]);
  expect(view?.funding.records).toEqual([{ key: "2027-08-1", date: "2027-08-12" }]);

  // Non-20xx dates and invalid calendar dates are rejected on schedules, confirmations, holds, paydays, and revisions.
  const plan = view!.plans[0]!;
  const postedId = view!.activity[0]!._id;
  const pendingId = await t.run((ctx) =>
    ctx.db.insert("billPending", {
      householdId,
      name: "Hold",
      date: "2026-03-10",
      amount: -500n,
    }),
  );

  for (const [badDate, expectedError] of [
    ["1999-12-31", "Invalid date"],
    ["2026-3-10", "Invalid date"],
    ["2026-02-29", "Local date is invalid"],
    ["2026-02-30", "Local date is invalid"],
  ] as const) {
    await expect(
      owner.mutation(api.bills.change, {
        action: {
          type: "save",
          posted: false,
          plan: {
            name: "Bad schedule",
            notes: "",
            amount: -100n,
            date: badDate,
            frequency: "Monthly",
            payday: false,
          },
        },
      }),
    ).rejects.toThrow(expectedError);

    await expect(
      owner.mutation(api.bills.change, {
        action: {
          type: "confirm",
          ref: { id: plan._id, revision: plan.revision },
          amount: 1_500n,
          date: badDate,
        },
      }),
    ).rejects.toThrow(expectedError);

    await expect(
      owner.mutation(api.bills.settlePending, { id: pendingId, postedOn: badDate }),
    ).rejects.toThrow(expectedError);

    await expect(
      owner.mutation(api.bills.updatePayday, {
        key: "2026-03-1",
        expected: "2026-03-13",
        date: badDate,
      }),
    ).rejects.toThrow(expectedError);

    await expect(
      owner.mutation(api.bills.revisePosted, {
        id: postedId,
        revision: 0,
        changes: { name: "Opening balance", notes: "", amount: 20_000n, date: badDate },
      }),
    ).rejects.toThrow(expectedError);
  }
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

// The database ignores matching system fields on replace, so inspect what is sent.
function recordReplacements() {
  type Syscall = (op: string, args: string) => Promise<string>;
  const { Convex } = globalThis as unknown as { Convex: { asyncSyscall: unknown } };
  // convex-test exposes the syscall of the running function through a getter.
  const getter = Object.getOwnPropertyDescriptor(Convex, "asyncSyscall")!;
  const written: object[] = [];
  vi.spyOn(Convex, "asyncSyscall", "get").mockImplementation(() => {
    const syscall = getter.get!.call(Convex) as Syscall;
    return (op: string, args: string) => {
      if (op === "1.0/replace") written.push((JSON.parse(args) as { value: object }).value);
      return syscall(op, args);
    };
  });
  return written;
}

test("plan replacements keep schedules intact and never write system fields", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 2, 10, 16));

  const t = convexTest(schema, modules);
  const { householdId } = await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  const read = () => owner.query(api.bills.view, { limit: 20 });
  await owner.mutation(api.bills.openAccount, { balance: 10_000n, bills: [] });

  const base = { name: "Rent", notes: "", amount: -100n, payday: false };
  const full = {
    ...base,
    date: "2026-01-15",
    frequency: "Twice monthly" as const,
    secondDay: 31,
    period: 2 as const,
    reimbursement: false,
  };
  await owner.mutation(api.bills.change, {
    action: { type: "save", posted: false, plan: full },
  });
  const created = (await read())!.plans[0]!;
  const ref = (revision: number) => ({ id: created._id, revision });
  const written = recordReplacements();

  await owner.mutation(api.bills.change, {
    action: { type: "confirm", ref: ref(0), amount: 100n, date: "2026-01-15" },
  });
  expect((await read())!.plans).toStrictEqual([{ ...created, date: "2026-01-31", revision: 1 }]);

  await owner.mutation(api.bills.change, { action: { type: "skip", ref: ref(1) } });
  expect((await read())!.plans).toStrictEqual([
    { ...created, date: "2026-02-15", month: "2026-02", revision: 2 },
  ]);
  await expect(
    owner.mutation(api.bills.change, { action: { type: "skip", ref: ref(1) } }),
  ).rejects.toThrow("Bill changed");

  // Editing replaces the whole plan, so omitted optional fields are cleared.
  await owner.mutation(api.bills.change, {
    action: {
      type: "save",
      posted: false,
      ref: ref(2),
      plan: { ...base, name: " Lease ", date: "2026-02-15", frequency: "Monthly" },
    },
  });
  expect((await read())!.plans).toStrictEqual([
    {
      _id: created._id,
      _creationTime: created._creationTime,
      householdId,
      ...base,
      name: "Lease",
      date: "2026-02-15",
      frequency: "Monthly",
      month: "2026-02",
      anchor: 15,
      revision: 3,
    },
  ]);

  expect(written).toHaveLength(3);
  for (const value of written) {
    expect(value).toHaveProperty("householdId", householdId);
    expect(value).not.toHaveProperty("_id");
    expect(value).not.toHaveProperty("_creationTime");
  }

  await owner.mutation(api.bills.change, { action: { type: "cancel", ref: ref(3) } });
  expect((await read())!.plans).toEqual([]);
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

test("funding since uses the time zone in effect when the account was created", async () => {
  vi.useFakeTimers();
  // The pending zone took effect before the account existed, but nothing promotes it into `timeZone`.
  const cutover = Date.UTC(2026, 2, 10);
  // 2026-03-11T03:00Z is still 2026-03-10 in America/New_York but already 2026-03-11 in UTC.
  vi.setSystemTime(Date.UTC(2026, 2, 11, 3));

  const t = convexTest(schema, modules);
  await t.run((ctx) =>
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
  await owner.mutation(api.bills.openAccount, { balance: 10_000n, bills: [] });

  const view = await owner.query(api.bills.view, { limit: 20 });
  expect(view?.funding.since).toBe("2026-03-11");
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

test("finished and cancelled series keep their ID, history and no forecast row", async () => {
  const h = await protectedHousehold();
  const once = await h.create({ frequency: "Never" as never });
  await h.owner.mutation(api.bills.change, {
    protect: await h.protect(),
    action: { type: "skip", ref: { id: once._id, revision: 0 } },
  });
  const repeating = await h.create();
  await h.owner.mutation(api.bills.change, {
    protect: await h.protect(),
    action: { type: "cancel", ref: await h.ref() },
  });
  const view = await h.read();
  expect(view.plans).toEqual([]);
  expect(view.balance).toBe(10_000n);
  expect((await h.dump()).plans.map((plan) => [plan._id, plan.closed])).toEqual([
    [once._id, true],
    [repeating._id, true],
  ]);
  const skip = view.activity.find((row) => row.actionType === "skip")!;
  expect(skip).toMatchObject({ amount: 0n, impact: 0n, faceAmount: -1_000n, slot: 0 });
  expect(skip.snapshot).toMatchObject({ date: "2026-01-31", revision: 0, slot: 0 });
  expect(view.activity.find((row) => row.actionType === "cancel")).toMatchObject({
    planId: repeating._id,
    amount: 0n,
  });
  await expect(
    h.owner.mutation(api.bills.change, {
      protect: await h.protect(),
      action: { type: "skip", ref: { id: once._id, revision: 1 } },
    }),
  ).rejects.toThrow("Bill changed");
});

type Protected = Awaited<ReturnType<typeof protectedHousehold>>;

async function saveSlot(
  h: Protected,
  scope: "this" | "following" | "all",
  slot: number,
  plan: Partial<typeof monthly> = {},
) {
  await h.owner.mutation(api.bills.change, {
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
}

async function confirmOldest(h: Protected) {
  await h.owner.mutation(api.bills.change, {
    protect: await h.protect(),
    action: { type: "confirm", ref: await h.ref(), amount: 1_000n, date: "2026-03-10" },
  });
}

async function correct(h: Protected, previous: bigint, balance: bigint) {
  await h.owner.mutation(api.bills.correctBalance, {
    protect: await h.protect(),
    previous,
    balance,
  });
}

const reviewOf = (h: Protected) => h.owner.query(api.bills.checkpointReview, {});

test("editing all unresolved from a later slot keeps the oldest date and anchor", async () => {
  const h = await protectedHousehold();
  await h.create();
  await saveSlot(h, "all", 2, { date: "2026-03-31", amount: -1_100n });
  expect((await h.read()).plans[0]).toMatchObject({
    slot: 0,
    date: "2026-01-31",
    month: "2026-01",
    anchor: 31,
    amount: -1_100n,
  });
  const before = await h.dump();
  await expect(saveSlot(h, "all", 2, { date: "2026-03-15" })).rejects.toThrow("oldest unpaid bill");
  expect(await h.dump()).toEqual(before);
});

test("checkpoint review finds due slots behind a postponed one and slots moved earlier", async () => {
  const h = await protectedHousehold();
  const plan = await h.create();
  await saveSlot(h, "this", 0, { date: "2026-04-15" });
  await saveSlot(h, "this", 3, { date: "2026-03-05" });
  await correct(h, 10_000n, 9_000n);
  const review = (await reviewOf(h))!;
  expect(review.incomplete).toBe(false);
  expect(review.unresolved).toMatchObject([
    { planId: plan._id, slot: 1, date: "2026-02-28", originalDate: "2026-02-28" },
    { planId: plan._id, slot: 3, date: "2026-03-05", originalDate: "2026-04-30" },
  ]);
});

test("checkpoint review says when a long backlog is cut off", async () => {
  const h = await protectedHousehold();
  await h.create({ date: "2000-01-31" });
  await correct(h, 10_000n, 9_000n);
  const review = (await reviewOf(h))!;
  expect(review.incomplete).toBe(true);
  expect(review.unresolved).toHaveLength(120);
  expect(review.unresolved.at(-1)).toMatchObject({ slot: 119, more: true });
});

test("the oldest slot keeps its original date through an edit and its resolution", async () => {
  const h = await protectedHousehold();
  await h.create();
  await saveSlot(h, "following", 0, { date: "2026-03-20" });
  expect((await h.read()).plans[0]).toMatchObject({
    date: "2026-03-20",
    originalDate: "2026-01-31",
  });
  await confirmOldest(h);
  const view = await h.read();
  expect(view.activity.find((row) => row.actionType === "payment")).toMatchObject({
    originalDate: "2026-01-31",
    dueDate: "2026-03-20",
  });
  // The next slot follows the new day, but keeps the date it was first scheduled on.
  expect(view.plans[0]).toMatchObject({
    slot: 1,
    date: "2026-04-20",
    originalDate: "2026-02-28",
  });
});

test("a moved later slot keeps its original date when promoted and edited again", async () => {
  const h = await protectedHousehold();
  await h.create();
  await saveSlot(h, "following", 1, { date: "2026-03-05" });
  await confirmOldest(h);
  expect((await h.read()).plans[0]).toMatchObject({
    slot: 1,
    date: "2026-03-05",
    originalDate: "2026-02-28",
  });
  await saveSlot(h, "all", 1, { date: "2026-03-05", amount: -1_000n, name: "Lease" });
  await confirmOldest(h);
  const paid = (await h.read()).activity.filter((row) => row.actionType === "payment");
  expect(paid.find((row) => row.slot === 1)).toMatchObject({ originalDate: "2026-02-28" });
});

test("future due dates do not bury later corrections in activity", async () => {
  const h = await protectedHousehold();
  await h.create({ date: "2026-06-30" });
  await saveSlot(h, "following", 0, { date: "2026-07-31" });
  await correct(h, 10_000n, 9_000n);
  const view = (await h.owner.query(api.bills.view, { limit: 2 }))!;
  expect(view.activity.map((row) => [row.actionType, row.date, row.dueDate])).toEqual([
    ["balance_correction", "2026-03-10", undefined],
    ["edit", "2026-03-10", "2026-07-31"],
  ]);
  expect((await h.read()).activity.find((row) => row.actionType === "create")).toMatchObject({
    date: "2026-03-10",
    dueDate: "2026-06-30",
    originalDate: "2026-06-30",
  });
});

test("the exception cap is enforced before a series becomes unreadable", async () => {
  const h = await protectedHousehold();
  const plan = await h.create();
  await h.t.run(async (ctx) => {
    for (let slot = 1; slot <= 200; slot++)
      await ctx.db.insert("billExceptions", {
        householdId: h.householdId,
        planId: plan._id,
        slot,
        kind: "this",
        originalDate: "2026-02-28",
        facts: { ...monthly, month: "2026-01", anchor: 31 },
      });
  });
  await expect(saveSlot(h, "this", 201)).rejects.toThrow("Too many exceptions");
  await expect(saveSlot(h, "following", 201)).rejects.toThrow("Too many exceptions");
  await saveSlot(h, "this", 200, { amount: -1_200n });
  expect((await h.read()).exceptions).toHaveLength(200);
});

test("clearing a later slot's date keeps its month", async () => {
  const h = await protectedHousehold();
  await h.create({ date: "2026-03-31" });
  await saveSlot(h, "following", 3, { date: "" });
  expect((await h.read()).exceptions).toMatchObject([
    { slot: 3, facts: { date: "", month: "2026-06", anchor: 31 } },
  ]);
});

test("checkpoint review follows revised and reversed balance corrections", async () => {
  const h = await protectedHousehold();
  await correct(h, 10_000n, 8_000n);
  await correct(h, 8_000n, 9_000n);
  const latest = (await reviewOf(h))!.checkpoint;
  const revise = async (id: typeof latest.activityId, revision: number, amount: bigint | null) =>
    h.owner.mutation(api.bills.revisePosted, {
      protect: await h.protect(),
      id,
      revision,
      changes:
        amount === null
          ? null
          : { name: "Balance correction", notes: "", amount, date: "2026-03-10" },
    });

  await revise(latest.activityId, 0, 500n);
  expect((await reviewOf(h))!.checkpoint).toMatchObject({
    activityId: latest.activityId,
    previous: 8_000n,
    balance: 8_500n,
  });
  await revise(latest.activityId, 1, null);
  const earlier = (await reviewOf(h))!.checkpoint;
  expect(earlier).toMatchObject({ previous: 10_000n, balance: 8_000n });
  await revise(earlier.activityId, 0, null);
  expect(await reviewOf(h)).toBeNull();
  // The recorded checkpoints and their links are left as they were.
  expect((await h.dump()).checkpoints.map((row) => row.balance)).toEqual([8_000n, 9_000n]);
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

test("opening an account on the protected writer is deduplicated", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    const { householdId } = await insertHousehold(ctx, { owner: "owner" });
    await ctx.db.insert("billRollouts", { householdId, status: "active" });
  });
  const owner = t.withIdentity(testIdentity("owner"));
  const args = {
    balance: 900n,
    bills: [{ name: "Water", date: "2025-01-01", amount: -100n, notes: "", paid: true }],
  };
  await expect(owner.mutation(api.bills.openAccount, args)).rejects.toThrow("Refresh");
  const protect = { requestId: "open", accountVersion: 0 };
  await owner.mutation(api.bills.openAccount, { ...args, protect });
  await owner.mutation(api.bills.openAccount, { ...args, protect });
  const view = (await owner.query(api.bills.view, { limit: 10 }))!;
  expect(view).toMatchObject({ balance: 900n, accountVersion: 1, plans: [{ slot: 1 }] });
  expect(view.activity).toHaveLength(2);
  expect(view.activity.find((row) => row.included)).toMatchObject({
    actionType: "imported_payment",
    impact: 0n,
    planId: view.plans[0]!._id,
    slot: 0,
  });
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

test("pending releases and posts keep the ledger and balance impact apart", async () => {
  const h = await protectedHousehold();
  const posted = await h.hold(-300n);
  const released = await h.hold(-200n);
  await h.t.run(async (ctx) => {
    const account = (await ctx.db
      .query("billAccounts")
      .withIndex("by_household", (q) => q.eq("householdId", h.householdId))
      .unique())!;
    await ctx.db.patch("billAccounts", account._id, { balance: 9_500n });
  });
  for (const [id, postedOn] of [
    [posted, "2026-03-09"],
    [released, null],
  ] as const)
    await h.owner.mutation(api.bills.settlePending, { protect: await h.protect(), id, postedOn });
  const view = await h.read();
  expect(view).toMatchObject({ balance: 9_700n, postedBalance: 9_700n, pending: [] });
  expect(view.activity.find((row) => row.actionType === "pending_post")).toMatchObject({
    amount: -300n,
    impact: 0n,
    pendingId: posted,
  });
  expect(view.activity.find((row) => row.actionType === "pending_release")).toMatchObject({
    amount: 0n,
    impact: 200n,
    faceAmount: -200n,
    pendingId: released,
  });
});

test("a manual correction is a checkpoint that lists unpaid bills without resolving them", async () => {
  const h = await protectedHousehold();
  expect(await h.owner.query(api.bills.checkpointReview, {})).toBeNull();
  const late = await h.create();
  await h.create({ name: "Later", date: "2026-03-11" });
  await h.create({ name: "Salary", amount: 4_000n, date: "2026-03-01" });
  const pendingId = await h.hold();
  const before = await h.dump();
  await h.partner.mutation(api.bills.correctBalance, {
    protect: await h.protect(),
    previous: 10_000n,
    balance: 1n,
  });
  const review = (await h.owner.query(api.bills.checkpointReview, {}))!;
  expect(review.checkpoint).toMatchObject({
    previous: 10_000n,
    balance: 1n,
    date: "2026-03-10",
    accountVersion: (await h.read()).accountVersion,
  });
  expect(review.incomplete).toBe(false);
  expect(review.unresolved).toMatchObject([
    { planId: late._id, slot: 0, date: "2026-01-31", amount: -1_000n, more: true },
    { planId: late._id, slot: 1, date: "2026-02-28", amount: -1_000n, more: false },
  ]);
  expect(review.pending).toEqual([pendingId]);
  const after = await h.dump();
  expect(after.plans).toEqual(before.plans);
  expect(after.pending).toEqual(before.pending);
  expect((await h.t.run((ctx) => ctx.db.get(review.checkpoint.activityId)))!).toMatchObject({
    actionType: "balance_correction",
    impact: -9_999n,
  });
  expect(await h.other.query(api.bills.checkpointReview, {})).toBeNull();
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

test("active reads apply review decisions without rewriting legacy rows", async () => {
  const h = await reviewedHousehold();
  const view = await h.read();
  expect(view.plans.map((plan) => plan.name).sort()).toEqual(["Insurance", "Rent", "Work refund"]);
  // No January or February rent is owed, and the held payment covers March insurance.
  expect(await h.bill("Rent")).toMatchObject({ date: "2026-03-31", slot: 2 });
  expect(await h.bill("Insurance")).toMatchObject({ date: "2026-04-20", slot: 1 });
  expect(await h.bill("Work refund")).toMatchObject({ reimbursement: true });
  expect(view.funding.records).toEqual(
    expect.arrayContaining([
      { key: "2026-02-2", date: "2026-02-27", amount: 0n },
      { key: "2026-03-1", date: "2026-03-05", amount: 1_500n },
    ]),
  );
  expect(view.activity.find((item) => item._id === h.ids.deposit)?.paydayKey).toBe("2026-03-1");
  expect(await h.rows()).toEqual(h.before);
  await expect(
    h.owner.mutation(api.bills.updatePayday, {
      protect: await h.protect(),
      key: "2026-03-1",
      expected: "2026-03-06",
      date: "2026-03-06",
      amount: 1_500n,
    }),
  ).rejects.toThrow("Payday changed");
  await expect(
    h.owner.mutation(api.bills.change, {
      protect: await h.protect(),
      action: { type: "skip", ref: { id: h.ids.gym, revision: 0 } },
    }),
  ).rejects.toThrow("Bill not found");
});

test("the first protected write adopts the reviewed start once, or not at all", async () => {
  const h = await reviewedHousehold();
  const args = {
    protect: await h.protect(),
    action: {
      type: "confirm" as const,
      ref: await h.ref("Rent"),
      amount: 1_000n,
      date: "2026-03-10",
    },
  };
  const untouched = await h.rows();
  const failure = failWrites("billRequests");
  await expect(h.owner.mutation(api.bills.change, args)).rejects.toThrow("Injected failure");
  failure.mockRestore();
  expect(await h.rows()).toEqual(untouched);

  await h.owner.mutation(api.bills.change, args);
  await h.owner.mutation(api.bills.change, args);
  expect(await h.bill("Rent")).toMatchObject({ date: "2026-04-30", slot: 3 });
  expect((await h.read()).balance).toBe(9_000n);
  const paid = (await h.read()).activity.filter((item) => item.actionType === "payment");
  expect(paid).toMatchObject([{ slot: 2, originalDate: "2026-03-31", amount: -1_000n }]);
});

test("a later edit supersedes the reviewed start", async () => {
  const h = await reviewedHousehold();
  const { _id, revision, slot, ...plan } = await h.bill("Rent");
  await h.owner.mutation(api.bills.change, {
    protect: await h.protect(),
    action: {
      type: "save",
      ref: { id: _id, revision, slot },
      posted: false,
      plan: {
        name: plan.name,
        notes: plan.notes,
        amount: plan.amount,
        date: "2026-03-15",
        frequency: plan.frequency,
        payday: plan.payday,
      },
    },
  });
  expect(await h.bill("Rent")).toMatchObject({ date: "2026-03-15", slot: 2 });
});

test("checkpoint review and a paused household read the reviewed schedule", async () => {
  const h = await reviewedHousehold();
  vi.setSystemTime(Date.UTC(2026, 3, 25, 16));
  await h.owner.mutation(api.bills.correctBalance, {
    protect: await h.protect(),
    previous: 10_000n,
    balance: 9_000n,
  });
  const review = (await h.owner.query(api.bills.checkpointReview, {}))!;
  expect(review.unresolved.map(({ name, date }) => [name, date])).toEqual([
    ["Rent", "2026-03-31"],
    ["Insurance", "2026-04-20"],
  ]);
  const active = await h.read();
  await h.t.mutation(internal.billMigration.pauseRollout, {
    householdId: h.householdId,
    reason: "Check totals",
  });
  const paused = await h.read();
  expect(paused).toMatchObject({ rollout: "paused", balance: 9_000n });
  expect(paused.plans).toEqual(active.plans);
  expect(await h.owner.query(api.bills.checkpointReview, {})).toEqual(review);
});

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

test("legacy households keep the old rows, gain a version and may opt into protection", async () => {
  const t = convexTest(schema, modules);
  await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  await owner.mutation(api.bills.openAccount, { balance: 100n, bills: [] });
  const protect = { requestId: "once", accountVersion: 1 };
  const args = { protect, previous: 100n, balance: 50n };
  await owner.mutation(api.bills.correctBalance, args);
  await owner.mutation(api.bills.correctBalance, args);
  const view = (await owner.query(api.bills.view, { limit: 10 }))!;
  expect(view).toMatchObject({ balance: 50n, accountVersion: 2, rollout: "legacy" });
  expect(view.activity).toHaveLength(2);
  expect(view.activity[0]).not.toHaveProperty("actionType");
  expect(await owner.query(api.bills.checkpointReview, {})).toBeNull();
  await expect(
    owner.mutation(api.bills.change, {
      action: { type: "save", posted: false, scope: "this", plan: monthly },
    }),
  ).rejects.toThrow("Edit scopes are not available yet");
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

test("a release is refused when the record of the covered occurrence is missing", async () => {
  const h = await reviewedHousehold("2026-03-20");
  await editInsurance(h);
  await h.t.run(async (ctx) => {
    for (const row of await ctx.db.query("billActivity").collect())
      if (row.pendingId === h.ids.hold) await ctx.db.delete("billActivity", row._id);
  });
  const before = await h.rows();
  await expect(
    h.owner.mutation(api.bills.settlePending, {
      protect: await h.protect(),
      id: h.ids.hold,
      postedOn: null,
    }),
  ).rejects.toThrow("Covered payment record not found");
  expect(await h.rows()).toEqual(before);
});

test("moving a payday back does not bring its review decision back", async () => {
  const h = await reviewedHousehold();
  // Made well after the payday's own month.
  vi.setSystemTime(Date.UTC(2026, 3, 25, 16));
  for (const [expected, date] of [
    ["2026-02-27", "2026-02-25"],
    ["2026-02-25", "2026-02-27"],
  ] as const)
    await h.owner.mutation(api.bills.updatePayday, {
      protect: await h.protect(),
      key: "2026-02-2",
      expected,
      date,
    });
  expect((await h.read()).funding.records).toContainEqual({ key: "2026-02-2", date: "2026-02-27" });
});

test("payday moves are dated when made and do not bury later corrections", async () => {
  const h = await protectedHousehold();
  for (const key of ["2026-04-1", "2026-05-1"])
    await h.owner.mutation(api.bills.updatePayday, {
      protect: await h.protect(),
      key,
      expected: paydayDate(key, defaultPaydays),
      date: key.slice(0, 7) + "-08",
    });
  await correct(h, 10_000n, 9_000n);
  const view = (await h.owner.query(api.bills.view, { limit: 2 }))!;
  expect(view.activity.map((row) => [row.actionType, row.date, row.dueDate])).toEqual([
    ["balance_correction", "2026-03-10", undefined],
    ["payday_move", "2026-03-10", "2026-05-08"],
  ]);
});

/** Resolved occurrences as [slot, original date, due date], oldest first. */
async function payments(h: Protected) {
  return (await h.read()).activity
    .filter((row) => row.actionType === "payment")
    .map((row) => [row.slot, row.originalDate, row.dueDate])
    .sort((a, b) => Number(a[0]) - Number(b[0]));
}

test("a promoted slot keeps its own original date beside the edited one", async () => {
  const h = await protectedHousehold();
  await h.create();
  await saveSlot(h, "following", 0, { date: "2026-01-15" });
  await confirmOldest(h);
  expect((await h.read()).plans[0]).toMatchObject({
    slot: 1,
    date: "2026-02-15",
    originalDate: "2026-02-28",
  });
  await correct(h, 9_000n, 8_000n);
  expect((await reviewOf(h))!.unresolved).toMatchObject([
    { slot: 1, date: "2026-02-15", originalDate: "2026-02-28" },
  ]);
  await confirmOldest(h);
  expect(await payments(h)).toEqual([
    [0, "2026-01-31", "2026-01-15"],
    [1, "2026-02-28", "2026-02-15"],
  ]);
});

test.each(["all", "following"] as const)(
  "repeated edits, then %s, never move the original date of any later slot",
  async (scope) => {
    const h = await protectedHousehold();
    await h.create();
    await saveSlot(h, "following", 0, { date: "2026-01-15" });
    await saveSlot(h, scope, 0, { date: "2026-01-10" });
    await saveSlot(h, "following", 2, { date: "2026-03-05" });
    await confirmOldest(h);
    // Edited again after promotion.
    await saveSlot(h, scope, 1, { date: "2026-02-10", amount: -1_000n, name: "Lease" });
    for (let paid = 0; paid < 3; paid++) await confirmOldest(h);
    expect(await payments(h)).toEqual([
      [0, "2026-01-31", "2026-01-10"],
      [1, "2026-02-28", "2026-02-10"],
      // The second edit starts at the oldest slot, so it supersedes the later override.
      [2, "2026-03-31", "2026-03-10"],
      [3, "2026-04-30", "2026-04-10"],
    ]);
  },
);

test("a changed frequency keeps the original monthly dates of existing slots", async () => {
  const h = await protectedHousehold();
  await h.create();
  await saveSlot(h, "following", 0, { frequency: "Weekly" as never });
  await confirmOldest(h);
  await confirmOldest(h);
  expect(await payments(h)).toEqual([
    [0, "2026-01-31", "2026-01-31"],
    [1, "2026-02-28", "2026-02-07"],
  ]);
  expect((await h.read()).plans[0]).toMatchObject({
    slot: 2,
    date: "2026-02-14",
    originalDate: "2026-03-31",
  });
});

test("checkpoint review uses a revised correction date and names undated months", async () => {
  const h = await protectedHousehold();
  await h.create({ date: "" });
  await h.create({ date: "2026-03-05" });
  await correct(h, 10_000n, 9_000n);
  const review = (await reviewOf(h))!;
  expect(review.unresolved).toMatchObject([
    { date: "", month: "2026-03" },
    { date: "2026-03-05", month: "2026-03" },
  ]);
  await h.owner.mutation(api.bills.revisePosted, {
    protect: await h.protect(),
    id: review.checkpoint.activityId,
    revision: 0,
    changes: { name: "Balance correction", notes: "", amount: -1_000n, date: "2026-03-01" },
  });
  const revised = (await reviewOf(h))!;
  expect(revised.checkpoint.date).toBe("2026-03-01");
  expect(revised.unresolved).toMatchObject([{ date: "", month: "2026-03" }]);
});
