import { v } from "convex/values";
import { frequencies } from "../../shared/utils/bills";

export const paydaySettings = v.object({
  first: v.number(),
  second: v.number(),
  cushion: v.int64(),
  adjust: v.boolean(),
  deposit: v.int64(),
});
// Accounts saved before the deposit became configurable have no amount.
export const storedPaydaySettings = paydaySettings
  .omit("deposit")
  .extend({ deposit: v.optional(v.int64()) });
/** One payday slot as clients read it. */
export const paydayFields = {
  key: v.string(),
  date: v.string(),
  /** The recorded actual. Present once confirmed. */
  amount: v.optional(v.int64()),
  /** Before confirmation, this slot's override. After, what was expected when confirmed. */
  expected: v.optional(v.int64()),
  /** The household expects nothing from this slot. */
  skipped: v.optional(v.boolean()),
};
export const storedPaydayFields = {
  ...paydayFields,
  /** Confirmed only: `expected` was an override, so reversing the deposit restores it. */
  overridden: v.optional(v.boolean()),
  /** The household planned this slot itself, so a review decision no longer applies. */
  planned: v.optional(v.boolean()),
  /**
   * Nobody chose `date`: while unconfirmed the slot follows the pay day settings.
   * Absent on older rows and explicit moves, whose date stays put.
   */
  floating: v.optional(v.boolean()),
};
export const planFields = {
  name: v.string(),
  notes: v.string(),
  amount: v.int64(),
  date: v.string(),
  frequency: v.union(...frequencies.map((f) => v.literal(f))),
  payday: v.boolean(),
  reimbursement: v.optional(v.boolean()),
  period: v.optional(v.union(v.literal(1), v.literal(2))),
  secondDay: v.optional(v.number()),
};
/** The facts that describe a series or one of its occurrences. */
export const factFields = { ...planFields, month: v.string(), anchor: v.number() };
/** The recurrence a slot was first scheduled on. */
export const originSchedule = v.object({
  date: v.string(),
  month: v.string(),
  anchor: v.number(),
  frequency: planFields.frequency,
  secondDay: v.optional(v.number()),
});
export const scheduledFields = {
  ...factFields,
  revision: v.number(),
  /** Immutable index of the oldest unresolved occurrence. Absent means 0. */
  slot: v.optional(v.number()),
  /** First-scheduled date of the slot at `slot`, when edits have moved it off `date`. */
  originalDate: v.optional(v.string()),
  /**
   * The first-scheduled recurrence from `slot` on, kept while edits have moved the series
   * off it, so later slots keep their original dates. Absent means the series itself.
   */
  origin: v.optional(originSchedule),
  /** The series a restored occurrence belongs to, so its identity is kept. */
  seriesId: v.optional(v.id("billPlans")),
  /**
   * Slots above `slot` already resolved, ascending. `slot` stays the oldest one owed,
   * so these never exceed the reach of the series.
   */
  resolvedSlots: v.optional(v.array(v.number())),
  /** A finished or cancelled series is kept so history and undo keep its ID. */
  closed: v.optional(v.boolean()),
};
export const transactionFields = {
  name: v.string(),
  notes: v.string(),
  amount: v.int64(),
  date: v.string(),
};
export const editScope = v.union(v.literal("this"), v.literal("following"), v.literal("all"));
export const actionType = v.union(
  v.literal("opening"),
  v.literal("imported_payment"),
  v.literal("create"),
  v.literal("edit"),
  v.literal("payment"),
  v.literal("skip"),
  /** Resolved with no balance impact: the recorded balance already includes it. */
  v.literal("reflected"),
  v.literal("cancel"),
  v.literal("balance_correction"),
  v.literal("pending_post"),
  v.literal("pending_release"),
  v.literal("payday_move"),
  v.literal("payday_confirm"),
  v.literal("payday_expect"),
  v.literal("payday_skip"),
  v.literal("payday_restore"),
  v.literal("preferences"),
  v.literal("correction"),
  v.literal("reversal"),
);
export const activityFields = {
  ...transactionFields,
  revision: v.optional(v.number()),
  paydayKey: v.optional(v.string()),
  included: v.boolean(),
  // Written only by the protected writer. `amount` stays the effect on the posted
  // ledger; `impact` is the effect on the recorded balance.
  actionType: v.optional(actionType),
  actorId: v.optional(v.id("users")),
  recordedAt: v.optional(v.number()),
  impact: v.optional(v.int64()),
  faceAmount: v.optional(v.int64()),
  accountVersion: v.optional(v.number()),
  requestId: v.optional(v.string()),
  planId: v.optional(v.id("billPlans")),
  slot: v.optional(v.number()),
  originalDate: v.optional(v.string()),
  /** When the occurrence is due. `date` is when the action was taken. */
  dueDate: v.optional(v.string()),
  scope: v.optional(editScope),
  originalId: v.optional(v.id("billActivity")),
  pendingId: v.optional(v.id("billPending")),
  /** The series as it stood before this action. */
  snapshot: v.optional(v.object(scheduledFields)),
  /** The resolved occurrence exactly as it stood, so undo can restore it. */
  occurrence: v.optional(v.object(factFields)),
};
