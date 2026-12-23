import { describe, expect, it } from "vite-plus/test";
import { formatDaysRemainingLabel, getDaysDelta, goalReadiness } from "../../app/utils/plan-format";

describe("getDaysDelta", () => {
  it("is zero for the same day", () => {
    expect(getDaysDelta("2026-08-19", "2026-08-19")).toBe(0);
  });

  it("is positive for a future target", () => {
    expect(getDaysDelta("2026-08-19", "2026-08-29")).toBe(10);
  });

  it("is negative for an overdue target", () => {
    expect(getDaysDelta("2026-08-19", "2026-08-10")).toBe(-9);
    expect(getDaysDelta("2026-03-10", "2026-03-09")).toBe(-1);
  });

  it("counts across a leap day in both directions", () => {
    expect(getDaysDelta("2028-02-28", "2028-03-01")).toBe(2);
    expect(getDaysDelta("2028-03-01", "2028-02-28")).toBe(-2);
  });

  it("counts across a New York DST boundary without drift", () => {
    expect(getDaysDelta("2026-03-07", "2026-03-09")).toBe(2);
    expect(getDaysDelta("2026-11-02", "2026-11-01")).toBe(-1);
  });

  it("returns zero when either date is missing", () => {
    expect(getDaysDelta("", "2026-08-29")).toBe(0);
    expect(getDaysDelta("2026-08-19", "")).toBe(0);
    expect(getDaysDelta("", "")).toBe(0);
  });
});

describe("formatDaysRemainingLabel", () => {
  it("labels the target day, future days and overdue days", () => {
    expect(formatDaysRemainingLabel("2026-08-19", "2026-08-19")).toBe("TARGET TODAY");
    expect(formatDaysRemainingLabel("2026-08-19", "2026-08-20")).toBe("1 DAY LEFT");
    expect(formatDaysRemainingLabel("2026-08-19", "2026-08-22")).toBe("3 DAYS LEFT");
    expect(formatDaysRemainingLabel("2026-08-19", "2026-08-18")).toBe("1 DAY PAST TARGET");
    expect(formatDaysRemainingLabel("2026-08-19", "2026-08-10")).toBe("9 DAYS PAST TARGET");
  });
});

describe("goalReadiness", () => {
  it("is ready once nothing remains, whatever is allocated", () => {
    expect(goalReadiness({ remainingCents: 0n, allocatedCents: 500n })).toBe("ready");
    expect(goalReadiness({ remainingCents: 0n, allocatedCents: 0n })).toBe("ready");
  });

  it("separates partially funded from unfunded goals", () => {
    expect(goalReadiness({ remainingCents: 400n, allocatedCents: 100n })).toBe("partial");
    expect(goalReadiness({ remainingCents: 500n, allocatedCents: 0n })).toBe("unfunded");
  });
});
