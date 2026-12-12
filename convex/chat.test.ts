/// <reference types="vite-plus/client" />

import { convexTest, type TestConvex } from "convex-test";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

// Owner has a profile name; member has none, so their name falls back to the email local part.
async function seedHousehold(t: TestConvex<typeof schema>, label: string) {
  return await t.run(async (ctx) => {
    const ownerId = await ctx.db.insert("users", {
      identityKey: `test|${label}-owner`,
      email: `${label}-owner@example.com`,
      name: `${label} Owner`,
      role: "owner",
      createdAt: 0,
    });

    const memberId = await ctx.db.insert("users", {
      identityKey: `test|${label}-member`,
      email: `${label}-member@example.com`,
      role: "member",
      createdAt: 0,
    });

    const householdId = await ctx.db.insert("households", {
      name: `${label} household`,
      inviteCode: label.toUpperCase(),
      ownerId,
      allowanceCents: 5_500n,
      timeZone: "America/New_York",
      createdAt: 0,
    });

    await ctx.db.patch("users", ownerId, { householdId });
    await ctx.db.patch("users", memberId, { householdId });

    return { householdId, ownerId, memberId };
  });
}

async function seedLoner(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    return await ctx.db.insert("users", {
      identityKey: "test|loner",
      email: "loner@example.com",
      role: "member",
      createdAt: 0,
    });
  });
}

function as(t: TestConvex<typeof schema>, identityKey: string) {
  return t.withIdentity({ tokenIdentifier: identityKey });
}

test("isolates households from each other", async () => {
  const t = convexTest(schema, modules);
  await seedHousehold(t, "alpha");
  await seedHousehold(t, "beta");

  await as(t, "test|alpha-owner").mutation(api.chat.send, { body: "Alpha only" });

  expect(await as(t, "test|beta-owner").query(api.chat.list, {})).toEqual([]);
});

test("joining shows prior history; leaving ends access while messages remain", async () => {
  const t = convexTest(schema, modules);
  await seedHousehold(t, "alpha");
  await seedLoner(t);

  await as(t, "test|alpha-member").mutation(api.chat.send, { body: "From member" });

  await as(t, "test|loner").mutation(api.households.joinHousehold, {
    inviteCode: "ALPHA",
  });
  expect(await as(t, "test|loner").query(api.chat.list, {})).toMatchObject([
    { body: "From member" },
  ]);

  await as(t, "test|alpha-member").mutation(api.households.leaveHousehold, {});
  expect(await as(t, "test|alpha-member").query(api.chat.list, {})).toEqual([]);
  expect(await as(t, "test|alpha-owner").query(api.chat.list, {})).toMatchObject([
    { body: "From member" },
  ]);
});
