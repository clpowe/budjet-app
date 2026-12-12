<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Input } from "@ui-sdk/vue/input";
import { api } from "@generated/api";
import { formatLocalDate, getLocalDateKey } from "~~/shared/utils/local-date";
import { formatCents } from "~~/shared/utils/money-cents";
import {
  fundingLabels,
  moveSpendingPeriod,
  spendingLink,
  spendingPeriods,
  spendingRange,
  summarizeLedger,
  type LedgerTransaction,
} from "../utils/spending-ledger";

const {
  date,
  period,
  funding,
  selectedId,
  selected,
  range,
  lastDay,
  periodRows,
  monthlyRows,
  fundingRows,
  summary,
  allowance,
  timeZone,
  error,
} = useSpendingLedger();

const route = useRoute();
const linkedPurchase = computed(() =>
  typeof route.query.expense === "string" && !route.query.entry ? route.query.expense : undefined,
);

const now = useTimestamp({ interval: 60_000 });
const today = computed(() => getLocalDateKey(now.value, timeZone.value));
const term = ref("");
const { mutate: deleteExpense } = useConvexMutation(api.expenses.deleteExpense);
const { mutate: deleteIncome } = useConvexMutation(api.income.deleteIncome);
const deleting = ref<string | null>(null);
const deleteError = ref("");

const heading = computed(() => (funding.value ? fundingLabels[funding.value] : "Spending"));
useHead({
  title: computed(() => (selected.value ? `${selected.value.name} · Spending` : heading.value)),
});

