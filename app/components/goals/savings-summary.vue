<script setup lang="ts">
import type { FunctionReturnType } from "convex/server";
import type { api } from "@generated/api";
import { formatCents } from "~~/shared/utils/money-cents";

defineProps<{ summary: FunctionReturnType<typeof api.savings.getSummary> }>();
</script>

<template>
  <dl class="plan-balances" aria-label="Money you can plan with">
    <div class="l-card card">
      <dt>Savings</dt>
      <dd>
        {{ formatCents(summary.balance)
        }}<span
          >Your separate pool. It changes only when you add, withdraw or move leftover budget
          in.</span
        >
      </dd>
    </div>
  </dl>
</template>

<style scoped>
.plan-balances {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr));
  gap: 0.65rem;
  margin: 0;
}
.plan-balances dt {
  color: var(--color-muted);
  font-size: 0.8rem;
  font-weight: 750;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.plan-balances dd {
  margin: 0;
  font-size: clamp(1.35rem, 4cqi, 2rem);
  font-weight: 800;
  overflow-wrap: anywhere;
}
.plan-balances dd span {
  display: block;
  font-weight: 400;
  color: var(--color-muted);
  font-size: 0.85rem;
}
</style>
