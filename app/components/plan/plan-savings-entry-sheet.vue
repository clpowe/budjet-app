<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { formatCents } from "../../../shared/utils/money-cents";
import UiAppSheet from "../ui/app-sheet.vue";
import UiBlueprintFrame from "../ui/blueprint-frame.vue";
import UiSegmentedSwitcher from "../ui/segmented-switcher.vue";
import {
  centsToInputValue,
  parseDollarInput,
  usePlanActions,
  usePlanContext,
  type ManualSavingsKind,
  type SavingsEntry,
} from "../../composables/use-plan";

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    initialKind?: ManualSavingsKind;
    entry?: SavingsEntry | null;
    availableSavingsCents?: bigint;
  }>(),
  {
    initialKind: "deposit",
    entry: null,
    availableSavingsCents: () => 0n,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  saved: [];
  deleted: [];
}>();

const { todayLocalDate } = usePlanContext();
const { addSavingsEntry, updateSavingsEntry, deleteSavingsEntry } = usePlanActions();

const kind = ref<ManualSavingsKind>("deposit");
const amountInput = ref("");
const label = ref("");
const localDate = ref("");
const notes = ref("");
const errorMessage = ref("");
const isSubmitting = ref(false);
const confirmDelete = ref(false);

const isEditing = computed(() => Boolean(props.entry && props.entry.kind !== "purchase"));
const sheetTitle = computed(() => {
  if (isEditing.value) return "Edit savings entry";
  return kind.value === "deposit" ? "Add money to savings" : "Withdraw from savings";
});
const sheetEyebrow = computed(() =>
  isEditing.value ? "SAVINGS LEDGER" : kind.value === "deposit" ? "DEPOSIT / WINDFALL" : "WITHDRAW",
);

const kindOptions: { value: ManualSavingsKind; label: string }[] = [
  { value: "deposit", label: "Deposit / Windfall" },
  { value: "withdrawal", label: "Withdraw" },
];

function resetForm() {
  errorMessage.value = "";
  confirmDelete.value = false;
  if (props.entry && props.entry.kind !== "purchase") {
    kind.value = props.entry.kind;
    amountInput.value = centsToInputValue(
      props.entry.amountCents < 0n ? -props.entry.amountCents : props.entry.amountCents,
    );
    label.value = props.entry.label;
    localDate.value = props.entry.localDate;
    notes.value = props.entry.notes;
  } else {
    kind.value = props.initialKind;
    amountInput.value = "";
    label.value = "";
    localDate.value = todayLocalDate.value;
    notes.value = "";
  }
}

watch(
  () => [props.modelValue, props.entry, props.initialKind] as const,
  ([isOpen]) => {
    if (isOpen) {
      resetForm();
    }
  },
  { immediate: true },
);

const parsedAmountCents = computed(() => parseDollarInput(amountInput.value));

const previewBalance = computed(() => {
  const baseline =
    isEditing.value && props.entry
      ? props.availableSavingsCents - props.entry.amountCents
      : props.availableSavingsCents;
  const amount = parsedAmountCents.value ?? 0n;
  const delta = kind.value === "deposit" ? amount : -amount;
  const rawNext = baseline + delta;
  return {
    before: props.availableSavingsCents,
    rawNext,
    clampedNext: rawNext > 0n ? rawNext : 0n,
    exceedsPool: rawNext < 0n,
  };
});

async function onSubmit() {
  if (isSubmitting.value) return;
  errorMessage.value = "";

  const amountCents = parsedAmountCents.value;
  if (!amountCents) {
    errorMessage.value = "Enter a valid amount greater than $0.";
    return;
  }

  const trimmedLabel = label.value.trim();
  if (!trimmedLabel) {
    errorMessage.value =
      kind.value === "deposit" ? "Enter a source or label." : "Enter a reason or label.";
    return;
  }

  if (!localDate.value) {
    errorMessage.value = "Choose a date.";
    return;
  }

  isSubmitting.value = true;
  try {
    const result =
      isEditing.value && props.entry
        ? await updateSavingsEntry({
            entryId: props.entry._id,
            kind: kind.value,
            label: trimmedLabel,
            notes: notes.value.trim(),
            amountCents,
            localDate: localDate.value,
          })
        : await addSavingsEntry({
            kind: kind.value,
            label: trimmedLabel,
            notes: notes.value.trim(),
            amountCents,
            localDate: localDate.value,
          });

    if (!result.success) {
      errorMessage.value = result.error;
      return;
    }

    emit("saved");
    emit("update:modelValue", false);
  } finally {
    isSubmitting.value = false;
  }
}

