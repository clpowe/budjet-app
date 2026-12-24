import { expect, it } from "vite-plus/test";
import { outlook, type Schedule } from "../../shared/utils/bills";
import { defaultPaydays, type Funding } from "../../shared/utils/paydays";
const funding: Funding = { since: "2026-12-01", preferences: defaultPaydays, records: [] };
const bill = (date: string, amount: bigint): Schedule => ({
  name: "Bill",
  date,
  amount,
  notes: "",
  payday: false,
  frequency: "Never",
  month: date.slice(0, 7) || "2026-12",
  anchor: Number(date.slice(-2)) || 1,
});
const monthlyBill = (date: string, amount: bigint): Schedule => ({
  ...bill(date, amount),
  frequency: "Monthly",
});
const project = (plans: Schedule[], balance = 0n, settings = funding, today = "2026-12-01") =>
  outlook(plans, balance, today, "2026-12-01", settings);

it("covers every bill from payday up to the next payday, including across New Year", () => {
  const plans = [
    monthlyBill("2026-12-05", -10000n),
    monthlyBill("2026-12-15", -20000n),
    monthlyBill("2026-12-30", -30001n),
    bill("2026-12-31", -4000n),
    bill("2027-01-14", -5000n),
  ];
  const result = project(plans, 20000n);
  expect(result.upcoming[0]).toMatchObject({
    date: "2026-12-15",
    until: "2026-12-30",
    funds: 10000n,
    bills: 50001n,
    projectedAmount: 270000n,
    lowest: 229999n,
  });
  expect(result.upcoming[1]).toMatchObject({
    date: "2026-12-31",
    until: "2027-01-14",
    funds: 229999n,
    bills: 19000n,
    projectedAmount: 270000n,
    lowest: 480999n,
  });
  expect(result.monthTotal).toBe(540000n);
  expect(result.projected).toBe(495999n);
  expect(result.upcoming[2]).toMatchObject({
    date: "2027-01-15",
    until: "2027-01-28",
    funds: 480999n,
    projectedAmount: 270000n,
  });
  expect(result.upcoming[3]).toMatchObject({
    date: "2027-01-29",
    until: "2027-02-11",
    projectedAmount: 270000n,
  });
});

it("recomputes from actual payments and confirmed deposits without counting them twice", () => {
  const settings = {
    ...funding,
    records: [{ key: "2026-12-1", date: "2026-12-15", amount: 30000n }],
  };
  const result = project(
    [bill("2026-12-28", -30000n), bill("2027-01-05", -10000n)],
    35000n,
    settings,
    "2026-12-18",
  );
  expect(result.deposits).toHaveLength(1);
  expect(result.deposits[0]).toMatchObject({
    date: "2026-12-31",
    funds: 5000n,
    projectedAmount: 270000n,
    bills: 10000n,
  });
  expect(result.monthTotal).toBe(300000n);
  expect(result.projected).toBe(275000n);
});

it("uses a moved payday as the boundary and never assumes a missed deposit was made", () => {
  const settings = { ...funding, records: [{ key: "2026-12-2", date: "2026-12-29" }] };
  const plans = [bill("2026-12-16", -20000n), bill("2026-12-29", -5000n)];
  const initial = project(plans, 0n, settings, "2026-12-15");
  expect(initial.upcoming[0]).toMatchObject({ until: "2026-12-28", projectedAmount: 270000n });
  expect(initial.upcoming[1]).toMatchObject({ date: "2026-12-29", projectedAmount: 270000n });
  const result = project(plans, 0n, settings, "2026-12-17");
  expect(result.awaiting).toHaveLength(1);
  expect(result.awaiting[0]).toMatchObject({ date: "2026-12-15", projectedAmount: 0n });
  expect(result.upcoming[0]).toMatchObject({
    date: "2026-12-29",
    funds: -20000n,
    projectedAmount: 270000n,
  });
  expect(result.shortfall).toBe(20000n);
});
