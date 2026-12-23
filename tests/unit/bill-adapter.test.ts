import { describe, expect, it } from "vite-plus/test";
import { dailyBillBalances } from "../../app/utils/bill-balances";
import { adaptLegacyBills, forecastLegacyBills } from "../../shared/utils/bill-adapter";
import { outlook, type Schedule } from "../../shared/utils/bills";
import { getNextMonthStart } from "../../shared/utils/local-date";
import { defaultPaydays, type Funding } from "../../shared/utils/paydays";

const bill = (date: string, amount: bigint, extra: Partial<Schedule> = {}): Schedule => ({
  name: "Bill",
  date,
  amount,
  notes: "",
  payday: false,
  frequency: "Never",
  month: date.slice(0, 7) || "2026-12",
  anchor: Number(date.slice(-2)) || 1,
  ...extra,
});
const monthly = (date: string, amount: bigint, extra: Partial<Schedule> = {}) =>
  bill(date, amount, { frequency: "Monthly", ...extra });
const funding = (records: Funding["records"] = []): Funding => ({
  since: "2026-12-01",
  preferences: defaultPaydays,
  records,
});

/** Both forecasts over the same inputs, for the month containing `start`. */
function compare(
  plans: Schedule[],
  balance: bigint,
  today: string,
  settings?: Funding,
  start = today.slice(0, 7) + "-01",
) {
  const legacy = outlook(plans, balance, today, start, settings, forecastLegacyBills);
  return { legacy, next: legacy.comparison! };
}

/** Asserts equal money for every month from today's through `count` months ahead. */
function expectSameResults(
  plans: Schedule[],
  balance: bigint,
  today: string,
  settings?: Funding,
  count = 4,
) {
  let start = today.slice(0, 7) + "-01";
  for (let i = 0; i < count; i++, start = getNextMonthStart(start)) {
    const { legacy, next } = compare(plans, balance, today, settings, start);
    const month = next.months[i]!;
    expect(month.month).toBe(start.slice(0, 7));
    expect([month.opening, month.closing, month.low]).toEqual([
      legacy.opening,
      legacy.projected,
      legacy.lowest,
    ]);
    const from = i === 0 ? today : start;
    expect(
      next.days
        .filter((day) => day.date.startsWith(month.month))
        .map((day) => ({ date: day.date, cents: day.closing })),
    ).toEqual(dailyBillBalances(legacy, from));
  }
}

/** Asserts that the upcoming pay periods match, deposit by deposit. */
function expectSamePaydays(plans: Schedule[], balance: bigint, today: string, settings: Funding) {
  const { legacy, next } = compare(plans, balance, today, settings);
  expect(legacy.upcoming.length).toBeGreaterThan(1);
  expect(
    next.paydays
      .slice(0, legacy.upcoming.length)
      .map((p) => [p.key, p.date, p.until, p.deposit, p.before, p.low, p.bills]),
  ).toEqual(
    legacy.upcoming.map((p) => [
      p.key,
      p.date,
      p.until,
      p.projectedAmount,
      p.funds,
      p.lowest,
      p.bills,
    ]),
  );
  expect(next.awaiting).toEqual(legacy.awaiting.map(({ key, date }) => ({ key, date })));
}

