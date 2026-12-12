import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vite-plus/test";
import type { Doc, Id } from "../../convex/_generated/dataModel";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import PurchaseHistory from "../../app/components/goals/purchase-history.vue";
// @ts-expect-error Nuxt transforms Vue SFC imports in this test project.
import PurchaseDialog from "../../app/components/goals/purchase-dialog.vue";

type Goal = Doc<"goals">;

const householdId = "household-1" as Id<"households">;
const ownerId = "user-1" as Id<"users">;

function makeGoal(status: Goal["status"] = "saving"): Goal {
  return {
    _id: "goal-camera" as Id<"goals">,
    _creationTime: 1,
    householdId,
    name: "Camera",
    estimatedCostCents: 10_000n,
    priority: "high",
    notes: "For the trip",
    status,
    ...(status === "saving" ? { order: 0 } : {}),
    ...(status === "purchased"
      ? {
          purchasedBy: ownerId,
          purchasedAt: Date.UTC(2026, 7, 18, 16),
          expenseId: "expense-camera" as Id<"expenses">,
        }
      : {}),
    createdBy: ownerId,
    updatedBy: ownerId,
    createdAt: 1,
    updatedAt: 1,
  };
}

const trip: Goal = {
  ...makeGoal(),
  _id: "goal-trip" as Id<"goals">,
  name: "Trip",
  estimatedCostCents: 5_000n,
  order: 1,
};

function mountDialog() {
  return mount(PurchaseDialog, {
    props: {
      open: true,
      item: makeGoal(),
      mode: "purchase",
      purchaseLocalDate: "2026-08-19",
      activeGoals: [makeGoal(), trip],
      availableSavingsCents: 10_000n,
    },
    attachTo: document.body,
  });
}

describe("GoalsPurchaseDialog", () => {
  it("updates the breakdown as the amount changes and submits only the amount and date", async () => {
    const wrapper = mountDialog();
    const input = wrapper.get<HTMLInputElement>('input[name="actualAmount"]');

    await input.setValue("120.00");

    const breakdown = wrapper.get('[data-test="purchase-breakdown"]');
    expect(breakdown.text()).toContain("Amount paid$120.00");
    expect(breakdown.text()).toContain("From savings$100.00");
    expect(breakdown.text()).toContain("From daily budget$20.00");
    expect(wrapper.emitted("request-preview")).toBeUndefined();

    await wrapper.get("form").trigger("submit");

    expect(wrapper.emitted("submit")?.at(-1)?.[0]).toEqual({
      goalId: "goal-camera",
      actualAmountCents: 12_000n,
      purchaseLocalDate: "2026-08-19",
    });

    wrapper.unmount();
  });
});

describe("GoalsPurchaseHistory", () => {
  function mountHistory() {
    return mount(PurchaseHistory, {
      props: {
        items: [makeGoal("purchased")],
      },
      global: {
        stubs: {
          NuxtLink: {
            props: ["to"],
            template: '<a :href="to"><slot /></a>',
          },
        },
      },
    });
  }

  it("requires confirmation before undoing a purchase", async () => {
    const wrapper = mountHistory();

    await wrapper.get('button[aria-label="Undo Camera purchase"]').trigger("click");

    expect(wrapper.get('[role="alertdialog"]').text()).toContain(
      "This removes the linked expense and restores Camera to the bottom of Saving for.",
    );
    expect(wrapper.emitted("undo")).toBeUndefined();

    await wrapper.get('button[aria-label="Confirm undo Camera purchase"]').trigger("click");

    expect(wrapper.emitted("undo")?.[0]?.[0]).toBe("goal-camera");
  });
});
