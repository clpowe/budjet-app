import { v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getEffectiveTimeZone } from "./households";
import { requireHouseholdDoc, requireHouseholdMember } from "./lib/household_access";
import { getLocalDateKey, getLocalDayBounds } from "../shared/utils/local-date.ts";
import { assertPositiveCents } from "../shared/utils/money-cents";
import {
  buildSavingsHistory,
  summarizeSavingsEntries,
  type SavingsSummary,
} from "../shared/utils/savings";
import schema from "./schema";

export const MAX_SAVINGS_HISTORY_DAYS = 366;
export const DEFAULT_SAVINGS_LIST_LIMIT = 100;
export const MAX_SAVINGS_LIST_LIMIT = 500;

type DatabaseCtx = QueryCtx | MutationCtx;

const manualKindValidator = v.union(v.literal("deposit"), v.literal("withdrawal"));

export const savingsEntryDocValidator = schema.tables.savingsEntries.validator.extend({
  _id: v.id("savingsEntries"),
  _creationTime: v.number(),
});

export const savingsSummaryValidator = v.object({
  balanceCents: v.int64(),
  availableSavingsCents: v.int64(),
  depositsCents: v.int64(),
  withdrawalsCents: v.int64(),
  purchasesCents: v.int64(),
});

export const savingsHistoryValidator = v.array(
  v.object({
    localDate: v.string(),
    balanceCents: v.int64(),
  }),
);

function validateManualEntry(
  household: Doc<"households">,
  input: { label: string; notes?: string; amountCents: bigint; localDate: string },
  now: number,
): { label: string; notes: string } {
  if (!Number.isFinite(now)) {
    throw new Error("Time must be finite");
  }

  const label = input.label.trim();
  if (!label) {
    throw new Error("Label is required");
  }

  const notes = (input.notes ?? "").trim();
  assertPositiveCents(input.amountCents, "Amount");

  const timeZone = getEffectiveTimeZone(household, now);
  getLocalDayBounds(input.localDate, timeZone);

  if (input.localDate > getLocalDateKey(now, timeZone)) {
    throw new Error("Savings entry date cannot be in the future");
  }

  return { label, notes };
}

export async function readHouseholdSavingsSummary(
  ctx: DatabaseCtx,
  householdId: Id<"households">,
): Promise<SavingsSummary> {
  const entries = await ctx.db
    .query("savingsEntries")
    .withIndex("by_household_and_local_date", (q) => q.eq("householdId", householdId))
    .collect();

  return summarizeSavingsEntries(entries);
}

export const getSummary = query({
  args: {},
  returns: savingsSummaryValidator,
  handler: async (ctx) => {
    const { household } = await requireHouseholdMember(ctx);
    return await readHouseholdSavingsSummary(ctx, household._id);
  },
});

export const getHistory = query({
  args: {
    now: v.number(),
    days: v.number(),
  },
  returns: savingsHistoryValidator,
  handler: async (ctx, { now, days }) => {
    if (!Number.isFinite(now)) {
      throw new Error("Time must be finite");
    }
    if (!Number.isInteger(days) || days < 1 || days > MAX_SAVINGS_HISTORY_DAYS) {
      throw new Error(`History must cover 1 to ${MAX_SAVINGS_HISTORY_DAYS} days`);
    }

    const { household } = await requireHouseholdMember(ctx);
    const todayLocalDate = getLocalDateKey(now, getEffectiveTimeZone(household, now));

    const entries = await ctx.db
      .query("savingsEntries")
      .withIndex("by_household_and_local_date", (q) =>
        q.eq("householdId", household._id).lte("localDate", todayLocalDate),
      )
      .collect();

    return buildSavingsHistory({ entries, todayLocalDate, days });
  },
});

export const listEntries = query({
  args: {
    limit: v.optional(v.number()),
  },
  returns: v.array(savingsEntryDocValidator),
  handler: async (ctx, args) => {
    const { household } = await requireHouseholdMember(ctx);
    const limit = args.limit ?? DEFAULT_SAVINGS_LIST_LIMIT;

    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SAVINGS_LIST_LIMIT) {
      throw new Error(`Limit must be between 1 and ${MAX_SAVINGS_LIST_LIMIT}`);
    }

    return await ctx.db
      .query("savingsEntries")
      .withIndex("by_household_and_local_date", (q) => q.eq("householdId", household._id))
      .order("desc")
      .take(limit);
  },
});

export const addEntry = mutation({
  args: {
    kind: manualKindValidator,
    label: v.string(),
    notes: v.optional(v.string()),
    amountCents: v.int64(),
    localDate: v.string(),
  },
  returns: savingsEntryDocValidator,
  handler: async (ctx, args) => {
    const { household, user } = await requireHouseholdMember(ctx);
    const serverNow = Date.now();
    const { label, notes } = validateManualEntry(household, args, serverNow);

    const signedAmountCents = args.kind === "deposit" ? args.amountCents : -args.amountCents;

    const entryId = await ctx.db.insert("savingsEntries", {
      householdId: household._id,
      label,
      notes,
      amountCents: signedAmountCents,
      kind: args.kind,
      localDate: args.localDate,
      enteredBy: user._id,
      createdAt: serverNow,
    });

    const entry = await ctx.db.get("savingsEntries", entryId);
    if (!entry) {
      throw new Error("Failed to create savings entry");
    }

    return entry;
  },
});

export const updateEntry = mutation({
  args: {
    entryId: v.id("savingsEntries"),
    kind: manualKindValidator,
    label: v.string(),
    notes: v.optional(v.string()),
    amountCents: v.int64(),
    localDate: v.string(),
  },
  returns: savingsEntryDocValidator,
  handler: async (ctx, args) => {
    const { household } = await requireHouseholdMember(ctx);
    const entry = await requireHouseholdDoc(
      ctx,
      "savingsEntries",
      args.entryId,
      household._id,
      "Savings entry not found",
    );

    if (entry.kind === "purchase") {
      throw new Error("Goal purchases must be managed from the Goals page");
    }

    const { label, notes } = validateManualEntry(household, args, Date.now());
    const signedAmountCents = args.kind === "deposit" ? args.amountCents : -args.amountCents;

    await ctx.db.patch("savingsEntries", args.entryId, {
      kind: args.kind,
      label,
      notes,
      amountCents: signedAmountCents,
      localDate: args.localDate,
    });

    const updated = await ctx.db.get("savingsEntries", args.entryId);
    if (!updated) {
      throw new Error("Savings entry disappeared during update");
    }

    return updated;
  },
});

export const deleteEntry = mutation({
  args: {
    entryId: v.id("savingsEntries"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { household } = await requireHouseholdMember(ctx);
    const entry = await requireHouseholdDoc(
      ctx,
      "savingsEntries",
      args.entryId,
      household._id,
      "Savings entry not found",
    );

    if (entry.kind === "purchase") {
      throw new Error("Goal purchases must be managed from the Goals page");
    }

    await ctx.db.delete("savingsEntries", args.entryId);
    return null;
  },
});
