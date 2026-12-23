import { mount, flushPromises } from "@vue/test-utils";
import { expect, it } from "vite-plus/test";
import type { ActiveGoal, SavingsEntry } from "../../app/composables/use-plan";
import { PlanGoalsProjection } from "#components";
import type { Id } from "../../convex/_generated/dataModel";

const householdId = "household-1" as Id<"households">;
const userId = "user-1" as Id<"users">;

// $300 added over the minimum 30-day window: $10 a day.
const deposit: SavingsEntry = {
  _id: "entry-deposit" as Id<"savingsEntries">,
  _creationTime: Date.parse("2026-03-01T12:00:00Z"),
  householdId,
  label: "Deposit",
  notes: "",
  localDate: "2026-03-01",
  amountCents: 30000n,
  kind: "deposit",
  createdAt: Date.parse("2026-03-01T12:00:00Z"),
};

function goal(position: number, remainingCents: bigint, targetDate?: string): ActiveGoal {
  return {
    _id: `goal-${position}` as Id<"goals">,
    _creationTime: Date.parse("2026-03-01T12:00:00Z"),
    householdId,
    name: `Goal ${position}`,
    estimatedCostCents: remainingCents,
    priority: "medium",
    targetDate: targetDate === undefined ? undefined : Date.parse(`${targetDate}T12:00:00Z`),
    notes: "",
    status: "saving",
    createdBy: userId,
    updatedBy: userId,
    createdAt: Date.parse("2026-03-01T12:00:00Z"),
    updatedAt: Date.parse("2026-03-01T12:00:00Z"),
    queuePosition: position,
    allocatedCents: 0n,
    remainingCents,
    progressBasisPoints: 0,
  };
}

async function render(goals: ActiveGoal[], entries: SavingsEntry[] = [deposit]) {
  const wrapper = mount(PlanGoalsProjection, {
    props: { goals, entries, availableCents: 0n, today: "2026-03-01", timeZone: "UTC" },
    global: { stubs: { NuxtLink: { template: "<a><slot /></a>" } } },
  });
  await flushPromises();
  return wrapper;
}

it("shows the estimated date and flags a goal that lands after its target", async () => {
  const wrapper = await render([goal(1, 10000n, "2026-03-05")]);
  const row = wrapper.get("li").text();
  expect(row).toContain("#01");
  expect(row).toContain("Goal 1");
  expect(row).toContain("~ Mar 11");
  expect(row).toContain("TARGET MAR 5");
  expect(row).toContain("AFTER TARGET");
  expect(wrapper.text()).toContain("about $300 a month added over the last 30 days");
});

it("does not flag an on-time goal", async () => {
  const wrapper = await render([goal(1, 10000n, "2026-03-11")]);
  expect(wrapper.text()).toContain("TARGET MAR 11");
  expect(wrapper.text()).not.toContain("AFTER TARGET");
});

it("replaces the plot and list with guidance when saving has stalled", async () => {
  const wrapper = await render([goal(1, 10000n)], []);
  expect(wrapper.text()).toContain("Add to your savings regularly");
  expect(wrapper.find("li").exists()).toBe(false);
  expect(wrapper.find("svg").exists()).toBe(false);
  expect(wrapper.text()).not.toContain("Based on about");
});

it("renders nothing when every goal is covered", async () => {
  const wrapper = await render([goal(1, 0n)]);
  expect(wrapper.text()).toBe("");
});

it("says over 2 years and omits the plot when no goal has a date", async () => {
  const wrapper = await render([goal(1, 100_000_000n, "2027-01-15")]);
  expect(wrapper.text()).toContain("Over 2 years");
  expect(wrapper.text()).toContain("TARGET JAN 15, 2027");
  expect(wrapper.text()).toContain("AFTER TARGET");
  expect(wrapper.find("svg").exists()).toBe(false);
});

it("lists six goals and counts the rest", async () => {
  const wrapper = await render(Array.from({ length: 8 }, (_, i) => goal(i + 1, 10000n)));
  expect(wrapper.findAll("li")).toHaveLength(6);
  expect(wrapper.text()).toContain("+2 more in your queue");
  expect(wrapper.find("svg").exists()).toBe(true);
});
