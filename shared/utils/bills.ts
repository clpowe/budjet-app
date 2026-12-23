import {
  payCalendar,
  paydayDate,
  projectPaydays,
  type ProjectedPayday,
  type Funding,
} from "./paydays";
import { Temporal } from "./temporal";
import { getNextMonthStart } from "./local-date";
import { runTimeline } from "./bill-timeline";

export const frequencies = [
  "Never",
  "Weekly",
  "Every two weeks",
  "Twice monthly",
  "Monthly",
  "Yearly",
] as const;
export type Frequency = (typeof frequencies)[number];
export interface BillPlan {
  name: string;
  amount: bigint;
  notes: string;
  date: string;
  frequency: Frequency;
  payday: boolean;
  period?: 1 | 2;
  reimbursement?: boolean;
  secondDay?: number;
}
export interface Schedule extends BillPlan {
  anchor: number;
  month: string;
}

export function nextBill(row: Schedule): Schedule | null {
  if (row.frequency === "Never") return null;
  const start = Temporal.PlainDate.from(row.date || row.month + "-01");
  let next = start;
  if (row.frequency === "Weekly" || row.frequency === "Every two weeks") {
    next = start.add({ weeks: row.frequency === "Weekly" ? 1 : 2 });
  } else if (
    row.frequency === "Twice monthly" &&
    row.secondDay &&
    start.day < Math.min(row.secondDay, start.daysInMonth)
  ) {
    next = start.with({ day: row.secondDay });
  } else {
    next = start.add({ months: row.frequency === "Yearly" ? 12 : 1 }).with({ day: row.anchor });
  }
  return { ...row, date: row.date ? next.toString() : "", month: next.toString().slice(0, 7) };
}

/** Reimbursements only become available when posted. */
export const isReimbursement = (plan: BillPlan) =>
  plan.amount > 0n && (plan.reimbursement ?? /reimburs/i.test(plan.name));

export function outlook<T extends Schedule, C = never>(
  plans: T[],
  balance: bigint,
  today: string,
  start: string,
  funding?: Funding,
  // Opt-in: runs another forecast over the same inputs. It never changes the fields below.
  // Injected rather than imported, since the new forecast's modules import this file.
  compare?: (plans: T[], balance: bigint, today: string, funding?: Funding) => C,
) {
  const end = getNextMonthStart(start);
  const current = today.slice(0, 7) + "-01";
  const horizon = getNextMonthStart(getNextMonthStart(end > current ? end : current));
  const slots = funding ? payCalendar(funding, horizon) : [];
  const unconfirmed = slots.filter((slot) => slot.amount === undefined);
  // Include the start of the following month so the last payday covers early bills too.
  const boundary = unconfirmed.findIndex((slot) => slot.date >= horizon);
  const periods = boundary < 0 ? unconfirmed : unconfirmed.slice(0, boundary + 1);
  const eventEnd = funding ? getNextMonthStart(horizon) : horizon;
  const byKey = new Map(slots.map((s) => [s.key, s]));
  const unscheduled: { plan: T; preview: boolean }[] = [];
  type Event = { plan: T; date: string; preview: boolean; amount: bigint };
  const events: Event[] = [];
  let previousDue = "";
  for (const plan of plans) {
    if (plan.month < current.slice(0, 7) && (!previousDue || plan.month < previousDue))
      previousDue = plan.month;
    for (
      let item: Schedule | null = plan;
      item && item.month < eventEnd.slice(0, 7);
      item = nextBill(item)
    ) {
      const preview = item !== plan;
      let date = item.date;
      if (!date) {
        if (!funding) {
          if (item.month === start.slice(0, 7)) unscheduled.push({ plan, preview });
          continue;
        }
        const key = item.month + "-" + (item.period ?? 1);
        date = byKey.get(key)?.date ?? paydayDate(key, funding.preferences);
      }
      if (date < current && date < start) continue;
      const amount = isReimbursement(item) ? 0n : item.amount;
      events.push({ plan, date, preview, amount });
    }
  }
  events.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      Number(b.plan.payday) - Number(a.plan.payday) ||
      Number(b.amount > 0n) - Number(a.amount > 0n),
  );
  const remainingEvents = events.filter((event) => event.date >= current);
  const projections = funding
    ? projectPaydays(periods, remainingEvents, balance, today, funding.preferences.deposit)
    : [];
  const upcoming = projections.filter((r) => !r.late);
  const deposits = upcoming.filter((r) => r.date >= start && r.date < end);
  const awaiting = projections.filter((r) => r.late);
  const monthTotal =
    slots
      .filter((s) => s.date >= start && s.date < end)
      .reduce((sum, s) => sum + (s.amount ?? 0n), 0n) +
    deposits.reduce((sum, r) => sum + r.projectedAmount, 0n);
  const payday =
    upcoming[0]?.date ?? events.find((e) => e.plan.payday && e.date >= today && e.date < end)?.date;
  let beforePayday = balance;
  let billsBeforePayday = 0n;
  let shortfall = balance < 0n ? -balance : 0n;
  let opening = balance;
  for (const event of remainingEvents) {
    if (event.date < start) opening += event.amount;
    if (payday && event.date < payday) {
      beforePayday += event.amount;
      if (event.amount < 0n) billsBeforePayday -= event.amount;
      if (-beforePayday > shortfall) shortfall = -beforePayday;
    }
  }
  for (const deposit of upcoming) {
    if (deposit.date < start) opening += deposit.projectedAmount;
  }
  let due = 0n;
  const steps: (
    | { kind: "bill"; event: Event; amount: bigint }
    | { kind: "deposit"; deposit: ProjectedPayday; amount: bigint }
  )[] = [];
  let index = 0;
  function addDeposits(through: string) {
    while (index < deposits.length && deposits[index]!.date <= through) {
      const deposit = deposits[index++]!;
      steps.push({ kind: "deposit", deposit, amount: deposit.projectedAmount });
    }
  }
  for (const event of events) {
    if (event.date < start || event.date >= end) continue;
    addDeposits(event.date);
    if (event.amount < 0n) due -= event.amount;
    steps.push({ kind: "bill", event, amount: event.amount });
  }
  addDeposits(end);
  const walk = runTimeline(opening, steps);
  const rows: (Event & { running: bigint })[] = [];
  const timeline = walk.rows.map((step) => {
    if (step.kind === "deposit")
      return { kind: step.kind, deposit: step.deposit, running: step.running };
    rows.push({ ...step.event, running: step.running });
    return { kind: step.kind, event: step.event, running: step.running };
  });
  const obligations =
    due + unscheduled.reduce((sum, { plan }) => sum + (plan.amount < 0n ? -plan.amount : 0n), 0n);
  return {
    rows,
    timeline,
    previousDue,
    unscheduled,
    obligations,
    payday,
    beforePayday,
    billsBeforePayday,
    opening,
    projected: walk.closing,
    lowest: walk.lowest,
    due,
    shortfall,
    upcoming,
    awaiting,
    monthTotal,
    deposits,
    comparison: compare?.(plans, balance, today, funding),
  };
}

export function billsTone(lowest: bigint, cushion: bigint) {
  if (lowest < 0n) return "danger";
  return lowest <= cushion ? "warning" : "payday";
}
