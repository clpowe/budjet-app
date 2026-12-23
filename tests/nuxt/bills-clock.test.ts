import { afterEach, expect, it, vi } from "vitest";
import { effectScope, nextTick, ref } from "vue";
import { useHouseholdToday } from "../../app/composables/use-household-today";

afterEach(() => {
  vi.useRealTimers();
});

it("refreshes the Bills date at household midnight across DST and after resume", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-03-08T04:59:59Z"));
  const zone = ref("America/New_York");
  const scope = effectScope();
  try {
    const today = scope.run(() => useHouseholdToday(zone));
    await nextTick();
    expect(today?.value).toBe("2026-03-07");
    vi.advanceTimersByTime(1000);
    expect(today?.value).toBe("2026-03-08");
    vi.advanceTimersByTime(23 * 60 * 60 * 1000);
    expect(today?.value).toBe("2026-03-09");
    vi.setSystemTime(new Date("2026-03-12T06:00:00Z"));
    window.dispatchEvent(new Event("pageshow"));
    expect(today?.value).toBe("2026-03-12");
    zone.value = "America/Los_Angeles";
    await nextTick();
    expect(today?.value).toBe("2026-03-11");
  } finally {
    scope.stop();
  }
});
