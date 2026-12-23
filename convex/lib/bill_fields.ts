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
export const paydayFields = { key: v.string(), date: v.string(), amount: v.optional(v.int64()) };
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
export const scheduledFields = {
  ...planFields,
  month: v.string(),
  anchor: v.number(),
  revision: v.number(),
};
export const transactionFields = {
  name: v.string(),
  notes: v.string(),
  amount: v.int64(),
  date: v.string(),
};
export const activityFields = {
  ...transactionFields,
  revision: v.optional(v.number()),
  paydayKey: v.optional(v.string()),
  included: v.boolean(),
};
