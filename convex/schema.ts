import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

import {
  scheduledFields,
  activityFields,
  factFields,
  transactionFields,
  storedPaydayFields,
  storedPaydaySettings,
} from "./lib/bill_fields";
import { migrationTables } from "./lib/migrationTables";

export default defineSchema({
  ...migrationTables,
  /** Overrides of one occurrence ("this") or of a series from a later slot ("following"). */
  billExceptions: defineTable({
    householdId: v.id("households"),
    planId: v.id("billPlans"),
    slot: v.number(),
    kind: v.union(v.literal("this"), v.literal("following")),
    originalDate: v.string(),
    facts: v.object(factFields),
  }).index("by_planId_and_slot", ["planId", "slot"]),
  /** Current state of a corrected activity row. The row itself never changes. */
  billEntryState: defineTable({
    householdId: v.id("households"),
    activityId: v.id("billActivity"),
    ...transactionFields,
    revision: v.number(),
    removed: v.boolean(),
    /** Set by undo: the occurrence is owed again, so it cannot be undone twice. */
    reopened: v.optional(v.boolean()),
  }).index("by_activityId", ["activityId"]),
  /** A manual balance correction. Nothing is inferred paid from it. */
  billCheckpoints: defineTable({
    householdId: v.id("households"),
    activityId: v.id("billActivity"),
    previous: v.int64(),
    balance: v.int64(),
    date: v.string(),
    accountVersion: v.number(),
    actorId: v.id("users"),
    recordedAt: v.number(),
  }).index("by_householdId_and_accountVersion", ["householdId", "accountVersion"]),
  billRequests: defineTable({
    householdId: v.id("households"),
    requestId: v.string(),
    fingerprint: v.string(),
    accountVersion: v.number(),
    recordedAt: v.number(),
  }).index("by_householdId_and_requestId", ["householdId", "requestId"]),
  billPaydays: defineTable({ householdId: v.id("households"), ...storedPaydayFields }).index(
    "by_household_and_key",
    ["householdId", "key"],
  ),
  billAccounts: defineTable({
    householdId: v.id("households"),
    balance: v.int64(),
    preferences: v.optional(storedPaydaySettings),
    /** Bumped by every financial write. Absent means 0. */
    version: v.optional(v.number()),
  }).index("by_household", ["householdId"]),
  billPlans: defineTable({ householdId: v.id("households"), ...scheduledFields })
    .index("by_household", ["householdId"])
    .index("by_household_and_closed", ["householdId", "closed"]),
  billPending: defineTable({
    householdId: v.id("households"),
    name: v.string(),
    date: v.string(),
    amount: v.int64(),
  }).index("by_household", ["householdId"]),
  billActivity: defineTable({
    householdId: v.id("households"),
    ...activityFields,
  })
    .index("by_household_and_date", ["householdId", "date"])
    .index("by_householdId_and_paydayKey_and_actionType", [
      "householdId",
      "paydayKey",
      "actionType",
    ])
    .index("by_householdId_and_pendingId_and_actionType", [
      "householdId",
      "pendingId",
      "actionType",
    ]),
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
    budgetHistory: v.optional(v.array(v.object({ since: v.string(), cents: v.int64() }))),
    timeZone: v.string(),
    pendingTimeZone: v.optional(v.string()),
    pendingTimeZoneEffectiveAt: v.optional(v.number()),
    createdAt: v.number(),
  }).index("by_invite_code", ["inviteCode"]),

  expenses: defineTable({
    name: v.string(),
    notes: v.string(),
    amountCents: v.int64(),
    householdId: v.id("households"),
    /** Household-local YYYY-MM-DD the expense counts against; fixed at write time. */
    localDate: v.string(),
    enteredBy: v.optional(v.id("users")),
    deletionJob: v.optional(v.id("_scheduled_functions")),
    removedAt: v.optional(v.number()),
  }).index("by_household_and_local_date", ["householdId", "localDate"]),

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
    savingsEntryId: v.optional(v.id("savingsEntries")),
    actualCostCents: v.optional(v.int64()),
  })
    .index("by_household_and_status", ["householdId", "status"])
    .index("by_household_and_status_and_order", ["householdId", "status", "order"]),

  savingsEntries: defineTable({
    householdId: v.id("households"),
    label: v.string(),
    notes: v.string(),
    /** Signed: positive for deposit/windfall, negative for withdrawal or goal purchase. */
    amountCents: v.int64(),
    kind: v.union(v.literal("deposit"), v.literal("withdrawal"), v.literal("purchase")),
    /** Household-local YYYY-MM-DD. */
    localDate: v.string(),
    goalId: v.optional(v.id("goals")),
    enteredBy: v.optional(v.id("users")),
    createdAt: v.number(),
  })
    .index("by_household_and_local_date", ["householdId", "localDate"])
    .index("by_household_and_goal", ["householdId", "goalId"]),
});
