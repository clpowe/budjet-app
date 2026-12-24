import { checkDate } from "../local_date_validation";
import { addLocalDays } from "../../../shared/utils/local-date";
import { type BillPlan, type Schedule } from "../../../shared/utils/bills";
import { validBillText } from "./shared";

/** Whether `date` is what `anchor` yields in that month, clamped to its last day. */
function fitsAnchor(date: string, anchor: number) {
  const day = Number(date.slice(-2));
  return !date || day === anchor || (day < anchor && addLocalDays(date, 1).endsWith("-01"));
}

export function schedule(
  plan: BillPlan,
  today: string,
  previous?: Schedule | null,
  /** Keep the previous month and anchor across a frequency change, if the date still fits it. */
  keepAnchor = false,
): Schedule {
  if (plan.date) checkDate(plan.date);
  if (
    !validBillText(plan.name, plan.notes) ||
    !plan.amount ||
    (plan.payday && (plan.amount < 0n || !plan.date))
  )
    throw Error("Invalid bill");
  if (!plan.date && plan.frequency !== "Monthly" && plan.frequency !== "Never")
    throw Error("Choose a date");
  const unchanged =
    previous &&
    previous.date === plan.date &&
    (previous.frequency === plan.frequency ||
      // Only a month-based schedule clamps; a week-based one just lands on a month end.
      (keepAnchor &&
        previous.frequency !== "Weekly" &&
        previous.frequency !== "Every two weeks" &&
        fitsAnchor(plan.date, previous.anchor)));
  // Clearing a date keeps the month and anchor of the bill being edited.
  const anchor = unchanged ? previous.anchor : Number(plan.date.slice(-2)) || previous?.anchor || 1;
  if (
    plan.frequency === "Twice monthly" &&
    (!plan.secondDay ||
      !Number.isInteger(plan.secondDay) ||
      plan.secondDay <= anchor ||
      plan.secondDay > 31 ||
      anchor > 27)
  )
    throw Error("Invalid second day");
  return {
    ...plan,
    name: plan.name.trim(),
    month: unchanged
      ? previous.month
      : plan.date.slice(0, 7) || previous?.month || today.slice(0, 7),
    anchor,
  };
}
