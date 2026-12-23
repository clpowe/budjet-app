import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { flushPromises, mount } from "@vue/test-utils";
import { getFunctionName, type FunctionReference } from "convex/server";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import {
  PlanGoalSheet,
  PlanGoalsView,
  PlanPurchaseSheet,
  PlanSavingsEntrySheet,
} from "#components";
import type { Id } from "../../convex/_generated/dataModel";
import type { ActiveGoal, GoalDoc, SavingsEntry } from "../../app/composables/use-plan";

const { create, changeStatus, purchase, deleteEntry, reorder } = vi.hoisted(() => ({
  create: vi.fn(),
  changeStatus: vi.fn(),
  purchase: vi.fn(),
  deleteEntry: vi.fn(),
  reorder: vi.fn(),
}));

mockNuxtImport("useConvexMutation", () => (mutation: FunctionReference<"mutation">) => {
  const mocks: Record<string, ReturnType<typeof vi.fn>> = {
    "goals:create": create,
    "goals:changeStatus": changeStatus,
    "goals:purchase": purchase,
    "savings:deleteEntry": deleteEntry,
    "goals:reorder": reorder,
  };
  return { mutate: mocks[getFunctionName(mutation)] };
});
mockNuxtImport("useHousehold", () => () => ({ members: ref([]), effectiveTimeZone: ref("UTC") }));
mockNuxtImport("useHouseholdToday", () => () => ref("2026-12-12"));

beforeEach(() => vi.resetAllMocks());

const householdId = "household" as Id<"households">;
const userId = "member" as Id<"users">;
const goal: GoalDoc = {
  _id: "goal" as Id<"goals">,
  _creationTime: 0,
  householdId,
  name: "New bike",
  estimatedCostCents: 20000n,
  priority: "medium",
  notes: "",
  status: "idea",
  createdBy: userId,
  updatedBy: userId,
  createdAt: 0,
  updatedAt: 0,
};

it("reports a partially created goal and leaves the sheet open", async () => {
  create.mockResolvedValueOnce(goal);
  changeStatus.mockRejectedValueOnce(new Error("Savings queue changed."));
  const page = mount(PlanGoalSheet);
  page.vm.open();
  await flushPromises();
  await page.get("#plan-goal-name").setValue(goal.name);
  await page.get("#plan-goal-cost").setValue("200");
  await page.get("form").trigger("submit");
  await flushPromises();

  expect(changeStatus).toHaveBeenCalledWith({ goalId: goal._id, status: "saving" });
  expect(page.get('[role="alert"]').text()).toBe("Saved as an idea: Savings queue changed.");
  expect(page.emitted("saved")).toEqual([[goal._id]]);
  expect(page.get("dialog").element.open).toBe(true);
  expect(page.get<HTMLButtonElement>('button[type="submit"]').element.disabled).toBe(false);
  page.unmount();
});

it("ignores a duplicate purchase while pending and keeps the sheet open on failure", async () => {
  const request = Promise.withResolvers<void>();
  purchase.mockReturnValueOnce(request.promise);
  const page = mount(PlanPurchaseSheet, { props: { availableSavingsCents: 30000n } });
  page.vm.open(goal);
  await flushPromises();
  const form = page.get("form");
  const submit = form.get<HTMLButtonElement>('button[type="submit"]');
  await form.trigger("submit");
  expect(submit.element.disabled).toBe(true);
  await form.trigger("submit");
  expect(purchase).toHaveBeenCalledTimes(1);

  request.reject("failure without an Error");
  await flushPromises();
  expect(page.get('[role="alert"]').text()).toBe("Could not record this purchase.");
  expect(page.emitted("saved")).toBeUndefined();
  expect(page.get("dialog").element.open).toBe(true);
  expect(submit.element.disabled).toBe(false);

  purchase.mockResolvedValueOnce(undefined);
  await form.trigger("submit");
  await flushPromises();
  expect(page.emitted("saved")).toEqual([[]]);
  expect(page.get("dialog").element.open).toBe(false);
  page.unmount();
});

