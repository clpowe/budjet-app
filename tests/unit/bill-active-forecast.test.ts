import { describe, expect, it } from "vite-plus/test";
import {
  VIEW_PLAN_LIMIT,
  activeForecast,
  forecastStatus,
  type ActiveBillsView,
  type ActivePlan,
} from "../../shared/utils/bill-active-forecast";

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

function view(overrides: Partial<ActiveBillsView> = {}): ActiveBillsView {
  return { balance: 20_000n, plans: [], exceptions: [], rollout: "active", ...overrides };
}

const ids = (items: readonly { id: string }[]) => items.map((item) => item.id);

describe("activeForecast", () => {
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
});
