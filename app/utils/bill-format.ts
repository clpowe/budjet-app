import { countLocalDays, formatLocalDate } from "../../shared/utils/local-date";
import { formatCents } from "../../shared/utils/money-cents";

export function dateLabel(value: string, today: string): string {
  return formatLocalDate(value, {
    month: "short",
    day: "numeric",
    year: value.slice(0, 4) !== today.slice(0, 4) ? "numeric" : undefined,
  });
}

export function gutterParts(date: string): { mon: string; day: string } {
  const formatted = formatLocalDate(date, { month: "short", day: "numeric" }).toUpperCase();
  const [mon = "", day = ""] = formatted.split(" ");
  return { mon, day };
}

/** Signed whole days from `from` to `to` (negative when `to` is earlier); NaN for invalid dates. */
export function daysBetween(from: string, to: string): number {
  try {
    return to >= from ? countLocalDays(from, to) : -countLocalDays(to, from);
  } catch {
    return Number.NaN;
  }
}

/** How a scheduled bill reads in the list; `due` rows carry their confirm button. */
export function billRowStatus(
  date: string,
  bill: { hasDueDate: boolean; preview: boolean; excluded: boolean },
  today: string,
): { tone: "neutral" | "overdue" | "today"; label: string; due: boolean } {
  const due = !bill.preview && date <= today;
  if (bill.hasDueDate && date < today) return { tone: "overdue", label: "overdue", due };
  if (bill.hasDueDate && date === today) return { tone: "today", label: "today", due };
  const label = bill.excluded
    ? "excluded until received"
    : bill.preview
      ? "forecast"
      : bill.hasDueDate
        ? ""
        : "no due date";
  return { tone: "neutral", label, due };
}

export function money(amount: bigint): string {
  return (amount > 0n ? "+" : "") + formatCents(amount);
}
