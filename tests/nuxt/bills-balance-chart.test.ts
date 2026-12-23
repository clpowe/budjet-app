import { mount, flushPromises } from "@vue/test-utils";
import { expect, it } from "vite-plus/test";
import { BillsBalanceChart } from "#components";
import { outlook } from "../../shared/utils/bills";
import { defaultPaydays } from "../../shared/utils/paydays";
import { dailyBillBalances } from "../../app/utils/bill-balances";

it("projects overdue and same-day bills with paydays through the selected month", () => {
  const bill = {
    name: "Utility",
    date: "2026-12-01",
    month: "2026-12",
    amount: -2000n,
    frequency: "Never" as const,
    anchor: 1,
    notes: "",
    payday: false,
  };
  const forecast = outlook(
    [bill, { ...bill, date: "2026-12-15" }],
    1000n,
    "2026-12-12",
    "2026-12-01",
    { since: "2026-12-01", preferences: defaultPaydays, records: [] },
  );
  const days = dailyBillBalances(forecast, "2026-12-12");
  expect(days).toHaveLength(20);
  expect(days[0]?.cents).toBe(-1000n);
  expect(days[2]?.cents).toBe(-1000n);
  expect(days[3]?.cents).toBe(forecast.deposits[0]!.projectedAmount - 3000n);
  expect(days.at(-1)).toEqual({ date: "2026-12-31", cents: forecast.projected });
});

it("renders a single remaining day and updates to a full leap month", async () => {
  const wrapper = mount(BillsBalanceChart, {
    props: { forecast: { opening: 0n, timeline: [] }, firstDay: "2028-01-31" },
  });
  await flushPromises();
  expect(wrapper.text()).toContain("Jan 31");
  await wrapper.setProps({ firstDay: "2028-02-01" });
  await flushPromises();
  expect(wrapper.text()).toContain("Feb 29");
  expect(wrapper.text()).not.toContain("Jan 31");
  wrapper.unmount();
});

// Balances: Dec 26 $50, Dec 27 $20, Dec 28 -$5, Dec 29 $10, Dec 30 -$5, Dec 31 -$5.
// Dec 28 and Dec 30 tie for the lowest, so the first day (Dec 28) must win.
const tiedLowForecast = outlook(
  [
    {
      name: "Bill 1",
      date: "2026-12-27",
      month: "2026-12",
      amount: -3000n,
      frequency: "Never" as const,
      anchor: 27,
      notes: "",
      payday: false,
    },
    {
      name: "Bill 2",
      date: "2026-12-28",
      month: "2026-12",
      amount: -2500n,
      frequency: "Never" as const,
      anchor: 28,
      notes: "",
      payday: false,
    },
    {
      name: "Bill 3",
      date: "2026-12-29",
      month: "2026-12",
      amount: 1500n,
      frequency: "Never" as const,
      anchor: 29,
      notes: "",
      payday: false,
    },
    {
      name: "Bill 4",
      date: "2026-12-30",
      month: "2026-12",
      amount: -1500n,
      frequency: "Never" as const,
      anchor: 30,
      notes: "",
      payday: false,
    },
  ],
  5000n,
  "2026-12-26",
  "2026-12-26",
);

it("shows the minimum balance and the first lowest day when a cushion is set", async () => {
  const wrapper = mount(BillsBalanceChart, {
    props: { forecast: tiedLowForecast, firstDay: "2026-12-26", cushion: 10000n },
  });
  await flushPromises();
  expect(wrapper.text()).toContain("Lowest -$5.00 · Dec 28");
  expect(wrapper.text()).not.toContain("Lowest -$5.00 · Dec 30");
  expect(wrapper.text()).toContain("Minimum balance $100.00");
  wrapper.unmount();
});

it("omits the minimum balance text when no cushion is set", async () => {
  const wrapper = mount(BillsBalanceChart, {
    props: { forecast: tiedLowForecast, firstDay: "2026-12-26" },
  });
  await flushPromises();
  expect(wrapper.text()).toContain("Lowest -$5.00 · Dec 28");
  expect(wrapper.text()).not.toContain("Minimum balance");
  wrapper.unmount();
});
