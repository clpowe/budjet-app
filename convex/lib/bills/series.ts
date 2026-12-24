import { v, type Infer } from "convex/values";
import { type QueryCtx, type MutationCtx } from "../../_generated/server";
import { type Doc, type Id } from "../../_generated/dataModel";
import { checkDate, localToday } from "../local_date_validation";
import { editScope } from "../bill_fields";
import { appendActivity, type BillWrite } from "../billWrite";
import {
  exceptionsFor,
  factsOf,
  MAX_EXCEPTIONS,
  occurrenceAt,
  occurrencesFrom,
  originFieldsFor,
  type Exception,
} from "../billSeries";
import { type SeriesException, type SeriesPlan } from "../../../shared/utils/bill-occurrences";
import { nextBill, type BillPlan, type Schedule } from "../../../shared/utils/bills";
import { MAX_BILL_PLANS, validBillText, post } from "./shared";
import { schedule } from "./schedule";

export const reference = v.object({
  id: v.id("billPlans"),
  revision: v.number(),
  slot: v.optional(v.number()),
});

export function plansFor(ctx: QueryCtx, household: Doc<"households">) {
  return ctx.db
    .query("billPlans")
    .withIndex("by_household_and_closed", (q) =>
      q.eq("householdId", household._id).eq("closed", undefined),
    )
    .take(MAX_BILL_PLANS);
}

export type ChangeAction =
  | {
      type: "save";
      ref?: Infer<typeof reference>;
      plan: BillPlan;
      posted: boolean;
      scope?: Infer<typeof editScope>;
      slot?: number;
    }
  | { type: "confirm"; ref: Infer<typeof reference>; amount: bigint; date: string }
  | { type: "skip" | "cancel"; ref: Infer<typeof reference> };

export async function createSeries(
  ctx: MutationCtx,
  write: BillWrite,
  account: Doc<"billAccounts">,
  action: Extract<ChangeAction, { type: "save" }>,
) {
  const { household } = write;
  const today = localToday(household, write.now);
  const first = schedule(action.plan, today);
  const pending = action.posted ? nextBill(first) : first;
  let planId: Id<"billPlans"> | undefined;
  if (pending) {
    if ((await plansFor(ctx, household)).length >= MAX_BILL_PLANS) throw Error("Too many plans");
    planId = await ctx.db.insert("billPlans", {
      ...pending,
      householdId: household._id,
      revision: 0,
      slot: action.posted ? 1 : 0,
    });
  }
  const { name, notes, date, amount } = first;
  const occurrence = { planId, slot: 0, originalDate: date, dueDate: date, occurrence: first };
  if (action.posted)
    await post(
      ctx,
      write,
      account,
      { name, notes, date, amount },
      { actionType: "payment", ...occurrence, faceAmount: amount },
    );
  else
    await appendActivity(
      ctx,
      write,
      { name, notes, date: today, amount: 0n, included: false, revision: 0 },
      { actionType: "create", impact: 0n, faceAmount: amount, ...occurrence },
    );
}

/** The series as it stands, for the history of the action about to change it. */
function snapshotOf(plan: Doc<"billPlans">) {
  const {
    _id,
    _creationTime,
    householdId: _householdId,
    closed: _closed,
    seriesId: _seriesId,
    ...fields
  } = plan;
  return { ...fields, slot: plan.slot ?? 0 };
}

/** When the schedule puts a slot, ignoring "this only" moves. */
function scheduledOn(plan: SeriesPlan, exceptions: readonly SeriesException[], slot: number) {
  for (const occurrence of occurrencesFrom(plan, exceptions))
    if (occurrence.slot === slot) {
      const { date, month, period } = occurrence.series;
      return date || `${month}-${period ?? 1}`;
    }
  return null;
}

