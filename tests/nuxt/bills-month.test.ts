import { mockNuxtImport } from "@nuxt/test-utils/runtime";
import { getFunctionName, type FunctionReference } from "convex/server";
import { computed, effectScope, nextTick, ref, shallowRef, type EffectScope, type Ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { BillsAccount } from "../../app/composables/use-bills-month";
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
