import { focusGroupX } from "@tanstack/charts/focus";
import { formatCompactMoney } from "../../shared/utils/money-cents";

export const chartTheme = {
  foreground: "var(--text-primary)",
  muted: "var(--text-muted)",
  grid: "var(--guide-line)",
};

/** Opacity is set because the library's 0.62 default leaves tick labels under 4.5:1 contrast. */
export const axisLabels = { fontSize: 10, opacity: 1 };

/** Options every chart shares: colors, arrow-key focus across the x axis, no focus distance limit. */
export const chartBase = {
  theme: chartTheme,
  focus: focusGroupX,
  keyboard: true,
  maxFocusDistance: Number.POSITIVE_INFINITY,
};

const defaultMargin = { top: 10, right: 22, bottom: 28, left: 54 };

export function chartMargin(overrides: Partial<typeof defaultMargin>): typeof defaultMargin {
  return { ...defaultMargin, ...overrides };
}

function usd(options: Intl.NumberFormatOptions): Intl.NumberFormat {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", ...options });
}

const axisDollars = usd({ notation: "compact", maximumFractionDigits: 1 });
const balanceAxisDollars = usd({ notation: "compact", maximumFractionDigits: 2 });
const wholeDollars = usd({ maximumFractionDigits: 0 });
const calendarDollars = usd({ notation: "compact", maximumSignificantDigits: 3 });

/** Plot coordinates only; money stays in bigint cents everywhere else. */
export function toDollars(cents: bigint): number {
  return Number(cents) / 100;
}

export function formatAxisDollars(dollars: number): string {
  return axisDollars.format(dollars);
}

export function formatBalanceAxisDollars(dollars: number): string {
  return balanceAxisDollars.format(dollars);
}

export function formatWholeDollars(dollars: number): string {
  return wholeDollars.format(dollars);
}

/** Calendar cells: three significant digits from $1,000 up, full compact money below. */
export function formatCalendarDollars(cents: bigint): string {
  return cents >= 100_000n ? calendarDollars.format(toDollars(cents)) : formatCompactMoney(cents);
}

/** The shared y-axis: no axis line, zero-size ticks and the house tick labels. */
export function dollarYAxis({
  count,
  padding = 6,
  format = formatAxisDollars,
}: {
  count: number;
  padding?: number;
  format?: (dollars: number) => string;
}) {
  return {
    line: false,
    ticks: { count, size: 0, padding, format },
    tickLabels: axisLabels,
  };
}
