import { getLocalDateKey, getLocalDayBounds } from "../../shared/utils/local-date";

export function useHouseholdToday(timeZone: Ref<string>) {
  const today = ref("");
  let timer: ReturnType<typeof setTimeout> | undefined;

  function refresh() {
    clearTimeout(timer);
    const now = Date.now();
    today.value = getLocalDateKey(now, timeZone.value);
    // Household days can be 23 or 25 hours across a daylight saving change.
    const { endExclusiveTimestamp } = getLocalDayBounds(today.value, timeZone.value);
    timer = setTimeout(refresh, endExclusiveTimestamp - now);
  }

  watch(() => timeZone.value, refresh, { immediate: true });
  useEventListener(document, "visibilitychange", () => {
    if (!document.hidden) refresh();
  });
  useEventListener(window, "pageshow", refresh);
  onScopeDispose(() => clearTimeout(timer));
  return today;
}
