<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  isObligationConflictError,
  type UndoBalanceChoice,
} from "../../../shared/utils/bill-obligations";
import { formatCents } from "../../../shared/utils/money-cents";
import { dateLabel, money } from "../../utils/bill-format";

const props = defineProps<{ activityId: Id<"billActivity">; today: string }>();
const emit = defineEmits<{ done: [] }>();

const client = useConvexClient();
const connected = useConnected();
const protect = useBillWrites();
const { data: preview, error: previewError } = useConvexQuery(
  api.bills.undoPreview,
  computed(() => ({ activityId: props.activityId })),
);
const choice = ref<UndoBalanceChoice | "">("");
const changed = ref(false);
const { busy, error, run } = useGuardedAction();

// Every amount shown is the server's. When it moves, the choice has to be made again.
watch(
  () => preview.value?.accountVersion,
  (_version, previous) => {
    if (previous === undefined || busy.value) return;
    choice.value = "";
    changed.value = true;
  },
);

const outcome = computed(() => {
  const value = preview.value;
  if (!value) return null;
  if (!value.checkpoint) return value.reverse;
  return choice.value === "keep" ? value.keep : choice.value === "reverse" ? value.reverse : null;
});

async function undo() {
  const value = preview.value;
  if (!value || !outcome.value || busy.value || !connected.value) return;
  const args = {
    activityId: props.activityId,
    ...(value.checkpoint && choice.value && { choice: choice.value }),
  };
  await run(true, async () => {
    try {
      await client.mutation(api.bills.undoObligation, {
        ...args,
        protect: protect(value.accountVersion, "undo", args).protect!,
      });
      emit("done");
    } catch (cause) {
      const message = isObligationConflictError(cause)
        ? "Someone changed the account. Check the updated amounts and try again."
        : "Couldn’t undo this entry. Nothing was changed.";
      return { success: false, error: message };
    }
  });
}
</script>

<template>
  <p v-if="previewError" role="alert" class="undo__note">
    This entry can’t be undone. It may already have been reversed.
  </p>
  <p v-else-if="preview === undefined" role="status" class="u-muted">Checking what would change…</p>
  <p v-else-if="!preview" role="alert" class="undo__note">Undo isn’t available right now.</p>
  <form v-else class="undo c-stack" @submit.prevent="undo">
    <p>
      <strong>{{ preview.occurrence.name }}</strong> ({{ formatCents(-preview.occurrence.amount) }},
      due {{ dateLabel(preview.occurrence.date, today) }}) will be owed again.
    </p>
    <p v-if="changed" role="alert" class="undo__note">
      The account changed. These are new amounts.
    </p>

    <fieldset v-if="preview.checkpoint" class="c-stack">
      <legend>
        The balance was corrected to {{ formatCents(preview.checkpoint.balance) }} on
        {{ dateLabel(preview.checkpoint.date, today) }}, after this entry.
      </legend>
      <label class="undo__choice">
        <input v-model="choice" type="radio" name="choice" value="keep" />
        <span>
          Keep current balance
          <small>Stays {{ formatCents(preview.keep!.balance) }}</small>
        </span>
      </label>
      <label class="undo__choice">
        <input v-model="choice" type="radio" name="choice" value="reverse" />
        <span>
          Reverse applied change
          <small>
            {{ money(preview.reverse.impact) }} → {{ formatCents(preview.reverse.balance) }}
          </small>
        </span>
      </label>
    </fieldset>
    <p v-else class="u-tabular">
      {{
        preview.applied
          ? `Balance ${formatCents(preview.balance)} → ${formatCents(preview.reverse.balance)}`
          : `Balance stays ${formatCents(preview.balance)}. This entry never changed it.`
      }}
    </p>

    <p v-if="error" role="alert" class="undo__note">{{ error }}</p>
    <button
      class="btn"
      data-variant="primary"
      data-size="large"
      :disabled="!outcome || busy || !connected"
    >
      {{ busy ? "Saving…" : "Undo" }}
    </button>
  </form>
</template>

<style scoped>
@layer blocks {
  .undo {
    --stack-space: var(--space-md);
  }

  .undo fieldset {
    --stack-space: var(--space-xs);
    margin: 0;
    padding: 0;
    border: 0;
  }

  .undo legend {
    margin-bottom: var(--space-sm);
    font-size: var(--text-body);
  }

  .undo__choice {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    min-height: 48px;
    padding: var(--space-xs) var(--space-sm);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    font-family: var(--font-body);
    font-size: var(--text-body);
    letter-spacing: 0;
    text-transform: none;
    color: var(--text-primary);
  }

  .undo__choice input {
    width: 20px;
    height: 20px;
    min-height: 20px;
    flex: none;
    accent-color: var(--bg-accent);
  }

  .undo__choice span {
    display: grid;
  }

  .undo__note {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-warning);
    border-radius: var(--radius-md);
    background-color: var(--bg-warning-soft);
    font-size: var(--text-body);
  }
}
</style>
