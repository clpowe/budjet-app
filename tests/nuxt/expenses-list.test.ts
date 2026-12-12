import { mockComponent } from "@nuxt/test-utils/runtime";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { Doc } from "../../convex/_generated/dataModel";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import ExpensesList from "../../app/components/expenses/list.vue";

type Expense = Doc<"expenses">;

mockComponent("ExpensesEdit", {
  props: {
    expense: {
      type: Object,
      required: true,
    },
  },
  emits: ["updated"],
  template: "<div />",
});

function makeExpense(id: string, name: string, amount: number): Expense {
  return {
    _id: id as Expense["_id"],
    _creationTime: 1,
    name,
    notes: "",
    amountCents: BigInt(Math.round(amount * 100)),
    householdId: "household-1" as Expense["householdId"],
    localDate: "2026-08-12",
  };
}

function mountList(expenses: Expense[], remove = vi.fn()) {
  return mount(ExpensesList, {
    props: { expenses, remove },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, "confirm");
});

describe("ExpensesList", () => {
  it("discloses Goal purchase funding and omits generic edit and delete actions", () => {
    const wrapper = mountList([
      {
        ...makeExpense("expense-goal", "Camera", 120.01),
        goalId: "goal-camera" as NonNullable<Expense["goalId"]>,
        amountCents: 12_001n,
        fromSavingsCents: 10_002n,
      },
    ]);
    const row = wrapper.get("tbody tr");

    expect(row.find('button[aria-label="Edit Camera"]').exists()).toBe(false);
    expect(row.find('button[aria-label="Delete Camera"]').exists()).toBe(false);
    expect(row.find("dialog").exists()).toBe(false);
    expect(row.text()).toContain("Goal purchase");
    expect(row.text()).toContain("$120.01 total");
    expect(row.text()).toContain("$100.02 from savings");
    expect(row.text()).toContain("$19.99 from allowance");
  });

  it("opens the selected row’s named edit dialog", async () => {
    const wrapper = mountList([
      makeExpense("expense-1", "Coffee", 4.5),
      makeExpense("expense-2", "Groceries", 12),
    ]);
    const coffee = wrapper.get<HTMLDialogElement>("#expense-1");
    const groceries = wrapper.get<HTMLDialogElement>("#expense-2");
    const showCoffee = vi.spyOn(coffee.element, "showModal").mockImplementation(() => {});
    const showGroceries = vi.spyOn(groceries.element, "showModal").mockImplementation(() => {});

    await wrapper.get('button[aria-label="Edit Groceries"]').trigger("click");

    expect(showCoffee).not.toHaveBeenCalled();
    expect(showGroceries).toHaveBeenCalledOnce();
    expect(groceries.get("h2").attributes("id")).toBe(groceries.attributes("aria-labelledby"));
    expect(groceries.get("h2").text()).toBe("Edit Groceries");
    wrapper.unmount();
  });

  it("only removes an expense after confirmation", async () => {
    const remove = vi.fn();
    const confirm = vi.fn().mockReturnValue(false);
    Object.defineProperty(window, "confirm", {
      configurable: true,
      value: confirm,
    });
    const wrapper = mountList([makeExpense("expense-1", "Coffee", 4.5)], remove);
    const deleteButton = wrapper.get('button[aria-label="Delete Coffee"]');

    await deleteButton.trigger("click");
    expect(remove).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await deleteButton.trigger("click");

    expect(confirm).toHaveBeenCalledWith(`Delete "Coffee"? This can't be undone.`);
    expect(remove).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith("expense-1");
  });
});
