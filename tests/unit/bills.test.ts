import { expect, it } from "vite-plus/test";
import { outlook, nextBill, type Schedule } from "../../shared/utils/bills";
const plan: Schedule = {
  date: "2026-12-01",
  month: "2026-12",
  anchor: 1,
  amount: -2000n,
  name: "Utility",
  notes: "",
  frequency: "Monthly",
  payday: false,
};
it("keeps past due bills until confirmed and separates the shortfall from payday", () => {
  const result = outlook(
    [
      plan,
      { ...plan, date: "", amount: -500n },
      { ...plan, date: "2026-12-15", anchor: 15, payday: true, amount: 5000n },
      { ...plan, date: "2026-12-15", anchor: 15, amount: -3000n },
    ],
    1000n,
    "2026-12-12",
    "2026-12-01",
  );
  expect(result).toMatchObject({
    payday: "2026-12-15",
    beforePayday: -1000n,
    projected: 1000n,
    lowest: -1000n,
    due: 5000n,
    obligations: 5500n,
  });
  expect(result.rows.map((r) => r.running)).toEqual([-1000n, 4000n, 1000n]);
});
it("uses two fixed days per month even when February is shorter", () => {
  const first = nextBill({
    ...plan,
    month: "2026-02",
    date: "2026-02-01",
    frequency: "Twice monthly",
    secondDay: 31,
  })!;
  expect(first.date).toBe("2026-02-28");
  expect(nextBill(first)?.date).toBe("2026-03-01");
});
it("includes unscheduled and month-end obligations beyond a 30-day window", () => {
  const result = outlook(
    [
      { ...plan, date: "2026-12-31", anchor: 31 },
      { ...plan, date: "" },
    ],
    0n,
    "2026-12-01",
    "2026-12-01",
  );
  expect(result.obligations).toBe(4000n);
  expect(result.rows.map((row) => row.date)).toEqual(["2026-12-31"]);
});

it("carries the projected balance across New Year without mixing months", () => {
  const plans = [
    plan,
    { ...plan, date: "2027-01-14", month: "2027-01", anchor: 14, amount: 5000n },
    { ...plan, date: "", month: "2027-01" },
  ];
  const dec = outlook(plans, 8000n, "2026-12-31", "2026-12-01");
  expect(dec.unscheduled).toHaveLength(0);
  expect(dec.projected).toBe(6000n);
  const jan = outlook(plans, 8000n, "2026-12-31", "2027-01-01");
  expect(jan.opening).toBe(dec.projected);
  expect(jan.rows.map((row) => row.date)).toEqual(["2027-01-01", "2027-01-14"]);
  expect(jan.projected).toBe(9000n);
  expect(jan.obligations).toBe(4000n);
});
it("keeps overdue payments outside February and includes leap day", () => {
  const result = outlook(
    [{ ...plan, date: "2028-01-31", month: "2028-01", anchor: 31 }],
    8000n,
    "2028-02-01",
    "2028-02-01",
  );
  expect(result.previousDue).toBe("2028-01");
  expect(result.rows.map((row) => row.date)).toEqual(["2028-02-29"]);
  expect(result.projected).toBe(6000n);
});
