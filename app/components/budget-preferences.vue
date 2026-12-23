<script setup lang="ts">
import { api } from "../../convex/_generated/api";
import { formatCompactMoney } from "../../shared/utils/money-cents";

const props = defineProps<{ cents: bigint }>();
const connected = useConnected();
const client = useConvexClient();

const input = ref("");
const feedback = ref("");
const isError = ref(false);
// Keep the previous feedback text visible while a retry is pending.
const { busy, run } = useGuardedAction(
  computed({
    get: () => (isError.value ? feedback.value : ""),
    set(message) {
      isError.value = Boolean(message);
      if (message) feedback.value = message;
    },
  }),
);

watch(
  () => props.cents,
  (value) => {
    input.value = formatSignedFixedInput(value);
  },
  { immediate: true },
);

const monthlyEstimate = computed(() => {
  const activeDaily = readAmount(input.value) ?? props.cents;
  return `${formatCompactMoney(activeDaily * 30n)} / MO`;
});

async function save() {
  const cents = readAmount(input.value);
  if (!cents) {
    isError.value = true;
    feedback.value = "Enter a positive amount with up to two decimal places.";
    return;
  }
  await run(
    true,
    async () => {
      await client.mutation(api.households.setDailyBudget, { cents });
      feedback.value = "Daily budget saved.";
    },
    "Couldn’t save. Try again.",
  );
}
</script>

<template>
  <UiBlueprintFrame as="form" strong guides class="budget-card c-stack" @submit.prevent="save">
    <div class="c-split budget-card__header">
      <span class="u-overline u-muted">Allowance · Daily budget</span>
      <span class="u-overline u-accent u-tabular u-nowrap">{{ monthlyEstimate }}</span>
    </div>

    <div class="budget-edit">
      <div class="budget-input">
        <span class="budget-input__affix u-mono u-muted" aria-hidden="true">$</span>
        <input
          v-model="input"
          class="budget-input__field u-tabular"
          inputmode="decimal"
          aria-label="Daily budget in dollars"
          @input="
            feedback = '';
            isError = false;
          "
        />
        <span class="budget-input__affix u-overline u-muted" aria-hidden="true">/ DAY</span>
      </div>

      <button
        type="submit"
        class="btn budget-edit__submit"
        data-variant="primary"
        :disabled="busy || !connected"
      >
        {{ busy ? "Saving…" : "Save" }}
      </button>
    </div>

    <p
      role="status"
      class="u-caption"
      :class="feedback ? (isError ? 'u-danger' : 'u-payday') : 'u-muted'"
    >
      {{ feedback || "Changes apply from today onward. Past days keep their original limit." }}
    </p>
  </UiBlueprintFrame>
</template>

<style scoped>
@layer blocks {
  .budget-card {
    --stack-space: var(--space-md);
    padding: var(--space-xl);
  }

  .budget-card__header {
    --split-space: var(--space-sm);
    align-items: baseline;
  }

  .budget-edit {
    display: grid;
    grid-template-columns: minmax(0, 1fr) max-content;
    gap: var(--space-sm);
    align-items: center;
  }

  .budget-input {
    display: flex;
    align-items: center;
    min-height: 44px;
    min-width: 0;
    padding-inline: var(--space-md);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-input);
    transition: border-color 120ms ease;
  }

  .budget-input:hover {
    border-color: var(--border-strong);
  }

  .budget-input:focus-within {
    border-color: var(--border-ink);
    outline: 2px solid var(--text-accent);
    outline-offset: 1px;
  }

  .budget-input__field {
    flex: 1 1 auto;
    border: 0;
    background: transparent;
    padding-inline: var(--space-sm);
    font-weight: 600;
  }

  .budget-input__field:hover,
  .budget-input__field:focus-visible {
    border: 0;
    outline: 0;
  }

  .budget-input__affix {
    flex-shrink: 0;
    white-space: nowrap;
  }

  .budget-edit__submit {
    min-height: 44px;
  }
}
</style>