async function onDelete() {
  if (!props.entry || isSubmitting.value) return;
  if (!confirmDelete.value) {
    confirmDelete.value = true;
    return;
  }

  isSubmitting.value = true;
  errorMessage.value = "";
  try {
    const result = await deleteSavingsEntry({ entryId: props.entry._id });
    if (!result.success) {
      errorMessage.value = result.error;
      return;
    }

    emit("deleted");
    emit("update:modelValue", false);
  } finally {
    isSubmitting.value = false;
  }
}
</script>

<template>
  <UiAppSheet
    :model-value="modelValue"
    :eyebrow="sheetEyebrow"
    :title="sheetTitle"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <form class="entry-sheet c-stack" @submit.prevent="onSubmit">
      <UiSegmentedSwitcher
        :model-value="kind"
        :options="kindOptions"
        aria-label="Savings entry type"
        @update:model-value="kind = $event as ManualSavingsKind"
      />

      <UiBlueprintFrame strong compact class="entry-sheet__amount-frame">
        <div class="entry-sheet__amount-row">
          <span class="entry-sheet__currency u-mono" aria-hidden="true">$</span>
          <label for="plan-savings-amount" class="u-visually-hidden">Amount in dollars</label>
          <input
            id="plan-savings-amount"
            v-model="amountInput"
            class="entry-sheet__amount-input u-mono u-tabular"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            placeholder="0.00"
            required
          />
        </div>
        <div class="entry-sheet__preview u-overline u-tabular">
          <span class="u-muted">POOL AFTER ENTRY</span>
          <span
            :class="
              previewBalance.exceedsPool
                ? 'u-warning'
                : kind === 'deposit' && parsedAmountCents
                  ? 'u-payday'
                  : ''
            "
          >
            {{ formatCents(previewBalance.before) }} → {{ formatCents(previewBalance.clampedNext) }}
          </span>
        </div>
      </UiBlueprintFrame>

      <div class="c-field">
        <label for="plan-savings-label">Label</label>
        <input
          id="plan-savings-label"
          v-model="label"
          type="text"
          autocomplete="off"
          :placeholder="
            kind === 'deposit' ? 'e.g. Tax refund, Bonus, Transfer' : 'e.g. Emergency repair'
          "
          required
        />
      </div>

      <div class="c-field">
        <label for="plan-savings-date">Date</label>
        <input
          id="plan-savings-date"
          v-model="localDate"
          class="u-mono"
          type="date"
          :max="todayLocalDate"
          required
        />
      </div>

      <div class="c-field">
        <label for="plan-savings-notes">Notes (optional)</label>
        <textarea
          id="plan-savings-notes"
          v-model="notes"
          rows="2"
          placeholder="Context for your household ledger."
        />
      </div>

      <p v-if="previewBalance.exceedsPool" class="entry-sheet__note u-caption">
        This withdrawal exceeds the current balance. Available pool will display as $0.00.
      </p>

      <p v-if="errorMessage" class="entry-sheet__error" role="alert">
        {{ errorMessage }}
      </p>

      <div class="entry-sheet__actions c-stack">
        <button
          type="submit"
          class="btn"
          data-variant="primary"
          data-size="large"
          :disabled="isSubmitting"
        >
          {{
            isSubmitting
              ? "Saving…"
              : isEditing
                ? "Save entry"
                : kind === "deposit"
                  ? "Add deposit"
                  : "Record withdrawal"
          }}
        </button>

        <button
          v-if="isEditing"
          type="button"
          class="btn"
          data-variant="danger"
          data-size="large"
          :disabled="isSubmitting"
          @click="onDelete"
        >
          {{ confirmDelete ? "Tap again to delete entry" : "Delete entry" }}
        </button>
      </div>
    </form>
  </UiAppSheet>
</template>

<style scoped>
@layer blocks {
  .entry-sheet {
    --stack-space: var(--space-lg);
  }

  .entry-sheet__amount-frame {
    display: grid;
    gap: var(--space-md);
  }

  .entry-sheet__amount-row {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
  }

  .entry-sheet__currency {
    font-size: 1.75rem;
    font-weight: 600;
    color: var(--text-muted);
    line-height: 1;
  }

  .entry-sheet__amount-input {
    border: 0;
    background-color: transparent;
    padding: 4px 0;
    min-height: 48px;
    font-size: 2rem;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--text-primary);
  }

  .entry-sheet__amount-input:focus-visible {
    outline: 2px solid var(--text-accent);
    outline-offset: 2px;
  }

  .entry-sheet__preview {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    padding-top: var(--space-sm);
    border-top: 1px dashed var(--border-default);
    font-size: 0.625rem;
  }

  .entry-sheet__note {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-warning);
    border-radius: var(--radius-md);
    background-color: var(--bg-warning-soft);
    color: var(--text-warning);
  }

  .entry-sheet__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-caption);
  }

  .entry-sheet__actions {
    --stack-space: var(--space-sm);
  }
}
</style>
