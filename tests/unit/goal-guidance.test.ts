import { describe, expect, it } from "vite-plus/test";
import { getGoalGuidance } from "../../app/utils/goal-guidance";

describe("getGoalGuidance", () => {
  const todayLocalDate = "2026-08-19";

  it("counts target days across a leap day", () => {
    expect(
      getGoalGuidance({
        remainingCents: 10_000n,
        targetLocalDate: "2028-03-01",
        todayLocalDate: "2028-02-27",
        recentDailyPaceCents: 0n,
        recoveryAmountCents: 0n,
        todayOverageAdjustmentCents: 0n,
      }),
    ).toEqual({
      kind: "target",
      dailyCents: 3_334n,
      targetLocalDate: "2028-03-01",
    });
  });

  it("counts target days across a New York DST boundary", () => {
    expect(
      getGoalGuidance({
        remainingCents: 10_000n,
        targetLocalDate: "2026-03-10",
        todayLocalDate: "2026-03-07",
        recentDailyPaceCents: 0n,
        recoveryAmountCents: 0n,
        todayOverageAdjustmentCents: 0n,
      }),
    ).toEqual({
      kind: "target",
      dailyCents: 3_334n,
      targetLocalDate: "2026-03-10",
    });
  });

  it("requires the full remainder for a target today or already past", () => {
    for (const targetLocalDate of [todayLocalDate, "2026-08-10"]) {
      expect(
        getGoalGuidance({
          remainingCents: 10_000n,
          targetLocalDate,
          todayLocalDate,
          recentDailyPaceCents: 1_250n,
          recoveryAmountCents: 0n,
          todayOverageAdjustmentCents: 0n,
        }),
      ).toEqual({
        kind: "target",
        dailyCents: 10_000n,
        targetLocalDate,
      });
    }
  });

  it("falls back to pace when the target date is invalid or empty", () => {
    for (const targetLocalDate of ["2026-02-30", "not-a-date", ""]) {
      expect(
        getGoalGuidance({
          remainingCents: 10_000n,
          targetLocalDate,
          todayLocalDate,
          recentDailyPaceCents: 1_250n,
          recoveryAmountCents: 0n,
          todayOverageAdjustmentCents: 0n,
        }),
      ).toEqual({
        kind: "pace",
        dailyCents: 1_250n,
        daysToReady: 8,
        readyLocalDate: "2026-08-27",
      });
    }
  });

  it("calculates the daily amount needed to meet a future target", () => {
    expect(
      getGoalGuidance({
        remainingCents: 10_000n,
        targetLocalDate: "2026-08-29",
        todayLocalDate,
        recentDailyPaceCents: 0n,
        recoveryAmountCents: 0n,
        todayOverageAdjustmentCents: 0n,
      }),
    ).toEqual({
      kind: "target",
      dailyCents: 1_000n,
      targetLocalDate: "2026-08-29",
    });
  });

  it("uses recent positive pace to estimate a ready date", () => {
    expect(
      getGoalGuidance({
        remainingCents: 10_000n,
        todayLocalDate,
        recentDailyPaceCents: 1_250n,
        recoveryAmountCents: 0n,
        todayOverageAdjustmentCents: 0n,
      }),
    ).toEqual({
      kind: "pace",
      dailyCents: 1_250n,
      daysToReady: 8,
      readyLocalDate: "2026-08-27",
    });
  });

  it("keeps the forecast constructive when there is not enough positive history", () => {
    expect(
      getGoalGuidance({
        remainingCents: 10_000n,
        todayLocalDate,
        recentDailyPaceCents: 0n,
        recoveryAmountCents: 0n,
        todayOverageAdjustmentCents: 0n,
      }),
    ).toEqual({ kind: "starter" });
  });

  it("identifies a fully funded goal before calculating forecasts", () => {
    expect(
      getGoalGuidance({
        remainingCents: 0n,
        todayLocalDate,
        recentDailyPaceCents: 1_250n,
        recoveryAmountCents: 0n,
        todayOverageAdjustmentCents: 0n,
      }),
    ).toEqual({ kind: "ready" });
  });

  it("surfaces today's negative savings movement without treating it as a forecast", () => {
    expect(
      getGoalGuidance({
        remainingCents: 10_000n,
        todayLocalDate,
        recentDailyPaceCents: 1_250n,
        recoveryAmountCents: 0n,
        todayOverageAdjustmentCents: -350n,
      }),
    ).toEqual({
      kind: "negative_today",
      amountCents: 350n,
    });
  });

  it("prioritizes savings recovery over a new funding forecast", () => {
    expect(
      getGoalGuidance({
        remainingCents: 10_000n,
        targetLocalDate: "2026-08-29",
        todayLocalDate,
        recentDailyPaceCents: 1_250n,
        recoveryAmountCents: 500n,
        todayOverageAdjustmentCents: -500n,
      }),
    ).toEqual({
      kind: "recovery",
      amountCents: 500n,
    });
  });

  it("falls back to a pace forecast when a persisted target is not a local date", () => {
    expect(
      getGoalGuidance({
        remainingCents: 10_000n,
        targetLocalDate: "2026-08-29T12:00:00.000Z",
        todayLocalDate,
        recentDailyPaceCents: 1_250n,
        recoveryAmountCents: 0n,
        todayOverageAdjustmentCents: 0n,
      }),
    ).toEqual({
      kind: "pace",
      dailyCents: 1_250n,
      daysToReady: 8,
      readyLocalDate: "2026-08-27",
    });
  });

  it("returns starter guidance instead of throwing for an invalid current local date", () => {
    expect(
      getGoalGuidance({
        remainingCents: 10_000n,
        todayLocalDate: "August 19, 2026",
        recentDailyPaceCents: 1_250n,
        recoveryAmountCents: 0n,
        todayOverageAdjustmentCents: 0n,
      }),
    ).toEqual({ kind: "starter" });
  });
});
