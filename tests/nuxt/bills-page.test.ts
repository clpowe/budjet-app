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
let lastLimitRef: Ref<{ limit: number }> | undefined;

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
    lastLimitRef = args;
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
  it("renders hero balance, creates the query once, and scrolls to top when an account first appears", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    dataRef.value = null;
    const page = mountPage();
    expect(queryCalls).toHaveLength(1);
    expect(queryCalls[0]?.name).toBe("bills:view");

    dataRef.value = makeAccount();
    await flushPromises();

    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "instant" });
    expect(page.get(".account__top").text()).toContain("Available balance");
    expect(page.get(".balance").text()).toBe("$400.00");
    expect(page.get(".account").text()).toContain("Posted balance");
    expect(page.get(".account").text()).toContain("$450.00");
    expect(page.get(".account").text()).toContain("Pending (1)");
    expect(page.get(".account").text()).toContain("-$50.00");
    expect(queryCalls).toHaveLength(1);
  });

  it("opens the attention list and launches the confirm editor for an overdue bill", async () => {
    const page = mountPage();
    const attention = page.get(".bills-attention");
    expect(attention.text()).toContain("1 bill needs you");
    expect(attention.text()).toContain("$65.00");

    await attention.get('button[data-variant="primary"]').trigger("click");
    expect(attention.text()).toContain("Hide review list");
    expect(attention.text()).toContain("Internet");

    await attention.get('button[aria-label="Review and mark paid · Internet"]').trigger("click");
    const openDialog = page
      .findAll<HTMLDialogElement>("dialog")
      .find((dialog) => dialog.element.open);
    expect(openDialog).toBeDefined();
    expect(openDialog!.text()).toContain("Confirm payment");
    expect(openDialog!.text()).toContain("Internet · This occurrence only");
    expect(openDialog!.get<HTMLInputElement>(".bill-editor__amount").element.value).toBe("65.00");
  });

  it("shows a confirm button only on due bills and reaches the rest through the row", async () => {
    const page = mountPage();
    const row = (name: string) => page.findAll(".entry").find((r) => r.text().includes(name))!;
    const dialog = () =>
      page.findAll<HTMLDialogElement>("dialog").find(({ element }) => element.open)!;

    expect(row("Internet").text()).toContain("overdue");
    expect(row("Internet").text()).not.toContain("Balance after");
    expect(row("Internet").find('[aria-label="Mark paid · Internet"]').exists()).toBe(true);

    expect(row("Rent").text()).toContain("Balance after");
    expect(row("Rent").find(".entry-confirm").exists()).toBe(false);
    await row("Rent").get(".details").trigger("click");
    expect(dialog().text()).toContain("Edit schedule");
    await dialog()
      .findAll("button")
      .find((b) => b.text() === "Mark paid")!
      .trigger("click");
    expect(dialog().text()).toContain("Rent · This occurrence only");
    expect(dialog().get<HTMLInputElement>(".bill-editor__amount").element.value).toBe("1200.00");
    dialog().element.close();

    await page.get(".deposit .details").trigger("click");
    expect(dialog().text()).toContain("Confirm deposit");
    await dialog()
      .findAll("button")
      .find((b) => b.text() === "Change date")!
      .trigger("click");
    expect(dialog().text()).toContain("Change payday");
  });

  it("navigates months and clears selected when returning to the current month", async () => {
    const page = mountPage();
    expect(page.get(".month-picker h2").text()).toBe("December 2026");
    expect(page.findAll(".bills__util-btn").some((b) => b.text() === "This month")).toBe(false);

    await page.get('button[aria-label="Next month"]').trigger("click");
    expect(page.get(".month-picker h2").text()).toBe("January 2027");
    expect(page.get(".account__top").text()).toContain("Carryover from last month");
    expect(page.findAll(".bills__util-btn").some((b) => b.text() === "This month")).toBe(true);

    // Navigating back to the current month via Previous month clears selected.
    await page.get('button[aria-label="Previous month"]').trigger("click");
    expect(page.get(".month-picker h2").text()).toBe("December 2026");
    expect(page.findAll(".bills__util-btn").some((b) => b.text() === "This month")).toBe(false);
  });

  it("computes activity running balances backwards from postedBalance while skipping included rows", async () => {
    const page = mountPage();
    await page
      .findAll("button")
      .find((b) => b.text() === "Activity")!
      .trigger("click");

    const postedRows = page.findAll("button.details.posted");
    expect(postedRows).toHaveLength(3);

    // Posted balance starts at $450.00.
    // Phone (-$40.00, included: false) -> After $450.00; next running = 450 - (-40) = 490.
    expect(postedRows[0]!.text()).toContain("Phone");
    expect(postedRows[0]!.text()).toContain("-$40.00");
    expect(postedRows[0]!.text()).toContain("After $450.00");

    // Water (-$35.00, included: true) -> skipped from running balance, no "After".
    expect(postedRows[1]!.text()).toContain("Water");
    expect(postedRows[1]!.text()).toContain("In opening balance");
    expect(postedRows[1]!.text()).not.toContain("After");

    // Opening balance (+$490.00, included: false) -> After $490.00 (not shifted by Water).
    expect(postedRows[2]!.text()).toContain("Opening balance");
    expect(postedRows[2]!.text()).toContain("After $490.00");
  });

  it("raises limit by 50 up to 1000 when Activity is open and the month has no rows", async () => {
    const pageOf50 = Array.from({ length: 50 }, (_, i) => ({
      _id: `act_${i}` as Id<"billActivity">,
      _creationTime: i,
      householdId: "hh_1" as Id<"households">,
      name: `Bill ${i}`,
      notes: "",
      amount: -100n,
      date: "2026-12-10",
      revision: 0,
      included: false,
    }));
    dataRef.value = makeAccount({ activity: pageOf50 });
    const page = mountPage();

    await page
      .findAll("button")
      .find((b) => b.text() === "Activity")!
      .trigger("click");
    await page.get('button[aria-label="Previous month"]').trigger("click");
    await flushPromises();

    // Limit bumped from 50 -> 100 (and stops there because activity.length 50 !== 100).
    expect(lastLimitRef?.value).toEqual({ limit: 100 });
  });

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

  it("describes the release buttons and ignores Enter in the date field while confirming", async () => {
    const page = mountPage();
    const tab = (label: string) => page.findAll("button").find((b) => b.text() === label)!;
    await tab("Activity").trigger("click");
    await tab("Release").trigger("click");

    const keep = tab("Keep pending");
    const warning = document.getElementById(keep.attributes("aria-describedby")!);
    expect(warning?.textContent).toContain("Release this pending entry?");

    await page.get(".pending-card__form").trigger("submit");
    expect(mutation).not.toHaveBeenCalled();
  });

  it("keeps the settlement lock and error when switching tabs", async () => {
    const page = mountPage();
    const tab = (label: string) => page.findAll("button").find((b) => b.text() === label)!;
    await tab("Activity").trigger("click");
    const request = Promise.withResolvers<null>();
    mutation.mockReturnValueOnce(request.promise);
    await page.get(".pending-card__form").trigger("submit");

    await tab("Upcoming").trigger("click");
    await tab("Activity").trigger("click");
    await page.get(".pending-card__form").trigger("submit");
    expect(mutation).toHaveBeenCalledTimes(1);

    await tab("Upcoming").trigger("click");
    request.reject(new Error("Backend error"));
    await flushPromises();
    await tab("Activity").trigger("click");
    expect(page.get('[role="alert"]').text()).toBe(
      "Couldn’t update this entry. Check the posting date and try again.",
    );
  });

  it("resets inline release confirmation when details closes or the pending entry disappears", async () => {
    const page = mountPage();
    await page
      .findAll("button")
      .find((b) => b.text() === "Activity")!
      .trigger("click");

    const details = page.get<HTMLDetailsElement>(".pending-card");
    details.element.open = true;
    await details.trigger("toggle");

    await page
      .findAll(".pending-card button")
      .find((b) => b.text() === "Release")!
      .trigger("click");
    expect(page.find(".pending-card__confirm").exists()).toBe(true);

    // Closing details resets the confirmation.
    details.element.open = false;
    await details.trigger("toggle");
    expect(page.find(".pending-card__confirm").exists()).toBe(false);

    // Re-open confirmation, then remove the pending item from account data.
    details.element.open = true;
    await details.trigger("toggle");
    await page
      .findAll(".pending-card button")
      .find((b) => b.text() === "Release")!
      .trigger("click");
    expect(page.find(".pending-card__confirm").exists()).toBe(true);

    dataRef.value = makeAccount({ pending: [] });
    await flushPromises();
    expect(page.find(".pending-card__confirm").exists()).toBe(false);

    // Re-adding the same pending id starts clean, not stuck in confirmation.
    dataRef.value = makeAccount();
    await flushPromises();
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
