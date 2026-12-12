import { describe, expect, it } from "vite-plus/test";
import { getGoalGuidance } from "../../app/utils/goal-guidance";

describe("getGoalGuidance", () => {
  const todayLocalDate = "2026-08-19";

  it("calculates the daily amount needed to meet a future target", () => {
    expect(
      getGoalGuidance({
        remaining: 10_000n,
        targetLocalDate: "2026-08-29",
        todayLocalDate,
        recentDailyPace: 0n,
      }),
    ).toEqual({
      kind: "target",
      daily: 1_000n,
      targetLocalDate: "2026-08-29",
    });
  });

  it("uses recent positive pace to estimate a ready date", () => {
    expect(
      getGoalGuidance({
        remaining: 10_000n,
        todayLocalDate,
        recentDailyPace: 1_250n,
      }),
    ).toEqual({
      kind: "pace",
      daily: 1_250n,
      daysToReady: 8,
      readyLocalDate: "2026-08-27",
    });
  });
});
