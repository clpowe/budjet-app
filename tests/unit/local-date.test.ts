import { describe, expect, it } from "vite-plus/test";
import {
  addLocalDays,
  formatLocalDate,
  countLocalDays,
  getLocalDateKey,
  getLocalDayBounds,
  getNextMonthStart,
} from "../../shared/utils/local-date";

const timeZone = "America/New_York";

describe("getLocalDateKey", () => {
  it("uses the correct local day around New York DST boundaries", () => {
    expect(getLocalDateKey(Date.UTC(2026, 2, 8, 4, 59), timeZone)).toBe("2026-03-07");
    expect(getLocalDateKey(Date.UTC(2026, 2, 8, 5), timeZone)).toBe("2026-03-08");
  });

  it("rejects a bad time zone or timestamp", () => {
    expect(() => getLocalDateKey(0, "Not/AZone")).toThrow("Invalid time zone");
    expect(() => getLocalDateKey(Number.NaN, timeZone)).toThrow("Timestamp must be finite");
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

describe("getNextMonthStart", () => {
  it("returns the first day of the following month", () => {
    expect(getNextMonthStart("2026-01-31")).toBe("2026-02-01");
    expect(getNextMonthStart("2026-12-15")).toBe("2027-01-01");
  });
});

describe("countLocalDays", () => {
  it("counts whole days from start (inclusive) to end (exclusive)", () => {
    expect(countLocalDays("2026-01-31", "2026-02-03")).toBe(3);
    expect(countLocalDays("2026-02-27", "2026-03-02")).toBe(3);
    expect(countLocalDays("2026-03-07", "2026-03-10")).toBe(3);
  });

  it("is zero when the range is empty or reversed", () => {
    expect(countLocalDays("2026-03-10", "2026-03-10")).toBe(0);
    expect(countLocalDays("2026-03-11", "2026-03-10")).toBe(0);
  });

  it("counts across leap days and not across non-leap February ends", () => {
    expect(countLocalDays("2028-02-27", "2028-03-01")).toBe(3);
    expect(countLocalDays("2028-02-28", "2028-02-29")).toBe(1);
    expect(countLocalDays("2027-02-28", "2027-03-01")).toBe(1);
    expect(countLocalDays("2028-02-29", "2029-02-28")).toBe(365);
  });

  it("counts calendar days across New York DST boundaries without 23 or 25 hour drift", () => {
    expect(countLocalDays("2026-03-07", "2026-03-09")).toBe(2);
    expect(countLocalDays("2026-11-01", "2026-11-02")).toBe(1);
    expect(countLocalDays("2026-03-01", "2026-04-01")).toBe(31);
  });

  it("rejects invalid or empty dates", () => {
    expect(() => countLocalDays("", "2026-03-10")).toThrow("Local date must use YYYY-MM-DD format");
    expect(() => countLocalDays("2026-03-10", "")).toThrow("Local date must use YYYY-MM-DD format");
    expect(() => countLocalDays("2026-02-30", "2026-03-10")).toThrow("Local date is invalid");
    expect(() => countLocalDays("2026-03-10", "not-a-date")).toThrow(
      "Local date must use YYYY-MM-DD format",
    );
  });
});

describe("addLocalDays", () => {
  it("moves across month, year and leap-day boundaries", () => {
    expect(addLocalDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addLocalDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addLocalDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addLocalDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addLocalDays("2026-03-10", 0)).toBe("2026-03-10");
  });

  it("rejects fractional days and invalid dates", () => {
    expect(() => addLocalDays("2026-03-10", 1.5)).toThrow("Days must be a whole number");
    expect(() => addLocalDays("2026-02-30", 1)).toThrow("Local date is invalid");
  });
});

describe("formatLocalDate", () => {
  it("formats the calendar date without shifting it by a time zone", () => {
    expect(formatLocalDate("2026-03-08", { month: "short", day: "numeric", year: "numeric" })).toBe(
      "Mar 8, 2026",
    );
    expect(
      formatLocalDate("2026-11-20", {
        weekday: "long",
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
    ).toBe("Friday, Nov 20, 2026");
  });

  it("rejects invalid dates", () => {
    expect(() => formatLocalDate("2026-02-30", { month: "short" })).toThrow(
      "Local date is invalid",
    );
  });
});
