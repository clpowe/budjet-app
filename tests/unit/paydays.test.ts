import { expect, it } from "vite-plus/test";
import { billsTone, outlook, type Schedule } from "../../shared/utils/bills";
import { defaultPaydays, paydayDate, type Funding } from "../../shared/utils/paydays";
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

it("uses US banking days and the actual last day of February", () => {
  expect(paydayDate("2027-02-1", defaultPaydays)).toBe("2027-02-12");
  expect(paydayDate("2027-02-2", defaultPaydays)).toBe("2027-02-26");
  expect(paydayDate("2027-05-2", defaultPaydays)).toBe("2027-05-28");
  expect(paydayDate("2028-02-2", defaultPaydays)).toBe("2028-02-29");
  expect(paydayDate("2027-02-1", { ...defaultPaydays, adjust: false })).toBe("2027-02-15");
});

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

it("keeps the minimum through an early bill even if income arrives later", () => {
  const result = project(
    [
      bill("2026-12-17", -100000n),
      bill("2026-12-20", 50000n),
      { ...bill("2026-12-15", 80000n), reimbursement: true },
      bill("2026-12-31", -60000n),
      bill("2027-01-14", -20000n),
      bill("2027-01-15", -80000n),
    ],
    20000n,
    funding,
    "2026-12-12",
  );
  expect(result.upcoming[0]).toMatchObject({
    projectedAmount: 270000n,
    bills: 100000n,
    lowest: 190000n,
  });
  expect(result.rows[1]?.running).toBe(190000n);
  expect(result.upcoming[1]).toMatchObject({
    funds: 240000n,
    projectedAmount: 270000n,
    bills: 80000n,
  });
  expect(result.upcoming[2]).toMatchObject({ funds: 430000n, projectedAmount: 270000n });
  expect(result.upcoming[3]?.projectedAmount).toBe(270000n);
  expect(result.monthTotal).toBe(540000n);
  expect(result.projected).toBe(450000n);
});

it("uses earlier income and preserves odd cents with a zero minimum", () => {
  const settings = { ...funding, preferences: { ...defaultPaydays, cushion: 0n } };
  const result = project([bill("2026-12-20", -50001n), bill("2026-12-17", 10000n)], 0n, settings);
  expect(result.deposits.map((d) => d.projectedAmount)).toEqual([270000n, 270000n]);
  expect(result.projected).toBe(499999n);
});

it("projects the household's own deposit amount but never a missed one", () => {
  const settings = { ...funding, preferences: { ...defaultPaydays, deposit: 100050n } };
  const plans = [bill("2026-12-20", -50000n)];
  const result = project(plans, 0n, settings);
  expect(result.deposits.map((d) => d.projectedAmount)).toEqual([100050n, 100050n]);
  expect(result.upcoming[0]?.lowest).toBe(50050n);
  expect(result.monthTotal).toBe(200100n);
  expect(result.projected).toBe(150100n);

  const late = project(plans, 0n, settings, "2026-12-17");
  expect(late.awaiting[0]).toMatchObject({ date: "2026-12-15", projectedAmount: 0n });
  expect(late.upcoming[0]?.projectedAmount).toBe(100050n);
});

it("separates the immediate gap and assigns undated bills to their chosen payday", () => {
  const plans = [
    bill("2026-12-14", -15000n),
    bill("", -20000n),
    { ...bill("", -4000n), period: 2 as const },
  ];
  const result = project(plans, 5000n, funding, "2026-12-12");
  expect(result.shortfall).toBe(10000n);
  expect(result.billsBeforePayday).toBe(15000n);
  expect(result.deposits.map((d) => d.projectedAmount)).toEqual([270000n, 270000n]);
  expect(project(plans, 15000n).deposits.map((d) => d.projectedAmount)).toEqual([270000n, 270000n]);
  expect(project(plans, 60000n).deposits.map((d) => d.projectedAmount)).toEqual([270000n, 270000n]);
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

it("includes early next-month bills in the gap when this month's last deposit is confirmed", () => {
  const settings = {
    ...funding,
    records: [
      { key: "2026-12-1", date: "2026-12-15", amount: 0n },
      { key: "2026-12-2", date: "2026-12-31", amount: 15000n },
    ],
  };
  const result = project(
    [bill("2026-12-31", -5000n), bill("2027-01-01", -13000n)],
    15000n,
    settings,
    "2026-12-31",
  );
  expect(result.deposits).toHaveLength(0);
  expect(result.monthTotal).toBe(15000n);
  expect(result.projected).toBe(10000n);
  expect(result.billsBeforePayday).toBe(18000n);
  expect(result.beforePayday).toBe(-3000n);
  expect(result.shortfall).toBe(3000n);
  expect(result.upcoming[0]).toMatchObject({ date: "2027-01-15", projectedAmount: 270000n });
});

it("carries the projected closing balance into each month and completes the last pay period", () => {
  const plans = [monthlyBill("2026-12-18", -10000n), monthlyBill("2027-03-01", -2500n)];
  const view = (month: string) => outlook(plans, 35001n, "2026-12-01", month, funding);
  const december = view("2026-12-01");
  const january = view("2027-01-01");
  const february = view("2027-02-01");
  expect(december.projected).toBe(565001n);
  expect(january.opening).toBe(december.projected);
  expect(january.monthTotal).toBe(540000n);
  expect(february.opening).toBe(january.projected);
  expect(february.deposits.map((d) => d.funds)).toEqual([1095001n, 1355001n]);
  expect(february.deposits.map((d) => d.projectedAmount)).toEqual([270000n, 270000n]);
  expect(february.projected).toBe(1625001n);
  expect(december.upcoming.slice(4, 6)).toEqual(february.deposits);
});

it("flags a shortfall before payday even when the month ends positive", () => {
  const result = project([bill("2026-12-05", -10001n)], 10000n);
  expect(result.projected).toBeGreaterThan(0n);
  expect(billsTone(result.lowest, 0n)).toBe("danger");
  expect(billsTone(0n, 0n)).toBe("warning");
  expect(billsTone(50n, 100n)).toBe("warning");
  expect(billsTone(101n, 100n)).toBe("payday");
});
