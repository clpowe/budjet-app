import {
  calculateDailyBudget,
  calculateLeftoverOffer,
  firstOfMonth,
  type BudgetDays,
  type DailyBudget,
  type LeftoverOffer,
} from "../../shared/utils/daily-budget";
import { addLocalDays, formatLocalDate, getLocalDateKey } from "../../shared/utils/local-date.ts";
import { assertPositiveCents, formatCents } from "../../shared/utils/money-cents";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getEffectiveTimeZone } from "../households";

/*
 * Reads the month's daily budget and yesterday's leftover offer, and records the
 * household's answer to that offer. The math lives in `shared/utils/daily-budget.ts`.
 */

type DatabaseCtx = MutationCtx | QueryCtx;

/** Rollups from the first of yesterday's month through today: at most 32 days. */
const MAX_LOADED_DAYS = 32;

export type LoadedDailyBudget = {
  timeZone: string;
  localDate: string;
  budget: DailyBudget;
  /** Null when there is nothing to offer or the household already answered for that day. */
  offer: LeftoverOffer | null;
  /** This month's rollups through today. */
  monthRollups: Doc<"dailyBudgetTotals">[];
};

export async function loadDailyBudget(
  ctx: DatabaseCtx,
  household: Doc<"households">,
  now: number,
): Promise<LoadedDailyBudget> {
  const timeZone = getEffectiveTimeZone(household, now);
  const localDate = getLocalDateKey(now, timeZone);
  const startLocalDate = firstOfMonth(addLocalDays(localDate, -1));
  const endExclusiveLocalDate = addLocalDays(localDate, 1);

  const [rollups, movedByDay] = await Promise.all([
    ctx.db
      .query("dailyBudgetTotals")
      .withIndex("by_household_and_local_date", (q) =>
        q
          .eq("householdId", household._id)
          .gte("localDate", startLocalDate)
          .lt("localDate", endExclusiveLocalDate),
      )
      .take(MAX_LOADED_DAYS + 1),
    sumLeftoverMovedByDay(ctx, household._id, startLocalDate, endExclusiveLocalDate),
  ]);

  if (rollups.length > MAX_LOADED_DAYS) {
    throw new Error("Daily budget rollups contain duplicate local dates");
  }

  const days: BudgetDays = {
    allowanceCents: household.allowanceCents,
    fromAllowanceByDay: new Map(
      rollups.map((rollup) => [
        rollup.localDate,
        rollup.totalSpentCents - rollup.spentFromSavingsCents,
      ]),
    ),
    movedByDay,
  };

  const offer = calculateLeftoverOffer(days, localDate);
  const decidedThrough = household.leftoverDecidedThroughLocalDate;
  const isAnswered =
    offer !== null && decidedThrough !== undefined && decidedThrough >= offer.localDate;
  const monthStart = firstOfMonth(localDate);

  return {
    timeZone,
    localDate,
    budget: calculateDailyBudget(days, localDate),
    offer: isAnswered ? null : offer,
    monthRollups: rollups.filter((rollup) => rollup.localDate >= monthStart),
  };
}

async function sumLeftoverMovedByDay(
  ctx: DatabaseCtx,
  householdId: Id<"households">,
  startLocalDate: string,
  endExclusiveLocalDate: string,
): Promise<Map<string, bigint>> {
  const byDay = new Map<string, bigint>();

  for await (const transfer of ctx.db
    .query("savingsTransfers")
    .withIndex("by_household_and_local_date", (q) =>
      q
        .eq("householdId", householdId)
        .gte("localDate", startLocalDate)
        .lt("localDate", endExclusiveLocalDate),
    )) {
    if (transfer.kind !== "budgetLeftover") continue;
    byDay.set(transfer.localDate, (byDay.get(transfer.localDate) ?? 0n) + transfer.amountCents);
  }

  return byDay;
}

async function requireOpenOffer(
  ctx: MutationCtx,
  household: Doc<"households">,
  forLocalDate: string,
  now: number,
): Promise<LeftoverOffer> {
  const { offer } = await loadDailyBudget(ctx, household, now);

  if (!offer || offer.localDate !== forLocalDate) {
    throw new Error("This leftover offer is no longer open");
  }

  return offer;
}

/** Moves up to yesterday's leftover into savings and closes the offer. */
export async function moveLeftoverToSavings(
  ctx: MutationCtx,
  {
    household,
    userId,
    forLocalDate,
    amountCents,
    now,
  }: {
    household: Doc<"households">;
    userId: Id<"users">;
    forLocalDate: string;
    amountCents: bigint;
    now: number;
  },
): Promise<Id<"savingsTransfers">> {
  assertPositiveCents(amountCents, "Amount to move");
  const offer = await requireOpenOffer(ctx, household, forLocalDate, now);

  if (amountCents > offer.amount) {
    throw new Error(`You can move at most ${formatCents(offer.amount)}`);
  }

  const transferId = await ctx.db.insert("savingsTransfers", {
    householdId: household._id,
    kind: "budgetLeftover",
    name: `Leftover from ${formatLocalDate(offer.localDate, { month: "short", day: "numeric" })}`,
    notes: "",
    amountCents,
    localDate: offer.localDate,
    createdBy: userId,
  });
  await ctx.db.patch("households", household._id, {
    leftoverDecidedThroughLocalDate: offer.localDate,
  });

  return transferId;
}

/** Leaves yesterday's leftover in the budget (or lets it go on the 1st) and closes the offer. */
export async function keepLeftoverInBudget(
  ctx: MutationCtx,
  {
    household,
    forLocalDate,
    now,
  }: { household: Doc<"households">; forLocalDate: string; now: number },
): Promise<void> {
  const offer = await requireOpenOffer(ctx, household, forLocalDate, now);

  await ctx.db.patch("households", household._id, {
    leftoverDecidedThroughLocalDate: offer.localDate,
  });
}
