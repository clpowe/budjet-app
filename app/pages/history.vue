<script setup lang="ts">
definePageMeta({ alias: ["/monthly", "/home/month"] });
useHead({ title: "History · the money talk" });
</script>
<template>
  <DailyLedger
    history
    title="History"
    list-title="Purchases"
    empty-text="No expenses on this day."
    total-label="Total"
  />
</template>
