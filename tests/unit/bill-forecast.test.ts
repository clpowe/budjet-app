import { expect, it } from "vite-plus/test";
import {
  forecastBills,
  forecastOccurrences,
  type ForecastInput,
} from "../../shared/utils/bill-forecast";
import type { ExpandedOccurrence } from "../../shared/utils/bill-schedule";
import { getLocalDateKey } from "../../shared/utils/local-date";
import { defaultPaydays, type Funding } from "../../shared/utils/paydays";

const funding = (deposit: bigint, since = "2026-12-01"): Funding => ({
  since,
  records: [],
  preferences: { ...defaultPaydays, deposit },
});
const item = (
  seriesId: string,
  date: string,
  amount: bigint,
  kind: "bill" | "income" = "bill",
  slot = 0,
): ExpandedOccurrence => ({ seriesId, slot, originalDate: date, date, amount, kind });
const run = (input: Partial<ForecastInput>, occurrences: ExpandedOccurrence[] = []) =>
  forecastOccurrences({ today: "2026-12-01", balance: 0n, ...input }, occurrences);

it("separates the month low from the payday low", () => {
  const result = run({ balance: 10_000n, funding: funding(50_000n) }, [
    item("rent", "2026-12-20", 40_000n),
  ]);
  expect(result.months[0]).toMatchObject({ month: "2026-12", low: 10_000n });
  expect(result.paydays[0]).toMatchObject({ date: "2026-12-15", before: 10_000n, low: 20_000n });
});

it("applies overdue bills, then today's deposits, then today's bills", () => {
  const result = run({ today: "2026-12-15", balance: 20_000n, funding: funding(200_000n) }, [
    item("today", "2026-12-15", 150_000n),
    item("late", "2026-12-01", 30_000n),
  ]);
  expect(result.timeline.slice(0, 3).map((e) => [e.kind, e.running])).toEqual([
    ["overdue", -10_000n],
    ["deposit", 190_000n],
    ["bill", 40_000n],
  ]);
  expect(result.days[0]).toMatchObject({ opening: 20_000n, low: -10_000n, closing: 40_000n });
});

it("satisfies both phase 1 gate examples via forecastBills", () => {
  const monthVsPayday = forecastBills({
    today: "2026-12-01",
    balance: 10_000n,
    funding: funding(50_000n),
    plans: [{ seriesId: "rent", date: "2026-12-20", amount: 40_000n, kind: "bill" }],
  });
  expect(monthVsPayday.months[0]).toMatchObject({
    month: "2026-12",
    opening: 10_000n,
    low: 10_000n,
  });
  expect(monthVsPayday.paydays[0]).toMatchObject({
    date: "2026-12-15",
    before: 10_000n,
    low: 20_000n,
  });

  const intraday = forecastBills({
    today: "2026-12-15",
    balance: 20_000n,
    funding: funding(200_000n),
    plans: [
      { seriesId: "late", date: "2026-12-01", amount: 30_000n, kind: "bill" },
      { seriesId: "today", date: "2026-12-15", amount: 150_000n, kind: "bill" },
    ],
  });
  expect(intraday.timeline.slice(0, 3).map((e) => [e.kind, e.running])).toEqual([
    ["overdue", -10_000n],
    ["deposit", 190_000n],
    ["bill", 40_000n],
  ]);
  expect(intraday.days[0]).toMatchObject({ opening: 20_000n, low: -10_000n, closing: 40_000n });
});

it("applies unreflected pending payments before overdue bills even when pending has a newer date", () => {
  const result = run(
    {
      today: "2026-12-15",
      balance: 25_000n,
      funding: funding(200_000n),
      pending: [{ id: "p1", date: "2026-12-14", amount: -5_000n, reflected: false }],
    },
    [
      item("late", "2026-12-01", 30_000n),
      item("bonus", "2026-12-15", 10_000n, "income"),
      item("today", "2026-12-15", 150_000n),
    ],
  );
  expect(result.timeline.slice(0, 5).map((e) => [e.kind, e.running])).toEqual([
    ["pending", 20_000n],
    ["overdue", -10_000n],
    ["deposit", 190_000n],
    ["income", 200_000n],
    ["bill", 50_000n],
  ]);
  expect(result.days[0]).toMatchObject({ opening: 25_000n, low: -10_000n, closing: 50_000n });
});

