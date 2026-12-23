import { parseMoneyToCents } from "../../shared/utils/money-cents";
export function readAmount(input: string) {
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
