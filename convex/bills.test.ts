/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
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
