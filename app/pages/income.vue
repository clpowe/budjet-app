<script setup lang="ts">
import { api } from "../../convex/_generated/api";

const { data } = useConvexQuery(api.income.getMyIncomeTotal, {});
const totalDollars = computed(() =>
  data.value === undefined ? undefined : Number(data.value) / 100,
);
</script>

<template>
  <main class="l-page l-stack">
    <app-main-card
      title="One-off transactions"
      subtitle="One-off income and outflows"
      :amount="totalDollars"
    >
      <template #actions>
        <AppDialog title="Add income">
          <template #trigger="{ open }">
            <button type="button" @click="open">Add income</button>
          </template>
          <template #default="{ close }">
            <IncomeAdd @saved="close" />
          </template>
        </AppDialog>
      </template>
    </app-main-card>

    <income-list />
  </main>
</template>
