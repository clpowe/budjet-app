import { describe, expect, it } from "vite-plus/test";
import {
  VIEW_PLAN_LIMIT,
  activeForecast,
  previewBillAdjustment,
  previewPaydayAdjustment,
  type ActiveBillsView,
  type ActivePlan,
} from "../../shared/utils/bill-active-forecast";
import { forecastOccurrences } from "../../shared/utils/bill-forecast";
import { GUIDANCE_WINDOW_DAYS, paydayGuidance } from "../../shared/utils/bill-payday-guidance";
import { outlook } from "../../shared/utils/bills";
import { addLocalDays } from "../../shared/utils/local-date";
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

  it("shows $200 available for $2,000 recorded, $800 committed, $700 additional carryover and $300 cushion", () => {
    const result = activeForecast(
      view({
        balance: 200_000n,
        funding: funding(100_000n),
        plans: [
          plan({ _id: "early", name: "Utilities", date: "2026-12-05", amount: -80_000n }),
          plan({ _id: "later", name: "Mortgage", date: "2026-12-20", amount: -170_000n }),
        ],
      }),
      TODAY,
      { cushion: 30_000n },
    );
    expect(result.guidance.availability).toMatchObject({
      recorded: 200_000n,
      pending: 0n,
      overdue: 0n,
      billsBeforeNextDeposit: 80_000n,
      commitments: 80_000n,
      peakNeed: 150_000n,
      extraCarryover: 70_000n,
      cushion: 30_000n,
      rawAvailable: 20_000n,
      available: 20_000n,
      gap: 0n,
    });
  });
});

