import { expect, it } from "vite-plus/test";
import {
  axisLabels,
  chartBase,
  chartMargin,
  chartTheme,
  dollarYAxis,
  formatAxisDollars,
  formatBalanceAxisDollars,
  formatCalendarDollars,
  formatWholeDollars,
  toDollars,
} from "../../app/utils/chart-options";
import { formatCompactMoney } from "../../shared/utils/money-cents";

it("keeps the house theme and interaction defaults in the shared base", () => {
  expect(chartBase).toMatchObject({
    theme: chartTheme,
    keyboard: true,
    maxFocusDistance: Number.POSITIVE_INFINITY,
  });
  expect(chartBase.focus).toBeDefined();
});

it("fills unspecified margins from the default and overrides only what is given", () => {
  expect(chartMargin({})).toEqual({ top: 10, right: 22, bottom: 28, left: 54 });
  expect(chartMargin({ top: 6, left: 48 })).toEqual({ top: 6, right: 22, bottom: 28, left: 48 });
});

it("builds the shared dollar y-axis with its default padding and format", () => {
  expect(dollarYAxis({ count: 4 })).toEqual({
    line: false,
    ticks: { count: 4, size: 0, padding: 6, format: formatAxisDollars },
    tickLabels: axisLabels,
  });
});

it("accepts a padding and a formatter for the y-axis", () => {
  const axis = dollarYAxis({ count: 3, padding: 8, format: formatWholeDollars });
  expect(axis.ticks).toEqual({ count: 3, size: 0, padding: 8, format: formatWholeDollars });
});

it("formats axis dollars at each precision", () => {
  expect(formatAxisDollars(1234.5)).toBe("$1.2K");
  expect(formatBalanceAxisDollars(1234.5)).toBe("$1.23K");
  expect(formatWholeDollars(1234.4)).toBe("$1,234");
});

it("converts cents to plot dollars", () => {
  expect(toDollars(12345n)).toBe(123.45);
  expect(toDollars(-5n)).toBe(-0.05);
});

it("formats calendar cells with three significant digits from $1,000 up", () => {
  expect(formatCalendarDollars(99_999n)).toBe(formatCompactMoney(99_999n));
  expect(formatCalendarDollars(100_000n)).toBe("$1K");
  expect(formatCalendarDollars(123_456n)).toBe("$1.23K");
  expect(formatCalendarDollars(-500_000n)).toBe(formatCompactMoney(-500_000n));
});
