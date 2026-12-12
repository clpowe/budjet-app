import { api } from "@generated/api";
import { addLocalDays, getLocalDateKey, getLocalDayBounds } from "~~/shared/utils/local-date";
import {
  fundingAmount,
  parseSpendingDate,
  spendingRange,
  summarizeLedger,
  type SpendingFunding,
  type SpendingPeriod,
} from "../utils/spending-ledger";

export function useSpendingLedger() {
  const route = useRoute();
  const { currentDate, timeZone } = useDate();
  const { data: household } = useConvexQuery(api.households.getMyHousehold, {});
  const period = computed<SpendingPeriod>(() => {
    const value = route.query.period;
    return value === "day" || value === "week" ? value : "month";
  });
  const date = computed(
    () =>
      parseSpendingDate(route.query.date) ??
      getLocalDateKey(currentDate.value.getTime(), timeZone.value),
  );
  const funding = computed<SpendingFunding | undefined>(() => {
    const value = route.query.funding;
    return value === "allowance" || value === "savings" ? value : undefined;
  });
  const selectedId = computed(() => {
    const value = route.query.entry ?? route.query.expense;
    return typeof value === "string" ? value : undefined;
  });

  const range = computed(() => spendingRange(date.value, period.value));
  const lastDay = computed(() => addLocalDays(range.value.end, -1));
  const queryRange = computed(() =>
    spendingRange(date.value, period.value === "day" ? "week" : period.value),
  );
  const firstMonth = computed(() => `${queryRange.value.start.slice(0, 7)}-01`);
  const lastMonth = computed(() => `${addLocalDays(queryRange.value.end, -1).slice(0, 7)}-01`);
  const crossesMonths = computed(() => firstMonth.value !== lastMonth.value);

  function monthlyQuery(monthStart: Ref<string>) {
    const asOfTimestamp = computed(
      () => getLocalDayBounds(monthStart.value, timeZone.value).startTimestamp,
    );
    const query = useConvexQuery(
      api.expenses.listMonthlyTransactions,
      computed(() => ({ asOfTimestamp: asOfTimestamp.value })),
    );
    // The query adapter retains the last month until its new subscription returns.
    watch(
      asOfTimestamp,
      () => {
        query.data.value = undefined;
        query.error.value = null;
      },
      { flush: "sync" },
    );
    return query;
  }

  // Convex shares identical subscriptions when both endpoints lie in the same month.
  const first = monthlyQuery(firstMonth);
  const last = monthlyQuery(lastMonth);
  const error = computed(
    () => first.error.value ?? (crossesMonths.value ? last.error.value : null),
  );
  const monthlyRows = computed(() => {
    const startRows = first.data.value;
    if (!startRows || !crossesMonths.value) return startRows;
    const endRows = last.data.value;
    return endRows ? [...endRows, ...startRows] : undefined;
  });
  const periodRows = computed(() =>
    monthlyRows.value?.filter(
      ({ localDate }) => localDate >= range.value.start && localDate < range.value.end,
    ),
  );
  const fundingRows = computed(() =>
    (periodRows.value ?? []).filter(
      (tx) => !funding.value || fundingAmount(tx, funding.value) > 0n,
    ),
  );
  const summary = computed(() => summarizeLedger(periodRows.value ?? [], range.value));
  const selected = computed(() => monthlyRows.value?.find((tx) => tx._id === selectedId.value));
  const allowance = computed(() => household.value?.allowanceCents);

  return {
    date,
    period,
    funding,
    selectedId,
    selected,
    range,
    lastDay,
    periodRows,
    monthlyRows,
    fundingRows,
    summary,
    allowance,
    timeZone,
    error,
  };
}
