import { describe, expect, it } from "vite-plus/test";
import { countLocalDays, getLocalDateKey } from "../../shared/utils/local-date";

const timeZone = "America/New_York";

describe("getLocalDateKey", () => {
  it("uses the correct local day around New York DST boundaries", () => {
    expect(getLocalDateKey(Date.UTC(2026, 2, 8, 4, 59), timeZone)).toBe("2026-03-07");
    expect(getLocalDateKey(Date.UTC(2026, 2, 8, 5), timeZone)).toBe("2026-03-08");
  });
});

describe("countLocalDays", () => {
  it("counts calendar days across New York DST boundaries without 23 or 25 hour drift", () => {
    expect(countLocalDays("2026-03-07", "2026-03-09")).toBe(2);
    expect(countLocalDays("2026-11-01", "2026-11-02")).toBe(1);
    expect(countLocalDays("2026-03-01", "2026-04-01")).toBe(31);
  });
});
