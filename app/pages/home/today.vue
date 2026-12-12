<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { api } from "@generated/api";
import { formatCents } from "~~/shared/utils/money-cents";

const { currentDate } = useDate();
const { data: expenses, error } = useConvexQuery(
  api.expenses.listDailyExpenses,
  computed(() => ({ asOfTimestamp: currentDate.value.getTime() })),
);
const recentExpenses = computed(() => expenses.value?.slice(0, 3) ?? []);
const total = computed(() =>
  expenses.value?.reduce((sum, expense) => sum + expense.amountCents, 0n),
);
const inlineForm = useMediaQuery("(min-width: 45rem)");
</script>

<template>
  <div class="today">
    <section class="activity" aria-labelledby="today-heading">
      <header class="activity-header">
        <h2 id="today-heading">
          Today<span v-if="expenses">
            · {{ expenses.length }} {{ expenses.length === 1 ? "entry" : "entries" }}</span
          >
        </h2>
        <strong v-if="total !== undefined">{{ formatCents(total) }}</strong>
      </header>
      <p v-if="error" role="alert">Couldn’t load today’s expenses.</p>
      <p v-else-if="!expenses" role="status">Loading expenses…</p>
      <ul v-else-if="recentExpenses.length" class="activity-list" aria-label="Latest expenses">
        <li v-for="expense in recentExpenses" :key="expense._id">
          <div>
            <strong>{{ expense.name }}</strong>
            <span v-if="expense.fromSavingsCents"
              >{{ formatCents(expense.fromSavingsCents) }} from savings</span
            >
            <span v-else-if="expense.notes">{{ expense.notes }}</span>
          </div>
          <strong>{{ formatCents(expense.amountCents) }}</strong>
        </li>
      </ul>
      <p v-else>No expenses today yet.</p>
      <NuxtLink v-if="expenses && expenses.length > 3" to="/spending"
        >View all transactions</NuxtLink
      >
    </section>

    <section
      v-if="inlineForm"
      class="l-card card add-card"
      data-form-style="dashboard"
      aria-labelledby="add-spending-heading"
    >
      <h2 id="add-spending-heading">Add spending</h2>
      <ExpensesAdd />
    </section>
    <div v-else>
      <AppDialog title="Add spending" styled>
        <template #trigger="{ open }">
          <Button class="button add-trigger" data-variant="primary" @click="open"
            >+ Add spending</Button
          >
        </template>
        <template #default="{ close }">
          <ExpensesAdd @saved="close" />
        </template>
      </AppDialog>
    </div>
  </div>
</template>

<style scoped>
.today {
  display: grid;
  align-items: start;
  gap: 1.25rem;
}
.activity {
  display: grid;
  gap: 0.65rem;
  min-width: 0;
}
.activity-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.5rem;
}
h2 {
  font-size: 1.125rem;
}
.activity-list {
  display: grid;
  gap: 0.55rem;
  padding: 0;
  margin: 0;
  list-style: none;
}
.activity-list li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.85rem 1rem;
  border: 1px solid var(--color-border);
  border-radius: 0.85rem;
  background: white;
}
.activity-list li div {
  display: grid;
  overflow-wrap: anywhere;
  min-width: 0;
}
.activity-list li span {
  color: var(--color-muted);
  font-size: 0.85rem;
  white-space: pre-wrap;
}
.activity-list li > strong {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.add-card {
  --card-border: var(--color-text);
  --card-padding: 1rem;
}
.add-card :deep(:is(input, textarea)) {
  width: 100%;
}
.add-card :deep(textarea) {
  min-height: 3rem;
}
.add-trigger {
  width: 100%;
}
@container home-content (min-width: 45rem) {
  .today {
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  }
}
</style>
