<script setup lang="ts">
import { formatCents } from "~~/shared/utils/money-cents";
import type { SpendingDay, SpendingFunding, SpendingPeriod } from "../../utils/spending-ledger";

const props = defineProps<{
  period: SpendingPeriod;
  days: SpendingDay[];
  today: string;
  totals: Omit<SpendingDay, "date">;
  allowance?: bigint;
  funding?: SpendingFunding;
}>();

const elapsed = computed(() => props.days.filter((day) => day.date <= props.today));
const average = computed(() => {
  if (!elapsed.value.length) return undefined;
  const total = elapsed.value.reduce(
    (sum, day) => sum + (props.funding ? day[props.funding] : day.total),
    0n,
  );
  return total / BigInt(elapsed.value.length);
});
const overAllowance = computed(() => {
  const allowance = props.allowance;
  if (allowance === undefined) return;
  return elapsed.value.filter((day) => day.allowance > allowance).length;
});
const remaining = computed(() =>
  props.allowance === undefined ? undefined : props.allowance - props.totals.allowance,
);
</script>

<template>
  <section class="spending-summary" aria-label="Spending summary">
    <div class="summary-amount">
      <p>
        {{
          funding
            ? "Paid from " + (funding === "allowance" ? "allowance" : "savings")
            : "Total spent"
        }}
      </p>
      <strong>{{ formatCents(funding ? totals[funding] : totals.total) }}</strong>
    </div>
    <dl>
      <div v-if="period === 'day' && remaining !== undefined && !funding">
        <dt>{{ remaining < 0n ? "Over daily allowance" : "Left in daily allowance" }}</dt>
        <dd>{{ formatCents(remaining < 0n ? -remaining : remaining) }}</dd>
      </div>
      <div v-if="period !== 'day' && average !== undefined">
        <dt>
          Daily average through
          {{ elapsed.some((day) => day.date === today) ? "today" : "period end" }}
        </dt>
        <dd>{{ formatCents(average) }}</dd>
      </div>
      <div v-if="period !== 'day' && !funding && overAllowance !== undefined && elapsed.length">
        <dt>Days over daily allowance</dt>
        <dd>{{ overAllowance }} of {{ elapsed.length }}</dd>
      </div>
      <div v-if="!funding">
        <dt>From allowance</dt>
        <dd>{{ formatCents(totals.allowance) }}</dd>
      </div>
      <div v-if="!funding">
        <dt>From savings</dt>
        <dd>{{ formatCents(totals.savings) }}</dd>
      </div>
    </dl>
  </section>
</template>

<style scoped>
.spending-summary {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: center;
  gap: 1rem;
  padding: clamp(1rem, 3cqi, 1.7rem);
  border-radius: 1.3rem;
  background: var(--color-text);
  color: white;
}
.summary-amount p,
dt {
  color: #d3d3d3;
}
.summary-amount strong {
  display: block;
  font-size: clamp(1.8rem, 6cqi, 3.65rem);
  line-height: 1.1;
  overflow-wrap: anywhere;
}
dl {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr));
  gap: 0.55rem;
  margin: 0;
}
dl > div {
  display: flex;
  flex-direction: column-reverse;
  border: 1px solid #727272;
  border-radius: 0.8rem;
  padding: 0.55rem;
}
dt {
  font-size: 0.8rem;
}
dd {
  margin: 0;
  font-size: 1.15rem;
  font-weight: 750;
  overflow-wrap: anywhere;
}
@container spending (min-width: 42rem) {
  .spending-summary {
    grid-template-columns: minmax(9rem, auto) minmax(0, 1fr);
  }
}
</style>
