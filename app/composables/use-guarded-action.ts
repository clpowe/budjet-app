import { computed, shallowRef, ref, type Ref } from "vue";
import type { ActionResult } from "./use-plan";

// Callers decide when an action is allowed, including which actions share a lock.
export function useGuardedAction<Operation = true>(error: Ref<string> = ref("")) {
  const pending = shallowRef<Operation>();
  const busy = computed(() => pending.value !== undefined);

  async function run(
    operation: Operation,
    action: () => Promise<void | ActionResult<unknown>>,
    failureMessage?: string,
  ): Promise<boolean> {
    pending.value = operation;
    error.value = "";
    try {
      const result = await action();
      if (result && !result.success) {
        error.value = result.error;
        return false;
      }
      return true;
    } catch (cause) {
      if (failureMessage === undefined) throw cause;
      error.value = failureMessage;
      return false;
    } finally {
      pending.value = undefined;
    }
  }

  return { pending, busy, error, run };
}
