import { formatCents, parseMoneyToCents, type Cents } from "../../shared/utils/money-cents";

/**
 * Lenient positive amount: a comma is a decimal point ("1,25" is $1.25).
 * Returns undefined for invalid, zero or negative input.
 */
export function readAmount(input: string): Cents | undefined {
  const value = input
    .trim()
    .replace(",", ".")
    .replace(/^0+(?=\d)/, "")
    .replace(/^\./, "0.")
    .replace(/\.$/, "");
  try {
    const cents = parseMoneyToCents(value);
    return cents > 0n ? cents : undefined;
  } catch {
    return undefined;
  }
}

/** Like readAmount, but "$" and commas are dropped first ("1,25" is $125). */
export function parseDollarInput(raw: string): Cents | undefined {
  return readAmount(raw.replaceAll("$", "").replaceAll(",", ""));
}

/** Strict amount: drops "$" and commas, accepts zero, throws on invalid input. */
export function parseCurrencyInput(
  raw: string,
  { allowNegative }: { allowNegative: boolean },
): Cents {
  return parseMoneyToCents(raw.trim().replace(/[$,]/g, ""), { allowNegative });
}

/** Field text with two decimals, keeping the sign: "-1250.00". */
export function formatSignedFixedInput(cents: Cents): string {
  return formatCents(cents).replace(/[$,]/g, "");
}

/** Field text with two decimals, without the sign: "1250.00". */
export function formatAbsoluteFixedInput(cents: Cents): string {
  return formatCents(cents).replace(/[-$,]/g, "");
}

/** Field text without the sign or a zero fraction: "12", "12.50". */
export function formatAbsoluteCompactInput(cents: Cents): string {
  return formatAbsoluteFixedInput(cents).replace(/\.00$/, "");
}
