import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vite-plus/test";
import { ref } from "vue";
import type { Doc, Id } from "../../convex/_generated/dataModel";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import PlanPage from "../../app/pages/plan.vue";

type Goal = Doc<"goals">;
type GoalStatus = Goal["status"];

const { useGoalList } = vi.hoisted(() => ({ useGoalList: vi.fn() }));
mockNuxtImport("useGoalList", () => useGoalList);
mockNuxtImport("useDate", () => {
  return () => ({
    formatDateInput: (date: Date) => date.toISOString().slice(0, 10),
    localDate: ref("2026-08-19"),
  });
});
const householdId = "household-1" as Id<"households">;
const ownerId = "user-1" as Id<"users">;

function makeGoal(id: string, name: string, status: GoalStatus, order?: number): Goal {
  return {
    _id: id as Id<"goals">,
    _creationTime: 1,
    householdId,
    name,
    estimatedCostCents: 10_000n,
    priority: "medium",
    notes: "",
    status,
    order,
    createdBy: ownerId,
    updatedBy: ownerId,
    createdAt: 1,
    updatedAt: 1,
  };
}

function arrangePage(active: Goal[] = []) {
  const sections = ref({
    active,
    purchased: [makeGoal("recent", "Recent purchase", "purchased")],
    ideas: [],
    onHold: [],
  });
  function section() {
    return {
      isInitialLoading: ref(false),
      isLoadingMore: ref(false),
      canLoadMore: ref(false),
      error: ref(""),
      loadMore: vi.fn(),
      retry: vi.fn(),
    };
  }
  const history = { ideas: section(), onHold: section(), purchased: section() };
  history.purchased.canLoadMore.value = true;
  history.purchased.loadMore.mockImplementation(() => {
    sections.value.purchased.push(makeGoal("older", "Older headphones", "purchased"));
    history.purchased.canLoadMore.value = false;
  });

  useGoalList.mockReturnValue({
    sections,
    history,
    summary: ref({ balance: 4_000n }),
    savingsHistory: ref([]),
    isLoading: ref(false),
    today: ref("2026-08-19"),
    error: ref(null),
  });

  return mount(PlanPage, {
    attachTo: document.body,
    global: {
      stubs: {
        Icon: true,
        SavingsTransferList: true,
      },
    },
  });
}

describe("PlanPage", () => {
  it("selects a dated plan from the timeline and shows its queued allocation", async () => {
    const camera = {
      ...makeGoal("camera", "Camera", "saving", 0),
      targetDate: Date.UTC(2026, 8, 1),
    };
    const trip = { ...makeGoal("trip", "Trip", "saving", 1), targetDate: Date.UTC(2026, 8, 9) };
    const wrapper = arrangePage([camera, trip]);
    expect(wrapper.get("h1").text()).toBe("Plan");
    expect(wrapper.get(".plan-detail").text()).toContain("$40.00");
    await wrapper.get('[aria-label="View plan for Trip"]').trigger("click");
    const detail = wrapper.get(".plan-detail");
    expect(detail.text()).toContain("Trip");
    expect(detail.get('[role="progressbar"]').attributes("aria-valuenow")).toBe("0");
    await detail.get("button.back").trigger("click");
    expect(wrapper.get(".plan-detail").text()).toContain("Camera");
    wrapper.unmount();
  });

  it("offers purchase correction for an older purchased goal after loading the next page", async () => {
    const wrapper = arrangePage();
    expect(wrapper.find('[aria-label="Correct Older headphones purchase"]').exists()).toBe(false);
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Load more from Purchase history")!
      .trigger("click");
    await wrapper.get('[aria-label="Correct Older headphones purchase"]').trigger("click");
    expect(wrapper.text()).toContain("Correct Older headphones purchase");
    wrapper.unmount();
  });
});
