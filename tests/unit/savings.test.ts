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
});
