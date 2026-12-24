import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { nextTick, ref } from "vue";
import type { Doc } from "../../convex/_generated/dataModel";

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
});