it("preserves two-step savings entry deletion and lets the user retry", async () => {
  const entry: SavingsEntry = {
    _id: "entry" as Id<"savingsEntries">,
    _creationTime: 0,
    householdId,
    label: "Gift",
    notes: "",
    localDate: "2026-12-12",
    amountCents: 2500n,
    kind: "deposit",
    createdAt: 0,
  };
  const page = mount(PlanSavingsEntrySheet);
  page.vm.open({ entry });
  await flushPromises();
  const remove = page.get<HTMLButtonElement>('button[data-variant="danger"]');
  await remove.trigger("click");
  expect(remove.text()).toBe("Tap again to delete entry");
  expect(deleteEntry).not.toHaveBeenCalled();

  deleteEntry.mockRejectedValueOnce(new Error("Entry changed."));
  await remove.trigger("click");
  await flushPromises();
  expect(page.get('[role="alert"]').text()).toBe("Entry changed.");
  expect(page.emitted("deleted")).toBeUndefined();
  expect(page.get("dialog").element.open).toBe(true);
  expect(remove.element.disabled).toBe(false);

  deleteEntry.mockResolvedValueOnce(undefined);
  await remove.trigger("click");
  await flushPromises();
  expect(deleteEntry).toHaveBeenLastCalledWith({ entryId: entry._id });
  expect(page.emitted("deleted")).toEqual([[]]);
  expect(page.get("dialog").element.open).toBe(false);
  page.unmount();
});

it("keeps the draft when live data changes while the sheet is open", async () => {
  const page = mount(PlanPurchaseSheet, { props: { availableSavingsCents: 30000n } });
  page.vm.open(goal);
  await flushPromises();
  const amount = page.get<HTMLInputElement>("#plan-purchase-amount");
  await amount.setValue("150");

  await page.setProps({ availableSavingsCents: 42000n });

  expect(amount.element.value).toBe("150");
  expect(
    page.findAll(".purchase-sheet__row").map((row) => row.get("span:last-child").text()),
  ).toEqual(["$200.00", "$420.00", "$270.00"]);
  expect(page.get("dialog").element.open).toBe(true);
  page.unmount();
});

it("rolls back an optimistic reorder on conflict without holding the goal-action lock", async () => {
  const active: ActiveGoal[] = [1, 2].map((position) => ({
    ...goal,
    _id: `active-${position}` as Id<"goals">,
    name: `Active ${position}`,
    status: "saving",
    queuePosition: position,
    allocatedCents: 0n,
    remainingCents: goal.estimatedCostCents,
    progressBasisPoints: 0,
  }));
  const reorderRequest = Promise.withResolvers<{ success: boolean }>();
  const statusRequest = Promise.withResolvers<GoalDoc>();
  reorder.mockReturnValueOnce(reorderRequest.promise);
  changeStatus.mockReturnValueOnce(statusRequest.promise);
  const page = mount(PlanGoalsView, {
    props: {
      goals: { active, ideas: [goal], onHold: [], purchased: [], availableSavingsCents: 0n },
      entries: [],
    },
    global: { stubs: { NuxtLink: { template: "<a><slot /></a>" } } },
  });

  await page.get('[aria-label="Move Active 1 down in queue"]').trigger("click");
  expect(page.findAll(".queue-card__title").map((title) => title.text())).toEqual([
    "Active 2",
    "Active 1",
  ]);
  const startSaving = page.get<HTMLButtonElement>(".group-row__action");
  await startSaving.trigger("click");
  expect(changeStatus).toHaveBeenCalledWith({ goalId: goal._id, status: "saving" });
  expect(startSaving.element.disabled).toBe(true);

  reorderRequest.resolve({ success: false });
  await flushPromises();
  expect(page.get('[role="alert"]').text()).toBe(
    "Another household member updated the queue. Showing the latest order.",
  );
  expect(page.findAll(".queue-card__title").map((title) => title.text())).toEqual([
    "Active 1",
    "Active 2",
  ]);
  expect(startSaving.element.disabled).toBe(true);
  expect(
    page.get<HTMLButtonElement>('[aria-label="Move Active 1 down in queue"]').element.disabled,
  ).toBe(false);

  statusRequest.resolve(goal);
  await flushPromises();
  expect(startSaving.element.disabled).toBe(false);
  page.unmount();
});
