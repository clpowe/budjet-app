/// <reference types="vite-plus/client" />

import { convexTest, type TestConvex } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

async function seedHouseholds(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", {
      identityKey: "test|owner",
      email: "owner@example.com",
      role: "owner",
      createdAt: 0,
    });
    const memberId = await ctx.db.insert("users", {
      identityKey: "test|member",
      email: "member@example.com",
      role: "member",
      createdAt: 0,
    });

    const otherOwnerId = await ctx.db.insert("users", {
      identityKey: "test|other",
      email: "other@example.com",
      role: "owner",
      createdAt: 0,
    });

    const householdId = await ctx.db.insert("households", {
      name: "Primary household",
      inviteCode: "PRIMARY",
      ownerId,
      allowanceCents: 5_500n,
      timeZone: "America/New_York",
      createdAt: 0,
    });

    const otherHouseholdId = await ctx.db.insert("households", {
      name: "Other household",
      inviteCode: "OTHER01",
      ownerId: otherOwnerId,
      allowanceCents: 5_500n,
      timeZone: "America/New_York",
      createdAt: 0,
    });

    await ctx.db.patch(ownerId, { householdId });
    await ctx.db.patch(memberId, { householdId });
    await ctx.db.patch(otherOwnerId, { householdId: otherHouseholdId });

    const cameraId = await ctx.db.insert("goals", {
      householdId,
      name: "Camera",
      estimatedCostCents: 10_000n,
      priority: "high",
      notes: "",
      status: "saving",
      order: 0,
      createdBy: ownerId,
      updatedBy: ownerId,
      createdAt: 1,
      updatedAt: 1,
    });

    const tripId = await ctx.db.insert("goals", {
      householdId,
      name: "Trip",
      estimatedCostCents: 8_000n,
      priority: "low",
      notes: "",
      status: "saving",
      order: 1,
      createdBy: ownerId,
      updatedBy: ownerId,
      createdAt: 2,
      updatedAt: 2,
    });

    const otherGoalId = await ctx.db.insert("goals", {
      householdId: otherHouseholdId,
      name: "Other household item",
      estimatedCostCents: 5_000n,
      priority: "medium",
      notes: "",
      status: "idea",
      createdBy: otherOwnerId,
      updatedBy: otherOwnerId,
      createdAt: 3,
      updatedAt: 3,
    });

    for (let index = 0; index < 26; index += 1) {
      await ctx.db.insert("goals", {
        householdId,
        name: `Not now ${index}`,
        estimatedCostCents: 1_000n,
        priority: "low",
        notes: "",
        status: "on_hold",
        createdBy: ownerId,
        updatedBy: ownerId,
        createdAt: 10 + index,
        updatedAt: 10 + index,
      });
    }

    return {
      ownerId,
      memberId,
      householdId,
      cameraId,
      tripId,
      otherGoalId,
    };
  });
}

test("allows household members to edit items but blocks other households", async () => {
  const t = convexTest(schema, modules);
  const seeded = await seedHouseholds(t);
  const asMember = t.withIdentity({ tokenIdentifier: "test|member" });
  const asOther = t.withIdentity({ tokenIdentifier: "test|other" });

  const updated = await asMember.mutation(api.goals.update, {
    goalId: seeded.cameraId,
    name: "  Camera body  ",
    estimatedCostCents: 12_000n,
    priority: "medium",
    targetDate: null,
    notes: "  Updated by a household member  ",
  });

  expect(updated).toMatchObject({
    name: "Camera body",
    estimatedCostCents: 12_000n,
    priority: "medium",
    notes: "Updated by a household member",
    updatedBy: seeded.memberId,
  });
  expect(updated.targetDate).toBeUndefined();

  await expect(
    asOther.mutation(api.goals.update, {
      goalId: seeded.cameraId,
      name: "Hijacked",
      estimatedCostCents: 1n,
      priority: "low",
      targetDate: null,
      notes: "",
    }),
  ).rejects.toThrow("Goal not found");
});

test("rejects a stale reorder even when the active membership is unchanged", async () => {
  const t = convexTest(schema, modules);
  const { cameraId, tripId } = await seedHouseholds(t);
  const owner = t.withIdentity({ tokenIdentifier: "test|owner" });
  const member = t.withIdentity({ tokenIdentifier: "test|member" });
  const expectedGoalIds = (await member.query(api.goals.list)).active.map((item) => item._id);

  expect(
    await owner.mutation(api.goals.reorder, {
      expectedGoalIds,
      goalIds: [tripId, cameraId],
    }),
  ).toEqual({ success: true });
  expect(
    await member.mutation(api.goals.reorder, {
      expectedGoalIds,
      goalIds: expectedGoalIds,
    }),
  ).toEqual({ success: false });
  expect((await member.query(api.goals.list)).active.map((item) => item._id)).toEqual([
    tripId,
    cameraId,
  ]);
});

test("removes unpurchased goals and compacts the active queue", async () => {
  const t = convexTest(schema, modules);
  const seeded = await seedHouseholds(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  const idea = await asOwner.mutation(api.goals.create, {
    name: "Temporary idea",
    estimatedCostCents: 1_000n,
    priority: "low",
    notes: "",
  });
  await asOwner.mutation(api.goals.remove, { goalId: idea._id });
  expect(await t.run((ctx) => ctx.db.get("goals", idea._id))).toBeNull();

  await asOwner.mutation(api.goals.remove, { goalId: seeded.cameraId });
  const after = await asOwner.query(api.goals.list);
  expect(after.active.map((goal) => [goal._id, goal.order, goal.queuePosition])).toEqual([
    [seeded.tripId, 0, 1],
  ]);
});
