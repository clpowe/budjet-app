import { describe, expect, it } from "vite-plus/test";
import { dailyBillBalances } from "../../app/utils/bill-balances";
import { nextBill, outlook, type Schedule } from "../../shared/utils/bills";
import { defaultPaydays, payCalendar, paydayDate, type Funding } from "../../shared/utils/paydays";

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
const funding: Funding = { since: "2026-12-01", preferences: defaultPaydays, records: [] };

describe("nextBill", () => {
  it("steps weekly and every two weeks from the stored date", () => {
    expect(nextBill({ ...bill("2026-12-31", -1000n), frequency: "Weekly" })?.date).toBe(
      "2027-01-07",
    );
    expect(nextBill({ ...bill("2026-12-31", -1000n), frequency: "Every two weeks" })?.date).toBe(
      "2027-01-14",
    );
  });

  it("restores the anchor day after a short month", () => {
    const feb = nextBill({ ...bill("2027-01-31", -1000n), frequency: "Monthly", anchor: 31 });
    expect(feb).toMatchObject({ date: "2027-02-28", month: "2027-02" });
    expect(nextBill(feb!)).toMatchObject({ date: "2027-03-31", month: "2027-03" });
  });

  it("restores the yearly leap-day anchor in the next leap year", () => {
    const first = nextBill({ ...bill("2028-02-29", -1000n), frequency: "Yearly", anchor: 29 });
    expect(first?.date).toBe("2029-02-28");
    const second = nextBill(first!);
    expect(second?.date).toBe("2030-02-28");
    expect(nextBill(nextBill(second!)!)?.date).toBe("2032-02-29");
  });

  it("returns null for Never and advances undated bills by month only", () => {
    expect(nextBill({ ...bill("2026-12-05", -1000n), frequency: "Never" })).toBeNull();
    const undated = nextBill({ ...base, frequency: "Monthly", anchor: 15, month: "2026-12" });
    expect(undated).toMatchObject({ date: "", month: "2027-01" });
  });
});

describe("outlook", () => {
  it("drops an unpaid prior-month bill from the current view, surfacing it only as previousDue", () => {
    // Known discrepancy: the plan says overdue obligations carry forward oldest first with
    // their original due dates. Today events dated before both the selected and current
    // months are skipped entirely.
    const result = outlook([bill("2026-11-20", -5000n)], 10000n, "2026-12-12", "2026-12-01");
    expect(result.rows).toEqual([]);
    expect(result.due).toBe(0n);
    expect(result.obligations).toBe(0n);
    expect(result.previousDue).toBe("2026-11");
    expect(result.projected).toBe(10000n);
  });

  it("known discrepancy: a past-month view opens from the current balance, not a reconstructed one", () => {
    // Viewing November on December 12: the November bill is in rows, but the opening is
    // the live balance, since remainingEvents only covers dates on or after the current month.
    const result = outlook([bill("2026-11-20", -5000n)], 10000n, "2026-12-12", "2026-11-01");
    expect(result.opening).toBe(10000n);
    expect(result.rows.map((row) => row.running)).toEqual([5000n]);
    expect(result.projected).toBe(5000n);
  });

  it("keeps only the selected month's rows and excludes next month's bills", () => {
    const result = outlook(
      [bill("2026-12-05", -1000n), bill("2027-01-02", -2000n)],
      10000n,
      "2026-12-01",
      "2026-12-01",
    );
    expect(result.rows.map((row) => row.date)).toEqual(["2026-12-05"]);
    expect(result.projected).toBe(9000n);
  });

  it("counts reimbursements as zero until posted", () => {
    const result = outlook(
      [bill("2026-12-10", 5000n, { name: "Reimbursement from work" })],
      1000n,
      "2026-12-01",
      "2026-12-01",
    );
    expect(result.projected).toBe(1000n);
    expect(result.rows[0]?.amount).toBe(0n);
  });

  it("keeps undated bills out of the timeline without funding and lists them as unscheduled", () => {
    const result = outlook(
      [{ ...base, date: "", frequency: "Monthly", anchor: 15, month: "2026-12", amount: -3000n }],
      10000n,
      "2026-12-01",
      "2026-12-01",
    );
    expect(result.rows).toEqual([]);
    expect(result.unscheduled).toHaveLength(1);
    expect(result.obligations).toBe(3000n);
  });
});

describe("payday calendar", () => {
  it("lists the two paydays per month in date order", () => {
    const slots = payCalendar(funding, "2027-01-31");
    expect(slots.map((slot) => slot.key)).toEqual([
      "2026-12-1",
      "2026-12-2",
      "2027-01-1",
      "2027-01-2",
    ]);
    expect(slots.map((slot) => slot.date)).toEqual([
      "2026-12-15",
      "2026-12-31",
      "2027-01-15",
      "2027-01-29",
    ]);
  });

  it("moves a payday off a Monday federal holiday to the prior business day", () => {
    // MLK Day 2027 is Monday, January 18.
    expect(paydayDate("2027-01-1", { ...defaultPaydays, first: 18 })).toBe("2027-01-15");
  });

  it("moves a payday off Thanksgiving to the prior business day", () => {
    expect(paydayDate("2026-11-1", { ...defaultPaydays, first: 26 })).toBe("2026-11-25");
  });

  it("moves a payday off a Saturday Juneteenth to the prior Friday", () => {
    expect(paydayDate("2027-06-1", { ...defaultPaydays, first: 19 })).toBe("2027-06-18");
  });

  it("keeps a holiday payday unchanged when adjustment is off", () => {
    expect(paydayDate("2026-11-1", { ...defaultPaydays, first: 26, adjust: false })).toBe(
      "2026-11-26",
    );
  });
});

describe("chart points (dailyBillBalances)", () => {
  it("emits one point per day from opening, using the last running balance of each day", () => {
    const result = outlook(
      [bill("2026-12-05", -4000n), bill("2026-12-05", -1000n), bill("2026-12-20", 3000n)],
      10000n,
      "2026-12-01",
      "2026-12-01",
    );
    const days = dailyBillBalances(result, "2026-12-01");
    expect(days).toHaveLength(31);
    expect(days[0]).toEqual({ date: "2026-12-01", cents: 10000n });
    expect(days.find((day) => day.date === "2026-12-04")?.cents).toBe(10000n);
    expect(days.find((day) => day.date === "2026-12-05")?.cents).toBe(5000n);
    expect(days.find((day) => day.date === "2026-12-19")?.cents).toBe(5000n);
    expect(days.find((day) => day.date === "2026-12-20")?.cents).toBe(8000n);
    expect(days.at(-1)).toEqual({ date: "2026-12-31", cents: 8000n });
  });

  it("applies an overdue bill to today's point when charting from today", () => {
    const result = outlook(
      [bill("2026-12-05", -4000n), bill("2026-12-05", -1000n)],
      10000n,
      "2026-12-10",
      "2026-12-01",
    );
    const days = dailyBillBalances(result, "2026-12-10");
    expect(days[0]).toEqual({ date: "2026-12-10", cents: 5000n });
    expect(days).toHaveLength(22);
  });
});
