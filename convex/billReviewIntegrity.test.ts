/// <reference types="vite-plus/client" />
import { convexTest } from "convex-test";
import type { FunctionArgs } from "convex/server";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import { insertHousehold, testIdentity } from "./test_utils/seed";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.useRealTimers();
});

type Review = FunctionArgs<typeof api.billMigration.submitProvisionalReview>;

/** A household in review on 2026-03-10, with past-due series and three unlinked holds. */
async function inReview() {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 2, 10, 16));
  const t = convexTest(schema, modules);
  const { householdId } = await t.run((ctx) => insertHousehold(ctx, { owner: "owner" }));
  const owner = t.withIdentity(testIdentity("owner"));
  await owner.mutation(api.bills.openAccount, { balance: 10_000n, bills: [] });
  const ids = await t.run(async (ctx) => {
    const plan = (
      name: string,
      amount: bigint,
      date: string,
      frequency: "Never" | "Monthly" = "Monthly",
    ) =>
      ctx.db.insert("billPlans", {
        householdId,
        name,
        notes: "",
        amount,
        date,
        frequency,
        payday: false,
        month: date.slice(0, 7),
        anchor: Number(date.slice(-2)),
        revision: 0,
      });
    const hold = (name: string) =>
      ctx.db.insert("billPending", { householdId, name, date: "2026-03-09", amount: -300n });
    return {
      power: await plan("Power", -300n, "2026-01-20"),
      water: await plan("Water", -400n, "2026-04-05"),
      repair: await plan("Repair", -900n, "2026-02-01", "Never"),
      first: await hold("First hold"),
      second: await hold("Second hold"),
      third: await ctx.db.insert("billPending", {
        householdId,
        name: "Third hold",
        date: "2026-03-09",
        amount: -900n,
      }),
      payday: await ctx.db.insert("billPaydays", {
        householdId,
        key: "2026-02-2",
        date: "2026-02-27",
      }),
    };
  });
  await t.mutation(internal.billMigration.startMigration, { householdId });
  for (let batch = 0; batch < 12; batch++) {
    const result = await t.mutation(internal.billMigration.runMigrationBatch, { householdId });
    if (result.done) break;
  }
  const review = (args: Review) => owner.mutation(api.billMigration.submitProvisionalReview, args);
  const match = (sourceId: string, date: string, matchedSeriesId = ids.power) =>
    review({
      sourceKind: "pending",
      sourceId,
      decision: "match_pending_to_series",
      matchedSeriesId,
      verifiedStartSlot: date,
    });
  const start = (sourceId: string, verifiedStartSlot: string) =>
    review({ sourceKind: "plan", sourceId, decision: "confirm_start_slot", verifiedStartSlot });
  const keep = (sourceId: string) =>
    review({ sourceKind: "pending", sourceId, decision: "keep_pending_unmatched" });
  const excludePayday = () =>
    review({ sourceKind: "payday", sourceId: ids.payday, decision: "exclude_from_forecast" });
  const activate = () => t.mutation(internal.billMigration.activateRollout, { householdId });
  const view = async () => (await owner.query(api.bills.view, { limit: 100 }))!;
  const bill = async (name: string) => (await view()).plans.find((plan) => plan.name === name);
  const status = async () => (await owner.query(api.billMigration.getMigrationStatus, {}))!;
  return { t, owner, ids, review, match, start, keep, excludePayday, activate, view, bill, status };
}

test("a one-off cannot be moved later, which would hide the debt", async () => {
  const h = await inReview();
  await expect(h.start(h.ids.repair, "2026-02-02")).rejects.toThrow("one-off bill");
  await expect(h.start(h.ids.repair, "2026-05-01")).rejects.toThrow("one-off bill");
  await h.start(h.ids.repair, "2026-02-01");
  expect((await h.status()).verifiedCommitmentCents).toBe(1_300n);
});

test("matches run in order from the start and never share an occurrence", async () => {
  const h = await inReview();
  await h.start(h.ids.power, "2026-03-20");
  // Reversed order: the later occurrence has to wait for the earlier one.
  await expect(h.match(h.ids.second, "2026-04-20")).rejects.toThrow("earliest unpaid");
  await h.match(h.ids.first, "2026-03-20");
  await expect(h.match(h.ids.second, "2026-03-20")).rejects.toThrow("already matches");
  await h.match(h.ids.second, "2026-04-20");
  await h.keep(h.ids.third);
  await h.start(h.ids.repair, "2026-02-01");
  await h.excludePayday();

  // Matched holds add nothing on top of their series; the unmatched one is counted.
  expect(await h.status()).toMatchObject({
    verifiedCommitmentCents: 300n + 400n + 900n + 900n,
    unresolvedProvisionalCount: 0,
    readyToActivate: true,
  });

  await h.activate();
  // March and April are both covered, so May is the next one reserved.
  expect(await h.bill("Power")).toMatchObject({ date: "2026-05-20", slot: 4 });
  const view = await h.view();
  expect(view.balance).toBe(10_000n);
  // The excluded payday reads as a zero deposit, never as money received.
  expect(view.funding.records).toEqual([{ key: "2026-02-2", date: "2026-02-27", amount: 0n }]);
});

type Harness = Awaited<ReturnType<typeof inReview>>;

let requests = 0;
async function protect(h: Harness) {
  return { requestId: `r${requests++}`, accountVersion: (await h.view()).accountVersion! };
}
const settle = async (h: Harness, id: "first" | "second", postedOn: string | null) =>
  h.owner.mutation(api.bills.settlePending, {
    protect: await protect(h),
    id: h.ids[id],
    postedOn,
  });
/** Every unresolved Power occurrence the forecast reads, oldest first. */
const power = async (h: Harness) =>
  (await h.view()).plans
    .filter((plan) => plan.name === "Power")
    .map(({ date, frequency }) => `${date} ${frequency}`)
    .sort();

/** Active, with the March and April occurrences of Power covered by holds. */
async function twoMatched() {
  const h = await inReview();
  await h.start(h.ids.power, "2026-03-20");
  await h.match(h.ids.first, "2026-03-20");
  await h.match(h.ids.second, "2026-04-20");
  await h.keep(h.ids.third);
  await h.start(h.ids.repair, "2026-02-01");
  await h.excludePayday();
  await h.activate();
  return h;
}

for (const [released, kept, owed] of [
  ["first", "second", "2026-03-20"],
  ["second", "first", "2026-04-20"],
] as const) {
  test(`releasing the ${released} hold first keeps the other occurrence reserved once`, async () => {
    const h = await twoMatched();
    await settle(h, released, null);
    expect(await power(h)).toEqual([`${owed} Never`, "2026-05-20 Monthly"]);
    await settle(h, kept, null);
    expect(await power(h)).toEqual(["2026-03-20 Never", "2026-04-20 Never", "2026-05-20 Monthly"]);
  });
}
