import { type Doc, type Id } from "../../_generated/dataModel";
import { type MutationCtx, type QueryCtx } from "../../_generated/server";
import { type AmbiguityReason, type SourceKind } from "./shared";

function serializeFingerprint(payload: Record<string, unknown>): string {
  return JSON.stringify(payload, (_key, value: unknown) =>
    typeof value === "bigint" ? `${value}n` : value,
  );
}

export function fingerprintPlan(plan: Doc<"billPlans">): string {
  return serializeFingerprint({
    kind: "plan",
    name: plan.name,
    notes: plan.notes,
    amount: plan.amount,
    date: plan.date,
    frequency: plan.frequency,
    payday: plan.payday,
    month: plan.month,
    anchor: plan.anchor,
    secondDay: plan.secondDay ?? null,
    period: plan.period ?? null,
    reimbursement: plan.reimbursement ?? null,
    closed: plan.closed ?? false,
    revision: plan.revision,
  });
}

export function fingerprintPending(pending: Doc<"billPending">): string {
  return serializeFingerprint({
    kind: "pending",
    name: pending.name,
    date: pending.date,
    amount: pending.amount,
  });
}

export function fingerprintPayday(payday: Doc<"billPaydays">): string {
  return serializeFingerprint({
    kind: "payday",
    key: payday.key,
    date: payday.date,
    amount: payday.amount ?? null,
  });
}

export function fingerprintActivity(entry: Doc<"billActivity">): string {
  return serializeFingerprint({
    kind: "activity",
    name: entry.name,
    notes: entry.notes,
    amount: entry.amount,
    date: entry.date,
    paydayKey: entry.paydayKey ?? null,
    revision: entry.revision ?? null,
    included: entry.included,
  });
}

export function withStaleReason(reasons: AmbiguityReason[]): AmbiguityReason[] {
  return reasons.includes("stale_decision_source_changed")
    ? reasons
    : [...reasons, "stale_decision_source_changed"];
}

export async function loadLiveSource(
  ctx: QueryCtx | MutationCtx,
  householdId: Id<"households">,
  sourceKind: SourceKind,
  sourceId: string,
): Promise<{ exists: boolean; fingerprint?: string; doc?: unknown }> {
  if (sourceKind === "plan") {
    const id = ctx.db.normalizeId("billPlans", sourceId);
    const doc = id ? await ctx.db.get("billPlans", id) : null;
    if (!doc || doc.householdId !== householdId) return { exists: false };
    return { exists: true, fingerprint: fingerprintPlan(doc), doc };
  }
  if (sourceKind === "pending") {
    const id = ctx.db.normalizeId("billPending", sourceId);
    const doc = id ? await ctx.db.get("billPending", id) : null;
    if (!doc || doc.householdId !== householdId) return { exists: false };
    return { exists: true, fingerprint: fingerprintPending(doc), doc };
  }
  if (sourceKind === "payday") {
    const id = ctx.db.normalizeId("billPaydays", sourceId);
    const doc = id ? await ctx.db.get("billPaydays", id) : null;
    if (!doc || doc.householdId !== householdId) return { exists: false };
    return { exists: true, fingerprint: fingerprintPayday(doc), doc };
  }
  const id = ctx.db.normalizeId("billActivity", sourceId);
  const doc = id ? await ctx.db.get("billActivity", id) : null;
  if (!doc || doc.householdId !== householdId) return { exists: false };
  return { exists: true, fingerprint: fingerprintActivity(doc), doc };
}

export function decisionMatchesSourceFingerprint(
  decision: Doc<"billMigrationReviewDecisions">,
  currentFingerprint: string,
): boolean {
  return (
    decision.sourceFingerprint !== undefined && decision.sourceFingerprint === currentFingerprint
  );
}
