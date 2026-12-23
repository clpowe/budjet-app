import { describe, expect, it } from "vite-plus/test";
import { expandSchedule, type ForecastPlan } from "../../shared/utils/bill-schedule";

describe("expandSchedule", () => {
  it("expands one-off plans and respects the exclusive horizon boundary", () => {
    const plans: ForecastPlan[] = [
      { seriesId: "car-reg", date: "2026-12-15", amount: 12_500n, kind: "bill" },
      {
        seriesId: "bonus",
        date: "2026-12-31",
        amount: 50_000n,
        kind: "income",
        recurrence: { frequency: "Never" },
      },
      { seriesId: "boundary", date: "2027-01-01", amount: 9_000n, kind: "bill" },
    ];

    expect(expandSchedule(plans, "2027-01-01")).toEqual([
      {
        seriesId: "car-reg",
        slot: 0,
        originalDate: "2026-12-15",
        date: "2026-12-15",
        amount: 12_500n,
        kind: "bill",
      },
      {
        seriesId: "bonus",
        slot: 0,
        originalDate: "2026-12-31",
        date: "2026-12-31",
        amount: 50_000n,
        kind: "income",
      },
    ]);
  });

  it("expands weekly and biweekly series across leap days and year boundaries", () => {
    const plans: ForecastPlan[] = [
      {
        seriesId: "weekly-childcare",
        date: "2028-02-22",
        amount: 25_000n,
        kind: "bill",
        recurrence: { frequency: "Weekly" },
      },
      {
        seriesId: "biweekly-pay",
        date: "2028-02-15",
        amount: 200_000n,
        kind: "income",
        recurrence: { frequency: "Every two weeks" },
      },
    ];

    const result = expandSchedule(plans, "2028-03-15");
    expect(
      result
        .filter((o) => o.seriesId === "weekly-childcare")
        .map((o) => [o.slot, o.originalDate, o.date]),
    ).toEqual([
      [0, "2028-02-22", "2028-02-22"],
      [1, "2028-02-29", "2028-02-29"],
      [2, "2028-03-07", "2028-03-07"],
      [3, "2028-03-14", "2028-03-14"],
    ]);

    expect(
      result
        .filter((o) => o.seriesId === "biweekly-pay")
        .map((o) => [o.slot, o.originalDate, o.date]),
    ).toEqual([
      [0, "2028-02-15", "2028-02-15"],
      [1, "2028-02-29", "2028-02-29"],
      [2, "2028-03-14", "2028-03-14"],
    ]);
  });

  it("clamps monthly 31st recurrence across short months and leap years without losing anchor", () => {
    const nonLeap = expandSchedule(
      [
        {
          seriesId: "rent",
          date: "2026-01-31",
          amount: 150_000n,
          kind: "bill",
          recurrence: { frequency: "Monthly" },
        },
      ],
      "2026-06-01",
    );

    expect(nonLeap.map((o) => [o.slot, o.originalDate])).toEqual([
      [0, "2026-01-31"],
      [1, "2026-02-28"],
      [2, "2026-03-31"],
      [3, "2026-04-30"],
      [4, "2026-05-31"],
    ]);

    const leap = expandSchedule(
      [
        {
          seriesId: "rent-leap",
          date: "2028-01-31",
          amount: 150_000n,
          kind: "bill",
          recurrence: { frequency: "Monthly" },
        },
      ],
      "2028-05-01",
    );

    expect(leap.map((o) => [o.slot, o.originalDate])).toEqual([
      [0, "2028-01-31"],
      [1, "2028-02-29"],
      [2, "2028-03-31"],
      [3, "2028-04-30"],
    ]);
  });

  it("honors an explicit anchorDay when a monthly plan starts on a clamped short-month date", () => {
    const result = expandSchedule(
      [
        {
          seriesId: "rolled-rent",
          date: "2026-02-28",
          amount: 150_000n,
          kind: "bill",
          recurrence: { frequency: "Monthly", anchorDay: 31 },
        },
      ],
      "2026-06-01",
    );

    expect(result.map((o) => [o.slot, o.originalDate])).toEqual([
      [0, "2026-02-28"],
      [1, "2026-03-31"],
      [2, "2026-04-30"],
      [3, "2026-05-31"],
    ]);
  });

  it("preserves leap day anchor for yearly recurrence including non-leap century years", () => {
    const result = expandSchedule(
      [
        {
          seriesId: "leap-annual",
          date: "2024-02-29",
          amount: 10_000n,
          kind: "bill",
          recurrence: { frequency: "Yearly" },
        },
      ],
      "2029-03-01",
    );

    expect(result.map((o) => [o.slot, o.originalDate])).toEqual([
      [0, "2024-02-29"],
      [1, "2025-02-28"],
      [2, "2026-02-28"],
      [3, "2027-02-28"],
      [4, "2028-02-29"],
      [5, "2029-02-28"],
    ]);

    const resumed = expandSchedule(
      [
        {
          seriesId: "leap-resumed",
          date: "2025-02-28",
          amount: 10_000n,
          kind: "bill",
          recurrence: { frequency: "Yearly", anchorDay: 29 },
        },
      ],
      "2029-01-01",
    );

    expect(resumed.map((o) => [o.slot, o.originalDate])).toEqual([
      [0, "2025-02-28"],
      [1, "2026-02-28"],
      [2, "2027-02-28"],
      [3, "2028-02-29"],
    ]);

    const century = expandSchedule(
      [
        {
          seriesId: "century-leap",
          date: "2096-02-29",
          amount: 10_000n,
          kind: "bill",
          recurrence: { frequency: "Yearly" },
        },
      ],
      "2105-01-01",
    );

    expect(
      century
        .filter((o) => o.slot === 0 || o.slot === 4 || o.slot === 8)
        .map((o) => o.originalDate),
    ).toEqual(["2096-02-29", "2100-02-28", "2104-02-29"]);
  });

  it("expands twice-monthly series from either half and clamps February cleanly", () => {
    const fromFirst = expandSchedule(
      [
        {
          seriesId: "semi-monthly",
          date: "2026-01-15",
          amount: 100_000n,
          kind: "income",
          recurrence: { frequency: "Twice monthly", secondDay: 31 },
        },
      ],
      "2026-05-01",
    );

    expect(fromFirst.map((o) => [o.slot, o.originalDate])).toEqual([
      [0, "2026-01-15"],
      [1, "2026-01-31"],
      [2, "2026-02-15"],
      [3, "2026-02-28"],
      [4, "2026-03-15"],
      [5, "2026-03-31"],
      [6, "2026-04-15"],
      [7, "2026-04-30"],
    ]);

    const fromSecond = expandSchedule(
      [
        {
          seriesId: "semi-monthly-second",
          date: "2028-02-29",
          amount: 50_000n,
          kind: "bill",
          recurrence: { frequency: "Twice monthly", anchorDay: 1, secondDay: 31 },
        },
      ],
      "2028-05-01",
    );

    expect(fromSecond.map((o) => [o.slot, o.originalDate])).toEqual([
      [0, "2028-02-29"],
      [1, "2028-03-01"],
      [2, "2028-03-31"],
      [3, "2028-04-01"],
      [4, "2028-04-30"],
    ]);
  });

  it("applies moved dates, amount overrides, and resolved exclusions without shifting slots", () => {
    const plan: ForecastPlan = {
      seriesId: "electric",
      date: "2026-01-31",
      amount: 12_000n,
      kind: "bill",
      recurrence: { frequency: "Monthly" },
      exceptions: [
        { slot: 0, resolved: true },
        { slot: 1, date: "2026-03-03", amount: 14_500n },
        { slot: 2, date: "2026-03-25", resolved: true },
      ],
    };

    expect(expandSchedule([plan], "2026-05-01")).toEqual([
      {
        seriesId: "electric",
        slot: 1,
        originalDate: "2026-02-28",
        date: "2026-03-03",
        amount: 14_500n,
        kind: "bill",
      },
      {
        seriesId: "electric",
        slot: 3,
        originalDate: "2026-04-30",
        date: "2026-04-30",
        amount: 12_000n,
        kind: "bill",
      },
    ]);
  });

  it("preserves identical earlier results when extending the horizon across moved boundary slots", () => {
    const plans: ForecastPlan[] = [
      {
        seriesId: "mortgage",
        date: "2026-01-01",
        amount: 200_000n,
        kind: "bill",
        recurrence: { frequency: "Monthly" },
        exceptions: [
          // Slot 2 (originally 2026-03-01) moved past 2026-04-01 horizon
          { slot: 2, date: "2026-04-05" },
          // Slot 3 (originally 2026-04-01) pulled earlier inside 2026-04-01 horizon
          { slot: 3, date: "2026-03-29" },
        ],
      },
      {
        seriesId: "future-one-off",
        date: "2026-04-10",
        amount: 30_000n,
        kind: "income",
        exceptions: [{ slot: 0, date: "2026-03-20" }],
      },
    ];

    const shorter = expandSchedule(plans, "2026-04-01");
    const extended = expandSchedule(plans, "2027-01-01");

    expect(shorter).toEqual(extended.filter((o) => o.date < "2026-04-01"));
    expect(shorter).toEqual([
      {
        seriesId: "mortgage",
        slot: 0,
        originalDate: "2026-01-01",
        date: "2026-01-01",
        amount: 200_000n,
        kind: "bill",
      },
      {
        seriesId: "mortgage",
        slot: 1,
        originalDate: "2026-02-01",
        date: "2026-02-01",
        amount: 200_000n,
        kind: "bill",
      },
      {
        seriesId: "future-one-off",
        slot: 0,
        originalDate: "2026-04-10",
        date: "2026-03-20",
        amount: 30_000n,
        kind: "income",
      },
      {
        seriesId: "mortgage",
        slot: 3,
        originalDate: "2026-04-01",
        date: "2026-03-29",
        amount: 200_000n,
        kind: "bill",
      },
    ]);
    expect(extended.find((o) => o.seriesId === "mortgage" && o.slot === 2)).toEqual({
      seriesId: "mortgage",
      slot: 2,
      originalDate: "2026-03-01",
      date: "2026-04-05",
      amount: 200_000n,
      kind: "bill",
    });
  });

  it("orders occurrences deterministically with income before bills on identical dates", () => {
    const planA: ForecastPlan = {
      seriesId: "bill-b",
      date: "2026-12-15",
      amount: 5_000n,
      kind: "bill",
    };
    const planB: ForecastPlan = {
      seriesId: "bill-a",
      date: "2026-12-15",
      amount: 7_000n,
      kind: "bill",
    };
    const planC: ForecastPlan = {
      seriesId: "moved-older",
      date: "2026-12-10",
      amount: 3_000n,
      kind: "bill",
      exceptions: [{ slot: 0, date: "2026-12-15" }],
    };
    const planD: ForecastPlan = {
      seriesId: "payday",
      date: "2026-12-15",
      amount: 250_000n,
      kind: "income",
    };

    const forward = expandSchedule([planA, planB, planC, planD], "2027-01-01");
    const reversed = expandSchedule([planD, planC, planB, planA], "2027-01-01");

    expect(forward).toEqual(reversed);
    expect(forward.map((o) => [o.seriesId, o.kind, o.originalDate])).toEqual([
      ["payday", "income", "2026-12-15"],
      ["moved-older", "bill", "2026-12-10"],
      ["bill-a", "bill", "2026-12-15"],
      ["bill-b", "bill", "2026-12-15"],
    ]);
  });

  it("validates inputs and rejects invalid dates, amounts, duplicates, and recurrence configs", () => {
    const validPlan: ForecastPlan = {
      seriesId: "water",
      date: "2026-12-01",
      amount: 5_000n,
      kind: "bill",
    };

    expect(() => expandSchedule([], "2026-02-29")).toThrow(/invalid/i);
    expect(() => expandSchedule([], "2026-2-1")).toThrow(/YYYY-MM-DD/);
    expect(() => expandSchedule([{ ...validPlan, seriesId: "  " }], "2027-01-01")).toThrow(
      /seriesId/,
    );
    expect(() => expandSchedule([validPlan, { ...validPlan }], "2027-01-01")).toThrow(
      /Duplicate seriesId/,
    );
    expect(() => expandSchedule([{ ...validPlan, amount: 0n }], "2027-01-01")).toThrow(
      /greater than zero/,
    );
    expect(() => expandSchedule([{ ...validPlan, amount: -500n }], "2027-01-01")).toThrow(
      /greater than zero/,
    );
    expect(() => expandSchedule([{ ...validPlan, date: "2026-04-31" }], "2027-01-01")).toThrow(
      /invalid/i,
    );
    expect(() =>
      expandSchedule(
        [
          {
            ...validPlan,
            recurrence: { frequency: "Twice monthly" },
          },
        ],
        "2027-01-01",
      ),
    ).toThrow(/secondDay/);
    expect(() =>
      expandSchedule(
        [
          {
            ...validPlan,
            date: "2026-01-15",
            recurrence: { frequency: "Twice monthly", secondDay: 15 },
          },
        ],
        "2027-01-01",
      ),
    ).toThrow(/greater than anchor day/);
    expect(() =>
      expandSchedule(
        [
          {
            ...validPlan,
            exceptions: [{ slot: 1, resolved: true }],
          },
        ],
        "2027-01-01",
      ),
    ).toThrow(/slot 0/);
    expect(() =>
      expandSchedule(
        [
          {
            ...validPlan,
            recurrence: { frequency: "Monthly" },
            exceptions: [
              { slot: 0, resolved: true },
              { slot: 0, date: "2026-12-05" },
            ],
          },
        ],
        "2027-01-01",
      ),
    ).toThrow(/Duplicate exception/);
    expect(() =>
      expandSchedule(
        [
          {
            ...validPlan,
            exceptions: [{ slot: 0, amount: 0n }],
          },
        ],
        "2027-01-01",
      ),
    ).toThrow(/greater than zero/);
    expect(() =>
      expandSchedule(
        [
          {
            ...validPlan,
            exceptions: [{ slot: -1, resolved: true }],
          },
        ],
        "2027-01-01",
      ),
    ).toThrow(/non-negative integer/);
  });
});
