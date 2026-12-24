import { v, type ObjectType } from "convex/values";
import { type QueryCtx, type MutationCtx } from "../../_generated/server";
import { type Doc } from "../../_generated/dataModel";
import { checkDate, localToday } from "../local_date_validation";
import { PAYDAY_KEY_PATTERN, paydayDate } from "../../../shared/utils/paydays";
import { appendActivity, beginWrite, finishWrite, protection, type BillWrite } from "../billWrite";
import { baselineFor } from "../billSeries";
import { getEffectiveTimeZone } from "../../../shared/utils/household-time-zone";
import { getLocalDateKey } from "../../../shared/utils/local-date";
import { accountFor, preferencesFor, checkPostingDate, post } from "./shared";
import { slotDate, reviewedPayday, linkedDeposits } from "./funding";

/** A payday slot as the household currently sees it, before a write changes it. */
async function paydaySlot(
  ctx: QueryCtx,
  write: BillWrite,
  account: Doc<"billAccounts">,
  key: string,
) {
  const record = await ctx.db
    .query("billPaydays")
    .withIndex("by_household_and_key", (q) =>
      q.eq("householdId", write.household._id).eq("key", key),
    )
    .unique();
  const baseline = write.active ? await baselineFor(ctx, write.household) : null;
  const reviewed = record ? await reviewedPayday(ctx, baseline, record) : null;
  const preferences = preferencesFor(account);
  return {
    record,
    scheduled:
      reviewed?.date ?? (record ? slotDate(record, preferences) : paydayDate(key, preferences)),
    confirmed: record?.amount !== undefined || (await linkedDeposits(ctx, baseline)).has(key),
  };
}

const planPaydayArgs = {
  protect: protection,
  key: v.string(),
  /** The date the caller sees, so a moved payday is not planned blind. */
  expected: v.string(),
  change: v.union(
    /** A null amount returns the slot to the default. */
    v.object({ type: v.literal("expect"), amount: v.union(v.null(), v.int64()) }),
    v.object({ type: v.literal("skip") }),
    v.object({ type: v.literal("restore") }),
  ),
};
/**
 * Plans one payday slot: its own expected deposit, or no deposit at all. Moves no
 * money and leaves the default deposit alone.
 */
export const planPayday = {
  args: planPaydayArgs,
  returns: v.null(),
  handler: async (ctx: MutationCtx, { protect, ...args }: ObjectType<typeof planPaydayArgs>) => {
    const { key, expected, change } = args;
    const { account, household, user } = await accountFor(ctx);
    if (!account || !PAYDAY_KEY_PATTERN.test(key)) throw Error("Invalid payday");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "planPayday",
      args: { ...args, protect },
      protect,
    });
    if (!write) return null;
    if (!write.active) throw Error("Bill review is not active");
    const { record, scheduled, confirmed } = await paydaySlot(ctx, write, account, key);
    if (confirmed || expected !== scheduled) throw Error("Payday changed");
    // A new slot from before the account opened would read as a missed payday.
    const openedAt = Math.floor(account._creationTime);
    const opened = getLocalDateKey(openedAt, getEffectiveTimeZone(household, openedAt));
    if (!record && scheduled < opened) throw Error("Invalid payday");
    let override = record?.expected;
    let skipped = record?.skipped ?? false;
    if (change.type === "expect") {
      if (skipped) throw Error("Payday skipped");
      if (change.amount !== null && change.amount < 0n) throw Error("Invalid deposit");
      const next = change.amount ?? undefined;
      if (next === override) throw Error("Nothing to change");
      override = next;
    } else {
      if (skipped === (change.type === "skip")) throw Error("Nothing to change");
      skipped = change.type === "skip";
    }
    const fields = {
      householdId: household._id,
      key,
      date: scheduled,
      expected: override,
      skipped: skipped || undefined,
      planned: true,
      // Planning an amount or a skip chooses no date.
      floating: record ? record.floating : true,
    };
    if (record) await ctx.db.replace("billPaydays", record._id, fields);
    else await ctx.db.insert("billPaydays", fields);
    await appendActivity(
      ctx,
      write,
      {
        name: "Payday deposit",
        notes: "Payday · " + scheduled,
        date: localToday(household, write.now),
        amount: 0n,
        included: false,
        revision: 0,
        paydayKey: key,
      },
      {
        actionType: `payday_${change.type}`,
        impact: 0n,
        faceAmount: override ?? preferencesFor(account).deposit,
        originalDate: scheduled,
      },
    );
    await finishWrite(ctx, write, account._id);
    return null;
  },
};

const updatePaydayArgs = {
  protect: v.optional(protection),
  key: v.string(),
  expected: v.string(),
  date: v.string(),
  amount: v.optional(v.int64()),
};
export const updatePayday = {
  args: updatePaydayArgs,
  returns: v.null(),
  handler: async (ctx: MutationCtx, { protect, ...args }: ObjectType<typeof updatePaydayArgs>) => {
    const { key, expected, date, amount } = args;
    const { account, household, user } = await accountFor(ctx);
    if (!account || !PAYDAY_KEY_PATTERN.test(key)) throw Error("Invalid payday");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "updatePayday",
      args: { ...args, protect },
      protect,
    });
    if (!write) return null;
    checkDate(date);
    const householdId = household._id;
    const { record, scheduled, confirmed } = await paydaySlot(ctx, write, account, key);
    if (confirmed || expected !== scheduled) throw Error("Payday changed");
    if (record?.skipped) throw Error("Payday skipped");
    const entry = {
      name: "Payday deposit",
      paydayKey: key,
      date,
      notes: "Payday · " + scheduled,
    };
    const audit = { originalDate: scheduled };
    const today = localToday(household, write.now);
    if (amount !== undefined) {
      if (amount < 0n) throw Error("Invalid deposit");
      checkPostingDate(household, date, write.now, "Invalid deposit");
      if (amount > 0n)
        await post(
          ctx,
          write,
          account,
          { ...entry, amount },
          { actionType: "payday_confirm", ...audit },
        );
      else if (write.active)
        await appendActivity(
          ctx,
          write,
          { ...entry, amount, included: false, revision: 0 },
          { actionType: "payday_confirm", impact: 0n, faceAmount: 0n, ...audit },
        );
    } else {
      const day = Number(date.slice(-2));
      if (date.slice(0, 7) !== key.slice(0, 7) || (key.endsWith("-1") ? day > 20 : day < 21))
        throw Error("Choose a date in the same pay period");
      if (write.active)
        await appendActivity(
          ctx,
          write,
          { ...entry, date: today, amount: 0n, included: false, revision: 0 },
          { actionType: "payday_move", impact: 0n, dueDate: date, ...audit },
        );
    }
    const override = record?.expected;
    const fields = {
      householdId,
      key,
      date: amount === undefined ? date : scheduled,
      amount,
      planned: record?.planned,
      // A move fixes the date. A confirmation remembers whether reversing it should float again.
      floating:
        amount === undefined ? undefined : record ? record.floating : write.active || undefined,
      // A move keeps the override. A confirmation locks what was expected at this moment.
      ...(amount === undefined
        ? { expected: override }
        : write.active && {
            expected: override ?? preferencesFor(account).deposit,
            overridden: override === undefined ? undefined : true,
          }),
    };
    if (record) await ctx.db.replace("billPaydays", record._id, fields);
    else await ctx.db.insert("billPaydays", fields);
    await finishWrite(ctx, write, account._id);
    return null;
  },
};
