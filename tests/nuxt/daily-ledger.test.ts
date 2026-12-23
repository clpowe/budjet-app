import * as localDate from "../../shared/utils/local-date";
import { useHouseholdToday } from "../../app/composables/use-household-today";
import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { mount, flushPromises } from "@vue/test-utils";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { DailyLedger as Ledger } from "#components";
const mutation = vi.hoisted(() => vi.fn());
mockNuxtImport("useConvexClient", () => () => ({ mutation }));
mockNuxtImport("useState", () => () => ({ value: true }));
beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ],
  });
  vi.setSystemTime(new Date("2026-12-13T03:59:00Z"));
});
afterEach(() => {
  loading.spendingMonth = false;
  vi.restoreAllMocks();
  vi.useRealTimers();
});
mockNuxtImport("useHousehold", () => () => ({
  // A real ref, so the template unwraps it as it does in the app.
  household: shallowRef({
    allowanceCents: 10000n,
    budgetHistory: [
      { since: "", cents: 5000n },
      { since: "2026-12-12", cents: 10000n },
    ],
  }),
  effectiveTimeZone: { value: "America/New_York" },
  members: ref([{ _id: "1", name: "Sam" }]),
}));
const entries = vi.hoisted(() => [
  {
    _id: "a",
    localDate: "2026-12-12",
    amountCents: 3650n,
    name: "Lunch",
    enteredBy: "1",
    _creationTime: 0,
  },
  { _id: "b", localDate: "2026-12-11", amountCents: 5500n, name: "Dinner", _creationTime: 0 },
]);
const loading = vi.hoisted(() => ({ spendingMonth: false }));
mockNuxtImport("useConvexQuery", () => (query: FunctionReference<"query">) => {
  const results: Record<string, unknown> = {
    "expenses:spendingMonth": { start: "2026-12-01", removed: [], entries },
    "expenses:listMyExpenses": entries,
    "expenses:spendingByMonth": [
      { start: "2026-11-01", spentCents: 124000n },
      { start: "2026-12-01", spentCents: 9150n },
    ],
  };
  const name = getFunctionName(query);
  const pending = loading.spendingMonth && name === "expenses:spendingMonth";
  return { data: shallowRef(pending ? undefined : results[name]), error: shallowRef(null) };
});
function render(history = false) {
  return mount(Ledger, { props: { history }, global: { stubs: { NuxtLink: true } } });
}
it("shows today's balance and saves a manual amount without requiring a description", async () => {
  const page = render();
  expect(page.get(".balance").text()).toBe("$63.50");
  const overview = page.get(".monthly").text();
  expect(overview).toContain("December overview");
  expect(overview).toContain("$91.50 spent of $2,550.00");
  expect(overview).toContain("$558.50 under pace");
  expect(overview).toContain("$129.39");
  expect(page.get(".rows").text()).toContain("Sam");
  expect(page.get(".rows").text()).not.toContain("Dinner");
  expect(page.text()).toContain("Last 7 days");
  expect(page.text()).not.toContain("Spending pace");
  await page.get(".summary button").trigger("click");
  await page.get(".amount").setValue(".75");
  await page.get("form").trigger("submit");
  await flushPromises();
  expect(mutation).toHaveBeenCalledWith(expect.anything(), {
    name: "",
    amountCents: 75n,
    notes: "",
    localDate: "2026-12-12",
  });
  page.unmount();
});
it("uses the historical limit when selecting an overspent day", async () => {
  const page = render(true);
  expect(page.find(".monthly").exists()).toBe(false);
  expect(page.get(".calendar").text()).toContain("$91.50");
  expect(page.text()).toContain("Spending pace");
  expect(page.text()).toContain("Month by month");
  expect(page.text()).not.toContain("Last 7 days");
  await page.findAll(".grid button")[10]!.trigger("click");
  expect(page.get(".balance").text()).toBe("$5.00");
  expect(page.get(".summary").text()).toContain("Over budget");
  page.unmount();
});

it("keeps the months chart while the selected month is loading", () => {
  loading.spendingMonth = true;
  const page = render(true);
  expect(page.text()).toContain("Loading spending…");
  expect(page.text()).toContain("Month by month");
  expect(page.text()).not.toContain("Spending pace");
  page.unmount();
});

it("stays idle during the day and rolls over at household midnight", async () => {
  const page = render();
  await flushPromises();
  const dateKey = vi.spyOn(localDate, "getLocalDateKey");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(dateKey).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
  expect(page.get(".balance").text()).toBe("$100.00");
  page.unmount();
});

it("reschedules midnight when the household switches zones and cleans up on unmount", async () => {
  const zone = ref("America/New_York");
  const scope = effectScope();
  const today = scope.run(() => useHouseholdToday(zone))!;
  expect(today.value).toBe("2026-12-12");
  zone.value = "Europe/London";
  await nextTick();
  expect(today.value).toBe("2026-12-13");
  const dateKey = vi.spyOn(localDate, "getLocalDateKey");
  await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
  expect(dateKey).not.toHaveBeenCalled();
  scope.stop();
  await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
  expect(dateKey).not.toHaveBeenCalled();
});
