import type { outlook } from "../../shared/utils/bills";
import { addLocalDays, getNextMonthStart } from "../../shared/utils/local-date";

export function dailyBillBalances(
  { opening, timeline }: Pick<ReturnType<typeof outlook>, "opening" | "timeline">,
  firstDay: string,
) {
  const end = getNextMonthStart(firstDay);
  const closes = new Map<string, bigint>();
  for (const row of timeline) {
    const date = row.kind === "bill" ? row.event.date : row.deposit.date;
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
