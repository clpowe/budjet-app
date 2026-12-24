import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { flushPromises, mount } from "@vue/test-utils";
import { getFunctionName, type FunctionReference } from "convex/server";
import { computed, ref, shallowRef, type DefineComponent } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { BillsAccount } from "../../app/composables/use-bills-month";
import { defaultPaydays } from "../../shared/utils/paydays";

const BillsPage = import.meta.glob<DefineComponent>("../../app/pages/bills.vue", {
  eager: true,
  import: "default",
})["../../app/pages/bills.vue"]!;

const mutation = vi.hoisted(() => vi.fn());
const connectedRef = ref(true);
const queries = {
  "bills:view": shallowRef<unknown>(),
  "bills:obligations": shallowRef<unknown>(),
  "bills:undoPreview": shallowRef<unknown>(),
  "billMigration:getMigrationStatus": shallowRef<unknown>(),
  "billMigration:listProvisionalItems": shallowRef<unknown>(),
};

mockNuxtImport("useConvexClient", () => () => ({ mutation }));
mockNuxtImport("useConnected", () => () => connectedRef);
mockNuxtImport("useHousehold", () => () => ({
  effectiveTimeZone: ref("America/New_York"),
  members: ref([{ _id: "user_sam", name: "Sam" }]),
}));
mockNuxtImport("useHouseholdToday", () => () => ref("2026-12-12"));
mockNuxtImport("useConvexQuery", () => (query: FunctionReference<"query">) => {
  const data = queries[getFunctionName(query) as keyof typeof queries];
  return { data: computed(() => data.value), error: computed(() => null) };
});

/** Internet was due the 10th of October, November and December and never resolved. */
function account(overrides: Record<string, unknown> = {}) {
  return {
    balance: 40_000n,
    postedBalance: 40_000n,
    accountVersion: 3,
    rollout: "active",
    plansIncomplete: false,
    exceptions: [],
    funding: { preferences: defaultPaydays, since: "2026-12-01", records: [] },
    pending: [],
    plans: [
      {
        _id: "plan_1",
        _creationTime: 1,
        householdId: "hh_1",
        name: "Internet",
        amount: -6_500n,
        notes: "",
        date: "2026-10-10",
        month: "2026-10",
        anchor: 10,
        frequency: "Monthly",
        payday: false,
        revision: 1,
      },
    ],
    activity: [
      {
        _id: "act_1",
        _creationTime: 1,
        householdId: "hh_1",
        name: "Water",
        notes: "",
        amount: -3_500n,
        date: "2026-12-05",
        revision: 0,
        included: false,
        actionType: "payment",
        planId: "plan_9",
        slot: 0,
        actorId: "user_sam",
        requestId: "r1",
      },
    ],
    ...overrides,
  } as unknown as BillsAccount;
}

const owed = [
  ["2026-10-10", 0],
  ["2026-11-10", 1],
  ["2026-12-10", 2],
].map(([date, slot]) => ({
  planId: "plan_1",
  seriesId: "plan_1",
  slot,
  revision: 1,
  originalDate: date,
  date,
  name: "Internet",
  amount: 6_500n,
}));

const backlog = (overrides: Record<string, unknown> = {}) => ({
  items: owed,
  incomplete: false,
  next: null,
  accountVersion: 3,
  ...overrides,
});

let wrapper: ReturnType<typeof mount> | undefined;
function mountPage() {
  wrapper = mount(BillsPage, { attachTo: document.body });
  return wrapper;
}

type Page = ReturnType<typeof mountPage>;
const button = (page: Page, text: string) =>
  page.findAll("button").find((item) => item.text().startsWith(text))!;
const openDialog = (page: Page) =>
  page.findAll<HTMLDialogElement>("dialog").find(({ element }) => element.open)!;

beforeEach(() => {
  mutation.mockReset();
  connectedRef.value = true;
  queries["bills:view"].value = account();
  queries["bills:obligations"].value = backlog();
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = undefined;
});

