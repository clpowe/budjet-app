import type { FunctionReturnType } from "convex/server";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";
import type { api } from "../../convex/_generated/api";
import {
  VIEW_PLAN_LIMIT,
  activeForecast,
  forecastStatus,
  type ActiveBillsView,
  type ActivePlan,
} from "../../shared/utils/bill-active-forecast";
import { defaultPaydays, type Funding } from "../../shared/utils/paydays";

const TODAY = "2026-12-23";

function plan(overrides: Partial<ActivePlan> = {}): ActivePlan {
  const date = overrides.date ?? "2026-12-28";
  return {
    _id: "rent",
    revision: 0,
    name: "Rent",
    notes: "",
    amount: -10_000n,
    date,
    month: date.slice(0, 7),
    anchor: Number(date.slice(8)) || 1,
    frequency: "Monthly",
    payday: false,
    ...overrides,
  };
}

const funding = (records: Funding["records"] = []): Funding => ({
  preferences: { ...defaultPaydays, deposit: 200_000n },
  since: "2026-12-01",
  records,
});

function view(overrides: Partial<ActiveBillsView> = {}): ActiveBillsView {
  return { balance: 20_000n, plans: [], exceptions: [], rollout: "active", ...overrides };
}

const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);

describe("activeForecast", () => {
  it("accepts the api.bills.view result", () => {
    type View = NonNullable<FunctionReturnType<typeof api.bills.view>>;
    expectTypeOf<View>().toExtend<ActiveBillsView>();
  });

  it("carries a missed bill across the year and keeps it out of the month total", () => {
    const result = activeForecast(view({ plans: [plan({ date: "2026-10-05" })] }), "2027-01-02");
    expect(ids(result.overdue)).toEqual(["rent:0", "rent:1", "rent:2"]);
    expect(result.selected.month).toBe("2027-01");
    expect(ids(result.selected.scheduled)).toEqual(["rent:3"]);
    expect(result.selected.scheduledTotal).toBe(10_000n);
    expect(result.selected.priorTotal).toBe(30_000n);
    expect(result.timeline.slice(0, 3).map((event) => event.kind)).toEqual([
      "overdue",
      "overdue",
      "overdue",
    ]);
    expect(result.low).toBeLessThan(0n);
    expect(result.incomplete).toEqual([]);
  });

  it("counts an overdue bill of the current month as scheduled, not prior", () => {
    const result = activeForecast(view({ plans: [plan({ date: "2026-12-01" })] }), TODAY);
    expect(ids(result.selected.scheduled)).toEqual(["rent:0"]);
    expect(result.selected.prior).toEqual([]);
    expect(ids(result.overdue)).toEqual(["rent:0"]);
  });

  it("does not call bills due before a future month prior obligations", () => {
    const result = activeForecast(view({ plans: [plan()] }), TODAY, { month: "2027-02" });
    expect(result.selected.prior).toEqual([]);
    expect(ids(result.selected.scheduled)).toEqual(["rent:2"]);
    expect(() => activeForecast(view(), TODAY, { month: "2029-01" })).toThrow(RangeError);
  });

  it("skips resolved slots and orders moved dates", () => {
    const rent = plan({ date: "2026-11-05", resolvedSlots: [1] });
    const moved = plan({ date: "2026-11-05" });
    const result = activeForecast(
      view({
        plans: [rent],
        exceptions: [
          {
            planId: "rent",
            slot: 2,
            kind: "this",
            facts: { ...moved, date: "2026-10-30", month: "2026-10" },
          },
        ],
      }),
      TODAY,
    );
    expect(result.occurrences.slice(0, 3)).toMatchObject([
      { id: "rent:2", date: "2026-10-30", originalDate: "2027-01-05", overdue: true },
      { id: "rent:0", date: "2026-11-05", overdue: true },
      { id: "rent:3", date: "2027-02-05", overdue: false },
    ]);
    expect(ids(result.occurrences)).not.toContain("rent:1");
  });

  it("keeps the identity of an occurrence restored by undo", () => {
    const parent = plan({ date: "2026-12-28", slot: 1 });
    const restored = plan({
      _id: "restored",
      seriesId: "rent",
      slot: 0,
      frequency: "Never",
      date: "2026-11-28",
    });
    const result = activeForecast(view({ plans: [parent, restored] }), TODAY);
    expect(result.occurrences.slice(0, 2)).toMatchObject([
      { id: "rent:0", planId: "restored", seriesId: "rent", name: "Rent" },
      { id: "rent:1", planId: "rent", seriesId: "rent" },
    ]);
  });

  it("does not replay pending payments already in the recorded balance", () => {
    // The server has already moved the series past the covered occurrence.
    const covered = {
      ...view({ plans: [plan({ slot: 1, date: "2027-01-28" })] }),
      pending: [{ id: "hold", name: "Rent", date: "2026-12-20", amount: -10_000n }],
    };
    const result = activeForecast(covered, TODAY, { months: 1 });
    expect(result.opening).toBe(20_000n);
    expect(ids(result.timeline)).toEqual(["rent:1"]);
    expect(result.closing).toBe(10_000n);
  });

  it("applies today's deposit before today's bill and reports the payday low", () => {
    const result = activeForecast(
      view({
        funding: funding([{ key: "2026-12-2", date: TODAY }]),
        plans: [plan({ date: TODAY, amount: -150_000n, frequency: "Never" })],
      }),
      TODAY,
    );
    expect(result.timeline.slice(0, 2).map((event) => event.kind)).toEqual(["deposit", "bill"]);
    expect(result.paydays[0]).toMatchObject({ date: TODAY, before: 20_000n, low: 70_000n });
    expect(result.overdue).toEqual([]);
  });

  it("leaves reimbursements and late income out of the balance but lists them", () => {
    const result = activeForecast(
      view({
        plans: [
          plan({ _id: "back", name: "Reimbursement", amount: 5_000n, frequency: "Never" }),
          plan({ _id: "late", amount: 7_000n, date: "2026-12-01", frequency: "Never" }),
          plan({ _id: "pay", amount: 3_000n, frequency: "Never" }),
        ],
      }),
      TODAY,
    );
    expect(ids(result.occurrences)).toEqual(["late:0", "back:0", "pay:0"]);
    expect(result.closing).toBe(23_000n);
    expect(result.overdue).toEqual([]);
  });

  it("never reports an incomplete forecast as funded", () => {
    const undated = plan({ date: "", month: "2026-12", period: 2 });
    const result = activeForecast(view({ plans: [undated], rollout: "review" }), TODAY);
    expect(result.unassigned).toEqual([undated]);
    expect(result.incomplete).toEqual(["not-active", "unassigned"]);
    expect(forecastStatus(result.low, 0n, result.incomplete)).toBe("incomplete");

    const full = Array.from({ length: VIEW_PLAN_LIMIT }, (_, at) =>
      plan({ _id: `p${at}`, frequency: "Never" }),
    );
    expect(activeForecast(view({ plans: full }), TODAY).incomplete).toEqual(["plan-limit"]);

    const old = plan({ date: "2000-01-07", frequency: "Weekly" });
    expect(activeForecast(view({ plans: [old] }), TODAY).incomplete).toEqual(["series-limit"]);
  });

  it("grades a complete forecast against the cushion", () => {
    expect(forecastStatus(-1n, 100n, [])).toBe("shortfall");
    expect(forecastStatus(99n, 100n, [])).toBe("below-cushion");
    expect(forecastStatus(100n, 100n, [])).toBe("funded");
  });

  it("does not change earlier results when the horizon grows", () => {
    const input = view({ funding: funding(), plans: [plan({ frequency: "Weekly" })] });
    const short = activeForecast(input, TODAY, { months: 1 });
    const long = activeForecast(input, TODAY, { months: 24 });
    expect(long.timeline.slice(0, short.timeline.length)).toEqual(short.timeline);
    expect(long.occurrences.slice(0, short.occurrences.length)).toEqual(short.occurrences);
    expect(long.paydays.slice(0, short.paydays.length)).toEqual(short.paydays);
  });
});
