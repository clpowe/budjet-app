import { assertPositiveCents } from "../shared/utils/money-cents";
import { getLocalDateKey, getLocalDayBounds } from "../shared/utils/local-date.ts";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { getEffectiveTimeZone } from "./households";
import {
  appendActiveGoal,
  loadActiveGoalQueue,
  projectActiveGoalAllocations,
  removeActiveGoal,
  reorderActiveGoals,
} from "./lib/active_goal_queue.ts";
import { requireHouseholdDoc, requireHouseholdMember } from "./lib/household_access";
import { readHouseholdSavingsSummary } from "./savings";
import schema from "./schema";

export const INACTIVE_GOALS_PAGE_SIZE = 25;

const goalFields = schema.tables.goals.validator.fields;

const goalPriorityValidator = goalFields.priority;
const goalStatusValidator = goalFields.status;

const inactiveGoalStatusValidator = v.union(
  v.literal("idea"),
  v.literal("on_hold"),
  v.literal("purchased"),
);

const goalValidator = schema.tables.goals.validator.extend({
  _id: v.id("goals"),
  _creationTime: v.number(),
});

const activeGoalWithAllocationValidator = goalValidator.extend({
  queuePosition: v.number(),
  allocatedCents: v.int64(),
  remainingCents: v.int64(),
  progressBasisPoints: v.number(),
});

const goalDetailValidator = goalValidator.extend({
  availableSavingsCents: v.int64(),
  queuePosition: v.union(v.number(), v.null()),
  allocatedCents: v.int64(),
  remainingCents: v.int64(),
  progressBasisPoints: v.number(),
  createdByName: v.union(v.string(), v.null()),
  purchasedByName: v.union(v.string(), v.null()),
});

const changeStatusResultValidator = v.object({
  kind: v.literal("updated"),
  item: goalValidator,
});

const purchaseResultValidator = v.object({
  status: v.literal("ok"),
  savingsEntryId: v.id("savingsEntries"),
  actualCostCents: v.int64(),
});

const undoPurchaseResultValidator = v.object({ status: v.literal("ok") });

function normalizeName(name: string): string {
  const normalizedName = name.trim();

  if (!normalizedName) {
    throw new Error("Goal name is required");
  }

  return normalizedName;
}

function normalizeNotes(notes: string): string {
  return notes.trim();
}

function assertFiniteTargetDate(targetDate: number | null): void {
  if (targetDate !== null && !Number.isFinite(targetDate)) {
    throw new Error("Target date must be finite");
  }
}

function assertInactivePageSize(numItems: number): void {
  if (numItems !== INACTIVE_GOALS_PAGE_SIZE) {
    throw new Error(`Inactive goal pages must contain ${INACTIVE_GOALS_PAGE_SIZE} items`);
  }
}

function validatePurchaseLocalDate(
  household: Doc<"households">,
  localDate: string,
  now: number,
): void {
  const timeZone = getEffectiveTimeZone(household, now);
  getLocalDayBounds(localDate, timeZone);

  if (localDate > getLocalDateKey(now, timeZone)) {
    throw new Error("Purchase date cannot be in the future");
  }
}

async function resolveDisplayName(
  ctx: QueryCtx,
  userId: Id<"users"> | undefined,
): Promise<string | null> {
  if (!userId) return null;
  const user = await ctx.db.get("users", userId);
  return user?.name ?? user?.email ?? null;
}

async function hydrateActualCost(ctx: QueryCtx, goal: Doc<"goals">): Promise<Doc<"goals">> {
  if (goal.status !== "purchased" || goal.actualCostCents !== undefined || !goal.savingsEntryId) {
    return goal;
  }

  const entry = await ctx.db.get("savingsEntries", goal.savingsEntryId);
  if (!entry || entry.householdId !== goal.householdId || entry.kind !== "purchase") {
    return goal;
  }

  return {
    ...goal,
    actualCostCents: -entry.amountCents,
  };
}

async function requireLinkedPurchase(
  ctx: MutationCtx,
  goalId: Id<"goals">,
  householdId: Id<"households">,
): Promise<{
  item: Doc<"goals">;
  entry: Doc<"savingsEntries">;
}> {
  const item = await requireHouseholdDoc(ctx, "goals", goalId, householdId, "Goal not found");

  if (item.status !== "purchased" || !item.savingsEntryId) {
    throw new Error("Goal does not have a linked purchase");
  }

  const entry = await ctx.db.get("savingsEntries", item.savingsEntryId);

  if (
    !entry ||
    entry.householdId !== householdId ||
    entry.kind !== "purchase" ||
    entry.goalId !== item._id
  ) {
    throw new Error("Linked purchase savings entry not found");
  }

  return { item, entry };
}

