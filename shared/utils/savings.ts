import { addLocalDays } from "./local-date";
import type { Cents } from "./money-cents";

export type SavingsEntryKind = "deposit" | "withdrawal" | "purchase";

export interface SavingsEntrySummaryInput {
  amountCents: Cents;
  kind: SavingsEntryKind;
}

export interface SavingsSummary {
  balanceCents: Cents;
  availableSavingsCents: Cents;
  depositsCents: Cents;
  withdrawalsCents: Cents;
  purchasesCents: Cents;
}

export interface SavingsHistoryEntry {
  localDate: string;
  amountCents: Cents;
}

export interface SavingsHistoryPoint {
  localDate: string;
  /** Clamped available savings pool balance at the end of this local date (>= 0). */
  balanceCents: Cents;
}

export function summarizeSavingsEntries(
  entries: Iterable<SavingsEntrySummaryInput>,
): SavingsSummary {
  let balanceCents = 0n;
  let depositsCents = 0n;
  let withdrawalsCents = 0n;
  let purchasesCents = 0n;

  for (const entry of entries) {
    if (entry.kind === "deposit") {
      if (entry.amountCents <= 0n) {
        throw new RangeError("Deposit amount must be positive");
      }
      depositsCents += entry.amountCents;
    } else if (entry.kind === "withdrawal") {
      if (entry.amountCents >= 0n) {
        throw new RangeError("Withdrawal amount must be negative");
      }
      withdrawalsCents += -entry.amountCents;
    } else {
      if (entry.amountCents >= 0n) {
        throw new RangeError("Purchase amount must be negative");
      }
      purchasesCents += -entry.amountCents;
    }

    balanceCents += entry.amountCents;
  }

  return {
    balanceCents,
    availableSavingsCents: balanceCents > 0n ? balanceCents : 0n,
    depositsCents,
    withdrawalsCents,
    purchasesCents,
  };
}

export function buildSavingsHistory({
  entries,
  todayLocalDate,
  days,
}: {
  entries: readonly SavingsHistoryEntry[];
  todayLocalDate: string;
  days: number;
}): SavingsHistoryPoint[] {
  if (!Number.isInteger(days) || days < 1 || days > 366) {
    throw new RangeError("History must cover 1 to 366 days");
  }

  const windowStart = addLocalDays(todayLocalDate, -(days - 1));
  let runningBalanceCents = 0n;
  const deltaByDate = new Map<string, Cents>();

  for (const entry of entries) {
    if (entry.localDate > todayLocalDate) {
      continue;
    }

    if (entry.localDate < windowStart) {
      runningBalanceCents += entry.amountCents;
    } else {
      deltaByDate.set(
        entry.localDate,
        (deltaByDate.get(entry.localDate) ?? 0n) + entry.amountCents,
      );
    }
  }

  const points: SavingsHistoryPoint[] = [];
  let localDate = windowStart;

  while (localDate <= todayLocalDate) {
    runningBalanceCents += deltaByDate.get(localDate) ?? 0n;
    points.push({
      localDate,
      balanceCents: runningBalanceCents > 0n ? runningBalanceCents : 0n,
    });
    localDate = addLocalDays(localDate, 1);
  }

  return points;
}
