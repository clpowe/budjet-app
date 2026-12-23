/// <reference types="vite-plus/client" />

import { convexTest, type TestConvex } from "convex-test";
import { afterEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import {
  DEFAULT_HOUSEHOLD_TIME_ZONE,
  getEffectiveTimeZone,
} from "../shared/utils/household-time-zone";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

afterEach(() => {
  vi.useRealTimers();
});

async function seedHousehold(t: TestConvex<typeof schema>) {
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

    const householdId = await ctx.db.insert("households", {
      name: "Timezone household",
      inviteCode: "TZTEST",
      ownerId,
      allowanceCents: 5_500n,
      timeZone: "America/New_York",
      createdAt: 0,
    });

    await ctx.db.patch(ownerId, { householdId });
    await ctx.db.patch(memberId, { householdId });

    return { householdId, ownerId, memberId };
  });
}

test("switches to the pending timezone at the exact effective boundary and falls back to default", () => {
  const effectiveAt = Date.UTC(2026, 2, 9, 4);
  const settings = {
    timeZone: "America/New_York",
    pendingTimeZone: "Europe/London",
    pendingTimeZoneEffectiveAt: effectiveAt,
  };

  expect(getEffectiveTimeZone(settings, effectiveAt - 1)).toBe("America/New_York");
  expect(getEffectiveTimeZone(settings, effectiveAt)).toBe("Europe/London");
  expect(getEffectiveTimeZone(settings, effectiveAt + 1)).toBe("Europe/London");

  expect(
    getEffectiveTimeZone(
      {
        timeZone: "America/Chicago",
        pendingTimeZone: "Europe/London",
      },
      effectiveAt,
    ),
  ).toBe("America/Chicago");
  expect(getEffectiveTimeZone(undefined, effectiveAt)).toBe(DEFAULT_HOUSEHOLD_TIME_ZONE);
  expect(getEffectiveTimeZone(null, effectiveAt)).toBe(DEFAULT_HOUSEHOLD_TIME_ZONE);
});

test("defaults new households to America/New_York when timeZone is omitted", async () => {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await ctx.db.insert("users", {
      identityKey: "test|creator",
      email: "creator@example.com",
      role: "member",
      createdAt: 0,
    });
  });

  const asCreator = t.withIdentity({ tokenIdentifier: "test|creator" });
  const householdId = await asCreator.mutation(api.households.createHousehold, {
    name: "Default TZ household",
  });

  const household = await t.run(async (ctx) => await ctx.db.get(householdId));

  expect(household?.timeZone).toBe("America/New_York");
});

test("schedules an owner timezone change for the next current-zone midnight across DST", async () => {
  vi.useFakeTimers();
  // 2026-03-08 is US DST spring-forward in America/New_York (EDT, UTC-4), so 2026-03-09 00:00 local is 04:00 UTC.
  vi.setSystemTime(new Date(Date.UTC(2026, 2, 8, 15)));

  const t = convexTest(schema, modules);
  const seeded = await seedHousehold(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  const result = await asOwner.mutation(api.households.updateTimeZone, {
    timeZone: "Europe/London",
  });

  const expectedEffectiveAt = Date.UTC(2026, 2, 9, 4);

  expect(result).toEqual({
    currentTimeZone: "America/New_York",
    pendingTimeZone: "Europe/London",
    pendingTimeZoneEffectiveAt: expectedEffectiveAt,
  });

  const household = await t.run(async (ctx) => await ctx.db.get(seeded.householdId));

  expect(household).toMatchObject({
    timeZone: "America/New_York",
    pendingTimeZone: "Europe/London",
    pendingTimeZoneEffectiveAt: expectedEffectiveAt,
  });
});

test("rejects invalid zones and non-owner changes", async () => {
  const t = convexTest(schema, modules);
  await seedHousehold(t);

  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });
  const asMember = t.withIdentity({ tokenIdentifier: "test|member" });

  await expect(
    asOwner.mutation(api.households.updateTimeZone, {
      timeZone: "Not/A-Real-Timezone",
    }),
  ).rejects.toThrow("Invalid time zone");

  await expect(
    asMember.mutation(api.households.updateTimeZone, {
      timeZone: "Europe/London",
    }),
  ).rejects.toThrow("Only the household owner can change the budget timezone");
});

test("replaces a pending timezone without changing its established boundary", async () => {
  vi.useFakeTimers();

  const firstRequestAt = Date.UTC(2026, 2, 8, 15);
  vi.setSystemTime(new Date(firstRequestAt));

  const t = convexTest(schema, modules);
  const seeded = await seedHousehold(t);
  const asOwner = t.withIdentity({ tokenIdentifier: "test|owner" });

  const first = await asOwner.mutation(api.households.updateTimeZone, {
    timeZone: "Europe/London",
  });

  vi.setSystemTime(new Date(firstRequestAt + 60 * 60 * 1_000));

  const replacement = await asOwner.mutation(api.households.updateTimeZone, {
    timeZone: "Asia/Tokyo",
  });

  const expectedEffectiveAt = Date.UTC(2026, 2, 9, 4);

  expect(first.pendingTimeZoneEffectiveAt).toBe(expectedEffectiveAt);
  expect(replacement).toEqual({
    currentTimeZone: "America/New_York",
    pendingTimeZone: "Asia/Tokyo",
    pendingTimeZoneEffectiveAt: expectedEffectiveAt,
  });

  const household = await t.run(async (ctx) => await ctx.db.get(seeded.householdId));

  expect(household).toMatchObject({
    pendingTimeZone: "Asia/Tokyo",
    pendingTimeZoneEffectiveAt: expectedEffectiveAt,
  });

  // Once the established boundary arrives, a subsequent change schedules against the newly effective zone.
  vi.setSystemTime(new Date(expectedEffectiveAt));

  const nextChange = await asOwner.mutation(api.households.updateTimeZone, {
    timeZone: "America/Chicago",
  });

  // 2026-03-09 04:00 UTC is 2026-03-09 13:00 in Asia/Tokyo (UTC+9), so next midnight is 2026-03-09 15:00 UTC.
  expect(nextChange).toEqual({
    currentTimeZone: "Asia/Tokyo",
    pendingTimeZone: "America/Chicago",
    pendingTimeZoneEffectiveAt: Date.UTC(2026, 2, 9, 15),
  });
});
