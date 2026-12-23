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

export function billGutterStatus(
  date: string,
  hasDueDate: boolean,
  today: string,
): { text: string; state: "neutral" | "overdue" | "today" } {
  if (!hasDueDate) return { text: "PAYDAY", state: "neutral" };
  if (date < today) return { text: "OVERDUE", state: "overdue" };
  if (date === today) return { text: "TODAY", state: "today" };
  const diff = daysBetween(today, date);
  if (diff > 0 && diff <= 30) return { text: `IN ${diff}D`, state: "neutral" };
  return { text: "DUE", state: "neutral" };
}

export function money(amount: bigint): string {
  return (amount > 0n ? "+" : "") + formatCents(amount);
}
