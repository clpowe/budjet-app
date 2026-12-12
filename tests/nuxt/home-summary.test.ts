import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { createAgent } from "@ui-sdk/vue/agent";
import { mount, RouterLinkStub } from "@vue/test-utils";
import { expect, it, vi } from "vite-plus/test";
import { nextTick, reactive, shallowRef } from "vue";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import HomePage from "../../app/pages/home.vue";

const { useConvexQueryMock, useRouteMock } = vi.hoisted(() => ({
  useConvexQueryMock: vi.fn(),
  useRouteMock: vi.fn(),
}));
mockNuxtImport("useConvexQuery", () => useConvexQueryMock);
mockNuxtImport("useRoute", () => useRouteMock);
mockNuxtImport("useDate", () => () => ({
  setDate: () => {},
  displayDate: shallowRef("Dec 5, 2026"),
  currentMonth: shallowRef("December"),
  currentDate: shallowRef(new Date(0)),
}));

it("shows household budget metrics and preserves the month and goal views", async () => {
  const loaded = {
    budget: {
      dailyAllowance: 5000n,
      carriedOver: 2000n,
      todayBudget: 7000n,
      leftToday: 6199n,
      movedToSavingsThisMonth: 5200n,
    },
    spending: {
      today: { total: 1201n, fromAllowance: 801n },
      monthToDate: { total: 12450n, averageDailyFromAllowance: 2400n },
    },
    savings: { balance: 3800n },
    leftoverOffer: null as null | { localDate: string; amount: bigint; monthEnded: boolean },
    nextGoal: {
      name: "Dining table",
      estimatedCost: 20000n,
      allocated: 3800n,
      remaining: 16200n,
      progressBasisPoints: 1900,
    },
  };
  const route = reactive({ path: "/home/today" });
  const summary = shallowRef<typeof loaded>();
  useRouteMock.mockReturnValue(route);
  useConvexQueryMock.mockReturnValue({ data: summary });
  const agent = createAgent();
  const wrapper = mount(HomePage, {
    attachTo: document.body,
    global: {
      stubs: {
        NuxtPage: true,
        HouseholdChat: true,
        NuxtLink: RouterLinkStub,
        SavingsLeftoverPrompt: true,
      },
    },
  });

  try {
    expect(wrapper.text()).toContain("Loading budget");
    expect(wrapper.text()).not.toContain("$0.00");
    expect(agent.snapshot().map(({ label }) => label)).toContain("Open in Talk");

    summary.value = loaded;
    await nextTick();
    expect(wrapper.get(".hero-amount").text()).toContain("$61.99");
    expect(wrapper.get(".hero-amount").text()).toContain("Left in today’s budget");
    expect(wrapper.text()).toContain("$8.01");
    expect(wrapper.text()).toContain("$70.00");
    expect(wrapper.text()).toContain("Carried over");
    expect(wrapper.text()).toContain("$38.00");
    expect(wrapper.find("savings-leftover-prompt-stub").exists()).toBe(false);

    summary.value = {
      ...loaded,
      leftoverOffer: { localDate: "2026-12-04", amount: 2000n, monthEnded: false },
    };
    await nextTick();
    expect(wrapper.find("savings-leftover-prompt-stub").exists()).toBe(true);

    summary.value = {
      ...loaded,
      budget: { ...loaded.budget, carriedOver: -3000n, todayBudget: 2000n, leftToday: -500n },
    };
    await nextTick();
    expect(wrapper.get(".hero-amount").text()).toContain("Over today’s budget");
    expect(wrapper.text()).toContain("Overspent earlier");
    summary.value = loaded;
    await nextTick();

    route.path = "/home/month";
    await nextTick();
    expect(wrapper.get("h2").text()).toBe("Spent in December");
    expect(wrapper.get(".hero-amount").text()).toContain("$124.50");

    route.path = "/home/plan";
    await nextTick();
    expect(wrapper.get("h2").text()).toBe("Dining table");
    expect(wrapper.get('[role="progressbar"]').attributes("aria-valuenow")).toBe("19");
    expect(wrapper.text()).toContain("$162.00");
  } finally {
    wrapper.unmount();
  }
});