export const list = query({
  args: {},
  returns: v.object({
    availableSavingsCents: v.int64(),
    active: v.array(activeGoalWithAllocationValidator),
    ideas: v.array(goalValidator),
    onHold: v.array(goalValidator),
    purchased: v.array(goalValidator),
  }),
  handler: async (ctx) => {
    const { household } = await requireHouseholdMember(ctx);
    const householdId = household._id;

    const [summary, activeGoals, ideas, onHold, rawPurchased] = await Promise.all([
      readHouseholdSavingsSummary(ctx, householdId),
      loadActiveGoalQueue(ctx, householdId),
      ctx.db
        .query("goals")
        .withIndex("by_household_and_status", (q) =>
          q.eq("householdId", householdId).eq("status", "idea"),
        )
        .order("desc")
        .take(INACTIVE_GOALS_PAGE_SIZE),
      ctx.db
        .query("goals")
        .withIndex("by_household_and_status", (q) =>
          q.eq("householdId", householdId).eq("status", "on_hold"),
        )
        .order("desc")
        .take(INACTIVE_GOALS_PAGE_SIZE),
      ctx.db
        .query("goals")
        .withIndex("by_household_and_status", (q) =>
          q.eq("householdId", householdId).eq("status", "purchased"),
        )
        .order("desc")
        .take(INACTIVE_GOALS_PAGE_SIZE),
    ]);

    const allocations = projectActiveGoalAllocations(summary.availableSavingsCents, activeGoals);
    const purchased = await Promise.all(rawPurchased.map((goal) => hydrateActualCost(ctx, goal)));

    return {
      availableSavingsCents: summary.availableSavingsCents,
      active: allocations.map((allocation, index) => ({
        ...allocation.goal,
        queuePosition: index + 1,
        allocatedCents: allocation.allocatedCents,
        remainingCents: allocation.remainingCents,
        progressBasisPoints: allocation.progressBasisPoints,
      })),
      ideas,
      onHold,
      purchased,
    };
  },
});

export const getById = query({
  args: {
    goalId: v.id("goals"),
  },
  returns: goalDetailValidator,
  handler: async (ctx, args) => {
    const { household } = await requireHouseholdMember(ctx);
    const rawGoal = await requireHouseholdDoc(
      ctx,
      "goals",
      args.goalId,
      household._id,
      "Goal not found",
    );

    const [goal, summary, activeGoals, createdByName, purchasedByName] = await Promise.all([
      hydrateActualCost(ctx, rawGoal),
      readHouseholdSavingsSummary(ctx, household._id),
      loadActiveGoalQueue(ctx, household._id),
      resolveDisplayName(ctx, rawGoal.createdBy),
      resolveDisplayName(ctx, rawGoal.purchasedBy),
    ]);

    const availableSavingsCents = summary.availableSavingsCents;
    let queuePosition: number | null = null;
    let allocatedCents = 0n;
    let remainingCents = goal.estimatedCostCents;
    let progressBasisPoints = 0;

    if (goal.status === "saving") {
      const allocations = projectActiveGoalAllocations(availableSavingsCents, activeGoals);
      const index = allocations.findIndex((item) => item.goal._id === goal._id);
      if (index !== -1) {
        const allocation = allocations[index]!;
        queuePosition = index + 1;
        allocatedCents = allocation.allocatedCents;
        remainingCents = allocation.remainingCents;
        progressBasisPoints = allocation.progressBasisPoints;
      }
    }

    return {
      ...goal,
      availableSavingsCents,
      queuePosition,
      allocatedCents,
      remainingCents,
      progressBasisPoints,
      createdByName,
      purchasedByName,
    };
  },
});

