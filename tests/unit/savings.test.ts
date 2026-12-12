import { describe, expect, it } from "vite-plus/test";
import { calculateSavingsHistory, signedTransferCents } from "../../shared/utils/savings";

describe("signedTransferCents", () => {
  it("adds deposits and moved leftover, and subtracts withdrawals", () => {
    expect(signedTransferCents("deposit", 2_500n)).toBe(2_500n);
    expect(signedTransferCents("budgetLeftover", 1_000n)).toBe(1_000n);
    expect(signedTransferCents("withdrawal", 700n)).toBe(-700n);
  });

  it("rejects amounts that are not positive", () => {
    expect(() => signedTransferCents("deposit", 0n)).toThrow(RangeError);
  });
});

describe("calculateSavingsHistory", () => {
  it("reports the balance at the end of each closed day from the start", () => {
    expect(
      calculateSavingsHistory({
        startLocalDate: "2026-03-08",
        todayLocalDate: "2026-03-11",
        balanceBeforeStartCents: 1_000n,
        dailyChangeCents: new Map([
          ["2026-03-08", 3_000n],
          ["2026-03-10", -2_500n],
          ["2026-03-11", 9_999n],
        ]),
      }),
    ).toEqual([
      { localDate: "2026-03-08", balance: 4_000n },
      { localDate: "2026-03-09", balance: 4_000n },
      { localDate: "2026-03-10", balance: 1_500n },
    ]);
  });

  it("is empty when the start is today or later", () => {
    expect(
      calculateSavingsHistory({
        startLocalDate: "2026-03-11",
        todayLocalDate: "2026-03-11",
        balanceBeforeStartCents: 0n,
        dailyChangeCents: new Map(),
      }),
    ).toEqual([]);
  });
});
