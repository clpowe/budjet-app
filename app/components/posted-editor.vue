<script setup lang="ts">
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { formatCents } from "../../shared/utils/money-cents";
import { formatAbsoluteFixedInput, readAmount } from "../utils/money-input";
import MoneyDirectionSwitcher from "./money-direction-switcher.vue";
import UiAppSheet from "./ui/app-sheet.vue";

const props = defineProps<{
  today: string;
  /** Set on a reviewed household, whose writes must name the account version. */
  accountVersion?: number;
}>();
const protect = useBillWrites();
let seenVersion: number | undefined;
const emit = defineEmits<{ saved: [date: string] }>();
const client = useConvexClient();
const connected = useConnected();
const sheet = ref<InstanceType<typeof UiAppSheet>>();
const original = shallowRef<Doc<"billActivity">>();
const removing = ref(false);
const { busy, error, run } = useGuardedAction();
const name = ref("");
const notes = ref("");
const amount = ref("");
const incoming = ref(false);
const date = ref("");

const title = computed(() => (removing.value ? "Remove transaction?" : "Edit posted transaction"));

type Editable = Doc<"billActivity"> & {
  current?: { name: string; notes: string; amount: bigint; date: string };
};

function open(recorded: Editable) {
  seenVersion = props.accountVersion;
  // A corrected row is edited as it now reads.
  const item = { ...recorded, ...recorded.current };
  original.value = item;
  name.value = item.name;
  notes.value = item.notes;
  date.value = item.date;
  incoming.value = item.amount > 0n;
  amount.value = formatAbsoluteFixedInput(item.amount);
  removing.value = false;
  error.value = "";
  sheet.value?.open();
}
defineExpose({ open });

async function submit() {
  const item = original.value;
  if (!item || busy.value || !connected.value) return;
  const cents = readAmount(amount.value);
  if (!removing.value && (!cents || !name.value.trim())) {
    error.value = "Enter a name and an amount greater than zero.";
    return;
  }
  const changes =
    removing.value || !cents
      ? null
      : {
          name: name.value.trim(),
          notes: notes.value,
          date: date.value,
          amount: incoming.value ? cents : -cents,
        };
  await run(
    true,
    async () => {
      const args = { id: item._id, revision: item.revision ?? 0, changes };
      await client.mutation(api.bills.revisePosted, {
        ...args,
        ...protect(seenVersion, "revise", args),
      });
      sheet.value?.close();
      if (changes) emit("saved", changes.date);
    },
    "Couldn’t update this transaction. Reopen it to check for changes and try again.",
  );
}
</script>

<template>
  <UiAppSheet
    ref="sheet"
    eyebrow="Posted activity"
    :title="title"
    cancel-label="Close"
    @cancel="busy && $event.preventDefault()"
  >
    <form v-if="original" class="posted-editor c-stack" @submit.prevent="submit">
      <template v-if="removing">
        <div class="posted-editor__callout posted-editor__callout--danger c-stack">
          <p>
            Remove <strong>{{ original.name }}</strong> (<span class="u-tabular">{{
              formatCents(original.amount)
            }}</span
            >) from Activity?
          </p>
          <p v-if="!original.included">
            Your available balance will {{ original.amount < 0n ? "increase" : "decrease" }} by
            <strong class="u-tabular">{{
              formatCents(original.amount < 0n ? -original.amount : original.amount)
            }}</strong
            >.
          </p>
          <p v-if="original.paydayKey">This payday will be available to confirm again.</p>
        </div>
      </template>

      <template v-else>
        <MoneyDirectionSwitcher
          v-if="!original.included && !original.paydayKey"
          v-model:incoming="incoming"
          aria-label="Transaction type"
        />
        <label class="c-field">
          <span>Name</span>
          <input v-model="name" maxlength="100" required />
        </label>
        <label class="c-field">
          <span>Amount</span>
          <input
            v-model="amount"
            inputmode="decimal"
            required
            class="posted-editor__amount u-tabular"
          />
        </label>
        <label class="c-field">
          <span>Posting date</span>
          <input v-model="date" type="date" min="2000-01-01" :max="today" required />
        </label>
        <label class="c-field">
          <span>Notes</span>
          <input v-model="notes" maxlength="500" placeholder="Optional" />
        </label>
      </template>

      <p v-if="original.included" class="u-caption u-muted">
        Already included in the opening balance. Your balance won’t change.
      </p>
      <p v-else-if="!original.paydayKey" class="u-caption u-muted">
        Recurring schedules won’t change.
      </p>

      <p v-if="error || !connected" role="alert" class="posted-editor__error">
        {{ connected ? error : "Reconnect to update this transaction." }}
      </p>

      <div class="posted-editor__actions c-stack">
        <button
          class="btn"
          :data-variant="removing ? 'danger' : 'primary'"
          data-size="large"
          :disabled="busy || !connected"
        >
          {{ busy ? "Saving…" : removing ? "Confirm removal" : "Save changes" }}
        </button>
        <button
          type="button"
          class="btn"
          :data-variant="removing ? 'secondary' : 'danger'"
          data-size="large"
          :disabled="busy"
          @click="
            removing = !removing;
            error = '';
          "
        >
          {{ removing ? "Back" : "Remove transaction" }}
        </button>
      </div>
    </form>
  </UiAppSheet>
</template>

<style scoped>
@layer blocks {
  .posted-editor {
    --stack-space: var(--space-md);
  }

  .posted-editor__amount {
    font-family: var(--font-mono);
    font-size: 1.125rem;
    font-weight: 600;
  }

  .posted-editor__callout {
    --stack-space: var(--space-xs);
    padding: var(--space-md);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
  }

  .posted-editor__callout--danger {
    border-color: var(--border-danger);
    background-color: var(--bg-danger-soft);
  }

  .posted-editor__callout--danger p {
    color: var(--text-danger);
    font-size: var(--text-body);
  }

  .posted-editor__callout--danger strong {
    color: var(--text-danger);
  }

  .posted-editor__actions {
    --stack-space: var(--space-sm);
  }

  .posted-editor__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-body);
  }
}
</style>
