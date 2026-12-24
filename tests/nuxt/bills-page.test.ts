import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { flushPromises, mount } from "@vue/test-utils";
import { getFunctionName, type FunctionReference } from "convex/server";
import { computed, ref, shallowRef, type DefineComponent, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { BillsAccount } from "../../app/composables/use-bills-month";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { defaultPaydays } from "../../shared/utils/paydays";

const billsPagePath = "../../app/pages/bills.vue";
const billsPages = import.meta.glob<DefineComponent>("../../app/pages/bills.vue", {
  eager: true,
  import: "default",
});
const BillsPage = billsPages[billsPagePath]!;

const mutation = vi.hoisted(() => vi.fn());
const queryCalls = vi.hoisted(() => [] as { name: string; args: unknown }[]);

const connectedRef = ref(true);
const dataRef = shallowRef<BillsAccount | null | undefined>(undefined);
const errorRef = shallowRef<Error | null>(null);

mockNuxtImport("useConvexClient", () => () => ({ mutation }));
mockNuxtImport("useConnected", () => () => connectedRef);
mockNuxtImport("useHousehold", () => () => ({
  effectiveTimeZone: ref("America/New_York"),
  members: ref([]),
}));
mockNuxtImport("useHouseholdToday", () => () => ref("2026-12-12"));
mockNuxtImport(
  "useConvexQuery",
  () => (query: FunctionReference<"query">, args: Ref<{ limit: number }>) => {
    const name = getFunctionName(query);
    queryCalls.push({ name, args });
    return {
      data: computed(() => dataRef.value),
      error: computed(() => errorRef.value),
    };
  },
);

function makeAccount(overrides: Partial<BillsAccount> = {}): BillsAccount {
  return {
    balance: 40_000n,
    postedBalance: 45_000n,
    funding: {
      preferences: defaultPaydays,
      since: "2026-12-01",
      records: [],
    },
    pending: [
      {
        id: "pend_1" as Id<"billPending">,
        name: "Electric",
        date: "2026-12-11",
        amount: -5_000n,
      },
    ],
    plans: [
      {
        _id: "plan_1" as Id<"billPlans">,
        _creationTime: 1,
        householdId: "hh_1" as Id<"households">,
        name: "Internet",
        amount: -6_500n,
        notes: "Autopay",
        date: "2026-12-10",
        month: "2026-12",
        anchor: 10,
        frequency: "Monthly",
        payday: false,
        revision: 1,
      },
      {
        _id: "plan_2" as Id<"billPlans">,
        _creationTime: 2,
        householdId: "hh_1" as Id<"households">,
        name: "Rent",
        amount: -120_000n,
        notes: "",
        date: "2026-12-20",
        month: "2026-12",
        anchor: 20,
        frequency: "Monthly",
        payday: false,
        revision: 1,
      },
    ],
    activity: [
      {
        _id: "act_3" as Id<"billActivity">,
        _creationTime: 3,
        householdId: "hh_1" as Id<"households">,
        name: "Phone",
        notes: "",
        amount: -4_000n,
        date: "2026-12-11",
        revision: 0,
        included: false,
      },
      {
        _id: "act_2" as Id<"billActivity">,
        _creationTime: 2,
        householdId: "hh_1" as Id<"households">,
        name: "Water",
        notes: "",
        amount: -3_500n,
        date: "2026-12-05",
        revision: 0,
        included: true,
      },
      {
        _id: "act_1" as Id<"billActivity">,
        _creationTime: 1,
        householdId: "hh_1" as Id<"households">,
        name: "Opening balance",
        notes: "",
        amount: 49_000n,
        date: "2026-12-01",
        revision: 0,
        included: false,
      },
    ],
    ...overrides,
  };
}

let wrapper: ReturnType<typeof mount<typeof BillsPage>> | undefined;

function mountPage() {
  wrapper = mount(BillsPage, { attachTo: document.body });
  return wrapper;
}

beforeEach(() => {
  mutation.mockReset();
  queryCalls.length = 0;
  connectedRef.value = true;
  errorRef.value = null;
  dataRef.value = makeAccount();
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
  vi.restoreAllMocks();
});

describe("Bills page", () => {
  it("marks a pending entry posted with the submitted posting date", async () => {
    mutation.mockResolvedValueOnce(null);
    const page = mountPage();
    await page
      .findAll("button")
      .find((b) => b.text() === "Activity")!
      .trigger("click");

    const form = page.get(".pending-card__form");
    await form.get('input[name="postedOn"]').setValue("2026-12-11");
    await form.trigger("submit");
    await flushPromises();

    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation).toHaveBeenCalledWith(api.bills.settlePending, {
      id: "pend_1",
      postedOn: "2026-12-11",
    });
  });

  it("requires a two-step inline confirmation to release a pending entry and manages focus", async () => {
    const page = mountPage();
    await page
      .findAll("button")
      .find((b) => b.text() === "Activity")!
      .trigger("click");

    const details = page.get<HTMLDetailsElement>(".pending-card");
    details.element.open = true;
    await details.trigger("toggle");

    const releaseBtn = page.findAll(".pending-card button").find((b) => b.text() === "Release")!;
    await releaseBtn.trigger("click");
    await flushPromises();

    // First click must not mutate, must show the warning text and focus "Keep pending".
    expect(mutation).not.toHaveBeenCalled();
    expect(details.text()).toContain(
      "Release this pending entry? Its amount will be removed from the available balance calculation.",
    );
    const keepBtn = page.findAll(".pending-card button").find((b) => b.text() === "Keep pending")!;
    expect(document.activeElement).toBe(keepBtn.element);

    // Dismissing returns focus to Release without mutating.
    await keepBtn.trigger("click");
    await flushPromises();
    expect(mutation).not.toHaveBeenCalled();
    const restoredRelease = page
      .findAll(".pending-card button")
      .find((b) => b.text() === "Release")!;
    expect(document.activeElement).toBe(restoredRelease.element);

    // Re-opening and confirming calls settlePending with postedOn: null.
    await restoredRelease.trigger("click");
    await flushPromises();
    const request = Promise.withResolvers<null>();
    mutation.mockReturnValueOnce(request.promise);
    const confirmBtn = page
      .findAll(".pending-card button")
      .find((b) => b.text() === "Release entry")!;
    await confirmBtn.trigger("click");
    // Second click while settling is ignored by the settling lock.
    await confirmBtn.trigger("click");
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation).toHaveBeenCalledWith(api.bills.settlePending, {
      id: "pend_1",
      postedOn: null,
    });

    request.reject(new Error("Backend error"));
    await flushPromises();
    expect(page.get('[role="alert"]').text()).toBe(
      "Couldn’t update this entry. Check the posting date and try again.",
    );

    // Retrying succeeds.
    mutation.mockResolvedValueOnce(null);
    await confirmBtn.trigger("click");
    await flushPromises();
    expect(mutation).toHaveBeenCalledTimes(2);
    expect(page.find(".pending-card__confirm").exists()).toBe(false);
  });

  it("blocks pending settlement while offline and preserves attention list open state across months", async () => {
    const page = mountPage();
    const attentionBtn = page.get('.bills-attention button[data-variant="primary"]');
    await attentionBtn.trigger("click");
    expect(page.find(".bills-attention__list").exists()).toBe(true);

    await page.get('button[aria-label="Next month"]').trigger("click");
    expect(page.find(".bills-attention").exists()).toBe(false);
    await page.get('button[aria-label="Previous month"]').trigger("click");
    expect(page.find(".bills-attention__list").exists()).toBe(true);

    await page
      .findAll("button")
      .find((b) => b.text() === "Activity")!
      .trigger("click");
    connectedRef.value = false;
    await flushPromises();

    const releaseBtn = page
      .findAll<HTMLButtonElement>(".pending-card button")
      .find((b) => b.text() === "Release")!;
    const postBtn = page
      .findAll<HTMLButtonElement>(".pending-card button")
      .find((b) => b.text() === "Mark posted")!;
    expect(releaseBtn.element.disabled).toBe(true);
    expect(postBtn.element.disabled).toBe(true);
    await page.get(".pending-card__form").trigger("submit");
    expect(mutation).not.toHaveBeenCalled();
  });
});