describe("reviewed-household Bills page", () => {
  it("previews every action and marks a bill paid with the account version", async () => {
    mutation.mockResolvedValue({ status: "resolved", conflicts: [] });
    const page = mountPage();
    await page.get(".overdue__row").trigger("click");
    const dialog = openDialog(page);
    expect(dialog.get('[data-action="paid"]').text()).toContain("$400.00 → $335.00");
    expect(dialog.get('[data-action="reflected"]').text()).toContain("$400.00 → $400.00");
    expect(dialog.get('[data-action="skip"]').text()).toContain("$400.00 → $400.00");

    await dialog.get('[data-action="paid"]').trigger("click");
    await flushPromises();
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(mutation.mock.calls[0]![1]).toEqual({
      action: "paid",
      items: [{ planId: "plan_1", slot: 0, revision: 1 }],
      protect: { accountVersion: 3, requestId: expect.any(String) },
    });
    expect(openDialog(page)).toBeUndefined();
  });

  it("resolves a bulk selection together and reuses the request ID on retry", async () => {
    mutation.mockRejectedValueOnce(new Error("Server Error"));
    mutation.mockResolvedValueOnce({ status: "resolved", conflicts: [] });
    const page = mountPage();
    await button(page, "Select several").trigger("click");
    const boxes = page.findAll('.overdue__row input[type="checkbox"]');
    await boxes[0]!.setValue(true);
    await boxes[1]!.setValue(true);
    await button(page, "Resolve 2 selected").trigger("click");
    const dialog = openDialog(page);
    expect(dialog.text()).toContain("2 selected · total");
    expect(dialog.get('[data-action="paid"]').text()).toContain("$400.00 → $270.00");

    await dialog.get('[data-action="paid"]').trigger("click");
    await flushPromises();
    expect(dialog.text()).toContain("Nothing was changed");
    await dialog.get('[data-action="paid"]').trigger("click");
    await flushPromises();
    expect(mutation.mock.calls[1]![1]).toEqual(mutation.mock.calls[0]![1]);
    expect(mutation.mock.calls[0]![1].items).toHaveLength(2);
  });

  it("keeps the selection after a conflict, names who resolved it and asks again", async () => {
    mutation.mockImplementationOnce(async () => {
      const view = account();
      queries["bills:view"].value = account({
        accountVersion: 4,
        plans: [{ ...view.plans[0], slot: 1, date: "2026-11-10", month: "2026-11" }],
        activity: [
          {
            _id: "act_2",
            householdId: "hh_1",
            name: "Internet",
            notes: "",
            amount: 0n,
            date: "2026-12-12",
            included: false,
            actionType: "skip",
            planId: "plan_1",
            slot: 0,
            actorId: "user_sam",
          },
        ],
      });
      queries["bills:obligations"].value = backlog({ items: owed.slice(1), accountVersion: 4 });
      return { status: "conflict", conflicts: [{ planId: "plan_1", slot: 0 }] };
    });
    const page = mountPage();
    await button(page, "Select several").trigger("click");
    await button(page, "Select oldest 3").trigger("click");
    await button(page, "Resolve 3 selected").trigger("click");
    const dialog = openDialog(page);
    await dialog.get('[data-action="paid"]').trigger("click");
    await flushPromises();

    expect(dialog.text()).toContain("Nothing was saved");
    expect(dialog.text()).toMatch(/Internet \(due [^)]+\) was already resolved by Sam\./);
    expect(dialog.text()).toContain("2 selected · total");
    expect(dialog.get('[data-action="paid"]').attributes("disabled")).toBeDefined();

    await button(page, "I’ve reviewed this").trigger("click");
    mutation.mockResolvedValueOnce({ status: "resolved", conflicts: [] });
    await dialog.get('[data-action="paid"]').trigger("click");
    await flushPromises();
    expect(mutation.mock.calls[1]![1].protect.accountVersion).toBe(4);
  });

  it.each([
    ["truncated plans", () => (queries["bills:view"].value = account({ plansIncomplete: true }))],
    [
      "a partial backlog",
      () => (queries["bills:obligations"].value = backlog({ incomplete: true })),
    ],
    ["being offline", () => (connectedRef.value = false)],
    [
      "a backlog read from an older account version",
      () => (queries["bills:obligations"].value = backlog({ accountVersion: 2 })),
    ],
  ])("never reports funds as covered with %s", (_name, arrange) => {
    queries["bills:view"].value = account({ balance: 5_000_000n });
    arrange();
    const page = mountPage();
    expect(page.get(".status").attributes("data-status")).toMatch(/incomplete|stale/);
    expect(page.get(".account").text()).not.toContain("FUNDED");
  });

  it("offers the server's checkpoint choices before undoing", async () => {
    queries["bills:undoPreview"].value = {
      accountVersion: 7,
      balance: 40_000n,
      applied: -3_500n,
      checkpoint: { date: "2026-12-08", balance: 41_000n },
      reverse: { impact: 3_500n, balance: 43_500n },
      keep: { impact: 0n, balance: 40_000n },
      occurrence: {
        seriesId: "plan_9",
        slot: 0,
        originalDate: "2026-12-05",
        date: "2026-12-05",
        name: "Water",
        amount: -3_500n,
      },
    };
    mutation.mockResolvedValue(null);
    const page = mountPage();
    await button(page, "Activity").trigger("click");
    await page.get('button[aria-label="Undo · Water"]').trigger("click");
    const dialog = openDialog(page);
    expect(dialog.text()).toContain("Keep current balance");
    expect(dialog.text()).toContain("+$35.00 → $435.00");
    const submit = dialog.get("button[data-variant='primary']");
    expect(submit.attributes("disabled")).toBeDefined();

    await dialog.get('input[value="keep"]').setValue();
    await dialog.get("form").trigger("submit");
    await flushPromises();
    expect(mutation.mock.calls[0]![1]).toEqual({
      activityId: "act_1",
      choice: "keep",
      protect: { accountVersion: 7, requestId: expect.any(String) },
    });
  });
});
