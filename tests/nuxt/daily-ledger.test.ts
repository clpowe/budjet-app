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
  const page = mount(Ledger, {
    props: todayProps,
    global: { stubs: { NuxtLink: { template: "<a><slot /></a>" } } },
  });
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

it("prefills an edited expense with two decimals and saves a decimal comma", async () => {
  const page = mount(Ledger, {
    props: todayProps,
    global: { stubs: { NuxtLink: { template: "<a><slot /></a>" } } },
  });
  await page.get(".rows button").trigger("click");
  const amount = page.get<HTMLInputElement>(".amount");
  expect(amount.element.value).toBe("36.50");
  await amount.setValue("12,25");
  await page.get("form").trigger("submit");
  await flushPromises();
  expect(mutation).toHaveBeenCalledWith(expect.anything(), {
    expenseId: "a",
    name: "Lunch",
    amountCents: 1225n,
    notes: "",
    localDate: "2026-12-12",
  });
  page.unmount();
});

it("formats ledger member labels and household avatar labels across fallbacks", () => {
  householdMembers.value = [
    { _id: "1", name: "  Sam   Taylor ", email: "sam@example.com" },
    { _id: "2", name: "   ", email: "alex@example.com" },
    { _id: "3", name: "", email: "" },
  ];
  entries.splice(
    0,
    entries.length,
    {
      _id: "e1",
      localDate: "2026-12-12",
      amountCents: 1000n,
      name: "Coffee",
      enteredBy: "1",
      _creationTime: 0,
    },
    {
      _id: "e2",
      localDate: "2026-12-12",
      amountCents: 2000n,
      name: "Groceries",
      enteredBy: "2",
      _creationTime: 0,
    },
    {
      _id: "e3",
      localDate: "2026-12-12",
      amountCents: 500n,
      name: "Parking",
      enteredBy: "3",
      _creationTime: 0,
    },
    {
      _id: "e4",
      localDate: "2026-12-12",
      amountCents: 700n,
      name: "Snack",
      enteredBy: "missing",
      _creationTime: 0,
    },
  );

  const page = mount(Ledger, {
    props: todayProps,
    global: { stubs: { NuxtLink: { template: "<a><slot /></a>" } } },
  });
  const memberLabels = page.findAll(".row-card__member").map((node) => node.text());
  expect(memberLabels).toEqual(["Sam", "alex@example.com"]);

  const avatars = page.get(".household-avatars");
  expect(avatars.attributes("aria-label")).toBe("Household members: Sam   Taylor & alex & Member");
  expect(page.findAll(".household-avatars__badge").map((node) => node.text())).toEqual([
    "S",
    "A",
    "M",
  ]);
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

it("moves focus to Undo after a removal, then to the restored row or an Add button", async () => {
  const [lunch, dinner] = entries;
  const show = (rows: unknown[], removed: unknown[]) => {
    month.data!.value = { start: "2026-12-01", entries: rows, removed };
  };
  const removeLunch = () => show([dinner], [{ ...lunch, removedAt: 1 }]);
  const page = mount(Ledger, {
    props: todayProps,
    attachTo: document.body,
    global: { stubs: { NuxtLink: { template: "<a><slot /></a>" } } },
  });
  const press = async (selector: string) => {
    await page.get(selector).trigger("click");
    await flushPromises();
  };
  const remove = async () => {
    await press("#expense-a");
    mutation.mockImplementationOnce(async () => removeLunch());
    await press('.sheet-form [data-variant="danger"]');
    expect(document.activeElement).toBe(page.get(".alert-banner__action").element);
  };

  await remove();
  mutation.mockImplementationOnce(async () => show([lunch, dinner], []));
  await press(".alert-banner__action");
  expect(document.activeElement).toBe(page.get("#expense-a").element);

  await remove();
  mutation.mockImplementationOnce(async () => show([dinner], []));
  await press(".removed-wrap__discard");
  expect(document.activeElement?.textContent).toContain("Add expense");
  page.unmount();
});