describe("zero, negative, and validation edge cases", () => {
  it("handles exact-zero balances, zero cushion, and zero expected override", () => {
    const zeroFunded = activeForecast(view({ balance: 0n }), TODAY, { cushion: 0n });
    expect(zeroFunded.guidance.status).toBe("funded");
    expect(zeroFunded.guidance.availability).toMatchObject({
      available: 0n,
      rawAvailable: 0n,
      gap: 0n,
    });
    expect(zeroFunded.guidance.displayed.shortfall).toBeNull();

    const zeroBelowCushion = activeForecast(view({ balance: 0n }), TODAY, { cushion: 10_000n });
    expect(zeroBelowCushion.guidance.status).toBe("below-cushion");
    expect(zeroBelowCushion.guidance.displayed.shortfall).toBeNull();
    expect(zeroBelowCushion.guidance.availability).toMatchObject({
      available: 0n,
      rawAvailable: -10_000n,
      gap: 10_000n,
    });

    // One-payday expected override of 0n is valid and must NOT fall back to default deposit.
    const zeroOverride = activeForecast(
      view({
        balance: 50_000n,
        funding: funding(270_000n, [{ key: "2026-12-1", date: "2026-12-15", expected: 0n }]),
        plans: [plan({ _id: "rent", date: "2026-12-20", amount: -100_000n })],
      }),
      TODAY,
      { cushion: 20_000n },
    );
    expect(zeroOverride.guidance.nextPayday).toMatchObject({
      key: "2026-12-1",
      defaultDeposit: 270_000n,
      expectedOverride: 0n,
      expected: 0n,
      before: 50_000n,
      after: 50_000n,
      peakNeed: 100_000n,
      recommended: 70_000n,
      fundingGap: 70_000n,
    });
    expect(zeroOverride.days.find((d) => d.date === "2026-12-20")?.closing).toBe(-50_000n);
  });

  it("keeps negative running balances intact while flooring displayed availability at zero", () => {
    const result = activeForecast(
      view({
        balance: -20_000n,
        funding: funding(100_000n),
        plans: [plan({ _id: "bill", date: "2026-12-20", amount: -50_000n })],
      }),
      TODAY,
      { cushion: 30_000n },
    );
    expect(result.opening).toBe(-20_000n);
    expect(result.guidance.availability).toMatchObject({
      recorded: -20_000n,
      rawAvailable: -50_000n,
      available: 0n,
      gap: 50_000n,
    });
    expect(result.guidance.nextPayday).toMatchObject({
      before: -20_000n,
      peakNeed: 50_000n,
      recommended: 100_000n,
      fundingGap: 0n,
    });
    expect(result.guidance.displayed.shortfall).toEqual({
      firstNegativeDate: TODAY,
      triggeringBills: [],
      largestDeficit: 20_000n,
      largestDeficitDate: TODAY,
      recoveryDate: "2026-12-15",
    });
  });

  it("recommends 0n when pre-deposit balance already covers peakNeed plus cushion", () => {
    const result = activeForecast(
      view({
        balance: 300_000n,
        funding: funding(100_000n),
        plans: [plan({ _id: "small", date: "2026-12-20", amount: -50_000n })],
      }),
      TODAY,
      { cushion: 30_000n },
    );
    expect(result.guidance.nextPayday).toMatchObject({
      before: 300_000n,
      peakNeed: 50_000n,
      recommended: 0n,
      fundingGap: 0n,
    });
  });

  it("rejects negative cushion and negative expected overrides", () => {
    expect(() => activeForecast(view(), TODAY, { cushion: -1n })).toThrow(RangeError);
    expect(() =>
      activeForecast(
        view({
          funding: funding(100_000n, [{ key: "2026-12-1", date: "2026-12-15", expected: -1n }]),
        }),
        TODAY,
        { cushion: 0n },
      ),
    ).toThrow(RangeError);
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

  it("keeps projected close unchanged when confirming the exact expected amount", () => {
    const bills = [plan({ _id: "rent", date: "2026-12-20", amount: -100_000n })];
    const beforeConfirm = activeForecast(
      view({
        balance: 50_000n,
        funding: funding(150_000n),
        plans: bills,
      }),
      "2026-12-15",
      { cushion: 30_000n, months: 2 },
    );
    const afterConfirm = activeForecast(
      view({
        balance: 200_000n,
        funding: funding(150_000n, [
          { key: "2026-12-1", date: "2026-12-15", amount: 150_000n, expected: 150_000n },
        ]),
        plans: bills,
      }),
      "2026-12-15",
      { cushion: 30_000n, months: 2 },
    );
    expect(afterConfirm.closing).toBe(beforeConfirm.closing);
    expect(afterConfirm.guidance.confirmed[0]?.variance).toBe(0n);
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

  it("isolates overdue intraday triggers from today's post-deposit bills and reports same-day recovery", () => {
    const result = activeForecast(
      view({
        balance: 20_000n,
        funding: funding(200_000n),
        plans: [
          plan({ _id: "late", name: "Overdue Water", date: "2026-12-01", amount: -30_000n }),
          plan({ _id: "today-bill", name: "Rent", date: "2026-12-15", amount: -150_000n }),
        ],
      }),
      "2026-12-15",
      { cushion: 30_000n },
    );
    expect(result.guidance.displayed.shortfall).toEqual({
      firstNegativeDate: "2026-12-15",
      triggeringBills: [
        expect.objectContaining({
          id: "late:0",
          kind: "overdue",
          name: "Overdue Water",
          amount: -30_000n,
          running: -10_000n,
        }),
      ],
      largestDeficit: 10_000n,
      largestDeficitDate: "2026-12-15",
      recoveryDate: "2026-12-15",
    });
  });

  it("reports recoveryDate as null when balance never recovers in range", () => {
    const result = activeForecast(
      view({
        balance: 10_000n,
        plans: [plan({ _id: "big", name: "Tax", date: "2026-12-10", amount: -50_000n })],
      }),
      TODAY,
      { cushion: 10_000n, months: 2 },
    );
    expect(result.guidance.displayed.shortfall).toMatchObject({
      firstNegativeDate: "2026-12-10",
      largestDeficit: 40_000n,
      recoveryDate: null,
    });
  });

  it("surfaces longer-term risks beyond 30 days separately from healthy 30-day guidance", () => {
    const result = activeForecast(
      view({
        balance: 100_000n,
        funding: funding(100_000n),
        plans: [
          // Healthy in December (first 30 days), huge annual bill on Feb 10 (> 30 days out).
          plan({ _id: "annual", name: "Property Tax", date: "2027-02-10", amount: -600_000n }),
        ],
      }),
      TODAY,
      { cushion: 30_000n, months: 3 },
    );
    expect(result.guidance.status).toBe("funded");
    expect(result.guidance.availability.available).toBe(70_000n);
    expect(result.guidance.nextPayday?.fundingGap).toBe(0n);
    expect(result.guidance.longerTerm).toMatchObject({
      start: addLocalDays(TODAY, GUIDANCE_WINDOW_DAYS),
      status: "shortfall",
      shortfall: {
        firstNegativeDate: "2027-02-10",
        triggeringBills: [expect.objectContaining({ id: "annual:0", name: "Property Tax" })],
        largestDeficit: 100_000n,
        recoveryDate: "2027-02-12",
      },
    });
  });
});

describe("missing paydays and boundaries", () => {
  it("handles missing funding and all-skipped paydays while still reserving 30-day bills", () => {
    const noFunding = activeForecast(
      view({
        balance: 100_000n,
        plans: [
          plan({ _id: "late", date: "2026-11-28", amount: -10_000n }),
          plan({ _id: "near", date: "2026-12-20", amount: -40_000n }),
          plan({ _id: "far", date: "2027-01-20", amount: -50_000n }),
        ],
      }),
      TODAY,
      { cushion: 20_000n },
    );
    expect(noFunding.guidance.paydays).toEqual([]);
    expect(noFunding.guidance.nextPayday).toBeNull();
    expect(noFunding.guidance.availability).toMatchObject({
      nextPaydayKey: null,
      nextPaydayDate: null,
      overdue: 10_000n,
      billsBeforeNextDeposit: 0n,
      commitments: 10_000n,
      peakNeed: 50_000n,
      extraCarryover: 40_000n,
      available: 30_000n,
    });

    // All future paydays in the 1-month horizon + lookahead skipped.
    const allSkipped = activeForecast(
      view({
        balance: 100_000n,
        funding: funding(150_000n, [
          { key: "2026-12-1", date: "2026-12-15", skipped: true },
          { key: "2026-12-2", date: "2026-12-31", skipped: true },
          { key: "2027-01-1", date: "2027-01-15", skipped: true },
          { key: "2027-01-2", date: "2027-01-29", skipped: true },
          { key: "2027-02-1", date: "2027-02-12", skipped: true },
          { key: "2027-02-2", date: "2027-02-26", skipped: true },
        ]),
        plans: [plan({ _id: "near", date: "2026-12-20", amount: -40_000n })],
      }),
      TODAY,
      { months: 1, cushion: 20_000n },
    );
    expect(allSkipped.guidance.paydays).toEqual([]);
    expect(allSkipped.guidance.nextPayday).toBeNull();
    expect(allSkipped.guidance.skipped).toHaveLength(6);
    expect(allSkipped.guidance.availability).toMatchObject({
      nextPaydayKey: null,
      commitments: 0n,
      peakNeed: 40_000n,
      extraCarryover: 40_000n,
      available: 40_000n,
    });
  });

  it("enforces exact before/after payday and 30-day window boundaries", () => {
    const result = activeForecast(
      view({
        balance: 200_000n,
        funding: funding(100_000n),
        plans: [
          // Day before Dec 15 payday -> committed.
          plan({ _id: "before", date: "2026-12-14", amount: -25_000n }),
          // On Dec 15 payday -> follows deposit, NOT in commitments.
          plan({ _id: "on-payday", date: "2026-12-15", amount: -60_000n }),
          // Day 29 from today (2026-12-30, 30th day inclusive) -> IN today's 30-day window.
          plan({ _id: "day-29", date: "2026-12-30", amount: -50_000n }),
          // Day 30 from today (2026-12-31, 31st day) -> OUTSIDE today's 30-day window.
          plan({ _id: "day-30", date: "2026-12-31", amount: -90_000n }),
          // Day 29 from Dec 15 payday (2027-01-13, 30th day inclusive) -> IN Dec 15's window.
          plan({ _id: "payday-day-29", date: "2027-01-13", amount: -40_000n }),
          // Day 30 from Dec 15 payday (2027-01-14, 31st day) -> OUTSIDE Dec 15's window.
          plan({ _id: "payday-day-30", date: "2027-01-14", amount: -500_000n }),
        ],
      }),
      TODAY,
      { cushion: 10_000n },
    );

    // Commitments = 25k only (on-payday 60k follows Dec 15 deposit).
    // Today 30-day walk (Dec 1..Dec 30): -25k (-25k), +100k (+75k), -60k (+15k), -50k (-35k) -> peakNeed = 35k.
    // Day-30 bill (Dec 31, -90k) is excluded from today's 30-day window!
    expect(result.guidance.availability).toMatchObject({
      billsBeforeNextDeposit: 25_000n,
      commitments: 25_000n,
      peakNeed: 35_000n,
      extraCarryover: 10_000n,
      windowStart: "2026-12-01",
      windowEnd: "2026-12-30",
    });

    // Dec 15 payday 30-day walk (Dec 15..Jan 13, excluding Dec 15 deposit):
    // Dec 15 (-60k) -> 60k; Dec 30 (-50k) -> 110k; Dec 31 (+100k) -> 10k;
    // Dec 31 (-90k) -> 100k; Jan 13 (-40k) -> 140k. Jan 14 (-500k) excluded!
    expect(result.guidance.nextPayday).toMatchObject({
      date: "2026-12-15",
      windowStart: "2026-12-15",
      windowEnd: "2027-01-13",
      peakNeed: 140_000n,
    });
  });

  it("includes bills after the horizon end in the last in-horizon payday's full 30-day lookahead and stays invariant when extended", () => {
    const input = view({
      balance: 20_000n,
      funding: funding(100_000n),
      plans: [
        // Horizon for months=1 from 2026-12-23 is through 2027-02-01.
        // Last in-horizon payday is 2027-01-29; its 30-day window reaches 2027-02-27.
        plan({ _id: "feb-rent", date: "2027-02-10", amount: -250_000n }),
        plan({ _id: "late-feb", date: "2027-02-28", amount: -900_000n }),
      ],
    });
    const short = activeForecast(input, "2026-12-23", { months: 1, cushion: 30_000n });
    const long = activeForecast(input, "2026-12-23", { months: 12, cushion: 30_000n });

    expect(short.through).toBe("2027-02-01");
    const lastPaydayShort = short.guidance.paydays.at(-1)!;
    expect(lastPaydayShort.date).toBe("2027-01-29");
    expect(lastPaydayShort.windowEnd).toBe("2027-02-27");
    // Feb 10 (-250k) IS inside 2027-01-29's 30-day window; Feb 28 (-900k) is outside!
    expect(lastPaydayShort.peakNeed).toBe(250_000n);
    // Extending the horizon produces identical recommendations for all earlier paydays.
    expect(long.guidance.paydays.slice(0, short.guidance.paydays.length)).toEqual(
      short.guidance.paydays,
    );
  });
});

describe("pure previews without writes, plansIncomplete, and legacy preservation", () => {
  it("previews adjusting one expected deposit or reviewing a bill without mutating inputs", () => {
    const baseView = view({
      balance: 20_000n,
      funding: funding(150_000n),
      plans: [plan({ _id: "rent", name: "Rent", date: "2026-12-20", amount: -180_000n })],
    });
    const snapshot = structuredClone(baseView);

    const raisePreview = previewPaydayAdjustment(baseView, TODAY, 30_000n, {
      key: "2026-12-1",
      expected: 190_000n,
    });
    expect(raisePreview.before.guidance.status).toBe("shortfall");
    // Opening on Dec 1 is $200 (< $300 cushion), so raising the Dec 15 deposit resolves the shortfall to below-cushion.
    expect(raisePreview.after.guidance.status).toBe("below-cushion");
    expect(raisePreview.after.guidance.nextPayday?.fundingGap).toBe(0n);
    expect(raisePreview.after.guidance.nextPayday?.defaultDeposit).toBe(150_000n);
    expect(raisePreview.delta).toMatchObject({
      displayedLowDelta: 30_000n,
      statusBefore: "shortfall",
      statusAfter: "below-cushion",
      resolvesDisplayedShortfall: true,
    });

    // Clearing an override back to null restores the default, and skipping drops the deposit.
    const withOverride = {
      ...baseView,
      funding: funding(150_000n, [{ key: "2026-12-1", date: "2026-12-15", expected: 0n }]),
    };
    const resetPreview = previewPaydayAdjustment(withOverride, TODAY, 30_000n, {
      key: "2026-12-1",
      expected: null,
    });
    expect(resetPreview.after.guidance.nextPayday?.expectedOverride).toBeNull();
    expect(resetPreview.after.guidance.nextPayday?.expected).toBe(150_000n);

    const skipPreview = previewPaydayAdjustment(baseView, TODAY, 30_000n, {
      key: "2026-12-1",
      skipped: true,
    });
    expect(skipPreview.after.guidance.nextPayday?.key).toBe("2026-12-2");

    const billMovePreview = previewBillAdjustment(baseView, TODAY, 30_000n, {
      planId: "rent",
      slot: 0,
      date: "2027-01-05",
    });
    expect(billMovePreview.before.guidance.displayed.shortfall).not.toBeNull();
    expect(billMovePreview.after.guidance.displayed.shortfall).toBeNull();
    expect(billMovePreview.delta.resolvesDisplayedShortfall).toBe(true);

    const fundedBase = view({
      balance: 40_000n,
      funding: funding(150_000n),
      plans: [plan({ _id: "rent", name: "Rent", date: "2026-12-20", amount: -200_000n })],
    });
    const billResolvePreview = previewBillAdjustment(fundedBase, TODAY, 30_000n, {
      planId: "rent",
      slot: 0,
      resolve: true,
    });
    expect(billResolvePreview.before.guidance.status).toBe("shortfall");
    expect(billResolvePreview.after.guidance.status).toBe("funded");

    // Amount-only previews need an occurrence to take the date from.
    expect(() =>
      previewBillAdjustment(baseView, TODAY, 30_000n, { planId: "rent", slot: 40, amount: -1n }),
    ).toThrow("outside the forecast");

    // Inputs were never mutated.
    expect(baseView).toEqual(snapshot);
  });

  it("respects explicit plansIncomplete before filtered plans.length", () => {
    const truncatedShort = activeForecast(view({ plans: [plan()], plansIncomplete: true }), TODAY, {
      cushion: 0n,
    });
    expect(truncatedShort.incomplete).toEqual(["plan-limit"]);
    expect(truncatedShort.guidance.status).toBe("incomplete");

    const fullExact = Array.from({ length: VIEW_PLAN_LIMIT }, (_, at) =>
      plan({ _id: `p${at}`, amount: -1n }),
    );
    const notTruncated = activeForecast(
      view({ balance: 100_000n, plans: fullExact, plansIncomplete: false }),
      TODAY,
      { cushion: 0n },
    );
    expect(notTruncated.incomplete).toEqual([]);
    expect(notTruncated.guidance.status).toBe("funded");
  });

  it("keeps legacy outlook output unchanged", () => {
    const legacyPlans = [
      {
        name: "Rent",
        notes: "",
        amount: -180_000n,
        date: "2026-12-20",
        month: "2026-12",
        anchor: 20,
        frequency: "Never" as const,
        payday: false,
      },
    ];
    const result = outlook(legacyPlans, 20_000n, TODAY, "2026-12-01", funding(150_000n));
    expect(result.projected).toBe(140_000n);
    expect(result.lowest).toBe(-10_000n);
    expect(result.comparison).toBeUndefined();
  });
});
