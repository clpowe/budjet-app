import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { nextBill, type Schedule } from "../../shared/utils/bills";
import { rolloutFor } from "./billWrite";

/** Bounds how far ahead of the oldest unresolved occurrence an edit can reach. */
export const MAX_SLOT_OFFSET = 600;
export const MAX_EXCEPTIONS = 200;

export type Exception = Doc<"billExceptions">;

/** Strips ownership and state so only the schedule facts remain. */
export function factsOf(plan: Doc<"billPlans">): Schedule {
  const {
    _id,
    _creationTime,
    householdId: _householdId,
    revision: _revision,
    slot: _slot,
    originalDate: _originalDate,
    origin: _origin,
    seriesId: _seriesId,
    closed: _closed,
    ...facts
  } = plan;
  return facts;
}

/** The recurrence the oldest unresolved slot and those after it were first scheduled on. */
function originOf(plan: Doc<"billPlans">): Schedule {
  const facts = factsOf(plan);
  if (plan.origin) return { ...facts, ...plan.origin };
  const date = plan.originalDate;
  return date === undefined ? facts : { ...facts, date, month: date.slice(0, 7) || facts.month };
}

/**
 * The stored fields that keep original dates once `saved` has moved off `origin`.
 * Empty when the series still follows it, or the original schedule has ended.
 */
export function originFieldsFor(origin: Schedule | null, saved: Schedule) {
  if (!origin) return {};
  const { date, month, anchor, frequency, secondDay } = origin;
  if (
    date === saved.date &&
    month === saved.month &&
    anchor === saved.anchor &&
    frequency === saved.frequency &&
    secondDay === saved.secondDay
  )
    return {};
  return {
    origin: { date, month, anchor, frequency, ...(secondDay !== undefined && { secondDay }) },
    ...(date !== saved.date && { originalDate: date }),
  };
}

export async function exceptionsFor(ctx: QueryCtx, plan: Doc<"billPlans">) {
  const rows = await ctx.db
    .query("billExceptions")
    .withIndex("by_planId_and_slot", (q) => q.eq("planId", plan._id).gte("slot", plan.slot ?? 0))
    .take(MAX_EXCEPTIONS + 1);
  if (rows.length > MAX_EXCEPTIONS) throw Error("Too many exceptions");
  return rows;
}

/**
 * Unresolved occurrences, oldest first, up to `MAX_SLOT_OFFSET` past the oldest.
 * `series` is what the schedule says for the slot, `effective` applies its "this
 * only" override, and `originalDate` is where the slot was first scheduled, which
 * neither kind of edit moves. `origin` is that first schedule at the slot, or null
 * for slots it never reached.
 */
export function* occurrencesFrom(plan: Doc<"billPlans">, exceptions: readonly Exception[]) {
  const cursor = plan.slot ?? 0;
  const find = (at: number, kind: Exception["kind"]) =>
    exceptions.find((row) => row.slot === at && row.kind === kind);
  let series: Schedule = factsOf(plan);
  let origin: Schedule | null = originOf(plan);
  for (let slot = cursor; slot - cursor <= MAX_SLOT_OFFSET; slot++) {
    if (slot > cursor) {
      const next = find(slot, "following")?.facts ?? nextBill(series);
      if (!next) return;
      series = next;
      // Walked beside the series, so no later edit moves it.
      origin = origin && nextBill(origin);
    }
    const override = find(slot, "this");
    const originalDate = origin ? origin.date : series.date;
    yield { slot, series, effective: override?.facts ?? series, origin, originalDate, override };
  }
}

export function occurrenceAt(
  plan: Doc<"billPlans">,
  exceptions: readonly Exception[],
  slot: number,
) {
  const cursor = plan.slot ?? 0;
  if (!Number.isInteger(slot) || slot < cursor || slot - cursor > MAX_SLOT_OFFSET) return null;
  for (const occurrence of occurrencesFrom(plan, exceptions))
    if (occurrence.slot === slot) return occurrence;
  return null;
}

type Item = Doc<"billMigrationItems">;

/** The one-time review decisions of a household on the protected writer. */
export type Baseline = {
  plans: Map<string, Item>;
  /** Pending payments matched to a series, with the occurrence each one covers. */
  covered: Map<string, { item: Item; due: string; slot: number }[]>;
  paydays: Map<string, Item>;
  links: Map<string, Item>;
};

/** An occurrence a matched pending payment already accounts for. */
export type Covered = {
  pendingId: Doc<"billPending">["_id"];
  slot: number;
  originalDate: string;
  dueDate: string;
  name: string;
  amount: bigint;
};

/** Undated bills are only known to the month. */
const dueKey = (row: Schedule) => row.date || row.month;

/** The first occurrence due on or after `from`, or null when the series ends before it. */
function walk(series: Schedule, exceptions: readonly Exception[], slot: number, from: string) {
  for (let step = 0; step <= MAX_SLOT_OFFSET; step++) {
    if (dueKey(series) >= (series.date ? from : from.slice(0, 7))) return { series, slot };
    const next = followingFacts(exceptions, slot + 1) ?? nextBill(series);
    if (!next) return null;
    series = next;
    slot++;
  }
  throw Error("Too many occurrences before the verified start");
}

function followingFacts(exceptions: readonly Exception[], slot: number): Schedule | undefined {
  return exceptions.find((row) => row.kind === "following" && row.slot === slot)?.facts;
}

/** The schedule exactly as it was captured for review. Null for rows that are not plans. */
export function reviewedSchedule(item: Item): Schedule | null {
  if (!item.sourceFrequency || !item.sourceMonth || !item.sourceAnchor) return null;
  return {
    name: item.sourceName,
    notes: "",
    amount: item.sourceAmountCents,
    date: item.sourceDate,
    frequency: item.sourceFrequency as Schedule["frequency"],
    payday: false,
    month: item.sourceMonth,
    anchor: item.sourceAnchor,
    secondDay: item.sourceSecondDay,
  };
}

