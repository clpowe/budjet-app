<script setup lang="ts">
import type { FunctionReturnType } from "convex/server";
import type { api } from "@generated/api";
import { formatCents } from "~~/shared/utils/money-cents";

const props = defineProps<{
  summary?: FunctionReturnType<typeof api.budget.getHomeSummary>;
  summaryError: boolean;
}>();

const spending = computed(() => props.summary?.spending.monthToDate);
const allowanceShare = computed(() => {
  if (!spending.value || spending.value.total <= 0n) return 0;
  return Number((spending.value.fromAllowance * 10000n) / spending.value.total) / 100;
});
</script>

<template>
  <section class="month-card" aria-labelledby="month-breakdown-heading">
    <header>
      <h2 id="month-breakdown-heading">Spending breakdown</h2>
      <NuxtLink to="/spending">View transactions</NuxtLink>
    </header>
    <p v-if="summaryError" role="alert">Couldn’t load this month’s spending.</p>
    <p v-else-if="!spending" role="status">Loading spending…</p>
    <p v-else-if="spending.total === 0n">No spending this month yet.</p>
    <template v-else>
      <div
        class="breakdown-bar"
        aria-hidden="true"
        :style="{ '--allowance-share': `${allowanceShare}%` }"
      />
      <dl>
        <div>
          <dt>From allowance</dt>
          <dd>{{ formatCents(spending.fromAllowance) }}</dd>
        </div>
        <div>
          <dt>From savings</dt>
          <dd>{{ formatCents(spending.fromSavings) }}</dd>
        </div>
      </dl>
    </template>
  </section>
</template>

<style scoped>
.month-card {
  display: grid;
  gap: 1rem;
  padding: 1rem;
  border: 1px solid var(--color-border);
  border-radius: 1rem;
  background: white;
}
header,
dl {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 0.75rem;
  flex-wrap: wrap;
}
h2 {
  font-size: 1.125rem;
}
dl,
dd {
  margin: 0;
}
dd {
  font-weight: 700;
}
.breakdown-bar {
  height: 0.75rem;
  border-radius: 1rem;
  background: linear-gradient(to right, var(--color-text) var(--allowance-share), #aaa 0);
}
</style>
