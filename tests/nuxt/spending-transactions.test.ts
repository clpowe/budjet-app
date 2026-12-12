import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { computed, ref, shallowRef, toValue } from "vue";
import { api } from "../../convex/_generated/api";
import { getFunctionName, type FunctionReference, type FunctionReturnType } from "convex/server";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import SpendingPage from "../../app/pages/spending.vue";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import SpendingDailyBars from "../../app/components/spending/daily-bars.vue";

type Transaction = FunctionReturnType<typeof api.expenses.listMonthlyTransactions>[number];

const { useConvexQueryMock, useConvexMutationMock, deleteExpenseMock, deleteIncomeMock } =
  vi.hoisted(() => ({
    useConvexQueryMock: vi.fn(),
    useConvexMutationMock: vi.fn(),
    deleteExpenseMock: vi.fn(),
    deleteIncomeMock: vi.fn(),
  }));

const { useRouteMock } = vi.hoisted(() => ({ useRouteMock: vi.fn() }));
mockNuxtImport("useRoute", () => useRouteMock);
mockNuxtImport("useConvexQuery", () => useConvexQueryMock);
mockNuxtImport("useConvexMutation", () => useConvexMutationMock);
mockNuxtImport("useDate", () => () => ({
  currentDate: shallowRef(new Date(Date.UTC(2026, 2, 15, 16))),
  goToPreviousMonth: vi.fn(),
  goToNextMonth: vi.fn(),
  timeZone: ref("America/New_York"),
}));

function makeExpense(
  overrides: Partial<Extract<Transaction, { type: "expense" }>> = {},
): Transaction {
  return {
    _id: "expense-1" as Extract<Transaction, { type: "expense" }>["_id"],
    _creationTime: 1,
    householdId: "household-1" as Extract<Transaction, { type: "expense" }>["householdId"],
    name: "Coffee",
    notes: "",
    amountCents: 450n,
    localDate: "2026-03-15",
    fromSavingsCents: 0n,
    fromAllowance: 450n,
    isGoalPurchase: false,
    type: "expense",
    ...overrides,
  };
}

function makeIncome(
  overrides: Partial<Extract<Transaction, { type: "income" }>> = {},
): Transaction {
  return {
    _id: "income-1" as Extract<Transaction, { type: "income" }>["_id"],
    _creationTime: 2,
    householdId: "household-1" as Extract<Transaction, { type: "income" }>["householdId"],
    source: "Refund",
    name: "Refund",
    notes: "",
    amountCents: 2_500n,
    localDate: "2026-03-15",
    type: "income",
    ...overrides,
  };
}

function mountPage(transactions: Transaction[]) {
  useConvexQueryMock.mockReturnValue({
    data: ref(transactions),
    error: ref(null),
  });

  return mountSpending();
}

function mountSpending() {
  return mount(SpendingPage, {
    global: {
      stubs: {
        NuxtLink: {
          props: ["to"],
          template: '<a :href="to"><slot /></a>',
        },
      },
    },
  });
}

