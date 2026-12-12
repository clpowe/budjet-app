import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { ref } from "vue";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import LeftoverPrompt from "../../app/components/savings/leftover-prompt.vue";

const mutate = vi.hoisted(() => vi.fn());

mockNuxtImport("useConvexMutation", () => () => ({ mutate, isPending: ref(false) }));

beforeEach(() => {
  mutate.mockReset().mockResolvedValue(null);
});

const offer = { localDate: "2026-12-11", amount: 3_250n, monthEnded: false };

it("moves the full leftover by default", async () => {
  const wrapper = mount(LeftoverPrompt, { props: { offer } });

  expect(wrapper.get("h2").text()).toBe("$32.50 left over");
  expect(wrapper.get("input").element.value).toBe("32.50");

  await wrapper.get("form").trigger("submit");
  await flushPromises();

  expect(mutate).toHaveBeenLastCalledWith({ forLocalDate: "2026-12-11", amountCents: 3_250n });
});

it("moves part of the leftover", async () => {
  const wrapper = mount(LeftoverPrompt, { props: { offer } });

  await wrapper.get("input").setValue("10");
  await wrapper.get("form").trigger("submit");
  await flushPromises();

  expect(mutate).toHaveBeenLastCalledWith({ forLocalDate: "2026-12-11", amountCents: 1_000n });
});

it("carries the leftover over", async () => {
  const wrapper = mount(LeftoverPrompt, { props: { offer } });

  const carry = wrapper.findAll("button").find((button) => button.text() === "Carry over");
  await carry!.trigger("click");
  await flushPromises();

  expect(mutate).toHaveBeenLastCalledWith({ forLocalDate: "2026-12-11" });
});

it("offers to let last month's leftover go on the 1st", () => {
  const wrapper = mount(LeftoverPrompt, {
    props: { offer: { localDate: "2026-11-30", amount: 500n, monthEnded: true } },
  });

  expect(wrapper.text()).toContain("won’t carry into this month");
  expect(wrapper.findAll("button").map((button) => button.text())).toContain("Let it go");
});

it("rejects a malformed amount without calling the server", async () => {
  const wrapper = mount(LeftoverPrompt, { props: { offer } });

  await wrapper.get("input").setValue("ten");
  await wrapper.get("form").trigger("submit");
  await flushPromises();

  expect(mutate).not.toHaveBeenCalled();
  expect(wrapper.get('[role="alert"]').text()).toBe("Enter an amount like 12.50.");
});

it("shows the server error", async () => {
  mutate.mockRejectedValue(new Error("This leftover offer is no longer open"));
  const wrapper = mount(LeftoverPrompt, { props: { offer } });

  await wrapper.get("form").trigger("submit");
  await flushPromises();

  expect(wrapper.get('[role="alert"]').text()).toBe("This leftover offer is no longer open");
});