export async function editSeries(
  ctx: MutationCtx,
  write: BillWrite,
  plan: Doc<"billPlans">,
  action: Extract<ChangeAction, { type: "save" }>,
) {
  if (action.posted) throw Error("Confirm separately");
  // Recurring again, it would list the same occurrences as the series it came from.
  if (plan.seriesId && action.plan.frequency !== "Never")
    throw Error("A restored bill stays a one-off. Add a new bill to repeat it");
  const today = localToday(write.household, write.now);
  const cursor = plan.slot ?? 0;
  const scope = action.scope ?? "following";
  const slot = action.slot ?? cursor;
  const exceptions = await exceptionsFor(ctx, plan);
  const target = occurrenceAt(plan, exceptions, slot);
  if (!target) throw Error("Occurrence not found");
  if (scope === "this" && target.resolved) throw Error("Occurrence already resolved");
  // Resolved slots keep their index, so an edit that moves one would hide a different
  // date. Judged on the whole schedule: replacing `from` also drops later splits.
  const assertKeepsResolved = (from: number, saved: Schedule) => {
    const kept = exceptions.filter((row) => row.slot < from);
    const after = from === cursor ? { ...saved, slot: cursor } : plan;
    const rows =
      from === cursor ? kept : [...kept, { slot: from, kind: "following" as const, facts: saved }];
    for (const resolved of plan.resolvedSlots ?? [])
      if (
        resolved >= from &&
        scheduledOn(plan, exceptions, resolved) !== scheduledOn(after, rows, resolved)
      )
        throw Error(
          "A later bill is already resolved and this change would move it. Change the schedule from the bill after it",
        );
  };
  const householdId = plan.householdId;
  const oldest = occurrenceAt(plan, exceptions, cursor)!;
  const cursorOriginal = oldest.originalDate;
  const seriesId = plan.seriesId ?? plan._id;
  // Checked before any insert: one row too many would make the series unreadable.
  const assertRoom = (count: number) => {
    if (count >= MAX_EXCEPTIONS) throw Error("Too many exceptions");
  };
  let saved: Schedule;
  if (scope === "this") {
    const next = action.plan;
    const series = target.series;
    if (
      next.frequency !== series.frequency ||
      next.secondDay !== series.secondDay ||
      next.period !== series.period ||
      next.payday !== series.payday ||
      next.reimbursement !== series.reimbursement
    )
      throw Error("Change the schedule for this and future bills");
    if (next.date) checkDate(next.date);
    if (
      !validBillText(next.name, next.notes) ||
      !next.amount ||
      next.amount < 0n !== series.amount < 0n ||
      Boolean(next.date) !== Boolean(series.date)
    )
      throw Error("Invalid bill");
    saved = {
      ...series,
      name: next.name.trim(),
      notes: next.notes,
      amount: next.amount,
      date: next.date,
    };
    const row = {
      householdId,
      planId: plan._id,
      slot,
      kind: "this" as const,
      originalDate: target.originalDate,
      facts: saved,
    };
    if (target.override) await ctx.db.replace("billExceptions", target.override._id, row);
    else {
      assertRoom(exceptions.length);
      await ctx.db.insert("billExceptions", row);
    }
    await ctx.db.patch("billPlans", plan._id, { revision: plan.revision + 1 });
  } else {
    // "All unresolved" starts at the oldest unresolved slot, whichever one was opened.
    const from = scope === "all" ? cursor : slot;
    const base = scope === "all" ? factsOf(plan) : target.series;
    let next = action.plan;
    let keepDate = false;
    if (scope === "all") {
      // The editor shows the opened occurrence, so its untouched date must not move the
      // oldest one. A new date from a later occurrence could mean either.
      if (next.date === target.series.date || next.date === target.effective.date) {
        next = { ...next, date: base.date };
        keepDate = true;
      } else if (slot !== cursor) throw Error("Change the date from the oldest unpaid bill");
    }
    saved = schedule(next, today, base, keepDate);
    assertKeepsResolved(from, saved);
    // Overrides of unresolved slots are superseded. Resolved slots sit below the cursor.
    for (const row of exceptions)
      if (row.slot >= from) await ctx.db.delete("billExceptions", row._id);
    if (from === cursor)
      await ctx.db.replace("billPlans", plan._id, {
        ...saved,
        householdId,
        revision: plan.revision + 1,
        slot: cursor,
        ...originFieldsFor(oldest.origin, saved),
        ...(plan.seriesId && { seriesId: plan.seriesId }),
        ...(plan.resolvedSlots && { resolvedSlots: plan.resolvedSlots }),
      });
    else {
      assertRoom(exceptions.filter((row) => row.slot < from).length);
      await ctx.db.insert("billExceptions", {
        householdId,
        planId: plan._id,
        slot: from,
        kind: "following",
        originalDate: target.originalDate,
        facts: saved,
      });
      await ctx.db.patch("billPlans", plan._id, { revision: plan.revision + 1 });
    }
  }
  await appendActivity(
    ctx,
    write,
    {
      name: saved.name,
      notes: saved.notes,
      date: today,
      amount: 0n,
      included: false,
      revision: 0,
    },
    {
      actionType: "edit",
      dueDate: saved.date,
      impact: 0n,
      faceAmount: saved.amount,
      planId: seriesId,
      slot: scope === "all" ? cursor : slot,
      originalDate: scope === "all" ? cursorOriginal : target.originalDate,
      scope,
      snapshot: snapshotOf(plan),
    },
  );
}