/** The first occurrence due on or after `from`, counted from the reviewed schedule. */
export function firstOccurrence(source: Schedule, from: string) {
  const found = walk(source, [], 0, from);
  return found && { slot: found.slot, due: dueKey(found.series) };
}

/** The occurrence due exactly on `date` (its month, when undated). Null if there is none. */
export function occurrenceOn(source: Schedule, date: string) {
  const found = firstOccurrence(source, date);
  return found && found.due === (source.date ? date : date.slice(0, 7)) ? found : null;
}

/** Null for legacy households and before activation: nothing is reinterpreted there. */
export async function baselineFor(
  ctx: QueryCtx,
  household: Doc<"households">,
): Promise<Baseline | null> {
  const rollout = await rolloutFor(ctx, household);
  if (rollout?.status !== "active" && rollout?.status !== "paused") return null;
  const baseline: Baseline = {
    plans: new Map(),
    covered: new Map(),
    paydays: new Map(),
    links: new Map(),
  };
  const matches: Item[] = [];
  for await (const item of ctx.db
    .query("billMigrationItems")
    .withIndex("by_householdId_and_classification", (q) =>
      q.eq("householdId", household._id).eq("classification", "provisional"),
    )) {
    if (!item.decisionId) continue;
    if (item.sourceKind === "plan") baseline.plans.set(item.sourceId, item);
    else if (item.sourceKind === "payday") baseline.paydays.set(item.sourceId, item);
    else if (item.sourceKind === "activity") baseline.links.set(item.sourceId, item);
    else if (item.matchedSeriesId && item.verifiedStartSlot && !item.excludedFromForecast)
      matches.push(item);
  }
  for (const item of matches) {
    const series = await ctx.db
      .query("billMigrationItems")
      .withIndex("by_householdId_and_sourceKind_and_sourceId", (q) =>
        q
          .eq("householdId", household._id)
          .eq("sourceKind", "plan")
          .eq("sourceId", item.matchedSeriesId!),
      )
      .unique();
    // Walked from the schedule as reviewed, so it names one occurrence however far the
    // series has since advanced. A date that names none covers nothing.
    const source = series && reviewedSchedule(series);
    const found = source && occurrenceOn(source, item.verifiedStartSlot!);
    if (!found) continue;
    const list = baseline.covered.get(item.matchedSeriesId!) ?? [];
    list.push({ item, due: found.due, slot: found.slot });
    list.sort((a, b) => a.due.localeCompare(b.due));
    baseline.covered.set(item.matchedSeriesId!, list);
  }
  return baseline;
}

/** A released payment covers nothing; a held or posted one does. */
async function paymentStands(ctx: QueryCtx, item: Item) {
  const id = ctx.db.normalizeId("billPending", item.sourceId);
  if (!id) return false;
  if (await ctx.db.get("billPending", id)) return true;
  const posted = await ctx.db
    .query("billActivity")
    .withIndex("by_householdId_and_pendingId_and_actionType", (q) =>
      q.eq("householdId", item.householdId).eq("pendingId", id).eq("actionType", "pending_post"),
    )
    .first();
  return posted !== null;
}

/**
 * The series as the forecast and the writer should see it, without touching the
 * stored row. Null when nothing of it is left to forecast. A reviewed start
 * applies only until the series is written again: the stored row then wins.
 */
export async function effectivePlan(ctx: QueryCtx, baseline: Baseline, plan: Doc<"billPlans">) {
  const exceptions = await exceptionsFor(ctx, plan);
  let series = factsOf(plan);
  let slot = plan.slot ?? 0;
  const item = baseline.plans.get(plan._id);
  if (item && item.sourceRevision === plan.revision) {
    if (item.excludedFromForecast && item.reimbursement !== true) return null;
    if (item.verifiedStartSlot) {
      const start = walk(series, exceptions, slot, item.verifiedStartSlot);
      // A start past the end of the series would hide what is owed, so it is ignored.
      if (start) ({ series, slot } = start);
    }
    if (item.reimbursement !== undefined) series = { ...series, reimbursement: item.reimbursement };
  }
  const covered: Covered[] = [];
  for (const match of baseline.covered.get(plan._id) ?? []) {
    // The slot too: a later edit can put another occurrence on the covered date.
    if (match.slot !== slot || match.due !== dueKey(series)) continue;
    if (!(await paymentStands(ctx, match.item))) continue;
    const override = exceptions.find((row) => row.kind === "this" && row.slot === slot);
    const { name, amount, date: dueDate } = override?.facts ?? series;
    covered.push({
      pendingId: ctx.db.normalizeId("billPending", match.item.sourceId)!,
      slot,
      originalDate: occurrenceAt(plan, exceptions, slot)?.originalDate ?? series.date,
      dueDate,
      name,
      amount,
    });
    const next = followingFacts(exceptions, slot + 1) ?? nextBill(series);
    if (!next) return null;
    series = { ...next, reimbursement: series.reimbursement };
    slot++;
  }
  const changed = slot !== (plan.slot ?? 0) || series.reimbursement !== plan.reimbursement;
  const at = changed ? occurrenceAt(plan, exceptions, slot) : null;
  const effective: Doc<"billPlans"> = changed
    ? {
        ...series,
        ...(at && originFieldsFor(at.origin, series)),
        ...(plan.seriesId && { seriesId: plan.seriesId }),
        _id: plan._id,
        _creationTime: plan._creationTime,
        householdId: plan.householdId,
        revision: plan.revision,
        slot,
      }
    : plan;
  return { plan: effective, covered, changed };
}
