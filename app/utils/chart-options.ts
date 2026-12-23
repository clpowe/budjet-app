export const chartTheme = {
  foreground: "var(--text-primary)",
  muted: "var(--text-muted)",
  grid: "var(--guide-line)",
};

/** Opacity is set because the library's 0.62 default leaves tick labels under 4.5:1 contrast. */
export const axisLabels = { fontSize: 10, opacity: 1 };

const axisDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
});

export function formatAxisDollars(dollars: number): string {
  return axisDollars.format(dollars);
}

/** Plot coordinates only; money stays in bigint cents everywhere else. */
export function toDollars(cents: bigint): number {
  return Number(cents) / 100;
}
