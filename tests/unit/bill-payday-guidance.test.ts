import { describe, expect, it } from "vite-plus/test";
import {
  activeForecast,
  type ActiveBillsView,
  type ActivePlan,
} from "../../shared/utils/bill-active-forecast";
import { forecastOccurrences } from "../../shared/utils/bill-forecast";
import { paydayGuidance } from "../../shared/utils/bill-payday-guidance";
import { defaultPaydays, type Funding, type PaydayRecord } from "../../shared/utils/paydays";

const TODAY = "2026-12-01";

function plan(overrides: Partial<ActivePlan> = {}): ActivePlan {
  const date = overrides.date ?? "2026-12-20";
  return {
    _id: "bill-1",
    revision: 0,
    name: "Rent",
    notes: "",
    amount: -10_000n,
    date,
    month: date.slice(0, 7),
    anchor: Number(date.slice(8)) || 1,
    frequency: "Never",
    payday: false,
    ...overrides,
  };
}

function funding(
  deposit = 150_000n,
  records: PaydayRecord[] = [],
  overrides: Partial<Funding["preferences"]> = {},
  since = "2026-12-01",
): Funding {
  return {
    since,
    preferences: { ...defaultPaydays, deposit, cushion: 30_000n, ...overrides },
    records,
  };
}

function view(overrides: Partial<ActiveBillsView> = {}): ActiveBillsView {
  return {
    balance: 20_000n,
    plans: [],
    exceptions: [],
    rollout: "active",
    ...overrides,
  };
}

describe("payday guidance worked examples", () => {
  it("recommends $1,900 with a $400 funding gap for $200 before, $1,500 expected, $1,800 due, $300 cushion", () => {
    const result = activeForecast(
      view({
        balance: 20_000n,
        funding: funding(150_000n),
        plans: [plan({ _id: "rent", name: "Rent", date: "2026-12-20", amount: -180_000n })],
      }),
      TODAY,
      { cushion: 30_000n },
    );
    const next = result.guidance.nextPayday!;
    expect(next).toMatchObject({
      key: "2026-12-1",
      date: "2026-12-15",
      windowStart: "2026-12-15",
      windowEnd: "2027-01-13",
      before: 20_000n,
      expected: 150_000n,
      after: 170_000n,
      peakNeed: 180_000n,
      cushion: 30_000n,
      recommended: 190_000n,
      fundingGap: 40_000n,
    });
    // Recommendation is never substituted for expected cash on the timeline.
    const dec20 = result.days.find((day) => day.date === "2026-12-20")!;
    expect(dec20.closing).toBe(-10_000n);
    expect(result.guidance.status).toBe("shortfall");
    expect(result.guidance.actions).toContainEqual({
      kind: "adjust-expected-deposit",
      paydayKey: "2026-12-1",
      date: "2026-12-15",
      currentExpected: 150_000n,
      recommended: 190_000n,
      fundingGap: 40_000n,
    });
  });
});

describe("late inflow and overlapping windows", () => {
  it("never lets later income or a later payday cover an earlier low inside the 30-day window", () => {
    const result = activeForecast(
      view({
        balance: 0n,
        funding: funding(100_000n),
        plans: [
          plan({ _id: "early-bill", date: "2026-12-18", amount: -120_000n }),
          plan({ _id: "late-income", name: "Side gig", date: "2026-12-22", amount: 200_000n }),
        ],
      }),
      TODAY,
      { cushion: 20_000n },
    );
    // Dec 15 payday sees Dec 18 (-120k) before Dec 22 (+200k): peakNeed is still 120k.
    expect(result.guidance.nextPayday).toMatchObject({
      date: "2026-12-15",
      peakNeed: 120_000n,
      recommended: 140_000n,
      fundingGap: 40_000n,
    });

    // Contrast: income arriving BEFORE the bill reduces peakNeed.
    const timely = activeForecast(
      view({
        balance: 0n,
        funding: funding(100_000n),
        plans: [
          plan({ _id: "early-income", name: "Side gig", date: "2026-12-17", amount: 50_000n }),
          plan({ _id: "bill", date: "2026-12-18", amount: -120_000n }),
        ],
      }),
      TODAY,
      { cushion: 20_000n },
    );
    expect(timely.guidance.nextPayday).toMatchObject({
      date: "2026-12-15",
      peakNeed: 70_000n,
      recommended: 90_000n,
      fundingGap: 0n,
    });
  });

  it("avoids duplicate deductions across overlapping commitments, pending debits, and 30-day windows", () => {
    // Low-level forecast with unreflected + reflected pending debits.
    const fc = forecastOccurrences(
      {
        today: TODAY,
        balance: 200_000n,
        funding: funding(150_000n),
        pending: [
          {
            id: "unreflected",
            date: "2026-11-30",
            amount: -20_000n,
            reflected: false,
            occurrence: { seriesId: "power", slot: 0 },
          },
          {
            id: "reflected",
            date: "2026-11-29",
            amount: -15_000n,
            reflected: true,
            occurrence: { seriesId: "water", slot: 0 },
          },
        ],
      },
      [
        {
          seriesId: "power",
          slot: 0,
          originalDate: "2026-12-02",
          date: "2026-12-02",
          amount: 20_000n,
          kind: "bill",
        },
        {
          seriesId: "water",
          slot: 0,
          originalDate: "2026-12-03",
          date: "2026-12-03",
          amount: 15_000n,
          kind: "bill",
        },
        {
          seriesId: "late",
          slot: 0,
          originalDate: "2026-11-25",
          date: "2026-11-25",
          amount: 30_000n,
          kind: "bill",
        },
        {
          seriesId: "before-payday",
          slot: 0,
          originalDate: "2026-12-10",
          date: "2026-12-10",
          amount: 40_000n,
          kind: "bill",
        },
        {
          seriesId: "after-payday",
          slot: 0,
          originalDate: "2026-12-20",
          date: "2026-12-20",
          amount: 100_000n,
          kind: "bill",
        },
      ],
    );
    const guide = paydayGuidance(fc, { cushion: 30_000n, funding: funding(150_000n) });
    // Commitments = 20k pending + 30k overdue + 40k before-payday = 90k (reflected water excluded, power not doubled).
    // 30-day walk: -20k (-20k), -30k (-50k), -40k (-90k), +150k (+60k), -100k (-40k) -> peakNeed = 90k.
    // extraCarryover = max(0, 90k - 90k) = 0 (no duplicate deduction of overlapping bills!).
    expect(guide.availability).toMatchObject({
      recorded: 200_000n,
      pending: 20_000n,
      overdue: 30_000n,
      billsBeforeNextDeposit: 40_000n,
      commitments: 90_000n,
      peakNeed: 90_000n,
      extraCarryover: 0n,
      available: 80_000n,
      gap: 0n,
    });
  });
});

