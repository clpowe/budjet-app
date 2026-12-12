import { describe, expect, it } from "vite-plus/test";
import {
  addMonthsInTimeZone,
  getLocalDateKey,
  getLocalDayBounds,
} from "../../shared/utils/local-date";

const timeZone = "America/New_York";

describe("getLocalDateKey", () => {
  it("uses the correct local day around New York DST boundaries", () => {
    expect(getLocalDateKey(Date.UTC(2026, 2, 8, 4, 59), timeZone)).toBe("2026-03-07");
    expect(getLocalDateKey(Date.UTC(2026, 2, 8, 5), timeZone)).toBe("2026-03-08");
  });
});

describe("getLocalDayBounds", () => {
  it("spans 23 and 25 hours on DST days", () => {
    const springForward = getLocalDayBounds("2026-03-08", timeZone);
    expect(springForward.endExclusiveTimestamp - springForward.startTimestamp).toBe(
      23 * 60 * 60 * 1_000,
    );

    const fallBack = getLocalDayBounds("2026-11-01", timeZone);
    expect(fallBack.endExclusiveTimestamp - fallBack.startTimestamp).toBe(25 * 60 * 60 * 1_000);
  });
});

describe("addMonthsInTimeZone", () => {
  it("keeps the household wall-clock time and clamps to the month's last day", () => {
    // Jan 31, 9:00 pm in New York is Feb 1 in UTC.
    const jan31Evening = Date.UTC(2026, 1, 1, 2);

    expect(addMonthsInTimeZone(jan31Evening, 1, timeZone)).toBe(Date.UTC(2026, 2, 1, 2));
    expect(getLocalDateKey(addMonthsInTimeZone(jan31Evening, 1, timeZone), timeZone)).toBe(
      "2026-02-28",
    );
    expect(getLocalDateKey(addMonthsInTimeZone(jan31Evening, -1, timeZone), timeZone)).toBe(
      "2025-12-31",
    );
  });
});
