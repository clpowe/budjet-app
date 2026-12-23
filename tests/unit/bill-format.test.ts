import { describe, expect, it } from "vite-plus/test";
import {
  billRowStatus,
  dateLabel,
  daysBetween,
  gutterParts,
  money,
} from "../../app/utils/bill-format";

describe("dateLabel", () => {
  it("omits the year for dates in the same year as today", () => {
    expect(dateLabel("2026-12-15", "2026-12-12")).toBe("Dec 15");
    expect(dateLabel("2026-01-01", "2026-12-12")).toBe("Jan 1");
  });

  it("includes the year for dates in another year", () => {
    expect(dateLabel("2027-01-05", "2026-12-12")).toBe("Jan 5, 2027");
    expect(dateLabel("2025-11-30", "2026-12-12")).toBe("Nov 30, 2025");
  });
});

describe("gutterParts", () => {
  it("splits uppercase short month and day", () => {
    expect(gutterParts("2026-03-07")).toEqual({ mon: "MAR", day: "7" });
    expect(gutterParts("2026-12-25")).toEqual({ mon: "DEC", day: "25" });
  });
});

describe("money", () => {
  it("formats signed money with a leading plus only for positive amounts", () => {
    expect(money(2500n)).toBe("+$25.00");
    expect(money(-2500n)).toBe("-$25.00");
    expect(money(0n)).toBe("$0.00");
  });
});

describe("daysBetween", () => {
  it("returns positive, zero, and negative day differences", () => {
    expect(daysBetween("2026-12-12", "2026-12-15")).toBe(3);
    expect(daysBetween("2026-12-12", "2026-12-12")).toBe(0);
    expect(daysBetween("2026-12-12", "2026-12-09")).toBe(-3);
    expect(daysBetween("2027-01-02", "2026-12-30")).toBe(-3);
  });

  it("returns NaN for invalid dates", () => {
    expect(daysBetween("2026-12-12", "not-a-date")).toBeNaN();
    expect(daysBetween("2026-02-30", "2026-03-01")).toBeNaN();
  });
});

describe("billRowStatus", () => {
  const today = "2026-12-12";
  const bill = { hasDueDate: true, preview: false, excluded: false };

  it("marks overdue and same-day bills as due", () => {
    expect(billRowStatus("2026-12-10", bill, today)).toEqual({
      tone: "overdue",
      label: "overdue",
      due: true,
    });
    expect(billRowStatus("2026-12-12", bill, today)).toEqual({
      tone: "today",
      label: "today",
      due: true,
    });
  });

  it("keeps later bills quiet", () => {
    expect(billRowStatus("2026-12-13", bill, today)).toEqual({
      tone: "neutral",
      label: "",
      due: false,
    });
  });

  it("never calls an undated bill overdue but lets it be paid from its payday", () => {
    const undated = { ...bill, hasDueDate: false };
    expect(billRowStatus("2026-12-15", undated, today)).toEqual({
      tone: "neutral",
      label: "no due date",
      due: false,
    });
    expect(billRowStatus("2026-12-10", undated, today)).toEqual({
      tone: "neutral",
      label: "no due date",
      due: true,
    });
  });

  it("labels forecasts and excluded money, and never makes a forecast due", () => {
    expect(billRowStatus("2026-12-20", { ...bill, preview: true }, today).label).toBe("forecast");
    expect(billRowStatus("2026-12-12", { ...bill, preview: true }, today).due).toBe(false);
    expect(billRowStatus("2026-12-20", { ...bill, excluded: true }, today).label).toBe(
      "excluded until received",
    );
  });
});