describe("skipped, confirmed, missed paydays and actual vs retained expected", () => {
  it("excludes skipped, confirmed, and missed paydays from projection and compares actual vs retained expected", () => {
    const f = funding(
      200_000n,
      [
        // Confirmed below its retained override expectation.
        { key: "2026-12-1", date: "2026-12-15", amount: 130_000n, expected: 150_000n },
        // Skipped past slot: must NOT appear in awaiting or missed.
        { key: "2026-11-2", date: "2026-11-30", skipped: true },
        // Skipped upcoming slot: excluded from projection.
        { key: "2026-12-2", date: "2026-12-31", skipped: true },
        // Upcoming override above default.
        { key: "2027-01-1", date: "2027-01-15", expected: 250_000n },
      ],
      {},
      "2026-11-01",
    );
    const result = activeForecast(view({ balance: 130_000n, funding: f }), "2026-12-16", {
      cushion: 30_000n,
    });

    // Nov 13 (2026-11-1) is past, unconfirmed, and unskipped -> missed/awaiting, contributes 0.
    expect(result.awaiting).toEqual([{ key: "2026-11-1", date: "2026-11-13" }]);
    expect(result.guidance.missed).toEqual([
      {
        key: "2026-11-1",
        date: "2026-11-13",
        scheduledDate: "2026-11-13",
        expectedOverride: null,
        expected: 200_000n,
      },
    ]);
    expect(result.guidance.skipped).toEqual([
      { key: "2026-11-2", date: "2026-11-30", scheduledDate: "2026-11-30" },
      { key: "2026-12-2", date: "2026-12-31", scheduledDate: "2026-12-31" },
    ]);
    expect(result.guidance.confirmed).toEqual([
      {
        key: "2026-12-1",
        date: "2026-12-15",
        scheduledDate: "2026-12-15",
        defaultDeposit: 200_000n,
        expected: 150_000n,
        actual: 130_000n,
        variance: -20_000n,
      },
    ]);
    // Next projected payday is 2027-01-15 with expected override 250k; default stays 200k.
    expect(result.guidance.nextPayday).toMatchObject({
      key: "2027-01-1",
      date: "2027-01-15",
      defaultDeposit: 200_000n,
      expectedOverride: 250_000n,
      expected: 250_000n,
    });
    expect(result.timeline.some((e) => e.paydayKey === "2026-12-1")).toBe(false);
    expect(result.timeline.some((e) => e.paydayKey === "2026-12-2")).toBe(false);
    expect(result.timeline.some((e) => e.paydayKey === "2026-11-1")).toBe(false);
  });
});

describe("shortfall triggers, recovery, no recovery, and longer-term risk", () => {
  it("explains triggering bills, largest deficit, and exact-zero recovery date while ignoring intraday false recoveries", () => {
    const result = activeForecast(
      view({
        balance: 100_000n,
        funding: funding(150_000n),
        plans: [
          // Two bills on Dec 10 together cross below zero (independent of ID ordering).
          plan({ _id: "z-rent", name: "Rent", date: "2026-12-10", amount: -80_000n }),
          plan({ _id: "a-car", name: "Car", date: "2026-12-10", amount: -50_000n }),
          // On Dec 15, deposit +150k flashes positive (+120k), then -140k bill closes at -20k (NOT recovered!).
          plan({ _id: "mid", name: "Insurance", date: "2026-12-15", amount: -140_000n }),
          // On Dec 31, deposit +150k minus -130k bill closes at exact 0n -> recovered!
          plan({ _id: "end", name: "Card", date: "2026-12-31", amount: -130_000n }),
        ],
      }),
      TODAY,
      { cushion: 30_000n },
    );

    expect(result.guidance.displayed.shortfall).toEqual({
      firstNegativeDate: "2026-12-10",
      triggeringBills: [
        expect.objectContaining({ id: "a-car:0", name: "Car", amount: -50_000n }),
        expect.objectContaining({ id: "z-rent:0", name: "Rent", amount: -80_000n }),
      ],
      largestDeficit: 30_000n,
      largestDeficitDate: "2026-12-10",
      recoveryDate: "2026-12-31",
    });
  });
});