it("excludes bills on the next payday from the previous payday low", () => {
  const result = forecastBills({
    today: "2026-12-01",
    balance: 10_000n,
    funding: funding(50_000n),
    plans: [
      { seriesId: "mid-bill", date: "2026-12-20", amount: 40_000n, kind: "bill" },
      { seriesId: "next-payday-bill", date: "2026-12-31", amount: 55_000n, kind: "bill" },
    ],
  });
  expect(result.paydays[0]).toMatchObject({
    date: "2026-12-15",
    until: "2026-12-30",
    before: 10_000n,
    low: 20_000n,
    closing: 20_000n,
    bills: 40_000n,
  });
  expect(result.paydays[1]).toMatchObject({
    date: "2026-12-31",
    before: 20_000n,
    low: 15_000n,
    closing: 15_000n,
    bills: 55_000n,
  });
});

it("subtracts unreflected pending payments once, deduplicates identical entries, and never double-counts reflected ones", () => {
  const debit = {
    id: "p1",
    date: "2026-11-30",
    amount: -3_000n,
    occurrence: { seriesId: "power", slot: 0 },
  };
  const bills = [item("power", "2026-12-05", 3_000n)];
  const unreflected = run(
    {
      balance: 10_000n,
      pending: [
        { ...debit, reflected: false },
        { ...debit, reflected: false },
      ],
    },
    bills,
  );
  expect(unreflected.timeline.map((e) => [e.id, e.kind, e.amount])).toEqual([
    ["pending:p1", "pending", -3_000n],
  ]);
  expect(unreflected.closing).toBe(7_000n);

  const reflected = run(
    {
      balance: 7_000n,
      pending: [
        { ...debit, reflected: true },
        { ...debit, reflected: true },
      ],
    },
    bills,
  );
  expect(reflected.timeline).toEqual([]);
  expect(reflected.closing).toBe(unreflected.closing);

  const reflectedUnlinked = run({
    balance: 7_000n,
    pending: [{ id: "p2", date: "2026-11-30", amount: -3_000n, reflected: true }],
  });
  expect(reflectedUnlinked.timeline).toEqual([]);
  expect(reflectedUnlinked.closing).toBe(7_000n);

  const reflectedOverdue = run(
    {
      today: "2026-12-10",
      balance: 7_000n,
      pending: [{ ...debit, reflected: true }],
    },
    bills,
  );
  expect(reflectedOverdue.timeline).toEqual([]);
  expect(reflectedOverdue.closing).toBe(7_000n);
});

