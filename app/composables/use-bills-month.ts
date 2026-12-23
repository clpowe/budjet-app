import type { FunctionReturnType } from "convex/server";
import { computed, ref, watch, watchEffect } from "vue";
import { api } from "../../convex/_generated/api";
import { outlook } from "../../shared/utils/bills";
import { addLocalDays, formatLocalDate, getNextMonthStart } from "../../shared/utils/local-date";

export type BillsAccount = NonNullable<FunctionReturnType<typeof api.bills.view>>;
export type PlanDoc = BillsAccount["plans"][number];
export type PendingEntry = BillsAccount["pending"][number];
export type ActivityDoc = BillsAccount["activity"][number] & {
  /** Set on a corrected row: what it now says. */
  current?: { name: string; notes: string; amount: bigint; date: string; removed: boolean };
};
export type ActivityTransaction = ActivityDoc & { balance: bigint };
export type BillsForecast = ReturnType<typeof outlook<PlanDoc>>;
export type TimelineRow = BillsForecast["timeline"][number];
export type BillTimelineRow = Extract<TimelineRow, { kind: "bill" }>;

export function useBillsMonth() {
  const { effectiveTimeZone } = useHousehold();
  const today = useHouseholdToday(effectiveTimeZone);
  const activity = ref(false);
  const selected = ref("");
  const limit = ref(50);

  const current = computed(() => today.value.slice(0, 7) + "-01");
  const start = computed(() => selected.value || current.value);
  const future = computed(() => start.value > current.value);
  const past = computed(() => start.value < current.value);
  const end = computed(() => getNextMonthStart(start.value));
  const monthTitle = computed(() =>
    formatLocalDate(start.value, { month: "long", year: "numeric" }),
  );
  const shortMonthLabel = computed(() => formatLocalDate(start.value, { month: "long" }));

  const viewTab = computed({
    get: () => (activity.value ? "activity" : "upcoming"),
    set: (value: string) => {
      activity.value = value === "activity";
    },
  });

  const viewOptions = computed(() => [
    { value: "upcoming", label: past.value ? "Outstanding" : "Upcoming" },
    { value: "activity", label: "Activity" },
  ]);

  function selectMonth(date: string) {
    selected.value = date === current.value ? "" : date;
  }

  function moveMonth(forward: boolean) {
    selectMonth(forward ? end.value : addLocalDays(start.value, -1).slice(0, 7) + "-01");
  }

  function loadEarlier() {
    limit.value += 50;
  }

  const { data, error } = useConvexQuery(
    api.bills.view,
    computed(() => ({ limit: limit.value })),
  );

  watch(
    data,
    (account, previous) => {
      if (account && previous === null) window.scrollTo({ top: 0, behavior: "instant" });
    },
    { flush: "post" },
  );

  /** Reviewed households use the protected view and its own forecast. */
  const reviewed = computed(
    () => data.value?.rollout === "active" || data.value?.rollout === "paused",
  );

  const forecast = computed(() =>
    data.value && !reviewed.value
      ? outlook(data.value.plans, data.value.balance, today.value, start.value, data.value.funding)
      : null,
  );

  const visibleDeposits = computed(() =>
    future.value ? forecast.value?.deposits : forecast.value?.upcoming,
  );
  const nextDeposit = computed(() => visibleDeposits.value?.[0]);
  const followingDeposit = computed(() => visibleDeposits.value?.[1]);

  const attentionBills = computed<BillTimelineRow[]>(() => {
    const currentForecast = forecast.value;
    if (!currentForecast || start.value !== current.value) return [];
    return currentForecast.timeline.filter(
      (row): row is BillTimelineRow =>
        row.kind === "bill" &&
        !row.event.preview &&
        row.event.plan.amount < 0n &&
        !!row.event.plan.date &&
        row.event.date <= today.value,
    );
  });

  // Work backwards from the live balance, including when older activity isn't loaded.
  const transactions = computed<ActivityTransaction[]>(() => {
    const account = data.value;
    if (!account) return [];
    let after = account.postedBalance;
    return account.activity
      .map((item) => {
        const balance = after;
        if (!item.included) after -= item.amount;
        return { ...item, balance };
      })
      .filter((item) => item.date >= start.value && item.date < end.value);
  });

  const pending = computed<PendingEntry[]>(
    () =>
      data.value?.pending.filter((item) => item.date >= start.value && item.date < end.value) ?? [],
  );

  const hasEarlier = computed(
    () =>
      data.value?.activity.length === limit.value &&
      (data.value.activity.at(-1)?.date ?? "") >= start.value,
  );

  watchEffect(() => {
    if (activity.value && hasEarlier.value && !transactions.value.length && limit.value < 1000)
      limit.value += 50;
  });

  return {
    today,
    activity,
    selected,
    limit,
    current,
    start,
    future,
    past,
    monthTitle,
    shortMonthLabel,
    viewTab,
    viewOptions,
    selectMonth,
    moveMonth,
    loadEarlier,
    data,
    error,
    reviewed,
    forecast,
    nextDeposit,
    followingDeposit,
    attentionBills,
    transactions,
    pending,
    hasEarlier,
  };
}
