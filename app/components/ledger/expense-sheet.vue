<script setup lang="ts">
import { computed, ref, shallowRef } from "vue";
import { api } from "../../../convex/_generated/api";
import type { Doc } from "../../../convex/_generated/dataModel";
import BlueprintFrame from "../ui/blueprint-frame.vue";
import StatusBadge from "../ui/status-badge.vue";
import AppSheet from "../ui/app-sheet.vue";
import { formatLocalDate, LOCAL_DATE_PATTERN } from "../../../shared/utils/local-date";
import { formatCents } from "../../../shared/utils/money-cents";

const props = defineProps<{
  today: string;
  monthStart: string;
  loaded: boolean;
  sums: Record<string, bigint>;
  limit: (date: string) => bigint;
  guard: ReturnType<typeof useGuardedAction<true>>;
}>();

const emit = defineEmits<{ saved: [localDate: string]; deleted: [id: string] }>();

const client = useConvexClient();
const connected = useConnected();
const { busy, error: failure, run } = props.guard;

const sheet = ref<InstanceType<typeof AppSheet>>();
const current = shallowRef<Doc<"expenses">>();
const amount = ref("");
const name = ref("");
const date = ref("");

const draftPreview = computed(() => {
  if (!props.loaded || !LOCAL_DATE_PATTERN.test(date.value)) return null;
  if (date.value.slice(0, 7) !== props.monthStart.slice(0, 7)) return null;
  const parsed = readAmount(amount.value);
  if (!parsed) return null;
  const existingOnDate = props.sums[date.value] ?? 0n;
  const currentCredit =
    current.value && current.value.localDate === date.value ? current.value.amountCents : 0n;
  const after = props.limit(date.value) - existingOnDate + currentCredit - parsed;
  if (after < 0n) {
    return { over: true, text: `OVER BY ${formatCents(-after)}` };
  }
  const suffix =
    date.value === props.today
      ? "TODAY"
      : formatLocalDate(date.value, { month: "short", day: "numeric" }).toUpperCase();
  return { over: false, text: `LEAVES ${formatCents(after)} FOR ${suffix}` };
});

defineExpose({
  open(entry: Doc<"expenses"> | undefined, newDate: string) {
    current.value = entry;
    amount.value = entry ? formatSignedFixedInput(entry.amountCents) : "";
    name.value = entry?.name ?? "";
    date.value = entry?.localDate ?? newDate;
    failure.value = "";
    sheet.value?.open();
  },
  isOpen: () => Boolean(sheet.value?.el?.open),
});

async function write(action: "save" | "remove") {
  if (!connected.value || busy.value) return;
  const entry = current.value;
  const done = await run(
    true,
    async () => {
      if (action === "remove" && entry) {
        await client.mutation(api.expenses.toggleRemoval, { expenseId: entry._id, undo: false });
      } else if (action === "save") {
        const amountCents = readAmount(amount.value);
        if (!amountCents) {
          failure.value = "Enter an amount greater than zero with up to two decimal places.";
          return;
        }
        const fields = {
          amountCents,
          name: name.value.trim(),
          localDate: date.value,
          notes: entry?.notes ?? "",
        };
        if (entry)
          await client.mutation(api.expenses.updateExpense, { ...fields, expenseId: entry._id });
        else await client.mutation(api.expenses.createExpense, fields);
        emit("saved", fields.localDate);
      }
      sheet.value?.close();
    },
    "Couldn’t save changes. Check the date and try again.",
  );
  if (done && action === "remove" && entry) emit("deleted", entry._id);
}
</script>

