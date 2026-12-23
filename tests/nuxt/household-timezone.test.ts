import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { DefineComponent } from "vue";

const householdPagePath = "../../app/pages/household.vue";
const householdPages = import.meta.glob<DefineComponent>("../../app/pages/household.vue", {
  eager: true,
  import: "default",
});

const state = vi.hoisted(() => ({
  household: {
    value: {
      _id: "household-1",
      inviteCode: "ABC123",
      name: "Rivera family",
      timeZone: "America/New_York",
    },
  },
  members: {
    value: [] as Array<{
      _id: string;
      name?: string;
      email: string;
      role: "owner" | "member";
    }>,
  },
  effectiveTimeZone: { value: "America/New_York" },
  updateTimeZone: vi.fn(),
  user: {
    value: {
      _id: "user-1",
      role: "owner",
    },
  },
}));

mockNuxtImport("useState", () => () => ({ value: true }));
mockNuxtImport("useHousehold", () => {
  return () => ({
    household: state.household,
    members: state.members,
    effectiveTimeZone: state.effectiveTimeZone,
    updateTimeZone: state.updateTimeZone,
  });
});

mockNuxtImport("useConvexUser", () => {
  return () => ({ user: state.user });
});

function mountPage() {
  const HouseholdPage = householdPages[householdPagePath];
  if (!HouseholdPage) throw new Error(`Missing test page ${householdPagePath}`);

  return mount(HouseholdPage, {
    global: {
      stubs: {
        AccountExit: true,
      },
    },
  });
}

describe("Household timezone settings", () => {
  beforeEach(() => {
    state.members.value = [];
    state.household.value = {
      _id: "household-1",
      inviteCode: "ABC123",
      name: "Rivera family",
      timeZone: "America/New_York",
    };
    state.effectiveTimeZone.value = "America/New_York";
    state.user.value = {
      _id: "user-1",
      role: "owner",
    };
    state.updateTimeZone.mockReset();
    state.updateTimeZone.mockResolvedValue({
      success: true,
      currentTimeZone: "America/New_York",
      pendingTimeZone: "America/Los_Angeles",
      pendingTimeZoneEffectiveAt: Date.UTC(2026, 7, 15, 4),
    });
  });

  it("lets the owner schedule a household timezone change", async () => {
    const wrapper = mountPage();
    const select = wrapper.get<HTMLSelectElement>('[data-test="time-zone-select"]');

    expect(select.element.value).toBe("America/New_York");

    await select.setValue("America/Los_Angeles");
    await flushPromises();

    expect(state.updateTimeZone).toHaveBeenCalledWith("America/Los_Angeles");
    expect(wrapper.text()).toContain("Timezone update saved.");
  });

  it("shows members that only the owner can change the timezone", () => {
    state.user.value = {
      _id: "user-2",
      role: "member",
    };

    const wrapper = mountPage();

    expect(wrapper.find('[data-test="time-zone-select"]').exists()).toBe(false);
    expect(wrapper.text()).toContain("Only the household owner can change the budget timezone.");
  });

  it("renders sorted member names, fallback emails, initials, and avatar labels", () => {
    state.members.value = [
      { _id: "u3", name: "", email: "", role: "member" },
      { _id: "u2", name: "   ", email: "zoe@example.com", role: "member" },
      { _id: "u1", name: "  Alice   Smith ", email: "alice@example.com", role: "owner" },
    ];

    const wrapper = mountPage();
    const rows = wrapper.findAll(".member-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]!.get(".member-row__name").text()).toContain("Alice   Smith");
    expect(rows[0]!.get(".member-avatar").text()).toBe("A");
    expect(rows[1]!.get(".member-row__name").text()).toBe("");
    expect(rows[1]!.get(".member-avatar").text()).toBe("?");
    expect(rows[2]!.get(".member-row__name").text()).toBe("zoe@example.com");
    expect(rows[2]!.get(".member-avatar").text()).toBe("Z");

    expect(wrapper.get(".household-avatars").attributes("aria-label")).toBe(
      "Household members: Alice   Smith & Member & zoe",
    );
  });
});
