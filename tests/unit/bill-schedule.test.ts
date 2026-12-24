import { describe, expect, it } from "vite-plus/test";
import { expandSchedule, type ForecastPlan } from "../../shared/utils/bill-schedule";

describe("expandSchedule", () => {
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
});
