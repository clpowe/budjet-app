import { type QueryCtx, type MutationCtx } from "../../_generated/server";
import { type Doc, type Id } from "../../_generated/dataModel";
import { requireHouseholdMember } from "../household_access";
import { assertNotFutureLocalDate, checkDate } from "../local_date_validation";
import { defaultPaydays, type Preferences } from "../../../shared/utils/paydays";
import { appendActivity, rolloutFor, type BillWrite } from "../billWrite";

const MAX_BILL_NAME_LENGTH = 100;

const MAX_BILL_NOTES_LENGTH = 500;

export const MAX_BILL_PLANS = 500;

export const MAX_PAYDAYS = 2400;

export async function accountFor(ctx: QueryCtx) {
  const { household, user } = await requireHouseholdMember(ctx);
  const account = await ctx.db
    .query("billAccounts")
    .withIndex("by_household", (q) => q.eq("householdId", household._id))
    .unique();
  return { account, household, user };
}

export function preferencesFor(account: Doc<"billAccounts">): Preferences {
  return { ...defaultPaydays, ...account.preferences };
}

export function checkPostingDate(
  household: Doc<"households">,
  date: string,
  now: number,
  futureErrorMessage: string,
) {
  checkDate(date);
  assertNotFutureLocalDate(household, date, now, futureErrorMessage);
}

export function validBillText(name: string, notes: string) {
  return (
    name.trim().length > 0 &&
    name.length <= MAX_BILL_NAME_LENGTH &&
    notes.length <= MAX_BILL_NOTES_LENGTH
  );
}

export function entryState(ctx: QueryCtx, activityId: Id<"billActivity">) {
  return ctx.db
    .query("billEntryState")
    .withIndex("by_activityId", (q) => q.eq("activityId", activityId))
    .unique();
}

/** Moves the recorded balance and appends the matching activity row. */
export async function post(
  ctx: MutationCtx,
  write: BillWrite,
  account: Doc<"billAccounts">,
  entry: { name: string; amount: bigint; date: string; notes: string; paydayKey?: string },
  audit: Parameters<typeof appendActivity>[3],
) {
  checkPostingDate(write.household, entry.date, write.now, "Invalid transaction");
  if (!entry.amount) throw Error("Invalid transaction");
  const balance = account.balance + entry.amount;
  if (BigInt.asIntN(64, balance) !== balance) throw Error("Balance out of range");
  await ctx.db.patch("billAccounts", account._id, { balance });
  return await appendActivity(
    ctx,
    write,
    { ...entry, revision: 0, included: false },
    { impact: entry.amount, ...audit },
  );
}

/** Obligation reads and undo previews exist only for reviewed households. */
export async function protectedReads(ctx: QueryCtx, household: Doc<"households">) {
  const status = (await rolloutFor(ctx, household))?.status;
  return status === "active" || status === "paused";
}

/** The latest balance correction still standing after `accountVersion`. */
export async function laterCheckpoint(
  ctx: QueryCtx,
  household: Doc<"households">,
  accountVersion = 0,
) {
  for await (const row of ctx.db
    .query("billCheckpoints")
    .withIndex("by_householdId_and_accountVersion", (q) =>
      q.eq("householdId", household._id).gt("accountVersion", accountVersion),
    )
    .order("desc")) {
    const revised = await entryState(ctx, row.activityId);
    if (revised?.removed) continue;
    return revised
      ? { date: revised.date, balance: row.previous + revised.amount }
      : { date: row.date, balance: row.balance };
  }
  return null;
}
