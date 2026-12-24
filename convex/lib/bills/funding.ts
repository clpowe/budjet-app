import { type QueryCtx } from "../../_generated/server";
import { type Doc } from "../../_generated/dataModel";
import { paydayDate, type PaydayRecord, type Preferences } from "../../../shared/utils/paydays";
import { type Baseline } from "../billSeries";
import { MAX_PAYDAYS, preferencesFor, entryState } from "./shared";

/** A stored slot's date, derived afresh while the household has not fixed one. */
export function slotDate(day: Doc<"billPaydays">, preferences: Preferences) {
  return day.floating && day.amount === undefined ? paydayDate(day.key, preferences) : day.date;
}

/** The date a review gave this payday, until the household moves or confirms it itself. */
export async function reviewedPayday(
  ctx: QueryCtx,
  baseline: Baseline | null,
  day: Doc<"billPaydays">,
) {
  const item = baseline?.paydays.get(day._id);
  if (!item || day.planned || day.amount !== undefined || day.date !== item.sourceDate) return null;
  // Found by payday, not date: a move is dated when it was made, and moving back onto
  // the reviewed date must not bring the review decision back.
  const moved = await ctx.db
    .query("billActivity")
    .withIndex("by_householdId_and_paydayKey_and_actionType", (q) =>
      q.eq("householdId", day.householdId).eq("paydayKey", day.key).eq("actionType", "payday_move"),
    )
    .first();
  if (moved) return null;
  // Excluded paydays read as a zero deposit, so they never fund the forecast.
  if (item.excludedFromForecast) return { date: day.date, amount: 0n };
  return { date: item.verifiedStartSlot ?? day.date, amount: undefined };
}

/** Deposits a review linked to a payday and that still stand, by payday key. */
export async function linkedDeposits(ctx: QueryCtx, baseline: Baseline | null) {
  const deposits = new Map<string, { date: string; amount: bigint }>();
  for (const [sourceId, item] of baseline?.links ?? []) {
    const id = ctx.db.normalizeId("billActivity", sourceId);
    if (!item.matchedPaydayKey || !id) continue;
    const entry = await ctx.db.get("billActivity", id);
    const state = await entryState(ctx, id);
    if (!entry || state?.removed) continue;
    const { date, amount } = state ?? entry;
    deposits.set(item.matchedPaydayKey, { date, amount });
  }
  return deposits;
}

export async function fundingRecords(
  ctx: QueryCtx,
  baseline: Baseline | null,
  days: Doc<"billPaydays">[],
  preferences: Preferences,
) {
  const records = new Map<string, PaydayRecord>();
  for (const day of days) {
    const { date, amount } = (await reviewedPayday(ctx, baseline, day)) ?? {
      date: slotDate(day, preferences),
      amount: day.amount,
    };
    const { key, expected, skipped } = day;
    records.set(key, { key, date, amount, expected, skipped });
  }
  // A linked deposit is already in the balance, so its payday must not be projected again.
  // It outranks a reviewed exclusion, but never a stored confirmation.
  for (const [key, deposit] of await linkedDeposits(ctx, baseline))
    if (days.find((day) => day.key === key)?.amount === undefined)
      records.set(key, { key, ...deposit });
  return [...records.values()];
}

/** What places an undated bill: its period's payday, or where the household moved it. */
export async function fundingFor(
  ctx: QueryCtx,
  household: Doc<"households">,
  account: Doc<"billAccounts">,
  baseline: Baseline | null,
) {
  const days = await ctx.db
    .query("billPaydays")
    .withIndex("by_household_and_key", (q) => q.eq("householdId", household._id))
    .take(MAX_PAYDAYS + 1);
  if (days.length > MAX_PAYDAYS) throw Error("Too many paydays");
  const preferences = preferencesFor(account);
  return { preferences, records: await fundingRecords(ctx, baseline, days, preferences) };
}
