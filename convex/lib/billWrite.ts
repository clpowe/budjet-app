import type { Infer } from "convex/values";
import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { MAX_REQUEST_ID_LENGTH } from "../../shared/utils/bill-obligations";

/** Required once a household is on the new writer. */
export const protection = v.object({ requestId: v.string(), accountVersion: v.number() });

export type BillWrite = {
  /** True when the household uses the protected writer. */
  active: boolean;
  household: Doc<"households">;
  actorId: Doc<"users">["_id"];
  now: number;
  /** The account version this write produces. */
  version: number;
  request?: { requestId: string; fingerprint: string };
};

export async function rolloutFor(ctx: QueryCtx, household: Doc<"households">) {
  return await ctx.db
    .query("billRollouts")
    .withIndex("by_householdId", (q) => q.eq("householdId", household._id))
    .unique();
}

/** Stable across key order, so a retried request always matches itself. */
function fingerprintOf(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "bigint") return `${item}n`;
    if (item && typeof item === "object" && !Array.isArray(item))
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)));
    return item;
  });
}

/**
 * Opens a financial write. Returns null when this request already succeeded, so
 * the caller returns without writing. Throws when writes are blocked or stale.
 */
export async function beginWrite(
  ctx: MutationCtx,
  {
    household,
    user,
    account,
    operation,
    args,
    protect,
  }: {
    household: Doc<"households">;
    user: Doc<"users">;
    account: Doc<"billAccounts"> | null;
    operation: string;
    args: object;
    protect?: Infer<typeof protection>;
  },
): Promise<BillWrite | null> {
  let request: BillWrite["request"];
  if (protect) {
    const { requestId } = protect;
    if (!requestId || requestId.length > MAX_REQUEST_ID_LENGTH) throw Error("Invalid request ID");
    const fingerprint = fingerprintOf({ operation, userId: user._id, args });
    const earlier = await ctx.db
      .query("billRequests")
      .withIndex("by_householdId_and_requestId", (q) =>
        q.eq("householdId", household._id).eq("requestId", requestId),
      )
      .unique();
    if (earlier) {
      if (earlier.fingerprint !== fingerprint) throw Error("Request ID reused");
      return null;
    }
    request = { requestId, fingerprint };
  }
  const rollout = await rolloutFor(ctx, household);
  if (rollout && rollout.status !== "active") throw Error("Bill changes are paused");
  const active = rollout !== null;
  if (active && !protect) throw Error("Refresh to make this change");
  const version = account?.version ?? 0;
  if (protect && protect.accountVersion !== version) throw Error("Account changed");
  return {
    active,
    household,
    actorId: user._id,
    now: Date.now(),
    version: version + 1,
    request,
  };
}

/** Bumps the account version and remembers the request. Same transaction as the change. */
export async function finishWrite(
  ctx: MutationCtx,
  write: BillWrite,
  accountId: Doc<"billAccounts">["_id"],
) {
  await ctx.db.patch("billAccounts", accountId, { version: write.version });
  if (write.request)
    await ctx.db.insert("billRequests", {
      ...write.request,
      householdId: write.household._id,
      accountVersion: write.version,
      recordedAt: write.now,
    });
}

type Audit = Pick<
  Doc<"billActivity">,
  | "actionType"
  | "impact"
  | "faceAmount"
  | "planId"
  | "slot"
  | "originalDate"
  | "dueDate"
  | "scope"
  | "originalId"
  | "pendingId"
  | "snapshot"
  | "occurrence"
>;
type Entry = Pick<
  Doc<"billActivity">,
  "name" | "notes" | "amount" | "date" | "included" | "paydayKey" | "revision"
>;

/** Appends activity. Legacy households keep the exact legacy row shape. */
export async function appendActivity(
  ctx: MutationCtx,
  write: BillWrite,
  entry: Entry,
  audit: Audit,
) {
  return await ctx.db.insert("billActivity", {
    ...entry,
    householdId: write.household._id,
    ...(write.active && {
      ...audit,
      actorId: write.actorId,
      recordedAt: write.now,
      accountVersion: write.version,
      requestId: write.request?.requestId,
    }),
  });
}
