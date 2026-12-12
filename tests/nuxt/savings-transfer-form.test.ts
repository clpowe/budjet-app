import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { flushPromises, mount } from "@vue/test-utils";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { ref } from "vue";
import type { Doc } from "../../convex/_generated/dataModel";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import TransferForm from "../../app/components/savings/transfer-form.vue";

const mutate = vi.hoisted(() => vi.fn());

mockNuxtImport("useConvexMutation", () => () => ({ mutate, isPending: ref(false) }));
mockNuxtImport("useDate", () => () => ({
  currentDate: ref(new Date("2026-03-10T16:00:00Z")),
  formatDateInput: (date: Date) => date.toISOString().slice(0, 10),
}));

beforeEach(() => {
  mutate.mockReset().mockResolvedValue("transfer-1");
});

async function fillAndSubmit(wrapper: ReturnType<typeof mount>, name: string, amount: string) {
  await wrapper.get('input[name="name"]').setValue(name);
  await wrapper.get('input[name="amount"]').setValue(amount);
  await wrapper.get("form").trigger("submit");
  await flushPromises();
}

it("adds a deposit dated today in cents and emits saved", async () => {
  const wrapper = mount(TransferForm);

  expect(wrapper.get<HTMLInputElement>('input[type="date"]').element.value).toBe("2026-03-10");
  expect(wrapper.get("button[type=submit]").text()).toBe("Add to savings");

  await fillAndSubmit(wrapper, "  Birthday gift ", "25.50");

  expect(mutate).toHaveBeenLastCalledWith({
    kind: "deposit",
    name: "Birthday gift",
    notes: "",
    amountCents: 2_550n,
    localDate: "2026-03-10",
  });
  expect(wrapper.emitted("saved")).toHaveLength(1);
});

it("withdraws when asked to", async () => {
  const wrapper = mount(TransferForm, { props: { kind: "withdrawal" } });

  expect(wrapper.get("button[type=submit]").text()).toBe("Withdraw");
  await fillAndSubmit(wrapper, "Vet bill", "40");

  expect(mutate).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: "withdrawal", amountCents: 4_000n }),
  );
});

it("edits an existing transfer by id", async () => {
  const transfer = {
    _id: "transfer-1",
    kind: "deposit",
    name: "Bonus",
    notes: "",
    amountCents: 10_000n,
    localDate: "2026-03-01",
  } as Doc<"savingsTransfers">;
  const wrapper = mount(TransferForm, { props: { transfer } });

  expect(wrapper.get("button[type=submit]").text()).toBe("Save changes");

  await wrapper.get('input[name="amount"]').setValue("120");
  await wrapper.get("form").trigger("submit");
  await flushPromises();

  expect(mutate).toHaveBeenLastCalledWith({
    transferId: "transfer-1",
    name: "Bonus",
    notes: "",
    amountCents: 12_000n,
    localDate: "2026-03-01",
  });
});

it("shows the server error and does not emit saved", async () => {
  mutate.mockRejectedValue(new Error("Savings can't go below $0"));
  const wrapper = mount(TransferForm, { props: { kind: "withdrawal" } });

  await fillAndSubmit(wrapper, "Too much", "500");

  expect(wrapper.text()).toContain("Savings can't go below $0");
  expect(wrapper.emitted("saved")).toBeUndefined();
});
