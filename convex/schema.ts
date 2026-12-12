import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  users: defineTable({
    identityKey: v.optional(v.string()),
    email: v.string(),
    name: v.optional(v.string()),
    householdId: v.optional(v.id("households")),
    role: v.union(v.literal("owner"), v.literal("member")),
    createdAt: v.number(),
  })
    .index("by_identity_key", ["identityKey"])
    .index("by_household", ["householdId"]),

  households: defineTable({
    name: v.string(),
    inviteCode: v.string(),
    ownerId: v.id("users"),
    allowanceCents: v.int64(),
    timeZone: v.string(),
    pendingTimeZone: v.optional(v.string()),
    pendingTimeZoneEffectiveAt: v.optional(v.number()),
    /** Deprecated: unset by `migrations.unsetSavingsStart`; delete once it has run everywhere. */
    savingsStartLocalDate: v.optional(v.string()),
    /** Last closed local date whose leftover offer was answered (moved or carried over). */
    leftoverDecidedThroughLocalDate: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_invite_code", ["inviteCode"]),

  expenses: defineTable({
    name: v.string(),
    notes: v.string(),
    amountCents: v.int64(),
    householdId: v.id("households"),
    /** Household-local YYYY-MM-DD the expense counts against; fixed at write time. */
    localDate: v.string(),
    goalId: v.optional(v.id("goals")),
    fromSavingsCents: v.optional(v.int64()),
  }).index("by_household_and_local_date", ["householdId", "localDate"]),

  income: defineTable({
    householdId: v.id("households"),
    source: v.string(),
    notes: v.string(),
    /** Signed: a negative amount is a one-off outflow. */
    amountCents: v.int64(),
    /** Household-local YYYY-MM-DD. */
    localDate: v.string(),
  }).index("by_household_and_local_date", ["householdId", "localDate"]),

  debts: defineTable({
    creditor: v.string(),
    isPriority: v.boolean(),
    householdId: v.id("households"),
    paymentCents: v.int64(),
    order: v.optional(v.number()),
  })
    .index("by_household", ["householdId"])
    .index("by_household_order", ["householdId", "order"]),

  goals: defineTable({
    householdId: v.id("households"),
    name: v.string(),
    estimatedCostCents: v.int64(),
    priority: v.union(v.literal("high"), v.literal("medium"), v.literal("low")),
    targetDate: v.optional(v.number()),
    notes: v.string(),
    status: v.union(
      v.literal("idea"),
      v.literal("saving"),
      v.literal("on_hold"),
      v.literal("purchased"),
    ),
    order: v.optional(v.number()),
    createdBy: v.id("users"),
    updatedBy: v.id("users"),
    createdAt: v.number(),
    updatedAt: v.number(),
    purchasedBy: v.optional(v.id("users")),
    purchasedAt: v.optional(v.number()),
    expenseId: v.optional(v.id("expenses")),
  })
    .index("by_household_and_status", ["householdId", "status"])
    .index("by_household_and_status_and_order", ["householdId", "status", "order"]),

  dailyBudgetTotals: defineTable({
    householdId: v.id("households"),
    localDate: v.string(),
    totalSpentCents: v.int64(),
    spentFromSavingsCents: v.int64(),
    updatedAt: v.number(),
  }).index("by_household_and_local_date", ["householdId", "localDate"]),

  /**
   * The savings ledger. Savings change only through these rows and goal purchases paid
   * from savings; the balance never goes below zero.
   */
  savingsTransfers: defineTable({
    householdId: v.id("households"),
    kind: v.union(v.literal("deposit"), v.literal("withdrawal"), v.literal("budgetLeftover")),
    name: v.string(),
    notes: v.string(),
    /** Positive; `kind` gives the direction. */
    amountCents: v.int64(),
    /** Household-local YYYY-MM-DD; not in the future. For `budgetLeftover`, the day it came from. */
    localDate: v.string(),
    createdBy: v.id("users"),
  }).index("by_household_and_local_date", ["householdId", "localDate"]),

  chatMessages: defineTable({
    householdId: v.id("households"),
    senderId: v.id("users"),
    body: v.string(),
  }).index("by_household", ["householdId"]),
});
