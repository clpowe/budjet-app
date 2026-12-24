import { describe, expect, it } from "vite-plus/test";
import { parseMoneyToCents } from "../../shared/utils/money-cents";

describe("money cents", () => {
  it("parses normalized decimal strings exactly", () => {
    expect(parseMoneyToCents("140.05")).toBe(14_005n);
    expect(parseMoneyToCents("0")).toBe(0n);
    expect(parseMoneyToCents("0.1")).toBe(10n);
    expect(parseMoneyToCents("999999.99")).toBe(99_999_999n);
  });

  it("rejects non-normalized, negative, and out-of-range input by default", () => {
    for (const value of [
      "",
      " 12.00",
      "12.00 ",
      "$12.00",
      ".50",
      "12.",
      "01.00",
      "1e2",
      "NaN",
      "Infinity",
      "-12.00",
      "12.345",
      "92233720368547758.08",
    ]) {
      expect(() => parseMoneyToCents(value)).toThrow();
    }
  });
});
