import { v, type ObjectType } from "convex/values";
import { type MutationCtx } from "../../_generated/server";
import { localToday } from "../local_date_validation";
import { paydaySettings } from "../bill_fields";
import { appendActivity, beginWrite, finishWrite, protection } from "../billWrite";
import { nextBill } from "../../../shared/utils/bills";
import { MAX_BILL_PLANS, accountFor, post } from "./shared";
import { schedule } from "./schedule";

const openAccountArgs = {
  protect: v.optional(protection),
  balance: v.int64(),
  bills: v.array(
    v.object({
      name: v.string(),
      notes: v.string(),
      amount: v.int64(),
      date: v.string(),
      paid: v.boolean(),
    }),
  ),
};
export const openAccount = {
  args: openAccountArgs,
  returns: v.null(),
  handler: async (ctx: MutationCtx, { protect, ...args }: ObjectType<typeof openAccountArgs>) => {
    const { balance, bills } = args;
    const { account, household, user } = await accountFor(ctx);
    const write = await beginWrite(ctx, {
      household,
      user,
      account: null,
      operation: "openAccount",
      args: { ...args, protect },
      protect,
    });
    if (!write) return null;
    if (account || bills.length > MAX_BILL_PLANS) throw Error("Cannot open account");
    const householdId = household._id;
    const today = localToday(household, write.now);
    const accountId = await ctx.db.insert("billAccounts", { householdId, balance });
    await appendActivity(
      ctx,
      write,
      {
        name: "Opening balance",
        notes: "",
        amount: balance,
        date: today,
        revision: 0,
        included: false,
      },
      { actionType: "opening", impact: balance },
    );
    for (const { paid, ...bill } of bills) {
      if (bill.amount >= 0n) throw Error("Invalid amount");
      const plan = schedule({ ...bill, frequency: "Monthly", payday: false }, today);
      const pending = paid ? nextBill(plan) : plan;
      const planId =
        pending &&
        (await ctx.db.insert("billPlans", {
          ...pending,
          householdId,
          revision: 0,
          ...(write.active && paid && { slot: 1 }),
        }));
      if (paid)
        await appendActivity(
          ctx,
          write,
          { ...bill, date: today, included: true, revision: 0 },
          {
            actionType: "imported_payment",
            impact: 0n,
            planId: planId ?? undefined,
            slot: 0,
            originalDate: bill.date,
          },
        );
    }
    await finishWrite(ctx, write, accountId);
    return null;
  },
};

const correctBalanceArgs = {
  protect: v.optional(protection),
  previous: v.int64(),
  balance: v.int64(),
};
export const correctBalance = {
  args: correctBalanceArgs,
  returns: v.null(),
  handler: async (
    ctx: MutationCtx,
    { protect, ...args }: ObjectType<typeof correctBalanceArgs>,
  ) => {
    const { previous, balance } = args;
    const { account, household, user } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "correctBalance",
      args: { ...args, protect },
      protect,
    });
    if (!write) return null;
    const today = localToday(household, write.now);
    if (previous !== account.balance) throw Error("Balance changed");
    const activityId = await post(
      ctx,
      write,
      account,
      { name: "Balance correction", date: today, notes: "", amount: balance - account.balance },
      { actionType: "balance_correction" },
    );
    if (write.active)
      await ctx.db.insert("billCheckpoints", {
        householdId: household._id,
        activityId,
        previous,
        balance,
        date: today,
        accountVersion: write.version,
        actorId: write.actorId,
        recordedAt: write.now,
      });
    await finishWrite(ctx, write, account._id);
    return null;
  },
};

const preferencesArgs = { protect: v.optional(protection), settings: paydaySettings };
export const preferences = {
  args: preferencesArgs,
  returns: v.null(),
  handler: async (ctx: MutationCtx, { protect, settings }: ObjectType<typeof preferencesArgs>) => {
    const { account, household, user } = await accountFor(ctx);
    const { first, second, cushion, deposit } = settings;
    if (
      !account ||
      !Number.isInteger(first) ||
      !Number.isInteger(second) ||
      first < 5 ||
      first > 20 ||
      second < 25 ||
      second > 31 ||
      cushion < 0n ||
      deposit <= 0n
    )
      throw Error("Invalid payday settings");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "preferences",
      args: { settings, protect },
      protect,
    });
    if (!write) return null;
    await ctx.db.patch("billAccounts", account._id, { preferences: settings });
    if (write.active)
      await appendActivity(
        ctx,
        write,
        {
          name: "Payday settings",
          notes: "",
          date: localToday(household, write.now),
          amount: 0n,
          included: false,
          revision: 0,
        },
        { actionType: "preferences", impact: 0n, faceAmount: settings.deposit },
      );
    await finishWrite(ctx, write, account._id);
    return null;
  },
};
