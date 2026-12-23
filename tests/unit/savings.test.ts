import { describe, expect, it } from "vite-plus/test";
import { buildSavingsHistory, summarizeSavingsEntries } from "../../shared/utils/savings";

describe("summarizeSavingsEntries", () => {
  it("computes balance and per-kind totals from signed entries", () => {
    expect(
      summarizeSavingsEntries([
        { kind: "deposit", amountCents: 50_000n },
        { kind: "deposit", amountCents: 10_000n },
        { kind: "withdrawal", amountCents: -12_500n },
        { kind: "purchase", amountCents: -20_000n },
      ]),
    ).toEqual({
      balanceCents: 27_500n,
      availableSavingsCents: 27_500n,
      depositsCents: 60_000n,
      withdrawalsCents: 12_500n,
      purchasesCents: 20_000n,
    });
  });

  it("clamps availableSavingsCents to zero when the raw balance is negative", () => {
    expect(
      summarizeSavingsEntries([
        { kind: "deposit", amountCents: 5_000n },
        { kind: "withdrawal", amountCents: -8_000n },
      ]),
    ).toEqual({
      balanceCents: -3_000n,
      availableSavingsCents: 0n,
      depositsCents: 5_000n,
      withdrawalsCents: 8_000n,
      purchasesCents: 0n,
    });
  });

  it("rejects entries whose sign does not match their kind", () => {
    expect(() => summarizeSavingsEntries([{ kind: "deposit", amountCents: 0n }])).toThrow(
      "Deposit amount must be positive",
    );
    expect(() => summarizeSavingsEntries([{ kind: "withdrawal", amountCents: 100n }])).toThrow(
      "Withdrawal amount must be negative",
    );
    expect(() => summarizeSavingsEntries([{ kind: "purchase", amountCents: 0n }])).toThrow(
      "Purchase amount must be negative",
    );
  });
});

describe("buildSavingsHistory", () => {
  it("carries forward prior balance and clamps daily pool balance at zero", () => {
    expect(
      buildSavingsHistory({
        todayLocalDate: "2026-03-05",
        days: 4,
        entries: [
          { localDate: "2026-02-20", amountCents: 10_000n },
          { localDate: "2026-03-02", amountCents: 5_000n },
          { localDate: "2026-03-04", amountCents: -20_000n },
          { localDate: "2026-03-05", amountCents: 7_000n },
          { localDate: "2026-03-06", amountCents: 99_000n },
        ],
      }),
    ).toEqual([
      { localDate: "2026-03-02", balanceCents: 15_000n },
      { localDate: "2026-03-03", balanceCents: 15_000n },
      { localDate: "2026-03-04", balanceCents: 0n },
      { localDate: "2026-03-05", balanceCents: 2_000n },
    ]);
  });

  it("supports a single-day window and rejects invalid day counts", () => {
    expect(
      buildSavingsHistory({
        todayLocalDate: "2026-03-05",
        days: 1,
        entries: [{ localDate: "2026-03-05", amountCents: 4_500n }],
      }),
    ).toEqual([{ localDate: "2026-03-05", balanceCents: 4_500n }]);

    expect(() =>
      buildSavingsHistory({ todayLocalDate: "2026-03-05", days: 0, entries: [] }),
    ).toThrow("1 to 366");
    expect(() =>
      buildSavingsHistory({ todayLocalDate: "2026-03-05", days: 367, entries: [] }),
    ).toThrow("1 to 366");
  });
});
