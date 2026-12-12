import { LOCAL_DATE_PATTERN } from "../../shared/utils/local-date.ts";

export type GoalGuidance =
  | { kind: "ready" }
  | { kind: "target"; daily: bigint; targetLocalDate: string }
  | {
      kind: "pace";
      daily: bigint;
      daysToReady: number;
      readyLocalDate: string;
    }
  | { kind: "starter" };

export type GoalGuidanceInput = {
  remaining: bigint;
  todayLocalDate: string;
  targetLocalDate?: string;
  recentDailyPace: bigint;
};

function localDateToTimestamp(localDate: string): number | undefined {
  if (!LOCAL_DATE_PATTERN.test(localDate)) {
    return undefined;
  }

  const timestamp = Date.parse(`${localDate}T00:00:00.000Z`);

  if (Number.isNaN(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== localDate) {
    return undefined;
  }

  return timestamp;
}

function dayDistance(fromLocalDate: string, toLocalDate: string): number | undefined {
  const fromTimestamp = localDateToTimestamp(fromLocalDate);
  const toTimestamp = localDateToTimestamp(toLocalDate);

  if (fromTimestamp === undefined || toTimestamp === undefined) return undefined;

  return Math.round((toTimestamp - fromTimestamp) / 86_400_000);
}

function addLocalDays(localDate: string, days: number): string | undefined {
  const timestamp = localDateToTimestamp(localDate);

  if (timestamp === undefined) return undefined;

  const date = new Date(timestamp);
  date.setUTCDate(date.getUTCDate() + days);

  return date.toISOString().slice(0, 10);
}

function ceilDivide(dividend: bigint, divisor: bigint): bigint {
  return (dividend + divisor - 1n) / divisor;
}

export function getGoalGuidance({
  remaining,
  todayLocalDate,
  targetLocalDate,
  recentDailyPace,
}: GoalGuidanceInput): GoalGuidance {
  if (remaining <= 0n) {
    return { kind: "ready" };
  }

  if (targetLocalDate) {
    const daysUntilTarget = dayDistance(todayLocalDate, targetLocalDate);

    if (daysUntilTarget !== undefined) {
      return {
        kind: "target",
        daily: daysUntilTarget > 0 ? ceilDivide(remaining, BigInt(daysUntilTarget)) : remaining,
        targetLocalDate,
      };
    }
  }

  if (recentDailyPace <= 0n) {
    return { kind: "starter" };
  }

  const daysToReady = Number(ceilDivide(remaining, recentDailyPace));

  if (!Number.isSafeInteger(daysToReady)) {
    return { kind: "starter" };
  }

  const readyLocalDate = addLocalDays(todayLocalDate, daysToReady);

  if (readyLocalDate === undefined) {
    return { kind: "starter" };
  }

  return {
    kind: "pace",
    daily: recentDailyPace,
    daysToReady,
    readyLocalDate,
  };
}
