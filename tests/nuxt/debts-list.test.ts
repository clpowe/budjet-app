import { flushPromises, mount } from "@vue/test-utils";
import { expect, it, vi } from "vite-plus/test";
import { ref } from "vue";
import type { Doc } from "../../convex/_generated/dataModel";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import DebtsList from "../../app/components/debts/list.vue";

type Debt = Doc<"debts">;

const { useDebts, reorder } = vi.hoisted(() => ({ useDebts: vi.fn(), reorder: vi.fn() }));
vi.mock("../../app/composables/use-debts", () => ({ useDebts }));

function makeDebt(id: string, creditor: string, payment: number, isPriority = false): Debt {
  return {
    _id: id as Debt["_id"],
    _creationTime: 1,
    creditor,
    isPriority,
    householdId: "household-1" as Debt["householdId"],
    paymentCents: BigInt(Math.round(payment * 100)),
  };
}

it("saves the new debt order after a keyboard move", async () => {
  reorder.mockResolvedValue({ success: true });
  useDebts.mockReturnValue({
    debts: ref([makeDebt("debt-1", "Visa", 125.5), makeDebt("debt-2", "Student loan", 300)]),
    update: vi.fn(),
    remove: vi.fn(),
    reorder,
  });
  const wrapper = mount(DebtsList, {
    global: {
      stubs: {
        Icon: true,
        LazyDebtsEdit: true,
        VueDraggable: { template: "<tbody><slot /></tbody>" },
      },
    },
  });

  await wrapper.get('button[aria-label="Move Visa, position 1 of 2"]').trigger("keydown", {
    key: "ArrowDown",
  });
  await flushPromises();

  expect(wrapper.findAll("tbody tr").map((row) => row.text())).toEqual([
    expect.stringContaining("Student loan"),
    expect.stringContaining("Visa"),
  ]);
  expect(reorder).toHaveBeenCalledWith({
    orderedIds: ["debt-2", "debt-1"],
  });
  expect(wrapper.get(".drag-handle").attributes("aria-label")).toBe(
    "Move Student loan, position 1 of 2",
  );
});
