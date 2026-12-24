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
  householdMembers.value = [{ _id: "1", name: "Sam" }];
  entries.splice(
    0,
    entries.length,
    {
      _id: "a",
      localDate: "2026-12-12",
      amountCents: 3650n,
      name: "Lunch",
      enteredBy: "1",
      _creationTime: 0,
    },
    { _id: "b", localDate: "2026-12-11", amountCents: 5500n, name: "Dinner", _creationTime: 0 },
  );
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const householdMembers = vi.hoisted(() => ({
  value: [{ _id: "1", name: "Sam" }] as Array<{
    _id: string;
    name?: string | null;
    email?: string | null;
  }>,
}));
mockNuxtImport("useHousehold", () => () => ({
  // A real ref, so the template unwraps it as it does in the app.
  household: shallowRef({
    allowanceCents: 10000n,
    budgetHistory: [
      { since: "", cents: 5000n },
      { since: "2026-12-12", cents: 10000n },
    ],
  }),
  effectiveTimeZone: shallowRef("America/New_York"),
  members: ref(householdMembers.value),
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
const month = vi.hoisted(() => ({ data: undefined as { value: unknown } | undefined }));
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
  const data = shallowRef(pending ? undefined : results[name]);
  if (name === "expenses:spendingMonth") month.data = data;
  return { data, error: shallowRef(null) };
});
const todayProps = {
  history: false,
  title: "Today",
  listTitle: "Today’s spending",
  emptyText: "No expenses yet today.",
  totalLabel: "Total today",
};
const historyProps = {
  history: true,
  title: "History",
  listTitle: "Purchases",
  emptyText: "No expenses on this day.",
  totalLabel: "Total",
};
function render(history = false) {
  return mount(Ledger, {
    props: history ? historyProps : todayProps,
    global: { stubs: { NuxtLink: true } },
  });
}
it("shows today's balance and saves a manual amount without requiring a description", async () => {
  const page = mount(Ledger, {
    props: todayProps,
    global: { stubs: { NuxtLink: { template: "<a><slot /></a>" } } },
  });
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

it("keeps the expense draft open and clears busy after a failed save", async () => {
  mutation.mockClear();
  const page = render();
  await page.get(".summary button").trigger("click");
  await page.get(".amount").setValue("invalid");
  await page.get(".sheet-form").trigger("submit");
  expect(page.get(".sheet-form__alert").text()).toBe(
    "Enter an amount greater than zero with up to two decimal places.",
  );
  expect(mutation).not.toHaveBeenCalled();

  await page.get(".amount").setValue("9.25");
  const request = Promise.withResolvers<void>();
  mutation.mockReturnValueOnce(request.promise);
  const form = page.get(".sheet-form");
  const submit = form.get<HTMLButtonElement>('button[type="submit"]');
  await form.trigger("submit");
  expect(submit.element.disabled).toBe(true);
  await form.trigger("submit");
  expect(mutation).toHaveBeenCalledTimes(1);

  request.reject(new Error("Backend details"));
  await flushPromises();
  expect(page.get(".sheet-form__alert").text()).toBe(
    "Couldn’t save changes. Check the date and try again.",
  );
  expect(page.get<HTMLDialogElement>("dialog").element.open).toBe(true);
  expect(page.get<HTMLInputElement>(".amount").element.value).toBe("9.25");
  expect(submit.element.disabled).toBe(false);
  page.unmount();
});
