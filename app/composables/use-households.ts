import { api } from "../../convex/_generated/api";
import { getEffectiveTimeZone } from "../../shared/utils/household-time-zone";
import { computed, watch } from "vue";

const getErrorMessage = (error: unknown) => {
  return error instanceof Error ? error.message : "An unexpected error occurred";
};

export const useHousehold = () => {
  const convex = useConvexClient();
  const authGate = useAuthGate();
  const timeZoneNow = useState<number>("household-time-zone-now", () => Date.now());
  const { data: household } = useConvexQuery(api.households.getMyHousehold, {});
  const { data: members } = useConvexQuery(api.households.listHouseholdMembers, {});

  watch(
    () => household.value?.pendingTimeZoneEffectiveAt,
    (effectiveAt) => {
      timeZoneNow.value = Date.now();

      if (typeof effectiveAt !== "number" || effectiveAt <= timeZoneNow.value) {
        return;
      }

      setTimeout(
        () => {
          timeZoneNow.value = Date.now();
        },
        effectiveAt - timeZoneNow.value + 1,
      );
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

  const createHousehold = async (name: string, allowanceCents?: bigint) => {
    try {
      await syncUser();

      const householdId = await convex.mutation(api.households.createHousehold, {
        name,
        ...(allowanceCents !== undefined ? { allowanceCents } : {}),
      });

      authGate.invalidate();

      return { success: true, householdId };
    } catch (error: unknown) {
      return { success: false, error: getErrorMessage(error) };
    }
  };

  const joinHousehold = async (inviteCode: string) => {
    try {
      await syncUser();

      const householdId = await convex.mutation(api.households.joinHousehold, {
        inviteCode,
      });

      authGate.invalidate();

      return { success: true, householdId };
    } catch (error: unknown) {
      return { success: false, error: getErrorMessage(error) };
    }
  };

  const leaveHousehold = async () => {
    try {
      await convex.mutation(api.households.leaveHousehold, {});

      authGate.invalidate();
      return { success: true };
    } catch (error: unknown) {
      return {
        success: false,
        error: getErrorMessage(error),
      };
    }
  };

  const updateTimeZone = async (timeZone: string) => {
    try {
      const result = await convex.mutation(api.households.updateTimeZone, {
        timeZone,
      });

      return { success: true as const, ...result };
    } catch (error: unknown) {
      return { success: false as const, error: getErrorMessage(error) };
    }
  };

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