const periodLabel = computed(() => {
  if (period.value === "month")
    return formatLocalDate(date.value, { month: "long", year: "numeric" });
  if (period.value === "day")
    return formatLocalDate(date.value, {
      weekday: "long",
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  return `${shortDate(range.value.start)} – ${formatLocalDate(lastDay.value, { month: "short", day: "numeric", year: "numeric" })}`;
});
const previous = computed(() => moveSpendingPeriod(date.value, period.value, -1));
const next = computed(() => moveSpendingPeriod(date.value, period.value, 1));
const nextAvailable = computed(() => spendingRange(next.value, period.value).start <= today.value);
const chartDay = computed(() => (date.value <= today.value ? date.value : today.value));
const backLink = computed(() => spendingLink(date.value, period.value, { funding: funding.value }));
const visibleRows = computed(() => {
  const search = term.value.trim().toLocaleLowerCase();
  return search
    ? fundingRows.value.filter((tx) =>
        [tx.name, tx.notes].some((text) => text.toLocaleLowerCase().includes(search)),
      )
    : fundingRows.value;
});
const weekDays = computed(
  () => summarizeLedger(monthlyRows.value ?? [], spendingRange(date.value, "week")).days,
);
const sources = ["allowance", "savings"] as const;
const exactMatches = computed(() => {
  const tx = selected.value;
  if (tx?.type !== "expense") return;
  const name = tx.name.trim().toLocaleLowerCase();
  const matching = (monthlyRows.value ?? []).filter(
    (row) =>
      row.type === "expense" &&
      row.localDate.slice(0, 7) === tx.localDate.slice(0, 7) &&
      row.name.trim().toLocaleLowerCase() === name,
  );
  const month = summarizeLedger(matching, spendingRange(tx.localDate, "month"));
  return { ...month, label: formatLocalDate(tx.localDate, { month: "long" }) };
});

watch([date, period, funding, selectedId], () => {
  deleteError.value = "";
});

function shortDate(value: string) {
  return formatLocalDate(value, { month: "short", day: "numeric" });
}

function openDay(day: string) {
  return navigateTo(spendingLink(day, "day", { funding: funding.value }));
}

function entryLink(tx: LedgerTransaction) {
  return spendingLink(date.value, period.value, { funding: funding.value, entry: tx._id });
}

async function removeTransaction(tx: LedgerTransaction) {
  if (deleting.value || (tx.type === "expense" && tx.isGoalPurchase)) return;
  if (!window.confirm(`Delete "${tx.name}"? This can't be undone.`)) return;

  deleteError.value = "";
  deleting.value = tx._id;
  try {
    if (tx.type === "expense") await deleteExpense({ expenseId: tx._id });
    else await deleteIncome({ incomeId: tx._id });

    if (selectedId.value === tx._id) await navigateTo(backLink.value, { replace: true });
  } catch (err) {
    deleteError.value =
      err instanceof Error ? err.message : "Could not delete transaction. Try again.";
  } finally {
    deleting.value = null;
  }
}
</script>

<template>
  <div class="l-dashboard dashboard dashboard-ledger spending-page">
    <SpendingLinkedPurchase
      v-if="linkedPurchase"
      :key="linkedPurchase"
      :expense-id="linkedPurchase"
    />
    <template v-else-if="selectedId">
      <nav class="spending-crumb" aria-label="Spending navigation">
        <NuxtLink :to="backLink">‹ {{ funding ? fundingLabels[funding] : "Spending" }}</NuxtLink>
        <NuxtLink
          v-if="selected && period !== 'day'"
          :to="spendingLink(selected.localDate, 'day', { funding })"
          >{{ shortDate(selected.localDate) }}</NuxtLink
        >
      </nav>
      <p v-if="error" role="alert">Couldn’t load the transaction.</p>
      <p v-else-if="!monthlyRows" role="status">Loading transaction…</p>
      <p v-else-if="!selected">This transaction isn’t in the selected period.</p>
      <template v-else>
        <SpendingEntryDetail
          :key="selected._id"
          :transaction="selected"
          :allowance="allowance"
          :time-zone="timeZone"
          :deleting="Boolean(deleting)"
          :error="deleteError"
          @remove="removeTransaction"
          @updated="navigateTo(backLink, { replace: true })"
        />
        <section v-if="exactMatches && exactMatches.totals.count > 1" class="l-card card">
          <header class="l-cluster l-split dashboard-section-heading">
            <h2 class="dashboard-heading">{{ selected.name }} in {{ exactMatches.label }}</h2>
            <p>
              {{ exactMatches.totals.count }} entries · {{ formatCents(exactMatches.totals.total) }}
            </p>
          </header>
          <LazySpendingDailyBars
            :days="exactMatches.days"
            :through="today"
            :label="`Daily spending on entries named ${selected.name} in ${exactMatches.label}`"
            @day="openDay"
          />
        </section>
      </template>
    </template>

    <template v-else>
      <NuxtLink v-if="funding" class="spending-crumb" :to="spendingLink(date, period)"
        >‹ All spending</NuxtLink
      >
      <header class="spending-header">
        <h1 class="dashboard-title">{{ heading }}</h1>
        <nav class="period-switch" aria-label="Spending period">
          <NuxtLink
            v-for="item in spendingPeriods"
            :key="item.value"
            :to="spendingLink(date, item.value, { funding })"
            :class="{ selected: period === item.value }"
            :aria-current="period === item.value ? 'page' : 'false'"
            >{{ item.label }}</NuxtLink
          >
        </nav>
      </header>

      <nav class="period-navigation" aria-label="Browse dates">
        <NuxtLink
          class="button"
          :to="spendingLink(previous, period, { funding })"
          :aria-label="`Previous ${period}`"
          >‹</NuxtLink
        >
        <h2 class="dashboard-heading">
          {{ periodLabel }} <span v-if="period === 'day' && date === today">Today</span>
        </h2>
        <NuxtLink
          v-if="nextAvailable"
          class="button"
          :to="spendingLink(next, period, { funding })"
          :aria-label="`Next ${period}`"
          >›</NuxtLink
        >
        <Button v-else class="button" :aria-label="`Next ${period}`" disabled>›</Button>
      </nav>

      <p v-if="error" role="alert">Couldn’t load spending. {{ error.message }}</p>
      <p v-else-if="!periodRows" role="status">Loading spending…</p>
      <template v-else>
        <nav v-if="period === 'day'" class="week-strip" aria-label="Days of this week">
          <template v-for="day in weekDays" :key="day.date">
            <NuxtLink
              v-if="day.date <= today"
              :to="spendingLink(day.date, 'day', { funding })"
              :aria-current="day.date === date ? 'date' : 'false'"
            >
              <span>{{ formatLocalDate(day.date, { weekday: "short", day: "numeric" }) }}</span>
              <strong>{{ formatCents(funding ? day[funding] : day.total) }}</strong>
            </NuxtLink>
            <span v-else class="future-day">
              {{ formatLocalDate(day.date, { weekday: "short", day: "numeric" }) }}
            </span>
          </template>
        </nav>

        <SpendingPeriodSummary
          :period="period"
          :days="summary.days"
          :totals="summary.totals"
          :today="today"
          :allowance="allowance"
          :funding="funding"
        />

        <div v-if="period !== 'day' || !funding" class="spending-grid">
          <section v-if="period !== 'day'" class="l-card card chart-card">
            <header class="l-cluster l-split dashboard-section-heading">
              <h2 class="dashboard-heading">
                {{ period === "week" ? "Week by day" : "Every day of the month" }}
              </h2>
              <NuxtLink
                v-if="chartDay >= range.start"
                :to="spendingLink(chartDay, 'day', { funding })"
                >Open {{ shortDate(chartDay) }} ›</NuxtLink
              >
            </header>
            <LazySpendingDailyBars
              :days="summary.days"
              :through="today"
              :funding="funding"
              :allowance="allowance"
              :label="`${funding ? fundingLabels[funding] : 'Total spending'} per day, ${periodLabel}`"
              @day="openDay"
            />
            <p v-if="allowance && funding !== 'savings'" class="u-muted">
              Dashed line · {{ formatCents(allowance) }} current daily allowance. Dark bars mark
              days when spending from allowance went over it.
            </p>
          </section>

          <section v-if="!funding" class="l-card card funding-card">
            <h2 class="dashboard-heading">Funding breakdown</h2>
            <ul>
              <li v-for="source in sources" :key="source">
                <NuxtLink :to="spendingLink(date, period, { funding: source })">
                  <span>{{ fundingLabels[source] }}</span>
                  <strong
                    >{{ formatCents(summary.totals[source]) }}
                    <span aria-hidden="true">›</span></strong
                  >
                </NuxtLink>
              </li>
            </ul>
            <p class="u-muted">
              Goal purchases can draw from both sources. One-off transactions appear in the ledger.
            </p>
          </section>
        </div>

        <section class="l-card card">
          <header class="l-cluster l-split dashboard-section-heading">
            <div>
              <h2 class="dashboard-heading">Transactions</h2>
              <p class="u-muted" role="status">
                {{ visibleRows.length }} {{ visibleRows.length === 1 ? "entry" : "entries" }}
              </p>
            </div>
            <div class="ledger-controls">
              <Input
                v-model="term"
                class="search-field"
                type="search"
                aria-label="Search transactions"
                placeholder="Search name or note"
              />
              <AppDialog v-if="period !== 'day' || date <= today" title="Add expense" styled lazy>
                <template #trigger="{ open }">
                  <Button class="button" data-variant="primary" @click="open">+ Add expense</Button>
                </template>
                <template #default="{ close }">
                  <ExpensesAdd :initial-date="period === 'day' ? date : undefined" @saved="close" />
                </template>
              </AppDialog>
            </div>
          </header>
          <p v-if="deleteError" role="alert">{{ deleteError }}</p>
          <SpendingLedgerTable
            :transactions="visibleRows"
            :entry-link="entryLink"
            :deleting="deleting"
            :funding="funding"
            @remove="removeTransaction"
          />
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.spending-page {
  --dashboard-padding: 1.5rem clamp(0.85rem, 4vw, 2.5rem) 2.75rem;
  --dashboard-gap: clamp(0.85rem, 2vw, 1.25rem);
  container: spending / inline-size;
}

.spending-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.7rem;
  flex-wrap: wrap;
  padding-inline-end: 3.5rem;
}
.spending-crumb {
  display: flex;
  gap: 0.75rem;
  max-width: fit-content;
  margin-inline-end: 3.5rem;
}
.period-switch {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  padding: 0.22rem;
  border-radius: 0.8rem;
  background: #e7e7e7;
}
.period-switch a {
  display: grid;
  place-items: center;
  min-height: 2.75rem;
  padding: 0.3rem 0.7rem;
  border-radius: 0.65rem;
  text-decoration: none;
}
.period-switch a.selected {
  background: white;
  box-shadow: 0 1px 3px #0002;
}
.period-navigation {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.65rem;
  text-align: center;
}
.period-navigation button:disabled {
  opacity: 0.55;
}
.period-navigation span {
  display: inline-block;
  padding: 0.12rem 0.55rem;
  border-radius: 1rem;
  background: var(--color-text);
  color: white;
  font-size: 0.78rem;
}
.week-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 5.5rem), 1fr));
  gap: 0.5rem;
}
.week-strip :is(a, .future-day) {
  display: grid;
  justify-items: center;
  gap: 0.2rem;
  padding: 0.5rem 0.25rem;
  border: 1px solid #b4b4b4;
  border-radius: 0.75rem;
  background: white;
  color: inherit;
  text-decoration: none;
  overflow-wrap: anywhere;
}
.week-strip a[aria-current="date"] {
  background: var(--color-text);
  color: white;
  border-color: var(--color-text);
}
.week-strip .future-day {
  border-style: dashed;
  color: var(--color-muted);
  background: transparent;
}
.week-strip span {
  font-size: 0.82rem;
}
.spending-grid {
  display: grid;
  gap: 1rem;
  align-items: start;
}
.chart-card :deep(.ts-chart-host) {
  min-width: 0;
}
.funding-card ul {
  display: grid;
  gap: 0.5rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.funding-card a {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.4rem;
  border: 1px solid #bdbdbd;
  border-radius: 0.75rem;
  padding: 0.65rem;
  text-decoration: none;
}
.funding-card a:hover {
  background: #f0f0f0;
}
.ledger-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.ledger-controls input {
  flex: 1 1 12rem;
}
@container spending (min-width: 48rem) {
  .spending-grid:has(.chart-card):has(.funding-card) {
    grid-template-columns: minmax(0, 1.6fr) minmax(15rem, 1fr);
  }
}
@media (min-width: 75rem) {
  .spending-header {
    padding-inline-end: 0;
  }
}
</style>