beforeEach(() => {
  useRouteMock.mockReturnValue({ query: {} });
  deleteExpenseMock.mockReset().mockResolvedValue({ success: true });
  deleteIncomeMock.mockReset().mockResolvedValue({ success: true });
  useConvexMutationMock.mockReset().mockImplementation((fn: FunctionReference<"mutation">) => {
    const name = getFunctionName(fn);
    if (name === getFunctionName(api.expenses.deleteExpense)) {
      return { mutate: deleteExpenseMock };
    }
    if (name === getFunctionName(api.income.deleteIncome)) {
      return { mutate: deleteIncomeMock };
    }
    throw new Error(`Unexpected mutation: ${name}`);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "confirm");
});

describe("SpendingPage transaction deletion", () => {
  it("deletes an expense only after confirmation", async () => {
    const confirm = vi.fn().mockReturnValue(false);
    Object.defineProperty(window, "confirm", { configurable: true, value: confirm });

    const wrapper = mountPage([makeExpense()]);
    const button = wrapper.get('button[aria-label="Delete Coffee"]');

    await button.trigger("click");
    expect(deleteExpenseMock).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await button.trigger("click");
    await flushPromises();

    expect(confirm).toHaveBeenCalledWith(`Delete "Coffee"? This can't be undone.`);
    expect(deleteExpenseMock).toHaveBeenCalledOnce();
    expect(deleteExpenseMock).toHaveBeenCalledWith({ expenseId: "expense-1" });
    expect(deleteIncomeMock).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("deletes a one-off income transaction after confirmation", async () => {
    const confirm = vi.fn().mockReturnValue(true);
    Object.defineProperty(window, "confirm", { configurable: true, value: confirm });

    const wrapper = mountPage([makeIncome()]);
    const button = wrapper.get('button[aria-label="Delete Refund"]');

    await button.trigger("click");
    await flushPromises();

    expect(deleteIncomeMock).toHaveBeenCalledOnce();
    expect(deleteIncomeMock).toHaveBeenCalledWith({ incomeId: "income-1" });
    expect(deleteExpenseMock).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("omits Delete for goal purchases and links to the Goals page", () => {
    const wrapper = mountPage([
      makeExpense({
        _id: "expense-goal" as Extract<Transaction, { type: "expense" }>["_id"],
        name: "Camera",
        goalId: "goal-1" as NonNullable<Extract<Transaction, { type: "expense" }>["goalId"]>,
        amountCents: 12_000n,
        fromSavingsCents: 10_000n,
        fromAllowance: 2_000n,
        isGoalPurchase: true,
      }),
    ]);

    expect(wrapper.find('button[aria-label="Delete Camera"]').exists()).toBe(false);
    const link = wrapper.get('a[href="/plan"]');
    expect(link.text()).toContain("Manage in Plan");
    wrapper.unmount();
  });

  it("shows an error alert if deleting a transaction fails", async () => {
    const confirm = vi.fn().mockReturnValue(true);
    Object.defineProperty(window, "confirm", { configurable: true, value: confirm });
    deleteExpenseMock.mockRejectedValueOnce(new Error("Expense not found"));

    const wrapper = mountPage([makeExpense()]);
    const button = wrapper.get('button[aria-label="Delete Coffee"]');

    await button.trigger("click");
    await flushPromises();

    expect(wrapper.get('[role="alert"]').text()).toContain("Expense not found");
    expect((button.element as HTMLButtonElement).disabled).toBe(false);
    wrapper.unmount();
  });
});

describe("Spending periods and funding", () => {
  it("renders the daily chart and exposes exact amounts through day controls", async () => {
    const wrapper = mount(SpendingDailyBars, {
      props: {
        days: [{ date: "2026-03-15", allowance: 450n, savings: 0n, total: 450n, count: 1 }],
        allowance: 5000n,
        label: "Total spending per day in March",
      },
    });
    await vi.waitFor(() => expect(wrapper.find("svg").exists()).toBe(true));
    const day = wrapper.get(".chart-values button");
    expect(day.text()).toContain("$4.50");
    await day.trigger("click");
    expect(wrapper.emitted("day")).toEqual([["2026-03-15"]]);
    wrapper.unmount();
  });

  it("shows just the savings portion of purchases paid from both sources", async () => {
    useRouteMock.mockReturnValue({ query: { funding: "savings" } });
    const wrapper = mountPage([
      makeExpense({
        name: "Camera",
        amountCents: 9800n,
        fromSavingsCents: 6000n,
        fromAllowance: 3800n,
      }),
      makeExpense({
        _id: "other" as Extract<Transaction, { type: "expense" }>["_id"],
        name: "Coffee",
      }),
      makeIncome(),
    ]);

    await flushPromises();
    expect(wrapper.get("h1").text()).toBe("Savings");
    expect(wrapper.get("table").text()).toContain("$60.00");
    expect(wrapper.get("table").text()).toContain("$98.00 total");
    expect(wrapper.get("table").text()).not.toMatch(/Coffee|Refund/);
    expect(wrapper.get(".spending-summary").text()).toContain("$60.00");
    wrapper.unmount();
  });

  it("opens a transaction by its ledger id and shows the recorded split", () => {
    useRouteMock.mockReturnValue({ query: { entry: "expense-1" } });
    const wrapper = mountPage([
      makeExpense({
        name: "Camera",
        notes: "Household purchase",
        amountCents: 9800n,
        fromSavingsCents: 6000n,
        fromAllowance: 3800n,
        isGoalPurchase: true,
      }),
    ]);
    expect(wrapper.get("h1").text()).toBe("Camera");
    expect(wrapper.get('[aria-label="Funding impact"]').text()).toContain("$38.00");
    expect(wrapper.get('[aria-label="Funding impact"]').text()).toContain("$60.00");
    expect(wrapper.get('[aria-label="Transaction details"]').text()).toContain(
      "Household purchase",
    );
    expect(wrapper.get('a[href="/plan"]').text()).toBe("Manage in Plan");
    expect(wrapper.find("table").exists()).toBe(false);
    wrapper.unmount();
  });

  it("loads both months when the selected week crosses a month boundary", () => {
    useRouteMock.mockReturnValue({ query: { period: "week", date: "2026-03-01" } });
    const expenseId = (id: string) => id as Extract<Transaction, { type: "expense" }>["_id"];
    useConvexQueryMock.mockImplementation((fn, args) => {
      if (getFunctionName(fn) === getFunctionName(api.households.getMyHousehold)) {
        return { data: ref({ allowanceCents: 5000n }), error: ref(null) };
      }
      return {
        data: computed(() =>
          toValue(args).asOfTimestamp < Date.UTC(2026, 2, 1)
            ? [
                makeExpense({ name: "February expense", localDate: "2026-02-28" }),
                makeExpense({
                  _id: expenseId("prev-week"),
                  name: "Prior week",
                  localDate: "2026-02-22",
                }),
              ]
            : [
                makeExpense({
                  _id: expenseId("mar-one"),
                  name: "March expense",
                  localDate: "2026-03-01",
                }),
                makeExpense({
                  _id: expenseId("next-week"),
                  name: "Next week",
                  localDate: "2026-03-02",
                }),
              ],
        ),
        error: ref(null),
      };
    });

    const wrapper = mountSpending();
    expect(wrapper.get(".period-navigation").text()).toContain("Feb 23 – Mar 1, 2026");
    expect(wrapper.get("table").text()).toContain("February expense");
    expect(wrapper.get("table").text()).toContain("March expense");
    expect(wrapper.get("table").text()).not.toMatch(/Prior week|Next week/);
    expect(wrapper.get(".spending-summary").text()).toContain("$9.00");
    wrapper.unmount();
  });
});
