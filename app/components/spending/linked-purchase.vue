<script setup lang="ts">
import { api } from "@generated/api";
import { spendingLink } from "../../utils/spending-ledger";

const props = defineProps<{ expenseId: string }>();
const { data: date, error } = useConvexQuery(
  api.expenses.getLinkedPurchaseDate,
  computed(() => ({ expenseId: props.expenseId })),
);

watch(
  date,
  (value) => {
    if (value)
      void navigateTo(spendingLink(value, "month", { entry: props.expenseId }), { replace: true });
  },
  { immediate: true },
);
</script>

<template>
  <nav aria-label="Purchase navigation"><NuxtLink to="/plan">‹ Plan</NuxtLink></nav>
  <p v-if="error" role="alert">Couldn’t open the linked purchase.</p>
  <p v-else-if="date === null">This purchase is no longer in your ledger.</p>
  <p v-else role="status">Opening purchase…</p>
</template>
