import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { keepLeftoverInBudget, moveLeftoverToSavings } from "./lib/daily_budget";
import {
  findHouseholdMember,
  requireHouseholdDoc,
  requireHouseholdMember,
} from "./lib/household_access";
import { addTransfer, editTransfer, removeTransfer } from "./lib/savings_account";
import schema from "./schema";

/** Most transfers `list` returns. */
export const MAX_LISTED_TRANSFERS = 100;

const transferFields = {
  name: v.string(),
  notes: v.string(),
  amountCents: v.int64(),
  localDate: v.string(),
};

/** The household's most recent savings transfers, newest local date first. */
export const list = query({
  args: {},
  returns: v.array(schema.doc("savingsTransfers")),
  handler: async (ctx) => {
    const member = await findHouseholdMember(ctx);

    if (!member) {
      return [];
    }

    return await ctx.db
      .query("savingsTransfers")
      .withIndex("by_household_and_local_date", (q) => q.eq("householdId", member.household._id))
      .order("desc")
      .take(MAX_LISTED_TRANSFERS);
  },
});

/** Adds money to savings, or takes it out. A withdrawal cannot overdraw savings. */
export const add = mutation({
  args: { kind: v.union(v.literal("deposit"), v.literal("withdrawal")), ...transferFields },
  returns: v.id("savingsTransfers"),
  handler: async (ctx, { kind, ...fields }) => {
    const { user, household } = await requireHouseholdMember(ctx);

    return await addTransfer(ctx, {
      household,
      userId: user._id,
      kind,
      fields: { ...fields, name: fields.name.trim() },
      now: Date.now(),
    });
  },
});

export const update = mutation({
  args: { transferId: v.id("savingsTransfers"), ...transferFields },
  returns: v.null(),
  handler: async (ctx, { transferId, ...fields }) => {
    const { household } = await requireHouseholdMember(ctx);
    const transfer = await requireHouseholdDoc(
      ctx,
      "savingsTransfers",
      transferId,
      household._id,
      "Transfer not found",
    );

    await editTransfer(ctx, {
      household,
      transfer,
      fields: { ...fields, name: fields.name.trim() },
      now: Date.now(),
    });
    return null;
  },
});

export const remove = mutation({
  args: { transferId: v.id("savingsTransfers") },
  returns: v.null(),
  handler: async (ctx, { transferId }) => {
    const { household } = await requireHouseholdMember(ctx);
    const transfer = await requireHouseholdDoc(
      ctx,
      "savingsTransfers",
      transferId,
      household._id,
      "Transfer not found",
    );

    await removeTransfer(ctx, { household, transfer });
    return null;
  },
});

/** Answers yesterday's leftover offer by moving `amountCents` of it into savings. */
export const moveLeftover = mutation({
  args: { forLocalDate: v.string(), amountCents: v.int64() },
  returns: v.id("savingsTransfers"),
  handler: async (ctx, { forLocalDate, amountCents }) => {
    const { user, household } = await requireHouseholdMember(ctx);

    return await moveLeftoverToSavings(ctx, {
      household,
      userId: user._id,
      forLocalDate,
      amountCents,
      now: Date.now(),
    });
  },
});

/** Answers yesterday's leftover offer by keeping it in the budget. */
export const keepLeftover = mutation({
  args: { forLocalDate: v.string() },
  returns: v.null(),
  handler: async (ctx, { forLocalDate }) => {
    const { household } = await requireHouseholdMember(ctx);

    await keepLeftoverInBudget(ctx, { household, forLocalDate, now: Date.now() });
    return null;
  },
});
