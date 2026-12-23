import { describe, expect, it } from "vite-plus/test";
import {
  formatAbsoluteCompactInput,
  formatAbsoluteFixedInput,
  formatSignedFixedInput,
  parseCurrencyInput,
  parseDollarInput,
  readAmount,
} from "../../app/utils/money-input";

const strict = (allowNegative: boolean) => (value: string) => {
  try {
    return parseCurrencyInput(value, { allowNegative });
  } catch {
    return "throws";
  }
};

const MAX = 9_223_372_036_854_775_807n;

type Lenient = bigint | undefined;
type Strict = bigint | "throws";

describe("money input parsing", () => {
  // [input, readAmount, parseDollarInput, strict, strict with allowNegative]
  it.each<[string, Lenient, Lenient, Strict, Strict]>([
    ["1,000", undefined, 100_000n, 100_000n, 100_000n],
    ["1,25", 125n, 12_500n, 12_500n, 12_500n],
    ["1,000.50", undefined, 100_050n, 100_050n, 100_050n],
    ["$1,000.50", undefined, 100_050n, 100_050n, 100_050n],
    [" 12.5 ", 1_250n, 1_250n, 1_250n, 1_250n],
    [".5", 50n, 50n, "throws", "throws"],
    ["12.", 1_200n, 1_200n, "throws", "throws"],
    ["007", 700n, 700n, "throws", "throws"],
    ["00.5", 50n, 50n, "throws", "throws"],
    ["0", undefined, undefined, 0n, 0n],
    ["$0.00", undefined, undefined, 0n, 0n],
    ["-12.34", undefined, undefined, "throws", -1_234n],
    ["-$1,000", undefined, undefined, "throws", -100_000n],
    ["92233720368547758.07", MAX, MAX, MAX, MAX],
    ["92233720368547758.08", undefined, undefined, "throws", "throws"],
    ["1.234", undefined, undefined, "throws", "throws"],
    ["", undefined, undefined, "throws", "throws"],
    ["abc", undefined, undefined, "throws", "throws"],
    ["1e3", undefined, undefined, "throws", "throws"],
  ])("parses %j", (input, amount, dollars, currency, signed) => {
    expect(readAmount(input)).toBe(amount);
    expect(parseDollarInput(input)).toBe(dollars);
    expect(strict(false)(input)).toBe(currency);
    expect(strict(true)(input)).toBe(signed);
  });
});

describe("money input formatting", () => {
  // [cents, signed fixed, absolute fixed, absolute compact]
  it.each([
    [0n, "0.00", "0.00", "0"],
    [5n, "0.05", "0.05", "0.05"],
    [1_200n, "12.00", "12.00", "12"],
    [1_250n, "12.50", "12.50", "12.50"],
    [100_000n, "1000.00", "1000.00", "1000"],
    [-100_050n, "-1000.50", "1000.50", "1000.50"],
    [
      -9_223_372_036_854_775_808n,
      "-92233720368547758.08",
      "92233720368547758.08",
      "92233720368547758.08",
    ],
  ])("formats %s cents", (cents, signed, absolute, compact) => {
    expect(formatSignedFixedInput(cents)).toBe(signed);
    expect(formatAbsoluteFixedInput(cents)).toBe(absolute);
    expect(formatAbsoluteCompactInput(cents)).toBe(compact);
  });
});
