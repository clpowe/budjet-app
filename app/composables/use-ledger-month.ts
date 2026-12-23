import { computed, type Ref } from "vue";
import { api } from "../../convex/_generated/api";
import { addLocalDays, formatLocalDate, getNextMonthStart } from "../../shared/utils/local-date";
import { formatCents } from "../../shared/utils/money-cents";
import { formatCalendarDollars } from "../utils/chart-options";
import { dailyBudgetOn, type BudgetSource } from "../utils/spending-charts";

/** The month around `day`: its expenses, totals, limits and calendar cells. */
export function useLedgerMonth(
  day: Ref<string>,
  today: Ref<string>,
  household: Ref<BudgetSource | null | undefined>,
) {
  const first = computed(() => `${day.value.slice(0, 7)}-01`);
  const next = computed(() => getNextMonthStart(first.value));

  const days = computed(() =>
    Array.from({ length: Number(addLocalDays(next.value, -1).slice(-2)) }, (_, i) =>
      addLocalDays(first.value, i),
    ),
  );

  const { data, error } = useConvexQuery(
    api.expenses.spendingMonth,
    computed(() => ({ start: first.value })),
  );

  const loaded = computed(() => Boolean(household.value) && data.value?.start === first.value);

  const entries = computed(
    () => data.value?.entries.filter((row) => row.localDate === day.value) ?? [],
  );

  const removed = computed(
    () => data.value?.removed?.filter((row) => row.localDate === day.value) ?? [],
  );

  const totals = computed(() => {
    const sums: Record<string, bigint> = {};
    let month = 0n;
    for (const row of data.value?.entries ?? []) {
      sums[row.localDate] = (sums[row.localDate] ?? 0n) + row.amountCents;
      month += row.amountCents;
    }
    return { month, sums };
  });

  function limit(targetDate: string) {
    return household.value ? dailyBudgetOn(household.value, targetDate) : 0n;
  }

  const currentLimit = computed(() => limit(day.value));
  const spent = computed(() => totals.value.sums[day.value] ?? 0n);

  const calendarDays = computed(() =>
    days.value.map((cellDate) => {
      const cents = totals.value.sums[cellDate] ?? 0n;
      const over = loaded.value && cents > limit(cellDate);
      const showTotal = loaded.value && cellDate <= today.value;
      const fullDate = formatLocalDate(cellDate, { dateStyle: "long" });
      return {
        date: cellDate,
        over,
        label: showTotal
          ? `${fullDate}, ${formatCents(cents)} spent${over ? ", over budget" : ""}`
          : fullDate,
        total: showTotal ? formatCalendarDollars(cents) : "",
      };
    }),
  );

  return {
    error,
    loaded,
    first,
    next,
    days,
    entries,
    removed,
    totals,
    limit,
    currentLimit,
    spent,
    calendarDays,
  };
}
