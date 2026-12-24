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

it("treats a bill as overdue only once the household's local date has passed it", () => {
  const instant = Date.parse("2026-12-24T02:00:00Z");
  const bills = [item("a", "2026-12-23", 100n)];
  const kinds = (timeZone: string) =>
    run({ today: getLocalDateKey(instant, timeZone) }, bills).timeline[0]?.kind;
  expect(kinds("America/New_York")).toBe("bill");
  expect(kinds("UTC")).toBe("overdue");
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
