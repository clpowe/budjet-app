<script setup lang="ts">
definePageMeta({ alias: ["/today", "/home/today"] });
useHead({ title: "Today · the money talk" });
</script>
<template>
  <DailyLedger
    title="Today"
    list-title="Today’s spending"
    empty-text="No expenses yet today."
    total-label="Total today"
  />
</template>
