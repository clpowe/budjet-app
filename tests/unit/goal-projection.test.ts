import { describe, expect, test } from "vite-plus/test";
import { projectGoals, savingsPace } from "../../app/utils/goal-projection";

const today = "2026-12-22";

describe("savingsPace", () => {
  test("nets withdrawals, ignores purchases and entries older than 90 days", () => {
    expect(
      savingsPace({
        today,
        entries: [
          { localDate: "2026-12-20", amountCents: 9_000n, kind: "deposit" },
          { localDate: "2026-12-01", amountCents: -1_000n, kind: "withdrawal" },
          { localDate: "2026-11-01", amountCents: -50_000n, kind: "purchase" },
          { localDate: "2026-01-01", amountCents: 70_000n, kind: "deposit" },
        ],
      }),
    ).toEqual({ netCents: 8_000n, days: 90 });
  });

  test("spreads a first deposit over at least 30 days", () => {
    expect(
      savingsPace({ today, entries: [{ localDate: today, amountCents: 3_000n, kind: "deposit" }] }),
    ).toEqual({ netCents: 3_000n, days: 30 });
  });

  test("skips the partial oldest day when the list was cut short", () => {
    expect(
      savingsPace({
        today,
        truncated: true,
        entries: [
          { localDate: "2026-12-20", amountCents: 500n, kind: "deposit" },
          { localDate: "2026-11-12", amountCents: 900n, kind: "deposit" },
        ],
      }),
    ).toEqual({ netCents: 500n, days: 40 });
  });
});

describe("projectGoals", () => {
  const goals = [
    { _id: "a", name: "Ready", queuePosition: 1, remainingCents: 0n },
    { _id: "b", name: "Chair", queuePosition: 2, remainingCents: 1_000n },
    { _id: "c", name: "Trip", queuePosition: 3, remainingCents: 2_001n },
  ];

  test("funds the queue in order and rounds up to a whole day", () => {
    const rows = projectGoals({
      goals,
      availableCents: 5_000n,
      pace: { netCents: 3_000n, days: 30 },
      today,
    });
    expect(rows.map((row) => [row.goal._id, row.days, row.readyDate, row.totalCents])).toEqual([
      ["b", 10, "2027-01-01", 6_000n],
      ["c", 31, "2027-01-22", 8_001n],
    ]);
  });

  test("gives no date when saving has stalled or the date is over two years out", () => {
    for (const netCents of [0n, -100n, 1n]) {
      const rows = projectGoals({
        goals,
        availableCents: 0n,
        pace: { netCents, days: 90 },
        today,
      });
      expect(rows.map((row) => row.readyDate)).toEqual([null, null]);
    }
  });
});
