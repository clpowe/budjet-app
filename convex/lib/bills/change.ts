import { v, type ObjectType } from "convex/values";
import { type MutationCtx } from "../../_generated/server";
import { type Doc } from "../../_generated/dataModel";
import { requireHouseholdDoc } from "../household_access";
import { localToday } from "../local_date_validation";
import { planFields, editScope } from "../bill_fields";
import { beginWrite, finishWrite, protection, type BillWrite } from "../billWrite";
import { baselineFor, effectivePlan, factsOf } from "../billSeries";
import { nextBill, type Schedule } from "../../../shared/utils/bills";
import { MAX_BILL_PLANS, accountFor, post } from "./shared";
import { schedule } from "./schedule";
import {
  reference,
  plansFor,
  type ChangeAction,
  createSeries,
  editSeries,
  resolveSeries,
} from "./series";
import { adoptReviewed } from "./covered";

/** The legacy writer: a series is its next occurrence, rewritten or deleted in place. */
async function changeLegacy(
  ctx: MutationCtx,
  write: BillWrite,
  account: Doc<"billAccounts">,
  previous: Doc<"billPlans"> | null,
  action: ChangeAction,
) {
  const { household, now } = write;
  const today = localToday(household, now);
  const householdId = household._id;
  if (
    action.type === "save" &&
    (action.slot !== undefined || (action.scope ?? "following") !== "following")
  )
    throw Error("Edit scopes are not available yet");
  let pending: Schedule | null = null;
  if (action.type === "save") {
    pending = schedule(action.plan, today, previous);
    if (action.posted) {
      if (previous) throw Error("Confirm separately");
      const { name, notes, date, amount } = pending;
      await post(ctx, write, account, { name, notes, date, amount }, {});
      pending = nextBill(pending);
    }
  } else if (previous && action.type !== "cancel") {
    if (action.type === "confirm") {
      if (action.amount <= 0n) throw Error("Invalid amount");
      await post(
        ctx,
        write,
        account,
        {
          name: previous.name,
          notes: previous.notes,
          date: action.date,
          amount: previous.amount < 0n ? -action.amount : action.amount,
        },
        {},
      );
    }
    pending = nextBill(factsOf(previous));
  }
  if (previous) {
    if (pending) {
      await ctx.db.replace("billPlans", previous._id, {
        ...pending,
        householdId,
        revision: previous.revision + 1,
      });
    } else await ctx.db.delete("billPlans", previous._id);
  } else if (pending) {
    if ((await plansFor(ctx, household)).length >= MAX_BILL_PLANS) throw Error("Too many plans");
    await ctx.db.insert("billPlans", { ...pending, householdId, revision: 0 });
  }
}

const changeArgs = {
  protect: v.optional(protection),
  action: v.union(
    v.object({
      type: v.literal("save"),
      ref: v.optional(reference),
      plan: v.object(planFields),
      posted: v.boolean(),
      /** Defaults to "following". */
      scope: v.optional(editScope),
      /** The occurrence opened. Defaults to the oldest unresolved one. */
      slot: v.optional(v.number()),
    }),
    v.object({ type: v.literal("confirm"), ref: reference, amount: v.int64(), date: v.string() }),
    v.object({ type: v.union(v.literal("skip"), v.literal("cancel")), ref: reference }),
  ),
};
export const change = {
  args: changeArgs,
  returns: v.null(),
  handler: async (ctx: MutationCtx, { protect, action }: ObjectType<typeof changeArgs>) => {
    const { account, household, user } = await accountFor(ctx);
    if (!account) throw Error("Account not found");
    const write = await beginWrite(ctx, {
      household,
      user,
      account,
      operation: "change",
      args: { action, protect },
      protect,
    });
    if (!write) return null;
    const stored = action.ref
      ? await requireHouseholdDoc(ctx, "billPlans", action.ref.id, household._id, "Bill not found")
      : null;
    const baseline = stored && write.active ? await baselineFor(ctx, household) : null;
    const reviewed =
      stored && !stored.closed && baseline ? await effectivePlan(ctx, baseline, stored) : null;
    if (baseline && stored && !stored.closed && !reviewed) throw Error("Bill not found");
    const previous = reviewed?.plan ?? stored;
    if (
      previous &&
      (previous.closed ||
        previous.revision !== action.ref?.revision ||
        (action.ref.slot !== undefined && action.ref.slot !== (previous.slot ?? 0)))
    )
      throw Error("Bill changed");
    if (reviewed?.changed) await adoptReviewed(ctx, write, reviewed);
    if (!write.active) await changeLegacy(ctx, write, account, previous, action);
    else if (action.type !== "save") await resolveSeries(ctx, write, account, previous!, action);
    else if (previous) await editSeries(ctx, write, previous, action);
    else await createSeries(ctx, write, account, action);
    await finishWrite(ctx, write, account._id);
    return null;
  },
};
