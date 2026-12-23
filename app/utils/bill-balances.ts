import type { outlook } from "../../shared/utils/bills";
import { addLocalDays, getNextMonthStart } from "../../shared/utils/local-date";

/** A legacy timeline row, or an already dated balance from the reviewed forecast. */
export type BalanceTimeline = {
  opening: bigint;
  timeline: ReturnType<typeof outlook>["timeline"] | readonly { date: string; running: bigint }[];
};

export function dailyBillBalances({ opening, timeline }: BalanceTimeline, firstDay: string) {
  const end = getNextMonthStart(firstDay);
  const closes = new Map<string, bigint>();
  for (const row of timeline as readonly (
    | ReturnType<typeof outlook>["timeline"][number]
    | { date: string; running: bigint }
  )[]) {
    // Reviewed forecast rows are dated directly. Legacy rows carry it on their subject.
    const date = "date" in row ? row.date : row.kind === "bill" ? row.event.date : row.deposit.date;
    // Outstanding bills due before today still affect today's projected close.
    closes.set(date < firstDay ? firstDay : date, row.running);
  }

  const days = [];
  let cents = opening;
  for (let date = firstDay; date < end; date = addLocalDays(date, 1)) {
    cents = closes.get(date) ?? cents;
    days.push({ date, cents });
  }
  return days;
}