<template>
  <AppSheet
    ref="sheet"
    :eyebrow="current ? 'EDIT ENTRY' : 'NEW ENTRY'"
    :title="current ? 'Edit expense' : 'Add expense'"
    cancel-label="Cancel"
    @cancel="busy && $event.preventDefault()"
  >
    <form class="sheet-form" @submit.prevent="write('save')">
      <BlueprintFrame compact class="sheet-amount">
        <label for="expense-amount" class="sheet-amount__label u-overline">Amount</label>
        <div class="sheet-amount__control">
          <span class="sheet-amount__prefix u-mono" aria-hidden="true">$</span>
          <input
            id="expense-amount"
            v-model="amount"
            aria-label="Amount in dollars"
            class="amount u-mono u-tabular"
            autofocus
            required
            inputmode="decimal"
            placeholder="0.00"
          />
        </div>
        <p
          v-if="draftPreview"
          class="sheet-amount__preview u-overline u-tabular"
          :class="draftPreview.over ? 'is-over' : 'is-under'"
        >
          {{ draftPreview.text }}
        </p>
      </BlueprintFrame>

      <div class="c-field">
        <div class="sheet-field__head">
          <label for="expense-description">Description</label>
          <span class="u-overline u-muted">Optional</span>
        </div>
        <input
          id="expense-description"
          v-model="name"
          aria-label="Description"
          placeholder="Sweetgreen harvest bowl"
        />
      </div>

      <div class="c-field">
        <div class="sheet-field__head">
          <label for="expense-date">Date</label>
          <StatusBadge v-if="date === today" tone="payday" label="TODAY" />
        </div>
        <input id="expense-date" v-model="date" type="date" required :max="today" />
      </div>

      <p v-if="failure || !connected" role="alert" class="sheet-form__alert">
        {{ connected ? failure : "Reconnect to save changes." }}
      </p>

      <div class="sheet-form__actions">
        <button
          type="submit"
          class="btn"
          data-variant="primary"
          data-size="large"
          :disabled="!connected || busy"
        >
          {{ busy ? "Saving…" : current ? "Save changes" : "Save expense" }}
        </button>
        <button
          v-if="current"
          type="button"
          class="btn"
          data-variant="danger"
          data-size="large"
          :disabled="!connected || busy"
          @click="write('remove')"
        >
          Delete expense
        </button>
      </div>
    </form>
  </AppSheet>
</template>

<style scoped>
@layer blocks {
  /* Add / Edit Expense Sheet Form */
  .sheet-form {
    display: grid;
    gap: var(--space-lg);
    min-width: 0;
  }

  .sheet-amount {
    display: grid;
    justify-items: center;
    gap: var(--space-sm);
    text-align: center;
  }

  .sheet-amount__label {
    color: var(--text-muted);
  }

  .sheet-amount__control {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-xs);
    width: 100%;
  }

  .sheet-amount__prefix {
    font-size: 1.75rem;
    font-weight: 600;
    color: var(--text-muted);
    line-height: 1;
  }

  .amount {
    width: min(100%, 10ch);
    min-height: 52px;
    padding: 4px 8px;
    border: 0;
    border-bottom: 1px solid var(--border-default);
    border-radius: 0;
    background-color: transparent;
    font-size: var(--text-display-compact);
    font-weight: 700;
    letter-spacing: -0.03em;
    text-align: center;
    color: var(--text-primary);
  }

  .amount:hover {
    border-color: var(--border-ink);
  }

  .amount:focus-visible {
    outline: 2px solid var(--text-accent);
    outline-offset: 2px;
    border-color: var(--border-ink);
  }

  .sheet-amount__preview {
    margin: 0;
    padding: 4px 10px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    font-size: 0.625rem;
    letter-spacing: 0.08em;
  }

  .sheet-amount__preview.is-under {
    background-color: var(--bg-accent-soft);
    border-color: var(--text-accent);
    color: var(--text-accent);
  }

  .sheet-amount__preview.is-over {
    background-color: var(--bg-danger-soft);
    border-color: var(--border-danger);
    color: var(--text-danger);
  }

  .sheet-field__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .sheet-form__alert {
    margin: 0;
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-body);
  }

  .sheet-form__actions {
    display: grid;
    gap: var(--space-sm);
  }
}
</style>
