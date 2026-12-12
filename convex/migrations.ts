import { v } from "convex/values";
import { internalMutation } from "./_generated/server";

/*
 * One-off data changes for the separate savings pool (docs/plans/2026-12-12-separate-savings-pool.md).
 * Run with `npx convex run migrations:<name>` on each deployment, then delete.
 */

/** Clears the derived-savings start date. Run before the field leaves the schema. */
export const unsetSavingsStart = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    let updated = 0;

    for await (const household of ctx.db.query("households")) {
      if (household.savingsStartLocalDate !== undefined) {
        await ctx.db.patch("households", household._id, { savingsStartLocalDate: undefined });
        updated += 1;
      }
    }

    return updated;
  },
});
