import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { flushPromises, mount } from "@vue/test-utils";
import { getFunctionName, type FunctionReference } from "convex/server";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { shallowRef } from "vue";
import {
  SpendingMonthsChart as MonthsChart,
  SpendingPaceChart as PaceChart,
  SpendingWeekChart as WeekChart,
} from "#components";

const results = vi.hoisted(() => ({}) as Record<string, unknown>);
mockNuxtImport("useConvexQuery", () => (query: FunctionReference<"query">) => ({
  data: shallowRef(results[getFunctionName(query)]),
  error: shallowRef(null),
}));

const budget = { allowanceCents: 5000n };
const entry = (localDate: string, amountCents: bigint) => ({ localDate, amountCents });

beforeEach(() => {
  for (const key of Object.keys(results)) delete results[key];
});

async function render(component: unknown, props: Record<string, unknown>) {
  const page = mount(component as never, { props: props as never });
  await flushPromises();
  const text = page.text().replace(/\s+/g, " ");
  const legend = page.find(".chart-card__legend");
  const key = legend.exists() ? legend.text() : "";
  page.unmount();
  return { text, key };
}

const pace = (monthStart: string, today: string, spentCents: bigint) =>
  render(PaceChart, { monthStart, today, budget, sums: { [monthStart]: spentCents } });

it("says whether the current month is over, under or on pace", async () => {
  expect((await pace("2026-12-01", "2026-12-02", 4000n)).text).toContain(
    "$60.00 under pace on Dec 2.",
  );
  expect((await pace("2026-12-01", "2026-12-02", 12000n)).text).toContain(
    "$20.00 over pace on Dec 2.",
  );
  expect((await pace("2026-12-01", "2026-12-02", 10000n)).text).toContain("Right on pace");
});

it("names the previous month only when it has spending for the requested month", async () => {
  expect((await pace("2026-12-01", "2026-12-02", 0n)).key).not.toContain("November");
  results["expenses:spendingMonth"] = { start: "2026-11-01", entries: [], removed: [] };
  expect((await pace("2026-12-01", "2026-12-02", 0n)).key).not.toContain("November");
  results["expenses:spendingMonth"] = {
    start: "2026-11-01",
    entries: [entry("2026-11-03", 8000n)],
    removed: [],
  };
  expect((await pace("2026-12-01", "2026-12-02", 0n)).key).toContain("November");
  // Stale data left over from another month is ignored.
  results["expenses:spendingMonth"] = {
    start: "2026-10-01",
    entries: [entry("2026-10-03", 8000n)],
    removed: [],
  };
  expect((await pace("2026-12-01", "2026-12-02", 0n)).key).not.toContain("November");
});

it("words a finished month as a result", async () => {
  // November has 30 days at $50.00, so the budget is $1,500.00.
  expect((await pace("2026-11-01", "2026-12-02", 146000n)).text).toContain(
    "Finished November $40.00 under budget.",
  );
  expect((await pace("2026-11-01", "2026-12-02", 154000n)).text).toContain(
    "Finished November $40.00 over budget.",
  );
});

it("counts the days over allowance in the last week", async () => {
  const week = () => render(WeekChart, { today: "2026-12-12", budget });
  expect((await week()).text).toContain("Loading the last 7 days");

  results["expenses:listMyExpenses"] = [entry("2026-12-12", 5000n)];
  const within = await week();
  expect(within.text).toContain("All 7 days within allowance.");
  expect(within.key).not.toContain("Over allowance");

  results["expenses:listMyExpenses"] = [entry("2026-12-07", 5500n)];
  const over = await week();
  expect(over.text).toContain("1 of 7 days over allowance.");
  expect(over.key).toContain("Over allowance");

  expect((await render(WeekChart, { today: "", budget })).text).toBe("");
});

it("waits for a second month before comparing", async () => {
  results["expenses:spendingByMonth"] = [
    { start: "2026-11-01", spentCents: 0n },
    { start: "2026-12-01", spentCents: 9000n },
  ];
  const page = await render(MonthsChart, { today: "2026-12-12", budget });
  expect(page.text).toContain("Your month comparison starts after a second month of spending.");
  expect(page.text).not.toContain("in progress");
});

it("marks the month in progress as unfinished", async () => {
  results["expenses:spendingByMonth"] = [
    { start: "2026-11-01", spentCents: 124000n },
    { start: "2026-12-01", spentCents: 9000n },
  ];
  const page = await render(MonthsChart, { today: "2026-12-12", budget });
  expect(page.text).toContain("December is still in progress.");
  expect(page.text).toContain("$90.00 so far");
  expect(page.text).not.toContain("$1,240.00 so far");
});
