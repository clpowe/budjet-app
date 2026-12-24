import { describe, expect, it } from "vite-plus/test";
import { nextBill, type Schedule } from "../../shared/utils/bills";
import { defaultPaydays, paydayDate } from "../../shared/utils/paydays";

// Characterization baseline for phase 1 step 1 of docs/plans/2026-12-23-bills-forecast.md.
// Permanent expectations pin behavior the plan keeps. Known discrepancies pin current
// behavior that the plan says must change; when a phase fixes one, its test fails and
// must be updated deliberately.

const base: Schedule = {
  name: "Bill",
  date: "",
  amount: -1000n,
  notes: "",
  frequency: "Never",
  payday: false,
  month: "2026-12",
  anchor: 1,
};
const bill = (date: string, amount: bigint, extra: Partial<Schedule> = {}): Schedule => ({
  ...base,
  date,
  amount,
  month: date.slice(0, 7) || "2026-12",
  anchor: Number(date.slice(-2)) || 1,
  ...extra,
});

describe("nextBill", () => {
  it("restores the anchor day after a short month", () => {
    const feb = nextBill({ ...bill("2027-01-31", -1000n), frequency: "Monthly", anchor: 31 });
    expect(feb).toMatchObject({ date: "2027-02-28", month: "2027-02" });
    expect(nextBill(feb!)).toMatchObject({ date: "2027-03-31", month: "2027-03" });
  });
});

describe("payday calendar", () => {
  it("moves a payday off a Monday federal holiday to the prior business day", () => {
    // MLK Day 2027 is Monday, January 18.
    expect(paydayDate("2027-01-1", { ...defaultPaydays, first: 18 })).toBe("2027-01-15");
  });

  it("moves a payday off Thanksgiving to the prior business day", () => {
    expect(paydayDate("2026-11-1", { ...defaultPaydays, first: 26 })).toBe("2026-11-25");
  });
});
