<script setup lang="ts">
import { getLocalDateKey } from "../../shared/utils/local-date";

const { currentDate, localDate, timeZone, goToPreviousDay, goToNextDay, displayDate } = useDate();

const isToday = computed(() => localDate.value >= getLocalDateKey(Date.now(), timeZone.value));

onMounted(() => {
  currentDate.value = new Date();
});

const {
  expenses,
  totalToday,
  averageDailySpend,
  variance,
  remainingTodayDollars,
  todayBudget,
  dailyAllowanceDollars,
  removeExpense,
} = useExpenses();
</script>

<template>
  <main class="l-page l-stack">
    <header class="l-cluster l-split">
      <button type="button" @click="goToPreviousDay">Previous day</button>
      <h1>{{ displayDate }}</h1>
      <button type="button" @click="goToNextDay" :disabled="isToday">Next day</button>
    </header>
    <app-main-card
      title="Budget Overview"
      subtitle="Your current budget status"
      :amount="remainingTodayDollars!"
    >
      <template #items>
        <mini-card title="Spent today" :amount="totalToday" />
        <mini-card title="Average daily spending" :amount="averageDailySpend" />
        <mini-card title="Carried over" :amount="variance" />
        <mini-card title="Daily Budget" :amount="dailyAllowanceDollars" />
        <mini-card title="Today's budget" :amount="todayBudget" />
      </template>
    </app-main-card>
    <AppDialog title="Add expense">
      <template #trigger="{ open }">
        <button type="button" @click="open">Add expense</button>
      </template>
      <ExpensesAdd />
    </AppDialog>
    <expenses-list :expenses="expenses ?? []" :remove="removeExpense" />
  </main>
</template>
