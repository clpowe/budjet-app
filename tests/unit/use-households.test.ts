import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { effectScope, nextTick, ref } from "vue";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { DEFAULT_HOUSEHOLD_TIME_ZONE } from "../../shared/utils/household-time-zone";

let householdRef = ref<Doc<"households"> | null | undefined>({
  name: "Rivera family",
  inviteCode: "ABC123",
} as Doc<"households">);
let membersRef = ref<Doc<"users">[]>([]);

const useConvexQueryMock = vi.fn();
const useConvexClientMock = vi.fn();
const useAuthGateMock = vi.fn();

vi.mock("#imports", () => ({
  useConvexQuery: (...args: unknown[]) => useConvexQueryMock(...args),
  useConvexClient: () => useConvexClientMock(),
  useAuthGate: () => useAuthGateMock(),
}));

let useHousehold: typeof import("../../app/composables/use-households").useHousehold;

describe("useHousehold", () => {
  beforeEach(async () => {
    vi.resetModules();
    householdRef = ref({
      name: "Rivera family",
      inviteCode: "ABC123",
    } as Doc<"households">);
    membersRef = ref([]);

    vi.stubGlobal("useState", (_key: string, initialize: () => unknown) => ref(initialize()));
    vi.stubGlobal("useConvexQuery", (...args: unknown[]) => useConvexQueryMock(...args));
    vi.stubGlobal("useConvexClient", () => useConvexClientMock());
    vi.stubGlobal("useAuthGate", () => useAuthGateMock());

    useConvexQueryMock.mockReset();
    useConvexClientMock.mockReset();
    useAuthGateMock.mockReset();

    useConvexQueryMock.mockImplementation(() => {
      const responses = [householdRef, membersRef];
      const index = (useConvexQueryMock.mock.calls.length - 1) % responses.length;
      return { data: responses[index] };
    });
    useConvexClientMock.mockReturnValue({ mutation: vi.fn() });
    useAuthGateMock.mockReturnValue({ invalidate: vi.fn() });

    ({ useHousehold } = await import("../../app/composables/use-households"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("subscribes to the household and its members with reactive Convex queries", () => {
    const household = useHousehold();

    expect(useConvexQueryMock).toHaveBeenNthCalledWith(1, api.households.getMyHousehold, {});
    expect(useConvexQueryMock).toHaveBeenNthCalledWith(2, api.households.listHouseholdMembers, {});
    expect(household.household).toBe(householdRef);
    expect(household.members).toBe(membersRef);
  });

  it("falls back to the default timezone while household data is loading or absent", async () => {
    householdRef.value = undefined;
    const { effectiveTimeZone } = useHousehold();

    expect(effectiveTimeZone.value).toBe(DEFAULT_HOUSEHOLD_TIME_ZONE);

    householdRef.value = null;
    await nextTick();
    expect(effectiveTimeZone.value).toBe(DEFAULT_HOUSEHOLD_TIME_ZONE);

    householdRef.value = {
      name: "Rivera family",
      inviteCode: "ABC123",
      timeZone: "America/Los_Angeles",
    } as Doc<"households">;
    await nextTick();
    expect(effectiveTimeZone.value).toBe("America/Los_Angeles");
  });

  it("switches reactively when a pending timezone reaches its effective timestamp", async () => {
    vi.useFakeTimers();
    const effectiveAt = Date.UTC(2026, 2, 9, 4);
    vi.setSystemTime(new Date(effectiveAt - 1_000));

    householdRef.value = {
      name: "Rivera family",
      inviteCode: "ABC123",
      timeZone: "America/New_York",
      pendingTimeZone: "Europe/London",
      pendingTimeZoneEffectiveAt: effectiveAt,
    } as Doc<"households">;

    const { effectiveTimeZone } = useHousehold();

    expect(effectiveTimeZone.value).toBe("America/New_York");

    vi.advanceTimersByTime(999);
    await nextTick();
    expect(effectiveTimeZone.value).toBe("America/New_York");

    vi.advanceTimersByTime(2);
    await nextTick();
    expect(effectiveTimeZone.value).toBe("Europe/London");
  });

  it("uses the pending timezone immediately when loaded at the exact boundary", () => {
    vi.useFakeTimers();
    const effectiveAt = Date.UTC(2026, 2, 9, 4);
    vi.setSystemTime(new Date(effectiveAt));

    householdRef.value = {
      name: "Rivera family",
      inviteCode: "ABC123",
      timeZone: "America/New_York",
      pendingTimeZone: "Europe/London",
      pendingTimeZoneEffectiveAt: effectiveAt,
    } as Doc<"households">;

    const { effectiveTimeZone } = useHousehold();

    expect(effectiveTimeZone.value).toBe("Europe/London");
  });

  it("cancels the earlier timer when pendingTimeZoneEffectiveAt changes", async () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 2, 9, 4);
    vi.setSystemTime(new Date(now));

    householdRef.value = {
      name: "Rivera family",
      inviteCode: "ABC123",
      timeZone: "America/New_York",
      pendingTimeZone: "Europe/London",
      pendingTimeZoneEffectiveAt: now + 10_000,
    } as Doc<"households">;

    const scope = effectScope();
    const result = scope.run(() => useHousehold());
    if (!result) throw new Error("Expected useHousehold to return inside effectScope");
    const { effectiveTimeZone } = result;
    expect(vi.getTimerCount()).toBe(1);

    householdRef.value = {
      ...householdRef.value,
      pendingTimeZoneEffectiveAt: now + 20_000,
    } as Doc<"households">;
    await nextTick();

    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(10_001);
    await nextTick();
    expect(effectiveTimeZone.value).toBe("America/New_York");

    vi.advanceTimersByTime(10_000);
    await nextTick();
    expect(effectiveTimeZone.value).toBe("Europe/London");
    expect(vi.getTimerCount()).toBe(0);
    scope.stop();
  });

  it("clears the pending timer when its effectScope stops", () => {
    vi.useFakeTimers();
    const now = Date.UTC(2026, 2, 9, 4);
    vi.setSystemTime(new Date(now));

    householdRef.value = {
      name: "Rivera family",
      inviteCode: "ABC123",
      timeZone: "America/New_York",
      pendingTimeZone: "Europe/London",
      pendingTimeZoneEffectiveAt: now + 10_000,
    } as Doc<"households">;

    const scope = effectScope();
    scope.run(() => useHousehold());
    expect(vi.getTimerCount()).toBe(1);

    scope.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});
