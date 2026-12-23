import { forecastOccurrences, type Forecast } from "./bill-forecast";
import { expandSchedule, type ExpandedOccurrence, type ForecastPlan } from "./bill-schedule";
import { isReimbursement, type Schedule } from "./bills";
import { paydayDate, type Funding } from "./paydays";
import { Temporal } from "./temporal";

/** A stored legacy bill. `_id` is absent on plain `Schedule` fixtures. */
export type LegacyPlan = Schedule & { _id?: string };

/** Months expanded past the forecast's own horizon. The forecast trims the excess. */
const SPARE_MONTHS = 3;

function toForecastPlan(plan: LegacyPlan, seriesId: string): ForecastPlan {
  const { amount, anchor, date, secondDay } = plan;
  // Without a usable second day, `nextBill` steps a twice monthly bill by month.
  const frequency =
    plan.frequency === "Twice monthly" && !(secondDay && secondDay > anchor)
      ? "Monthly"
      : plan.frequency;
  return {
    seriesId,
    date,
    amount: amount < 0n ? -amount : amount,
    kind: amount < 0n ? "bill" : "income",
    recurrence: { frequency, anchorDay: anchor, secondDay },
  };
}

/** Undated bills fall due on their period's payday, which moves from month to month. */
function periodOccurrences(
  plan: LegacyPlan,
  seriesId: string,
  funding: Funding,
  through: string,
): ExpandedOccurrence[] {
  const occurrences: ExpandedOccurrence[] = [];
  const first = Temporal.PlainYearMonth.from(plan.month);
  for (let slot = 0; ; slot++) {
    const key = `${first.add({ months: slot }).toString()}-${plan.period ?? 1}`;
    const originalDate = paydayDate(key, funding.preferences);
    const date = funding.records.find((record) => record.key === key)?.date ?? originalDate;
    if (date >= through) break;
    occurrences.push({
      seriesId,
      slot,
      originalDate,
      date,
      amount: plan.amount < 0n ? -plan.amount : plan.amount,
      kind: plan.amount < 0n ? "bill" : "income",
    });
    if (plan.frequency === "Never") break;
  }
  return occurrences;
}

/** Turns legacy rows into forecast occurrences. Reads its arguments and writes nothing. */
export function adaptLegacyBills<T extends LegacyPlan>(
  plans: readonly T[],
  today: string,
  funding?: Funding,
  months = 12,
) {
  const through = Temporal.PlainDate.from(today)
    .add({ months: months + SPARE_MONTHS })
    .toString();
  const dated: ForecastPlan[] = [];
  const occurrences: ExpandedOccurrence[] = [];
  /** Undated bills that no payday calendar can place. They stay out of the timeline. */
  const unassigned: T[] = [];

  plans.forEach((plan, index) => {
    if (plan.amount === 0n || isReimbursement(plan)) return;
    const seriesId = plan._id ?? `plan-${index}`;
    if (plan.date) dated.push(toForecastPlan(plan, seriesId));
    else if (funding) occurrences.push(...periodOccurrences(plan, seriesId, funding, through));
    else unassigned.push(plan);
  });

  return { occurrences: [...expandSchedule(dated, through), ...occurrences], unassigned };
}

/**
 * The new forecast over legacy inputs, shaped to be passed to `outlook` as its comparison.
 * No pending debits are passed: the recorded legacy balance already includes them.
 */
export function forecastLegacyBills<T extends LegacyPlan>(
  plans: readonly T[],
  balance: bigint,
  today: string,
  funding?: Funding,
  months = 12,
): Forecast & { unassigned: T[] } {
  const { occurrences, unassigned } = adaptLegacyBills(plans, today, funding, months);
  return {
    ...forecastOccurrences({ today, balance, funding, months }, occurrences),
    unassigned,
  };
}
