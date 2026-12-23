<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { formatCents } from "../../../shared/utils/money-cents";
import UiAppSheet from "../ui/app-sheet.vue";
import UiBlueprintFrame from "../ui/blueprint-frame.vue";
import {
  centsToInputValue,
  formatCompactMoney,
  parseDollarInput,
  usePlanActions,
  usePlanContext,
  type GoalDoc,
} from "../../composables/use-plan";

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    goal: GoalDoc | null;
    availableSavingsCents: bigint;
    mode?: "purchase" | "correct";
  }>(),
  {
    mode: "purchase",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  saved: [];
}>();

const { todayLocalDate } = usePlanContext();
const { purchaseGoal, correctPurchase } = usePlanActions();

const amountInput = ref("");
const localDate = ref("");
const errorMessage = ref("");
const isSubmitting = ref(false);

const isCorrectMode = computed(() => props.mode === "correct");
const sheetEyebrow = computed(() => (isCorrectMode.value ? "CORRECT PURCHASE" : "RECORD PURCHASE"));
const sheetTitle = computed(() =>
  props.goal ? props.goal.name : isCorrectMode.value ? "Correct amount" : "Record purchase",
);

function resetForm() {
  errorMessage.value = "";
  localDate.value = todayLocalDate.value;
  if (!props.goal) {
    amountInput.value = "";
    return;
  }
  const initialCents =
    isCorrectMode.value && props.goal.actualCostCents !== undefined
      ? props.goal.actualCostCents
      : props.goal.estimatedCostCents;
  amountInput.value = centsToInputValue(initialCents);
}

watch(
  () => [props.modelValue, props.goal, props.mode] as const,
  ([isOpen]) => {
    if (isOpen) {
      resetForm();
    }
  },
  { immediate: true },
);

const parsedAmountCents = computed(() => parseDollarInput(amountInput.value));

const poolPreview = computed(() => {
  const current = props.availableSavingsCents;
  const amount = parsedAmountCents.value ?? 0n;
  const priorActual =
    isCorrectMode.value && props.goal?.actualCostCents !== undefined
      ? props.goal.actualCostCents
      : 0n;
  const baseline = isCorrectMode.value ? current + priorActual : current;
  const rawAfter = baseline - amount;
  return {
    before: current,
    after: rawAfter > 0n ? rawAfter : 0n,
    isShort: rawAfter < 0n,
  };
});

const submitLabel = computed(() => {
  if (isSubmitting.value) return "Saving…";
  const amount = parsedAmountCents.value;
  if (isCorrectMode.value) {
    return amount ? `Update to ${formatCompactMoney(amount)}` : "Update purchase";
  }
  return amount ? `Record ${formatCompactMoney(amount)} purchase` : "Record purchase";
});

async function onSubmit() {
  if (!props.goal || isSubmitting.value) return;
  errorMessage.value = "";

  const actualAmountCents = parsedAmountCents.value;
  if (!actualAmountCents) {
    errorMessage.value = "Enter a valid amount greater than $0.";
    return;
  }

  if (!isCorrectMode.value && !localDate.value) {
    errorMessage.value = "Choose the purchase date.";
    return;
  }

  isSubmitting.value = true;
  try {
    const result = isCorrectMode.value
      ? await correctPurchase({
          goalId: props.goal._id,
          actualAmountCents,
        })
      : await purchaseGoal({
          goalId: props.goal._id,
          actualAmountCents,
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
</script>

<template>
  <UiAppSheet
    :model-value="modelValue"
    :eyebrow="sheetEyebrow"
    :title="sheetTitle"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <form v-if="goal" class="purchase-sheet c-stack" @submit.prevent="onSubmit">
      <UiBlueprintFrame strong compact class="purchase-sheet__amount-frame">
        <span class="u-overline u-muted">ACTUAL AMOUNT</span>
        <div class="purchase-sheet__amount-row">
          <span class="purchase-sheet__currency u-mono" aria-hidden="true">$</span>
          <label for="plan-purchase-amount" class="u-visually-hidden">
            Actual purchase amount in dollars
          </label>
          <input
            id="plan-purchase-amount"
            v-model="amountInput"
            class="purchase-sheet__amount-input u-mono u-tabular"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            placeholder="0.00"
            required
          />
        </div>
      </UiBlueprintFrame>

      <div v-if="!isCorrectMode" class="c-field">
        <label for="plan-purchase-date">Purchase date</label>
        <input
          id="plan-purchase-date"
          v-model="localDate"
          class="u-mono"
          type="date"
          :max="todayLocalDate"
          required
        />
      </div>

      <section class="purchase-sheet__breakdown" aria-label="Funding breakdown preview">
        <div class="purchase-sheet__row">
          <span class="u-overline u-muted">ESTIMATED COST</span>
          <span class="u-mono u-tabular">{{ formatCents(goal.estimatedCostCents) }}</span>
        </div>
        <div class="purchase-sheet__row">
          <span class="u-overline u-muted">SAVINGS POOL BEFORE</span>
          <span class="u-mono u-tabular">{{ formatCents(poolPreview.before) }}</span>
        </div>
        <div class="purchase-sheet__row purchase-sheet__row--total">
          <span class="u-overline">SAVINGS POOL AFTER</span>
          <span class="u-mono u-tabular" :class="poolPreview.isShort ? 'u-warning' : 'u-payday'">
            {{ formatCents(poolPreview.after) }}
          </span>
        </div>
      </section>

      <p class="purchase-sheet__note u-caption u-muted">
        Deducts from your independent Savings ledger. Does not affect Today’s daily budget.
      </p>

      <p v-if="poolPreview.isShort" class="purchase-sheet__warning u-caption">
        This exceeds the available savings pool. The pool will read $0.00 until you deposit more.
      </p>

      <p v-if="errorMessage" class="purchase-sheet__error" role="alert">
        {{ errorMessage }}
      </p>

      <button
        type="submit"
        class="btn"
        data-variant="primary"
        data-size="large"
        :disabled="isSubmitting"
      >
        {{ submitLabel }}
      </button>
    </form>
  </UiAppSheet>
</template>

<style scoped>
@layer blocks {
  .purchase-sheet {
    --stack-space: var(--space-lg);
  }

  .purchase-sheet__amount-frame {
    display: grid;
    gap: var(--space-xs);
  }

  .purchase-sheet__amount-row {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
  }

  .purchase-sheet__currency {
    font-size: 1.75rem;
    font-weight: 600;
    color: var(--text-muted);
    line-height: 1;
  }

  .purchase-sheet__amount-input {
    border: 0;
    background-color: transparent;
    padding: 4px 0;
    min-height: 48px;
    font-size: 2rem;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--text-primary);
  }

  .purchase-sheet__breakdown {
    display: grid;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
  }

  .purchase-sheet__row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-md);
    padding: var(--space-md) var(--space-lg);
    font-size: var(--text-body);
    font-weight: 500;
  }

  .purchase-sheet__row + .purchase-sheet__row {
    border-top: 1px solid var(--border-subtle);
  }

  .purchase-sheet__row--total {
    background-color: var(--bg-surface);
    font-weight: 700;
    border-radius: 0 0 var(--radius-md) var(--radius-md);
  }

  .purchase-sheet__note {
    padding: var(--space-sm) var(--space-md);
    border-left: 2px solid var(--border-ink);
    background-color: var(--bg-subtle);
  }

  .purchase-sheet__warning {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-warning);
    border-radius: var(--radius-md);
    background-color: var(--bg-warning-soft);
    color: var(--text-warning);
  }

  .purchase-sheet__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-caption);
  }
}
</style>
