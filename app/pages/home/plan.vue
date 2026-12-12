<script setup lang="ts">
import type { FunctionReturnType } from "convex/server";
import { api } from "@generated/api";
import { allocateSavings } from "~~/shared/utils/goal-allocation";
import { formatCents } from "~~/shared/utils/money-cents";

const props = defineProps<{
  summary?: FunctionReturnType<typeof api.budget.getHomeSummary>;
  summaryError: boolean;
}>();
const { data: goals, error } = useConvexQuery(api.goals.list, {});
const wishlist = computed(() =>
  props.summary && goals.value
    ? allocateSavings(props.summary.savings.balance, goals.value.active)
    : undefined,
);
</script>

<template>
  <div class="goals-body">
    <section class="wishlist" aria-labelledby="wishlist-heading">
      <h2 id="wishlist-heading">Savings queue</h2>
      <p v-if="error || summaryError" role="alert">Couldn’t load your plans.</p>
      <p v-else-if="!wishlist" role="status">Loading plans…</p>
      <ol v-else-if="wishlist.length">
        <li v-for="{ goal, allocatedCents, progressBasisPoints } in wishlist" :key="goal._id">
          <div class="item-heading">
            <strong>{{ goal.name }}</strong>
            <strong>{{ formatCents(goal.estimatedCostCents) }}</strong>
          </div>
          <PlanFundingProgress
            :name="goal.name"
            :allocated="allocatedCents"
            :cost="goal.estimatedCostCents"
            :basis-points="progressBasisPoints"
          />
        </li>
      </ol>
      <p v-else>Plans you’re saving for will appear here.</p>
    </section>

    <section class="plan" aria-labelledby="plan-heading">
      <h2 id="plan-heading">Plan ahead</h2>
      <NuxtLink to="/plan">Manage plans <span aria-hidden="true">›</span></NuxtLink>
    </section>
  </div>
</template>

<style scoped>
.goals-body {
  display: grid;
  align-items: start;
  gap: 1.25rem;
}
.wishlist,
.plan {
  display: grid;
  gap: 0.65rem;
  min-width: 0;
}
h2 {
  font-size: 1.125rem;
}
ol {
  display: grid;
  gap: 0.6rem;
  margin: 0;
  padding-inline-start: 1.65rem;
}
li,
.plan a {
  padding: 0.75rem 0.9rem;
  border: 1px solid var(--color-border);
  border-radius: 0.85rem;
  background: white;
}
li::marker {
  font-weight: 700;
}
.item-heading {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  overflow-wrap: anywhere;
}
.wishlist :deep([data-slot="progress"]) {
  margin-top: 0.55rem;
}
.plan a {
  color: inherit;
  font-weight: 700;
  text-decoration: none;
}
@container home-content (min-width: 38rem) {
  .goals-body {
    grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr);
  }
}
</style>