describe("equal results from the same inputs", () => {
  it("keeps signed amounts, recurring income and every frequency", () => {
    const plans = [
      monthly("2026-12-05", -120000n),
      bill("2026-12-07", -1500n, { frequency: "Weekly" }),
      bill("2026-12-09", -2500n, { frequency: "Every two weeks" }),
      bill("2027-01-20", -9900n, { frequency: "Yearly" }),
      monthly("2026-12-10", 45000n, { name: "Rental income" }),
      bill("2026-12-22", 700n),
    ];
    expectSameResults(plans, 50000n, "2026-12-01");
    expectSameResults(plans, 50000n, "2026-12-01", funding());
    expectSamePaydays(plans, 50000n, "2026-12-01", funding());
  });

  it("restores anchor days after short months, including twice monthly second days", () => {
    const plans = [
      monthly("2027-01-31", -1000n),
      bill("2027-01-15", -200n, { frequency: "Twice monthly", secondDay: 30 }),
      // Already advanced to its second half: the anchor is still the 14th.
      bill("2027-01-29", -30n, { frequency: "Twice monthly", secondDay: 29, anchor: 14 }),
    ];
    expectSameResults(plans, 10000n, "2027-01-01");
    const { next } = compare(plans, 10000n, "2027-01-01");
    expect(next.timeline.slice(0, 9).map((e) => e.date)).toEqual([
      "2027-01-15",
      "2027-01-29",
      "2027-01-30",
      "2027-01-31",
      "2027-02-14",
      "2027-02-15",
      "2027-02-28",
      "2027-02-28",
      "2027-02-28",
    ]);
  });

  it("places undated period bills on each month's own payday", () => {
    const plans = [
      monthly("", -20000n, { month: "2026-12" }),
      monthly("", -4000n, { month: "2026-12", period: 2 }),
      bill("", -700n, { month: "2027-01" }),
    ];
    expectSameResults(plans, 5000n, "2026-12-01", funding());
    expectSamePaydays(plans, 5000n, "2026-12-01", funding());
    const { next } = compare(plans, 5000n, "2026-12-01", funding());
    // January's second payday is the 29th, February's first the 12th.
    expect(next.timeline.filter((e) => e.kind === "bill").map((e) => e.date)).toEqual(
      expect.arrayContaining(["2026-12-15", "2026-12-31", "2027-01-29", "2027-02-12"]),
    );
  });

  it("leaves undated bills unassigned without a payday calendar", () => {
    const plans = [monthly("", -3000n, { month: "2026-12" }), bill("2026-12-05", -100n)];
    expectSameResults(plans, 10000n, "2026-12-01", undefined, 1);
    const { legacy, next } = compare(plans, 10000n, "2026-12-01");
    expect(next.unassigned).toEqual(legacy.unscheduled.map((row) => row.plan));
  });

  it("excludes reimbursements until they are posted", () => {
    const plans = [
      bill("2026-12-10", 5000n, { name: "Reimbursement from work" }),
      monthly("2026-12-11", 8000n, { reimbursement: true }),
      bill("2026-12-12", -600n),
    ];
    expectSameResults(plans, 1000n, "2026-12-01", funding());
    expect(adaptLegacyBills(plans, "2026-12-01").occurrences).toHaveLength(1);
  });

  it("handles late, moved and posted paydays alike", () => {
    const settings = funding([
      { key: "2026-12-2", date: "2026-12-29" },
      { key: "2027-01-1", date: "2027-01-14", amount: 30000n },
    ]);
    const plans = [
      bill("2026-12-20", -20000n),
      monthly("", -5000n, { month: "2026-12", period: 2 }),
    ];
    // December 15 is past and unconfirmed, so neither forecast counts it.
    expectSameResults(plans, 30000n, "2026-12-17", settings);
    expectSamePaydays(plans, 30000n, "2026-12-17", settings);
    const { next } = compare(plans, 30000n, "2026-12-17", settings);
    expect(next.awaiting).toEqual([{ key: "2026-12-1", date: "2026-12-15" }]);
    expect(next.timeline.some((e) => e.paydayKey === "2027-01-1")).toBe(false);
  });

  it("does not change the legacy result or run the new forecast unless asked", () => {
    const plans = [monthly("2026-12-05", -1000n)];
    const args = [plans, 5000n, "2026-12-01", "2026-12-01", funding()] as const;
    const plain = outlook(...args);
    expect(plain.comparison).toBeUndefined();
    expect({ ...outlook(...args, forecastLegacyBills), comparison: undefined }).toEqual(plain);
  });
});

describe("intentional differences", () => {
  it("carry-forward: unpaid prior-month bills count as overdue instead of being dropped", () => {
    const plans = [monthly("2026-11-20", -5000n)];
    const { legacy, next } = compare(plans, 20000n, "2026-12-12");
    expect(legacy.previousDue).toBe("2026-11");
    expect(legacy.projected).toBe(15000n);
    expect(next.timeline[0]).toMatchObject({
      kind: "overdue",
      date: "2026-12-12",
      originalDate: "2026-11-20",
    });
    expect(next.months[0]?.closing).toBe(10000n);
  });

  it("late income: unconfirmed income dated before today is not counted", () => {
    const plans = [bill("2026-12-05", 3000n), bill("2026-12-06", -1000n)];
    const { legacy, next } = compare(plans, 5000n, "2026-12-12");
    expect(legacy.projected).toBe(7000n);
    expect(next.months[0]?.closing).toBe(4000n);
  });

  it("overdue dating: a missed bill moves to today, with the same money", () => {
    const plans = [bill("2026-12-05", -4000n)];
    expectSameResults(plans, 10000n, "2026-12-10", undefined, 1);
    const { legacy, next } = compare(plans, 10000n, "2026-12-10");
    expect(legacy.rows[0]?.date).toBe("2026-12-05");
    expect(next.timeline[0]).toMatchObject({ date: "2026-12-10", originalDate: "2026-12-05" });
  });

  it("no past views: the new forecast starts today, legacy can replay a past month", () => {
    const plans = [bill("2026-11-20", -5000n)];
    const { legacy, next } = compare(plans, 10000n, "2026-12-12", undefined, "2026-11-01");
    expect(legacy.rows.map((row) => row.date)).toEqual(["2026-11-20"]);
    expect(next.days[0]?.date).toBe("2026-12-12");
  });
});