it("rejects conflicting pending IDs, blank IDs, and non-negative pending amounts", () => {
  expect(() =>
    run({
      pending: [
        { id: "p1", date: "2026-11-30", amount: -3_000n, reflected: false },
        { id: "p1", date: "2026-11-30", amount: -4_000n, reflected: false },
      ],
    }),
  ).toThrow(/Conflicting pending debit id/);

  expect(() =>
    run({
      pending: [
        { id: "p1", date: "2026-11-30", amount: -3_000n, reflected: false },
        { id: "p1", date: "2026-12-01", amount: -3_000n, reflected: false },
      ],
    }),
  ).toThrow(/Conflicting pending debit id/);

  expect(() =>
    run({
      pending: [
        { id: "p1", date: "2026-11-30", amount: -3_000n, reflected: true },
        { id: "p1", date: "2026-11-30", amount: -3_000n, reflected: false },
      ],
    }),
  ).toThrow(/Conflicting pending debit id/);

  expect(() =>
    run({
      pending: [
        {
          id: "p1",
          date: "2026-11-30",
          amount: -3_000n,
          reflected: false,
          occurrence: { seriesId: "power", slot: 0 },
        },
        {
          id: "p1",
          date: "2026-11-30",
          amount: -3_000n,
          reflected: false,
          occurrence: { seriesId: "water", slot: 0 },
        },
      ],
    }),
  ).toThrow(/Conflicting pending debit id/);

  expect(() =>
    run({ pending: [{ id: "  ", date: "2026-11-30", amount: -3_000n, reflected: false }] }),
  ).toThrow(/id/);

  expect(() =>
    run({ pending: [{ id: "credit", date: "2026-11-30", amount: 3_000n, reflected: false }] }),
  ).toThrow(/negative/i);

  expect(() =>
    run({ pending: [{ id: "credit", date: "2026-11-30", amount: 3_000n, reflected: true }] }),
  ).toThrow(/negative/i);

  expect(() =>
    run({ pending: [{ id: "zero", date: "2026-11-30", amount: 0n, reflected: false }] }),
  ).toThrow(/negative/i);
});

it("counts explicit income once and excludes late income and missed or confirmed deposits", () => {
  const settings = funding(1_000n);
  settings.records = [{ key: "2026-12-2", date: "2026-12-31", amount: 9_999n }];
  const gift = item("gift", "2026-12-20", 500n, "income");
  const result = run({ today: "2026-12-16", funding: settings, months: 1 }, [
    item("late", "2026-12-10", 700n, "income"),
    gift,
    gift,
  ]);
  expect(result.through).toBe("2027-02-01");
  expect(result.awaiting).toEqual([{ key: "2026-12-1", date: "2026-12-15" }]);
  expect(result.timeline.map((e) => [e.date, e.amount])).toEqual([
    ["2026-12-20", 500n],
    ["2027-01-15", 1_000n],
    ["2027-01-29", 1_000n],
  ]);
});

it("forecasts without funding", () => {
  const result = run({ balance: 100n }, [item("a", "2026-12-02", 500n)]);
  expect(result).toMatchObject({ closing: -400n, low: -400n, paydays: [] });
  expect(result.months[1]).toMatchObject({ month: "2027-01", opening: -400n });
});

it("orders identical dates the same way regardless of input order", () => {
  const items = [
    item("b", "2026-12-05", 200n),
    item("a", "2026-12-05", 100n),
    item("z", "2026-12-05", 300n, "income"),
  ];
  const ids = run({}, items).timeline.map((e) => e.id);
  expect(ids).toEqual(["z:0", "a:0", "b:0"]);
  expect(run({}, [...items].reverse()).timeline.map((e) => e.id)).toEqual(ids);
});

it("extends the horizon without changing earlier results, across a leap day", () => {
  const input = { today: "2027-03-01", balance: 5_000n, funding: funding(10_000n, "2027-03-01") };
  const bills = [item("leap", "2028-02-29", 900n), item("later", "2028-04-10", 900n)];
  const year = run(input, bills);
  const longer = run({ ...input, months: 24 }, bills);
  expect(year.through).toBe("2028-03-01");
  expect(year.days.at(-1)?.date).toBe("2028-02-29");
  expect(longer.timeline.slice(0, year.timeline.length)).toEqual(year.timeline);
  expect(longer.days.slice(0, year.days.length)).toEqual(year.days);
  expect(longer.months.slice(0, year.months.length)).toEqual(year.months);
  expect(longer.paydays.slice(0, year.paydays.length)).toEqual(year.paydays);
});