export const listSection = query({
  args: {
    status: inactiveGoalStatusValidator,
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(goalValidator),
  handler: async (ctx, args) => {
    const { household } = await requireHouseholdMember(ctx);
    const householdId = household._id;

    assertInactivePageSize(args.paginationOpts.numItems);

    const result = await ctx.db
      .query("goals")
      .withIndex("by_household_and_status", (q) =>
        q.eq("householdId", householdId).eq("status", args.status),
      )
      .order("desc")
      .paginate(args.paginationOpts);

    if (args.status !== "purchased") {
      return result;
    }

    return {
      ...result,
      page: await Promise.all(result.page.map((goal) => hydrateActualCost(ctx, goal))),
    };
  },
});

export const create = mutation({
  args: {
    name: v.string(),
    estimatedCostCents: v.int64(),
    priority: goalPriorityValidator,
    targetDate: v.optional(v.number()),
    notes: v.string(),
  },
  returns: goalValidator,
  handler: async (ctx, args) => {
    const now = Date.now();
    const { user, household } = await requireHouseholdMember(ctx);

    assertPositiveCents(args.estimatedCostCents, "Estimated cost");

    if (args.targetDate !== undefined && !Number.isFinite(args.targetDate)) {
      throw new Error("Target date must be finite");
    }

    const goalId = await ctx.db.insert("goals", {
      householdId: household._id,
      name: normalizeName(args.name),
      estimatedCostCents: args.estimatedCostCents,
      priority: args.priority,
      ...(args.targetDate !== undefined ? { targetDate: args.targetDate } : {}),
      notes: normalizeNotes(args.notes),
      status: "idea",
      createdBy: user._id,
      updatedBy: user._id,
      createdAt: now,
      updatedAt: now,
    });

    const goal = await ctx.db.get("goals", goalId);

    if (!goal) {
      throw new Error("Failed to create goal");
    }

    return goal;
  },
});

export const update = mutation({
  args: {
    goalId: v.id("goals"),
    name: v.string(),
    estimatedCostCents: v.int64(),
    priority: goalPriorityValidator,
    targetDate: v.union(v.number(), v.null()),
    notes: v.string(),
  },
  returns: goalValidator,
  handler: async (ctx, args) => {
    const now = Date.now();
    const { user, household } = await requireHouseholdMember(ctx);

    const goal = await requireHouseholdDoc(
      ctx,
      "goals",
      args.goalId,
      household._id,
      "Goal not found",
    );

    if (goal.status === "purchased") {
      throw new Error("Bought items can only be changed through purchase actions");
    }

    assertPositiveCents(args.estimatedCostCents, "Estimated cost");
    assertFiniteTargetDate(args.targetDate);

    await ctx.db.patch("goals", goal._id, {
      name: normalizeName(args.name),
      estimatedCostCents: args.estimatedCostCents,
      priority: args.priority,
      targetDate: args.targetDate === null ? undefined : args.targetDate,
      notes: normalizeNotes(args.notes),
      updatedBy: user._id,
      updatedAt: now,
    });

    const updatedGoal = await ctx.db.get("goals", goal._id);

    if (!updatedGoal) {
      throw new Error("Goal disappeared during update");
    }

    return updatedGoal;
  },
});

export const changeStatus = mutation({
  args: {
    goalId: v.id("goals"),
    status: goalStatusValidator,
  },
  returns: changeStatusResultValidator,
  handler: async (ctx, args) => {
    const now = Date.now();
    const { user, household } = await requireHouseholdMember(ctx);

    const goal = await requireHouseholdDoc(
      ctx,
      "goals",
      args.goalId,
      household._id,
      "Goal not found",
    );

    if (goal.status === "purchased" || args.status === "purchased") {
      throw new Error("Bought items can only be changed through purchase actions");
    }

    if (args.status === "saving" && goal.status !== "saving") {
      await appendActiveGoal(ctx, {
        item: goal,
        actorId: user._id,
        now,
        queueFullErrorMessage:
          "Move an item to Considering or Not now before planning another purchase",
      });
    } else if (goal.status === "saving" && args.status !== "saving") {
      await removeActiveGoal(ctx, {
        item: goal,
        nextStatus: args.status,
        actorId: user._id,
        now,
      });
    } else if (goal.status !== args.status) {
      await ctx.db.patch("goals", goal._id, {
        status: args.status,
        order: undefined,
        updatedBy: user._id,
        updatedAt: now,
      });
    } else {
      await ctx.db.patch("goals", goal._id, {
        updatedBy: user._id,
        updatedAt: now,
      });
    }

    const updatedGoal = await ctx.db.get("goals", goal._id);

    if (!updatedGoal) {
      throw new Error("Goal disappeared during status change");
    }

    return {
      kind: "updated" as const,
      item: updatedGoal,
    };
  },
});

export const reorder = mutation({
  args: {
    goalIds: v.array(v.id("goals")),
    expectedGoalIds: v.array(v.id("goals")),
  },
  returns: v.object({ success: v.boolean() }),
  handler: async (ctx, args) => {
    const now = Date.now();
    const { user, household } = await requireHouseholdMember(ctx);

    const success = await reorderActiveGoals(ctx, {
      householdId: household._id,
      goalIds: args.goalIds,
      expectedGoalIds: args.expectedGoalIds,
      actorId: user._id,
      now,
    });

    return { success };
  },
});

export const remove = mutation({
  args: {
    goalId: v.id("goals"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const { user, household } = await requireHouseholdMember(ctx);
    const goal = await requireHouseholdDoc(
      ctx,
      "goals",
      args.goalId,
      household._id,
      "Goal not found",
    );

    if (goal.status === "purchased") {
      throw new Error("Bought items can only be changed through purchase actions");
    }

    if (goal.status === "saving") {
      await removeActiveGoal(ctx, {
        item: goal,
        nextStatus: "idea",
        actorId: user._id,
        now,
      });
    }

    await ctx.db.delete("goals", goal._id);
    return null;
  },
});

export const purchase = mutation({
  args: {
    goalId: v.id("goals"),
    actualAmountCents: v.int64(),
    localDate: v.string(),
  },
  returns: purchaseResultValidator,
  handler: async (ctx, args) => {
    const serverNow = Date.now();
    assertPositiveCents(args.actualAmountCents, "Actual amount");

    const { user, household } = await requireHouseholdMember(ctx);
    const goal = await requireHouseholdDoc(
      ctx,
      "goals",
      args.goalId,
      household._id,
      "Goal not found",
    );

    if (goal.status !== "saving") {
      throw new Error("Only goals being saved for can be purchased");
    }

    validatePurchaseLocalDate(household, args.localDate, serverNow);

    const savingsEntryId = await ctx.db.insert("savingsEntries", {
      householdId: household._id,
      label: goal.name,
      notes: goal.notes,
      amountCents: -args.actualAmountCents,
      kind: "purchase",
      localDate: args.localDate,
      goalId: goal._id,
      enteredBy: user._id,
      createdAt: serverNow,
    });

    await removeActiveGoal(ctx, {
      item: goal,
      nextStatus: "purchased",
      actorId: user._id,
      now: serverNow,
    });

    await ctx.db.patch("goals", goal._id, {
      purchasedBy: user._id,
      purchasedAt: serverNow,
      savingsEntryId,
      actualCostCents: args.actualAmountCents,
    });

    return {
      status: "ok" as const,
      savingsEntryId,
      actualCostCents: args.actualAmountCents,
    };
  },
});

export const correctPurchase = mutation({
  args: {
    goalId: v.id("goals"),
    actualAmountCents: v.int64(),
  },
  returns: purchaseResultValidator,
  handler: async (ctx, args) => {
    const serverNow = Date.now();
    assertPositiveCents(args.actualAmountCents, "Actual amount");

    const { user, household } = await requireHouseholdMember(ctx);
    const { item: goal, entry } = await requireLinkedPurchase(ctx, args.goalId, household._id);

    await ctx.db.patch("savingsEntries", entry._id, {
      amountCents: -args.actualAmountCents,
    });

    await ctx.db.patch("goals", goal._id, {
      actualCostCents: args.actualAmountCents,
      updatedBy: user._id,
      updatedAt: serverNow,
    });

    return {
      status: "ok" as const,
      savingsEntryId: entry._id,
      actualCostCents: args.actualAmountCents,
    };
  },
});

export const undoPurchase = mutation({
  args: {
    goalId: v.id("goals"),
  },
  returns: undoPurchaseResultValidator,
  handler: async (ctx, args) => {
    const serverNow = Date.now();
    const { user, household } = await requireHouseholdMember(ctx);
    const { item: goal, entry } = await requireLinkedPurchase(ctx, args.goalId, household._id);

    // Throws (rolling back the undo) when the active queue is full.
    await appendActiveGoal(ctx, {
      item: goal,
      actorId: user._id,
      now: serverNow,
      queueFullErrorMessage: "Move an item to Considering or Not now before undoing this purchase",
    });

    await ctx.db.delete("savingsEntries", entry._id);

    await ctx.db.patch("goals", goal._id, {
      purchasedBy: undefined,
      purchasedAt: undefined,
      savingsEntryId: undefined,
      actualCostCents: undefined,
    });

    return { status: "ok" as const };
  },
});
