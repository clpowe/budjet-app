import { type QueryCtx, type MutationCtx } from "../../_generated/server";
import { type Doc, type Id } from "../../_generated/dataModel";
import { localToday } from "../local_date_validation";
import { appendActivity, type BillWrite } from "../billWrite";
import { baselineFor, effectivePlan, exceptionsFor, occurrenceAt } from "../billSeries";

/**
 * The first write on a reviewed series stores what the household has been
 * seeing, in the same transaction as the change itself. Each occurrence a
 * pending payment covered is recorded, so releasing that payment can restore it.
 */
export async function adoptReviewed(
  ctx: MutationCtx,
  write: BillWrite,
  { plan, covered }: NonNullable<Awaited<ReturnType<typeof effectivePlan>>>,
) {
  const { _id, _creationTime, ...fields } = plan;
  await ctx.db.replace("billPlans", _id, fields);
  for (const occurrence of covered)
    await appendActivity(
      ctx,
      write,
      {
        name: occurrence.name,
        notes: "",
        date: localToday(write.household, write.now),
        amount: 0n,
        included: false,
        revision: 0,
      },
      {
        actionType: "payment",
        impact: 0n,
        faceAmount: occurrence.amount,
        planId: _id,
        slot: occurrence.slot,
        originalDate: occurrence.originalDate,
        dueDate: occurrence.dueDate,
        pendingId: occurrence.pendingId,
        occurrence: occurrence.facts,
      },
    );
}

/**
 * Releasing one of several covering payments stores the reviewed series first, so
 * every covered occurrence has its own record and the others stay accounted for.
 * Must run while the released payment is still pending.
 */
async function adoptCovering(ctx: MutationCtx, write: BillWrite, pendingId: Id<"billPending">) {
  const baseline = await baselineFor(ctx, write.household);
  if (!baseline) return;
  for (const [sourceId, matches] of baseline.covered) {
    if (!matches.some((row) => row.item.sourceId === pendingId)) continue;
    const id = ctx.db.normalizeId("billPlans", sourceId);
    const plan = id && (await ctx.db.get("billPlans", id));
    if (!plan || plan.closed) continue;
    const reviewed = await effectivePlan(ctx, baseline, plan);
    // A lone covering payment needs no record: without it the series still owes that date.
    const covered = reviewed?.covered ?? [];
    if (covered.length > 1 && covered.some((row) => row.pendingId === pendingId))
      await adoptReviewed(ctx, write, reviewed!);
  }
}

/**
 * The record of the occurrence a payment covered, once the series has been adopted.
 * Found by the payment, not date: the marker is dated when the series was adopted,
 * which can be before the pending entry's own date.
 */
async function coveredMarker(
  ctx: QueryCtx,
  household: Doc<"households">,
  pendingId: Id<"billPending">,
) {
  return await ctx.db
    .query("billActivity")
    .withIndex("by_householdId_and_pendingId_and_actionType", (q) =>
      q.eq("householdId", household._id).eq("pendingId", pendingId).eq("actionType", "payment"),
    )
    .first();
}

/**
 * The occurrence a posted pending payment accounts for, adopted or not. Null when
 * it covers none, or the bill was since resolved some other way.
 */
export async function coveredOccurrence(
  ctx: QueryCtx,
  household: Doc<"households">,
  pendingId: Id<"billPending">,
) {
  const marker = await coveredMarker(ctx, household, pendingId);
  if (marker) {
    const { planId, slot, name, faceAmount: amount } = marker;
    if (!planId || slot === undefined || amount === undefined) return null;
    const date = marker.dueDate ?? marker.originalDate ?? "";
    return {
      planId,
      slot,
      originalDate: marker.originalDate ?? date,
      occurrence: marker.occurrence ?? {
        name,
        notes: "",
        amount,
        date,
        payday: false,
        month: date.slice(0, 7),
        anchor: Number(date.slice(-2)) || 1,
        frequency: "Never" as const,
      },
    };
  }
  const baseline = await baselineFor(ctx, household);
  for (const [sourceId, matches] of baseline?.covered ?? []) {
    const match = matches.find((row) => row.item.sourceId === pendingId);
    if (!match) continue;
    const id = ctx.db.normalizeId("billPlans", sourceId);
    const plan = id && (await ctx.db.get("billPlans", id));
    if (!plan || plan.closed || plan.resolvedSlots?.includes(match.slot)) return null;
    const found = occurrenceAt(plan, await exceptionsFor(ctx, plan), match.slot);
    if (!found) return null;
    return {
      planId: plan.seriesId ?? plan._id,
      slot: match.slot,
      originalDate: found.originalDate,
      occurrence: found.effective,
    };
  }
  return null;
}

/**
 * Owes a covered occurrence again. Must run while the payment still stands, so
 * the other payments covering the series keep their own occurrences.
 */
export async function releaseCovered(
  ctx: MutationCtx,
  write: BillWrite,
  pendingId: Id<"billPending">,
) {
  await adoptCovering(ctx, write, pendingId);
  await restoreCovered(ctx, write, pendingId);
}

/** A released payment owes its occurrence again, after the series has already moved past it. */
async function restoreCovered(ctx: MutationCtx, write: BillWrite, pendingId: Id<"billPending">) {
  const marker = await coveredMarker(ctx, write.household, pendingId);
  if (!marker) {
    await assertNothingCovered(ctx, write, pendingId);
    return;
  }
  if (marker.faceAmount === undefined || marker.slot === undefined)
    throw Error("Covered payment record not found");
  const date = marker.dueDate ?? marker.originalDate ?? "";
  await ctx.db.insert("billPlans", {
    householdId: write.household._id,
    ...(marker.occurrence ?? {
      name: marker.name,
      notes: "",
      amount: marker.faceAmount,
      date,
      payday: false,
      month: (date || marker.date).slice(0, 7),
      anchor: Number(date.slice(-2)) || 1,
    }),
    frequency: "Never",
    revision: 0,
    // The same occurrence of the same series, owed again.
    seriesId: marker.planId,
    slot: marker.slot,
    ...(marker.originalDate !== undefined &&
      marker.originalDate !== date && { originalDate: marker.originalDate }),
  });
}

/**
 * Without a marker, releasing is safe only while the series has not moved past the
 * occurrence the payment covered. Otherwise the debt would silently disappear.
 */
async function assertNothingCovered(ctx: QueryCtx, write: BillWrite, pendingId: Id<"billPending">) {
  const baseline = await baselineFor(ctx, write.household);
  for (const [sourceId, matches] of baseline?.covered ?? []) {
    const match = matches.find((row) => row.item.sourceId === pendingId);
    if (!match) continue;
    const id = ctx.db.normalizeId("billPlans", sourceId);
    const plan = id && (await ctx.db.get("billPlans", id));
    if (!plan || (plan.slot ?? 0) > match.slot) throw Error("Covered payment record not found");
  }
}
