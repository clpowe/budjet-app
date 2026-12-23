import { api } from "../../convex/_generated/api";
import { getEffectiveTimeZone } from "../../shared/utils/household-time-zone";
import { computed, watch } from "vue";

const getErrorMessage = (error: unknown) => {
  return error instanceof Error ? error.message : "An unexpected error occurred";
};

type AttemptResult<T extends object> = ({ success: true } & T) | { success: false; error: string };

const attempt = async <T extends object>(action: () => Promise<T>): Promise<AttemptResult<T>> => {
  try {
    return { success: true, ...(await action()) };
  } catch (error: unknown) {
    return { success: false, error: getErrorMessage(error) };
  }
};

export const useHousehold = () => {
  const convex = useConvexClient();
  const authGate = useAuthGate();
  const timeZoneNow = useState<number>("household-time-zone-now", () => Date.now());
  const { data: household } = useConvexQuery(api.households.getMyHousehold, {});
  const { data: members } = useConvexQuery(api.households.listHouseholdMembers, {});

  watch(
    () => household.value?.pendingTimeZoneEffectiveAt,
    (effectiveAt, _previous, onCleanup) => {
      timeZoneNow.value = Date.now();

      if (typeof effectiveAt !== "number" || effectiveAt <= timeZoneNow.value) {
        return;
      }

      const timer = setTimeout(
        () => {
          timeZoneNow.value = Date.now();
        },
        effectiveAt - timeZoneNow.value + 1,
      );

      onCleanup(() => clearTimeout(timer));
    },
    { immediate: true },
  );

  const effectiveTimeZone = computed(() =>
    getEffectiveTimeZone(household.value, timeZoneNow.value),
  );

  // Sync user with Convex when they sign in
  const syncUser = async () => {
    return await convex.mutation(api.users.syncUser, {});
  };

  const createHousehold = (name: string, allowanceCents?: bigint) =>
    attempt(async () => {
      await syncUser();

      const householdId = await convex.mutation(api.households.createHousehold, {
        name,
        ...(allowanceCents !== undefined ? { allowanceCents } : {}),
      });

      authGate.invalidate();

      return { householdId };
    });

  const joinHousehold = (inviteCode: string) =>
    attempt(async () => {
      await syncUser();

      const householdId = await convex.mutation(api.households.joinHousehold, {
        inviteCode,
      });

      authGate.invalidate();

      return { householdId };
    });

  const leaveHousehold = () =>
    attempt(async () => {
      await convex.mutation(api.households.leaveHousehold, {});

      authGate.invalidate();

      return {};
    });

  const updateTimeZone = (timeZone: string) =>
    attempt(() => convex.mutation(api.households.updateTimeZone, { timeZone }));

  return {
    household,
    members,
    effectiveTimeZone,
    createHousehold,
    joinHousehold,
    leaveHousehold,
    updateTimeZone,
    syncUser,
  };
};