/** Resolves or cancels the oldest unresolved occurrence of a series. */
export async function resolveSeries(
  ctx: MutationCtx,
  write: BillWrite,
  account: Doc<"billAccounts">,
  plan: Doc<"billPlans">,
  action: Exclude<ChangeAction, { type: "save" }>,
) {
  const today = localToday(write.household, write.now);
  const cursor = plan.slot ?? 0;
  const exceptions = await exceptionsFor(ctx, plan);
  const { effective, originalDate } = occurrenceAt(plan, exceptions, cursor)!;
  const audit = {
    planId: plan.seriesId ?? plan._id,
    slot: cursor,
    originalDate,
    dueDate: effective.date,
    occurrence: effective,
    snapshot: snapshotOf(plan),
  };
  if (action.type === "confirm") {
    if (action.amount <= 0n) throw Error("Invalid amount");
    const amount = effective.amount < 0n ? -action.amount : action.amount;
    await post(
      ctx,
      write,
      account,
      { name: effective.name, notes: effective.notes, date: action.date, amount },
      { actionType: "payment", faceAmount: effective.amount, ...audit },
    );
  } else {
    await appendActivity(
      ctx,
      write,
      {
        name: effective.name,
        notes: effective.notes,
        date: today,
        amount: 0n,
        included: false,
        revision: 0,
      },
      { actionType: action.type, impact: 0n, faceAmount: effective.amount, ...audit },
    );
  }
  await resolveSlots(ctx, plan, exceptions, [cursor], action.type === "cancel");
}

/**
 * Marks slots resolved and moves the series to the oldest occurrence still owed.
 * Callers keep every slot below `cursor + MAX_SLOT_OFFSET`, so running out of
 * occurrences here means the series has ended.
 */
export async function resolveSlots(
  ctx: MutationCtx,
  plan: Doc<"billPlans">,
  exceptions: Exception[],
  slots: number[],
  cancel = false,
) {
  const cursor = plan.slot ?? 0;
  const done = new Set([...(plan.resolvedSlots ?? []), ...slots]);
  const revision = plan.revision + 1;
  let next;
  if (!cancel)
    for (const occurrence of occurrencesFrom(plan, exceptions))
      if (!done.has(occurrence.slot)) {
        next = occurrence;
        break;
      }
  if (!next) {
    await ctx.db.patch("billPlans", plan._id, { closed: true, revision });
    return;
  }
  const ahead = [...done].filter((slot) => slot > next.slot).sort((a, b) => a - b);
  const resolvedSlots = ahead.length ? ahead : undefined;
  // Patched while the oldest stays owed, which keeps its original schedule untouched.
  if (next.slot === cursor) {
    await ctx.db.patch("billPlans", plan._id, { resolvedSlots, revision });
    return;
  }
  for (const row of exceptions)
    if (row.kind === "following" && row.slot > cursor && row.slot <= next.slot)
      await ctx.db.delete("billExceptions", row._id);
  await ctx.db.replace("billPlans", plan._id, {
    ...next.series,
    householdId: plan.householdId,
    revision,
    slot: next.slot,
    ...originFieldsFor(next.origin, next.series),
    ...(plan.seriesId && { seriesId: plan.seriesId }),
    ...(resolvedSlots && { resolvedSlots }),
  });
}
