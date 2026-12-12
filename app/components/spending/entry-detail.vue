<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { formatLocalDate } from "~~/shared/utils/local-date";
import { formatCents } from "~~/shared/utils/money-cents";
import type { LedgerTransaction } from "../../utils/spending-ledger";

const props = defineProps<{
  transaction: LedgerTransaction;
  allowance?: bigint;
  timeZone: string;
  deleting: boolean;
  error?: string;
}>();
const emit = defineEmits<{ remove: [tx: LedgerTransaction]; updated: [] }>();

const expense = computed(() =>
  props.transaction.type === "expense" ? props.transaction : undefined,
);
const allowanceShare = computed(() => {
  if (!expense.value || !props.allowance || props.allowance <= 0n) return;
  return Number((expense.value.fromAllowance * 1000n) / props.allowance) / 10;
});
const recordedAt = computed(() =>
  new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: props.timeZone,
  }).format(props.transaction._creationTime),
);
</script>

<template>
  <header class="entry-heading">
    <div>
      <p class="entry-date">
        {{
          formatLocalDate(transaction.localDate, {
            weekday: "long",
            month: "long",
            day: "numeric",
            year: "numeric",
          })
        }}
      </p>
      <h1 class="dashboard-title">{{ transaction.name }}</h1>
    </div>
    <strong>{{ formatCents(transaction.amountCents) }}</strong>
  </header>

  <div class="entry-grid">
    <section class="l-card card" aria-label="Transaction details">
      <h2 class="dashboard-heading">Details</h2>
      <dl class="entry-fields">
        <div>
          <dt>Type</dt>
          <dd>
            {{
              expense
                ? expense.isGoalPurchase
                  ? "Goal purchase"
                  : "Expense"
                : "One-off transaction"
            }}
          </dd>
        </div>
        <div>
          <dt>Recorded</dt>
          <dd>{{ recordedAt }}</dd>
        </div>
        <div>
          <dt>Note</dt>
          <dd>{{ transaction.notes || "No note" }}</dd>
        </div>
      </dl>
      <div v-if="expense?.isGoalPurchase" class="entry-actions">
        <NuxtLink class="button" to="/plan">Manage in Plan</NuxtLink>
      </div>
      <div v-else class="entry-actions">
        <AppDialog v-if="expense" title="Edit expense" styled lazy>
          <template #trigger="{ open }">
            <Button class="button" data-variant="primary" :disabled="deleting" @click="open"
              >Edit expense</Button
            >
          </template>
          <template #default="{ close }">
            <ExpensesEdit
              :expense="expense"
              submit-label="Save changes"
              @updated="
                close();
                emit('updated');
              "
            />
          </template>
        </AppDialog>
        <Button
          class="button"
          :disabled="deleting"
          :aria-label="`Delete ${transaction.name}`"
          @click="emit('remove', transaction)"
          >{{ deleting ? "Deleting…" : "Delete" }}</Button
        >
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
    </section>

    <section v-if="expense" class="l-card card impact-card" aria-label="Funding impact">
      <h2 class="dashboard-heading">What {{ formatCents(transaction.amountCents) }} used</h2>
      <dl class="entry-fields">
        <div>
          <dt>From daily allowance</dt>
          <dd>{{ formatCents(expense.fromAllowance) }}</dd>
        </div>
        <div>
          <dt>From savings</dt>
          <dd>{{ formatCents(expense.fromSavingsCents) }}</dd>
        </div>
        <div v-if="allowanceShare !== undefined">
          <dt>Share of the current daily allowance</dt>
          <dd>{{ allowanceShare.toLocaleString("en-US", { maximumFractionDigits: 1 }) }}%</dd>
        </div>
      </dl>
    </section>
  </div>
</template>

<style scoped>
.entry-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.75rem;
}
.entry-heading h1 {
  overflow-wrap: anywhere;
}
.entry-heading > strong {
  font-size: clamp(2rem, 7cqi, 4rem);
  line-height: 1;
  letter-spacing: -0.04em;
}
.entry-date {
  color: var(--color-muted);
}
.entry-grid {
  display: grid;
  gap: 1rem;
  align-items: start;
}
.entry-fields {
  display: grid;
  margin: 0;
}
.entry-fields > div {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr);
  gap: 0.75rem;
  border-block-end: 1px solid #e6e6e6;
  padding-block: 0.65rem;
}
.entry-fields dt {
  color: var(--color-muted);
}
.entry-fields dd {
  margin: 0;
  text-align: end;
  font-weight: 650;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.entry-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.65rem;
}
.impact-card {
  border-color: var(--color-text);
}
@container spending (min-width: 42rem) {
  .entry-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
