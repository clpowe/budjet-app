import { describe, expect, it } from "vite-plus/test";
import {
  calculateDailyBudget,
  calculateLeftoverOffer,
  firstOfMonth,
  sumBudgetPool,
} from "../../shared/utils/daily-budget";

const allowanceCents = 5_500n;

function days(fromAllowance: [string, bigint][] = [], moved: [string, bigint][] = []) {
  return {
    allowanceCents,
    fromAllowanceByDay: new Map(fromAllowance),
    movedByDay: new Map(moved),
  };
}

describe("firstOfMonth", () => {
  it("returns the first day of the local date's month", () => {
    expect(firstOfMonth("2026-12-12")).toBe("2026-12-01");
    expect(firstOfMonth("2026-01-01")).toBe("2026-01-01");
  });
});

describe("sumBudgetPool", () => {
  it("adds the allowance minus spending and moved leftover for each day in the range", () => {
    const pool = sumBudgetPool(
      days([["2026-12-01", 2_000n]], [["2026-12-02", 1_000n]]),
      "2026-12-01",
      "2026-12-04",
    );

    // 3 days × $55 − $20 spent − $10 moved.
    expect(pool).toBe(13_500n);
  });

  it("ignores days outside the range and is zero for an empty range", () => {
    const budget = days([
      ["2026-11-30", 9_000n],
      ["2026-12-03", 9_000n],
    ]);

    expect(sumBudgetPool(budget, "2026-12-01", "2026-12-03")).toBe(11_000n);
    expect(sumBudgetPool(budget, "2026-12-01", "2026-12-01")).toBe(0n);
  });

  it("refuses ranges longer than a month", () => {
    expect(() => sumBudgetPool(days(), "2026-01-01", "2026-03-01")).toThrow(RangeError);
  });
});

describe("calculateDailyBudget", () => {
  it("starts each month at the plain allowance", () => {
    expect(calculateDailyBudget(days([["2026-11-30", 1_000n]]), "2026-12-01")).toEqual({
      carriedOver: 0n,
      todayBudget: 5_500n,
      spentToday: 0n,
      leftToday: 5_500n,
      movedToSavingsThisMonth: 0n,
    });
  });

  it("carries leftover into today and subtracts leftover moved to savings", () => {
    const budget = calculateDailyBudget(
      days(
        [
          ["2026-12-01", 3_500n],
          ["2026-12-03", 1_000n],
        ],
        [["2026-12-02", 4_000n]],
      ),
      "2026-12-03",
    );

    // Dec 1: +$20. Dec 2: +$55 − $40 moved = +$15.
    expect(budget).toEqual({
      carriedOver: 3_500n,
      todayBudget: 9_000n,
      spentToday: 1_000n,
      leftToday: 8_000n,
      movedToSavingsThisMonth: 4_000n,
    });
  });

  it("carries overspending forward as a smaller budget", () => {
    const budget = calculateDailyBudget(days([["2026-12-01", 13_000n]]), "2026-12-02");

    expect(budget).toMatchObject({
      carriedOver: -7_500n,
      todayBudget: -2_000n,
      leftToday: -2_000n,
    });
  });
});

describe("calculateLeftoverOffer", () => {
  it("offers yesterday's carried-over pool in the same month", () => {
    expect(calculateLeftoverOffer(days([["2026-12-01", 2_000n]]), "2026-12-03")).toEqual({
      localDate: "2026-12-02",
      amount: 9_000n,
      monthEnded: false,
    });
  });

  it("never offers more than is left today", () => {
    const offer = calculateLeftoverOffer(
      days([
        ["2026-12-01", 2_000n],
        ["2026-12-02", 5_500n],
        ["2026-12-03", 7_000n],
      ]),
      "2026-12-03",
    );

    // Carried over $35; today's $55 + $35 − $70 leaves $20.
    expect(offer).toEqual({ localDate: "2026-12-02", amount: 2_000n, monthEnded: false });
  });

  it("offers last month's final pool on the 1st, whatever is spent today", () => {
    const offer = calculateLeftoverOffer(
      days([
        ["2026-11-29", 5_500n],
        ["2026-11-30", 1_500n],
        ["2026-12-01", 9_000n],
      ]),
      "2026-12-01",
    );

    // Nov 1–30: 30 × $55 − $55 − $15 = $1,580.
    expect(offer).toEqual({ localDate: "2026-11-30", amount: 158_000n, monthEnded: true });
  });

  it("has nothing to offer when the pool is empty or overspent", () => {
    expect(calculateLeftoverOffer(days([["2026-12-01", 5_500n]]), "2026-12-02")).toBeNull();
    expect(calculateLeftoverOffer(days([["2026-12-01", 9_000n]]), "2026-12-02")).toBeNull();
  });
});
