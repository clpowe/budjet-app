import { describe, expect, test } from "vite-plus/test";
import {
  dailyBudgetOn,
  monthRows,
  paceRows,
  sumByDate,
  weekRows,
} from "../../app/utils/spending-charts";

const budget = {
  allowanceCents: 10_000n,
  budgetHistory: [
    { since: "", cents: 5_000n },
    { since: "2026-12-12", cents: 10_000n },
  ],
};

test("uses the budget in force on each date", () => {
  expect(dailyBudgetOn(budget, "2026-12-11")).toBe(5_000n);
  expect(dailyBudgetOn(budget, "2026-12-12")).toBe(10_000n);
  expect(dailyBudgetOn({ allowanceCents: 700n }, "2026-12-12")).toBe(700n);
});

test("adds up each day and ignores expenses queued for deletion", () => {
  expect(
    sumByDate([
      { localDate: "2026-12-01", amountCents: 100n },
      { localDate: "2026-12-01", amountCents: 250n },
      { localDate: "2026-12-01", amountCents: 999n, deletionJob: "job" },
    ]),
  ).toEqual({ "2026-12-01": 350n });
});

describe("paceRows", () => {
  test("accumulates spending to today and follows a budget change", () => {
    const rows = paceRows({
      monthStart: "2026-12-01",
      today: "2026-12-12",
      budget,
      sums: { "2026-12-01": 300n, "2026-12-12": 200n },
    });
    expect(rows).toHaveLength(31);
    expect(rows[10]).toMatchObject({ budgetCents: 55_000n, spentCents: 300n });
    expect(rows[11]).toMatchObject({ budgetCents: 65_000n, spentCents: 500n });
    expect(rows[12]!.spentCents).toBeNull();
    expect(rows.every((row) => row.previousCents === null)).toBe(true);
  });

  test("ends last month's line when that month was shorter", () => {
    const rows = paceRows({
      monthStart: "2026-12-01",
      today: "2026-12-31",
      budget,
      sums: {},
      previousSums: { "2026-11-02": 400n, "2026-11-30": 100n },
    });
    expect(rows[0]!.previousCents).toBe(0n);
    expect(rows[29]!.previousCents).toBe(500n);
    expect(rows[30]!.previousCents).toBeNull();
  });
});

test("covers seven days across a month boundary", () => {
  const rows = weekRows("2026-12-03", budget, { "2026-11-30": 5_001n, "2026-12-03": 5_000n });
  expect(rows.map((row) => row.date)).toEqual([
    "2026-11-27",
    "2026-11-28",
    "2026-11-29",
    "2026-11-30",
    "2026-12-01",
    "2026-12-02",
    "2026-12-03",
  ]);
  expect(rows[3]!.over).toBe(true);
  expect(rows[6]!.over).toBe(false);
});

test("drops months before the first spending but keeps quiet months after it", () => {
  const rows = monthRows(
    [
      { start: "2026-09-01", spentCents: 0n },
      { start: "2026-10-01", spentCents: 155_001n },
      { start: "2026-11-01", spentCents: 0n },
      { start: "2026-12-01", spentCents: 10n },
    ],
    "2026-12-12",
    budget,
  );
  expect(rows.map((row) => row.label)).toEqual(["Oct", "Nov", "Dec"]);
  expect(rows[0]).toMatchObject({ budgetCents: 155_000n, over: true, inProgress: false });
  expect(rows[2]).toMatchObject({ budgetCents: 255_000n, over: false, inProgress: true });
  expect(monthRows([{ start: "2026-12-01", spentCents: 0n }], "2026-12-12", budget)).toEqual([]);
});
