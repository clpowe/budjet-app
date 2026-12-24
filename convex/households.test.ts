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
