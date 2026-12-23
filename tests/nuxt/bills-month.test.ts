import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { getFunctionName, type FunctionReference } from "convex/server";
import { computed, effectScope, nextTick, ref, shallowRef, type EffectScope, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { BillsAccount, PlanDoc } from "../../app/composables/use-bills-month";
import type { Id } from "../../convex/_generated/dataModel";
import { defaultPaydays } from "../../shared/utils/paydays";

const queryCalls = vi.hoisted(() => [] as { name: string; args: Ref<{ limit: number }> }[]);
const todayRef = ref("2026-12-17");
const dataRef = shallowRef<BillsAccount | null | undefined>(undefined);
const errorRef = shallowRef<Error | null>(null);

mockNuxtImport("useHousehold", () => () => ({
  effectiveTimeZone: ref("America/New_York"),
}));
mockNuxtImport("useHouseholdToday", () => () => todayRef);
mockNuxtImport(
  "useConvexQuery",
  () => (query: FunctionReference<"query">, args: Ref<{ limit: number }>) => {
    queryCalls.push({ name: getFunctionName(query), args });
    return {
      data: computed(() => dataRef.value),
      error: computed(() => errorRef.value),
    };
  },
);

const { useBillsMonth } = await import("../../app/composables/use-bills-month");

function makePlan(id: string, overrides: Partial<PlanDoc> = {}): PlanDoc {
  const date = overrides.date ?? "2026-12-10";
  return {
    _id: id as Id<"billPlans">,
    _creationTime: 1,
    householdId: "hh_1" as Id<"households">,
    name: "Bill",
    amount: -5_000n,
    notes: "",
    date,
    month: date ? date.slice(0, 7) : "2026-12",
    anchor: date ? Number(date.slice(-2)) : 1,
    frequency: "Never",
    payday: false,
    revision: 1,
    ...overrides,
  };
}

function makeAccount(overrides: Partial<BillsAccount> = {}): BillsAccount {
  return {
    balance: 100_000n,
    postedBalance: 105_000n,
    funding: {
      preferences: defaultPaydays,
      since: "2026-12-01",
      records: [],
    },
    pending: [],
    plans: [],
    activity: [],
    ...overrides,
  };
}

let scope: EffectScope | undefined;

function createBillsMonth() {
  scope = effectScope();
  const state = scope.run(() => useBillsMonth());
  if (!state) throw new Error("Failed to initialize useBillsMonth");
  return state;
}

beforeEach(() => {
  queryCalls.length = 0;
  todayRef.value = "2026-12-17";
  dataRef.value = makeAccount();
  errorRef.value = null;
});

afterEach(() => {
  scope?.stop();
  scope = undefined;
  vi.restoreAllMocks();
});

describe("useBillsMonth", () => {
  it("exposes empty derived state while the account is loading or missing", () => {
    dataRef.value = undefined;
    const state = createBillsMonth();

    expect(queryCalls).toHaveLength(1);
    expect(queryCalls[0]?.name).toBe("bills:view");
    expect(queryCalls[0]?.args.value).toEqual({ limit: 50 });
    expect(state.forecast.value).toBeNull();
    expect(state.nextDeposit.value).toBeUndefined();
    expect(state.followingDeposit.value).toBeUndefined();
    expect(state.attentionBills.value).toEqual([]);
    expect(state.transactions.value).toEqual([]);
    expect(state.pending.value).toEqual([]);
    expect(state.hasEarlier.value).toBe(false);

    dataRef.value = null;
    expect(state.forecast.value).toBeNull();
    expect(state.attentionBills.value).toEqual([]);
  });

  it("scrolls to top only when an account loads after a null snapshot", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    dataRef.value = undefined;
    createBillsMonth();

    dataRef.value = null;
    await nextTick();
    expect(scrollTo).not.toHaveBeenCalled();

    dataRef.value = makeAccount();
    await nextTick();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "instant" });

    dataRef.value = makeAccount({ balance: 90_000n });
    await nextTick();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it("navigates across past, current, and future months including year and leap boundaries", () => {
    const state = createBillsMonth();

    expect(state.current.value).toBe("2026-12-01");
    expect(state.selected.value).toBe("");
    expect(state.start.value).toBe("2026-12-01");
    expect(state.past.value).toBe(false);
    expect(state.future.value).toBe(false);
    expect(state.monthTitle.value).toBe("December 2026");
    expect(state.shortMonthLabel.value).toBe("December");
    expect(state.viewTab.value).toBe("upcoming");
    expect(state.viewOptions.value).toEqual([
      { value: "upcoming", label: "Upcoming" },
      { value: "activity", label: "Activity" },
    ]);

    state.moveMonth(true);
    expect(state.selected.value).toBe("2027-01-01");
    expect(state.start.value).toBe("2027-01-01");
    expect(state.future.value).toBe(true);
    expect(state.past.value).toBe(false);
    expect(state.monthTitle.value).toBe("January 2027");
    expect(state.shortMonthLabel.value).toBe("January");
    expect(state.viewOptions.value[0]?.label).toBe("Upcoming");

    state.moveMonth(false);
    expect(state.selected.value).toBe("");
    expect(state.start.value).toBe("2026-12-01");
    expect(state.future.value).toBe(false);
    expect(state.past.value).toBe(false);

    state.moveMonth(false);
    expect(state.selected.value).toBe("2026-11-01");
    expect(state.start.value).toBe("2026-11-01");
    expect(state.past.value).toBe(true);
    expect(state.future.value).toBe(false);
    expect(state.monthTitle.value).toBe("November 2026");
    expect(state.viewOptions.value[0]?.label).toBe("Outstanding");

    state.selectMonth("2028-01-01");
    state.moveMonth(true);
    expect(state.start.value).toBe("2028-02-01");
    state.moveMonth(true);
    expect(state.start.value).toBe("2028-03-01");
    state.moveMonth(false);
    expect(state.start.value).toBe("2028-02-01");

    state.selectMonth("2026-12-01");
    expect(state.selected.value).toBe("");

    state.viewTab.value = "activity";
    expect(state.activity.value).toBe(true);
    state.viewTab.value = "upcoming";
    expect(state.activity.value).toBe(false);
  });

  it("tracks today rollover differently when selected is empty versus pinned to a month", () => {
    todayRef.value = "2026-12-31";
    const state = createBillsMonth();
    expect(state.current.value).toBe("2026-12-01");
    expect(state.start.value).toBe("2026-12-01");

    todayRef.value = "2027-01-01";
    expect(state.current.value).toBe("2027-01-01");
    expect(state.selected.value).toBe("");
    expect(state.start.value).toBe("2027-01-01");

    state.selectMonth("2027-02-01");
    expect(state.selected.value).toBe("2027-02-01");
    expect(state.future.value).toBe(true);

    // Current behavior: selected stays pinned even once today catches up to that month.
    todayRef.value = "2027-02-01";
    expect(state.current.value).toBe("2027-02-01");
    expect(state.selected.value).toBe("2027-02-01");
    expect(state.future.value).toBe(false);
    expect(state.past.value).toBe(false);

    state.selectMonth(state.current.value);
    expect(state.selected.value).toBe("");
  });

  it("skips late unconfirmed deposits in nextDeposit and switches deposit source only for future months", () => {
    dataRef.value = makeAccount({
      funding: {
        preferences: defaultPaydays,
        since: "2026-11-01",
        records: [],
      },
    });
    const state = createBillsMonth();

    // Nov 13, Nov 30, and Dec 15 are all before today (2026-12-17) and unconfirmed.
    expect(state.forecast.value?.awaiting.map((d) => d.date)).toEqual([
      "2026-11-13",
      "2026-11-30",
      "2026-12-15",
    ]);
    expect(state.forecast.value?.awaiting.every((d) => d.late && d.projectedAmount === 0n)).toBe(
      true,
    );
    expect(state.nextDeposit.value?.date).toBe("2026-12-31");
    expect(state.followingDeposit.value?.date).toBe("2027-01-15");

    // Past month still has future === false, so nextDeposit comes from forecast.upcoming, not deposits ([]).
    state.selectMonth("2026-11-01");
    expect(state.past.value).toBe(true);
    expect(state.forecast.value?.deposits).toEqual([]);
    expect(state.nextDeposit.value?.date).toBe("2026-12-31");
    expect(state.followingDeposit.value?.date).toBe("2027-01-15");

    // Future month has future === true, so visible deposits switch to forecast.deposits for that month.
    state.selectMonth("2027-01-01");
    expect(state.future.value).toBe(true);
    expect(state.forecast.value?.deposits.map((d) => d.date)).toEqual(["2027-01-15", "2027-01-29"]);
    expect(state.nextDeposit.value?.date).toBe("2027-01-15");
    expect(state.followingDeposit.value?.date).toBe("2027-01-29");
    expect(state.forecast.value?.awaiting.map((d) => d.date)).toEqual([
      "2026-11-13",
      "2026-11-30",
      "2026-12-15",
    ]);
  });

  it("treats a same-day unconfirmed payday as upcoming and jumps across New Year when the last slot is late", () => {
    todayRef.value = "2026-12-15";
    dataRef.value = makeAccount();
    const state = createBillsMonth();

    expect(state.forecast.value?.awaiting).toEqual([]);
    expect(state.nextDeposit.value).toMatchObject({
      date: "2026-12-15",
      late: false,
      projectedAmount: defaultPaydays.deposit,
    });
    expect(state.followingDeposit.value?.date).toBe("2026-12-31");

    todayRef.value = "2026-12-31";
    dataRef.value = makeAccount({
      funding: {
        preferences: defaultPaydays,
        since: "2026-12-01",
        records: [
          { key: "2026-12-1", date: "2026-12-15", amount: 250_000n },
          { key: "2026-12-2", date: "2026-12-29", amount: undefined },
        ],
      },
    });
    expect(state.forecast.value?.awaiting.map((d) => d.date)).toEqual(["2026-12-29"]);
    expect(state.nextDeposit.value?.date).toBe("2027-01-15");
    expect(state.followingDeposit.value?.date).toBe("2027-01-29");
  });

  it("characterizes attentionBills filtering for unassigned, preview, non-debit, and due dates", () => {
    dataRef.value = makeAccount({
      plans: [
        makePlan("overdue", { name: "Internet", date: "2026-12-10", amount: -6_500n }),
        makePlan("due_today", { name: "Trash", date: "2026-12-17", amount: -3_000n }),
        makePlan("weekly", {
          name: "Groceries",
          date: "2026-12-08",
          amount: -10_000n,
          frequency: "Weekly",
        }),
        makePlan("unassigned_late", {
          name: "Unassigned P1",
          date: "",
          month: "2026-12",
          period: 1,
          amount: -2_500n,
        }),
        makePlan("unassigned_future", {
          name: "Unassigned P2",
          date: "",
          month: "2026-12",
          period: 2,
          amount: -1_500n,
        }),
        makePlan("future_bill", { name: "Rent", date: "2026-12-20", amount: -120_000n }),
        makePlan("income", { name: "Rebate", date: "2026-12-09", amount: 5_000n }),
        makePlan("zero", { name: "Placeholder", date: "2026-12-09", amount: 0n }),
      ],
    });
    const state = createBillsMonth();

    // Unassigned period-1 bill is assigned to the Dec 15 payday in the timeline and counted in due/obligations,
    // but excluded from attentionBills because plan.date is empty.
    const unassignedRow = state.forecast.value?.timeline.find(
      (row) => row.kind === "bill" && row.event.plan._id === "unassigned_late",
    );
    expect(unassignedRow).toBeDefined();
    expect(unassignedRow?.kind === "bill" && unassignedRow.event.date).toBe("2026-12-15");
    expect(unassignedRow?.kind === "bill" && unassignedRow.event.plan.date).toBe("");
    expect(state.forecast.value?.due).toBe(173_500n);
    expect(state.forecast.value?.obligations).toBe(173_500n);

    // Weekly bill emits a base row (Dec 8) and a preview row (Dec 15); only the base row needs attention.
    const previewRow = state.forecast.value?.timeline.find(
      (row) =>
        row.kind === "bill" && row.event.plan._id === "weekly" && row.event.date === "2026-12-15",
    );
    expect(previewRow?.kind === "bill" && previewRow.event.preview).toBe(true);

    expect(state.attentionBills.value.map((row) => [row.event.plan._id, row.event.date])).toEqual([
      ["weekly", "2026-12-08"],
      ["overdue", "2026-12-10"],
      ["due_today", "2026-12-17"],
    ]);

    // Leaving the current month clears attentionBills in both directions.
    state.selectMonth("2027-01-01");
    expect(state.attentionBills.value).toEqual([]);
    state.selectMonth("2026-11-01");
    expect(state.attentionBills.value).toEqual([]);
  });

  it("documents the prior-month discrepancy where older bills are skipped in current month and not flagged in past month", () => {
    dataRef.value = makeAccount({
      plans: [
        makePlan("prior_month", {
          name: "November Gas",
          date: "2026-11-28",
          month: "2026-11",
          amount: -4_000n,
        }),
      ],
    });
    const state = createBillsMonth();

    // Known discrepancy: outlook skips events before both current and selected months.
    expect(state.forecast.value?.previousDue).toBe("2026-11");
    expect(state.forecast.value?.timeline.filter((row) => row.kind === "bill")).toEqual([]);
    expect(state.forecast.value?.timeline.map((row) => row.kind)).toEqual(["deposit"]);
    expect(state.attentionBills.value).toEqual([]);

    // Navigating to November exposes the row in the timeline, yet attentionBills stays empty (start !== current).
    state.selectMonth("2026-11-01");
    expect(
      state.forecast.value?.timeline.some(
        (row) => row.kind === "bill" && row.event.plan._id === "prior_month",
      ),
    ).toBe(true);
    expect(state.attentionBills.value).toEqual([]);
  });

  it("filters pending and activity to the selected month, computes running balances, and stops auto-loading at 1000", async () => {
    const activity = Array.from({ length: 50 }, (_, index) => ({
      _id: `act_${index}` as Id<"billActivity">,
      _creationTime: 50 - index,
      householdId: "hh_1" as Id<"households">,
      name: `Posted ${index}`,
      notes: "",
      amount: -100n,
      date: "2026-12-10",
      revision: 0,
      included: index === 1,
    }));
    dataRef.value = makeAccount({
      postedBalance: 45_000n,
      pending: [
        {
          id: "pend_dec" as Id<"billPending">,
          name: "Dec Pending",
          date: "2026-12-11",
          amount: -2_000n,
        },
        {
          id: "pend_nov" as Id<"billPending">,
          name: "Nov Pending",
          date: "2026-11-30",
          amount: -3_000n,
        },
      ],
      activity,
    });
    const state = createBillsMonth();

    expect(state.pending.value.map((p) => p.id)).toEqual(["pend_dec"]);
    expect(state.transactions.value.slice(0, 3).map((item) => item.balance)).toEqual([
      45_000n,
      45_100n,
      45_100n,
    ]);
    expect(state.hasEarlier.value).toBe(true);

    // Manually paging increases limit by 50 and updates the query arg ref.
    state.loadEarlier();
    expect(state.limit.value).toBe(100);
    expect(queryCalls[0]?.args.value).toEqual({ limit: 100 });
    expect(state.hasEarlier.value).toBe(false);

    // With activity tab open and an empty selected month, watchEffect raises limit while below 1000.
    dataRef.value = makeAccount({
      activity: Array.from({ length: 100 }, (_, index) => ({
        ...activity[0]!,
        _id: `act_100_${index}` as Id<"billActivity">,
      })),
    });
    state.selectMonth("2026-11-01");
    state.viewTab.value = "activity";
    await nextTick();
    expect(state.pending.value).toEqual([]);
    expect(state.limit.value).toBe(150);

    // Auto-pagination caps at 1000.
    state.limit.value = 1000;
    dataRef.value = makeAccount({
      activity: Array.from({ length: 1000 }, (_, index) => ({
        ...activity[0]!,
        _id: `act_1000_${index}` as Id<"billActivity">,
      })),
    });
    await nextTick();
    expect(state.hasEarlier.value).toBe(true);
    expect(state.limit.value).toBe(1000);
  });
});