it("rounds mid-month horizons to full month end for extension invariance including payday lows", () => {
  const baseInput = {
    today: "2026-12-23",
    balance: 5_000n,
    funding: funding(10_000n, "2026-12-01"),
    plans: [
      {
        seriesId: "monthly-bill",
        date: "2026-12-28",
        amount: 100n,
        kind: "bill" as const,
        recurrence: { frequency: "Monthly" as const },
      },
    ],
  };
  const year = forecastBills({ ...baseInput, months: 12 });
  const longer = forecastBills({ ...baseInput, months: 24 });

  expect(year.through).toBe("2028-01-01");
  expect(longer.through).toBe("2029-01-01");
  expect(year.days.at(-1)?.date).toBe("2027-12-31");
  expect(year.months.at(-1)).toMatchObject({ month: "2027-12", bills: 100n });
  expect(longer.timeline.slice(0, year.timeline.length)).toEqual(year.timeline);
  expect(longer.days.slice(0, year.days.length)).toEqual(year.days);
  expect(longer.months.slice(0, year.months.length)).toEqual(year.months);
  expect(longer.paydays.slice(0, year.paydays.length)).toEqual(year.paydays);

  // Also verify invariance when a post-horizon bill lowers the final in-horizon payday's low.
  const withEarlyMonthBill = {
    ...baseInput,
    plans: [
      ...baseInput.plans,
      {
        seriesId: "early-bill",
        date: "2027-01-05",
        amount: 2_500n,
        kind: "bill" as const,
        recurrence: { frequency: "Monthly" as const },
      },
    ],
  };
  const yearEarly = forecastBills({ ...withEarlyMonthBill, months: 12 });
  const longerEarly = forecastBills({ ...withEarlyMonthBill, months: 24 });
  const lastYearPayday = yearEarly.paydays.at(-1)!;
  expect(lastYearPayday.date).toBe("2027-12-31");
  expect(lastYearPayday.bills).toBe(2_500n);
  expect(lastYearPayday.low).toBe(lastYearPayday.before + lastYearPayday.deposit - 2_500n);
  expect(longerEarly.timeline.slice(0, yearEarly.timeline.length)).toEqual(yearEarly.timeline);
  expect(longerEarly.days.slice(0, yearEarly.days.length)).toEqual(yearEarly.days);
  expect(longerEarly.paydays.slice(0, yearEarly.paydays.length)).toEqual(yearEarly.paydays);
  expect(longerEarly.months.slice(0, yearEarly.months.length)).toEqual(yearEarly.months);
});

it("skips settled occurrences without subtracting them again", () => {
  const result = run(
    {
      balance: 10_000n,
      settled: [{ seriesId: "power", slot: 0 }],
    },
    [
      item("power", "2026-12-05", 3_000n, "bill", 0),
      item("power", "2027-01-05", 3_000n, "bill", 1),
    ],
  );
  expect(result.timeline.map((e) => [e.id, e.amount])).toEqual([["power:1", -3_000n]]);
  expect(result.closing).toBe(7_000n);
});

it("treats a bill as overdue only once the household's local date has passed it", () => {
  const instant = Date.parse("2026-12-24T02:00:00Z");
  const bills = [item("a", "2026-12-23", 100n)];
  const kinds = (timeZone: string) =>
    run({ today: getLocalDateKey(instant, timeZone) }, bills).timeline[0]?.kind;
  expect(kinds("America/New_York")).toBe("bill");
  expect(kinds("UTC")).toBe("overdue");
});

it("rejects an unbounded horizon", () => {
  expect(() => run({ months: 121 })).toThrow();
});

it("expands a real schedule, clamping short months without losing the anchor day", () => {
  const result = forecastBills({
    today: "2028-01-01",
    balance: 1_000n,
    months: 3,
    plans: [
      {
        seriesId: "rent",
        date: "2028-01-31",
        amount: 100n,
        kind: "bill",
        recurrence: { frequency: "Monthly" },
      },
    ],
  });
  expect(result.timeline.map((e) => [e.date, e.amount])).toEqual([
    ["2028-01-31", -100n],
    ["2028-02-29", -100n],
    ["2028-03-31", -100n],
  ]);
  expect(result.closing).toBe(700n);
});
