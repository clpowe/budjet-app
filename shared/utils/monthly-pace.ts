export function monthlyPace(limits: bigint[], elapsedDays: number, spent: bigint) {
  const sum = (total: bigint, amount: bigint) => total + amount;
  const budget = limits.reduce(sum, 0n);
  const expected = limits.slice(0, elapsedDays).reduce(sum, 0n);
  const difference = spent - expected;
  const remaining = budget - spent;
  const daysLeft = limits.length - elapsedDays;
  const elapsed = BigInt(elapsedDays);
  const projected = (spent * BigInt(limits.length) + elapsed / 2n) / elapsed;
  // Today's entire allowance is included in expected spending.
  // Round down so repeating the daily target never exceeds the remainder.
  const divisor = BigInt(daysLeft || 1);
  const daily = remaining > 0n ? remaining / divisor : 0n;
  const reduction = difference > 0n ? (difference + divisor - 1n) / divisor : 0n;
  let status = "On track";
  if (remaining < 0n) status = "Over budget";
  else if (remaining === 0n) status = "Budget used";
  else if (difference * 10n > expected) status = "Off track";
  else if (difference > 0n) status = "Watch spending";

  return { budget, expected, difference, remaining, daysLeft, projected, daily, reduction, status };
}
