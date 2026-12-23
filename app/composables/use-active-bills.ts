import { computed, ref, type Ref } from "vue";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { activeForecast } from "../../shared/utils/bill-active-forecast";
import type { ObligationsSnapshot } from "../../shared/utils/bill-obligations";
import type { BillsAccount } from "./use-bills-month";
import { resolvableBills, statusView } from "../utils/bill-active-view";

const PAGE = 200;
const MAX_PAGE = 500;

const monthsBetween = (from: string, to: string) =>
  (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
  Number(to.slice(5, 7)) -
  Number(from.slice(5, 7));

/** Forecast, backlog and status for one reviewed household's selected month. */
export function useActiveBills(
  account: Ref<BillsAccount>,
  today: Ref<string>,
  start: Ref<string>,
  queryError: Ref<Error | null>,
) {
  const connected = useConnected();
  const limit = ref(PAGE);
  const { data: backlog, error: backlogError } = useConvexQuery(
    api.bills.obligations,
    computed(() => ({ today: today.value, limit: limit.value })),
  );

  const computedForecast = computed(() => {
    try {
      return activeForecast(account.value, today.value, {
        month: start.value.slice(0, 7),
        // The engine reads at most ten years ahead.
        months: Math.min(120, Math.max(12, monthsBetween(today.value, start.value) + 1)),
      });
    } catch (cause) {
      console.error(cause);
      return null;
    }
  });

  /** Both reads must describe the same account before anything is resolved. */
  const synced = computed(
    () => !!backlog.value && backlog.value.accountVersion === (account.value.accountVersion ?? 0),
  );

  const snapshot = computed<ObligationsSnapshot<Id<"billPlans">> | null>(() =>
    synced.value
      ? {
          accountVersion: backlog.value!.accountVersion,
          incomplete: backlog.value!.incomplete,
          items: resolvableBills<Id<"billPlans">>(
            backlog.value!.items,
            computedForecast.value?.occurrences ?? [],
          ),
        }
      : null,
  );

  const overdue = computed(
    () => backlog.value?.items.filter((item) => item.date < today.value) ?? [],
  );

  const status = computed(() =>
    statusView({
      forecast: computedForecast.value,
      backlogIncomplete: backlog.value?.incomplete ?? false,
      stale: !connected.value
        ? "You’re offline."
        : queryError.value || backlogError.value
          ? "The latest figures couldn’t be loaded."
          : synced.value
            ? ""
            : "Checking for overdue bills…",
      today: today.value,
    }),
  );

  const canLoadMore = computed(() => !!backlog.value?.next && limit.value < MAX_PAGE);

  return {
    forecast: computedForecast,
    backlog,
    backlogError,
    snapshot,
    overdue,
    status,
    canLoadMore,
    loadMore: () => {
      limit.value = MAX_PAGE;
    },
  };
}
