import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { flushPromises, mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vite-plus/test";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import GoalsForm from "../../app/components/goals/form.vue";

const { toTransactionTimestampMock } = vi.hoisted(() => ({
  toTransactionTimestampMock: vi.fn((date: string) => {
    return date === "2026-08-20" ? 1_776_316_400_000 : Number.NaN;
  }),
}));

mockNuxtImport("useDate", () => () => ({
  toTransactionTimestamp: toTransactionTimestampMock,
}));

function makeModel() {
  return {
    name: "Camera",
    estimatedCost: "120.05",
    priority: "high" as const,
    targetDate: "",
    notes: "",
  };
}

describe("GoalsForm", () => {
  it("converts a decimal string to exact cents only when it emits submit", async () => {
    const wrapper = mount(GoalsForm, {
      props: {
        modelValue: makeModel(),
      },
    });

    await wrapper.find("form").trigger("submit");
    await flushPromises();

    expect(wrapper.emitted("submit")).toEqual([
      [
        {
          name: "Camera",
          estimatedCostCents: 12_005n,
          priority: "high",
          targetDate: undefined,
          notes: "",
        },
      ],
    ]);
  });
});
