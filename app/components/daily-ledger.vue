<script setup lang="ts">
import type { Doc } from "../../convex/_generated/dataModel";
import MonthlyOverview from "./monthly-overview.vue";
import HouseholdAvatars from "./ui/household-avatars.vue";
import AlertBanner from "./ui/alert-banner.vue";
import PaceChart from "./spending/pace-chart.vue";
import WeekChart from "./spending/week-chart.vue";
import MonthsChart from "./spending/months-chart.vue";
import LedgerCalendar from "./ledger/ledger-calendar.vue";
import LedgerSummary from "./ledger/ledger-summary.vue";
import ExpenseList from "./ledger/expense-list.vue";
import ExpenseSheet from "./ledger/expense-sheet.vue";
import { useLedgerMonth } from "../composables/use-ledger-month";
import { formatLocalDate, addLocalDays, LOCAL_DATE_PATTERN } from "../../shared/utils/local-date";

const props = defineProps<{
  history?: boolean;
  title: string;
  listTitle: string;
  emptyText: string;
  totalLabel: string;
}>();

const { household, members, effectiveTimeZone } = useHousehold();
const connected = useConnected();
const today = useHouseholdToday(effectiveTimeZone);
const selected = ref("");

if (props.history) {
  const route = useRoute();
  watch(
    () => route.query.date,
    (value) => {
      selected.value = "";
      if (typeof value !== "string" || !LOCAL_DATE_PATTERN.test(value) || value > today.value)
        return;
      try {
        selected.value = addLocalDays(value, 0);
      } catch {
        // Invalid calendar dates in a shared link fall back to today.
      }
    },
    { immediate: true },
  );
}

const day = computed(() => selected.value || today.value);
const {
  error,
  loaded,
  first,
  next,
  days,
  entries,
  removed,
  totals,
  limit,
  currentLimit,
  spent,
  calendarDays,
} = useLedgerMonth(day, today, household);

const headerOverline = computed(() => {
  if (props.history) {
    return `Ledger archive · ${formatLocalDate(first.value, { month: "long", year: "numeric" })}`;
  }
  return `${formatLocalDate(day.value, { weekday: "long" })} · ${formatLocalDate(day.value, { month: "short", day: "numeric" })}`;
});

// One lock for save, remove, undo and discard.
const guard = useGuardedAction();
const { busy, error: failure } = guard;
const savedDate = ref("");

const savedDateShort = computed(() => {
  if (!savedDate.value) return "";
  return formatLocalDate(savedDate.value, {
    month: "short",
    day: "numeric",
    year: savedDate.value.slice(0, 4) === today.value.slice(0, 4) ? undefined : "numeric",
  });
});

const sheet = ref<InstanceType<typeof ExpenseSheet>>();
const summary = ref<InstanceType<typeof LedgerSummary>>();
const list = ref<InstanceType<typeof ExpenseList>>();
const headerAddButton = ref<HTMLButtonElement>();

function open(entry?: Doc<"expenses">) {
  savedDate.value = "";
  sheet.value?.open(entry, day.value);
}

function onSaved(localDate: string) {
  if (props.history) selected.value = localDate;
  else if (localDate < today.value) savedDate.value = localDate;
}

function focusAddButton() {
  const header = headerAddButton.value;
  const hero = summary.value?.addButton;
  if (header && header.offsetParent !== null) {
    header.focus();
    return;
  }
  if (hero && hero.offsetParent !== null) {
    hero.focus();
    return;
  }
  (hero ?? header)?.focus();
}

async function onDeleted(id: string) {
  await nextTick();
  if (!list.value?.focusUndo(id)) focusAddButton();
}
</script>

<template>
  <div class="ledger">
    <header class="ledger__header">
      <div class="ledger__titles">
        <p class="ledger__overline u-overline u-muted">{{ headerOverline }}</p>
        <h1 class="ledger__title">{{ title }}</h1>
      </div>

      <div class="ledger__header-actions">
        <NuxtLink to="/household" class="ledger__avatars-link" aria-label="Household settings">
          <HouseholdAvatars :members="members ?? []" />
        </NuxtLink>
        <button
          v-if="!history"
          ref="headerAddButton"
          type="button"
          class="btn ledger__header-add"
          data-variant="primary"
          data-size="compact"
          :disabled="!connected || busy"
          @click="open()"
        >
          <span aria-hidden="true">+</span> Add expense
        </button>
      </div>
    </header>

    <p v-if="error && !history" role="alert" class="ledger__notice">
      Couldn’t load purchases. Please reload.
    </p>
    <p v-else-if="!loaded && !history" role="status" class="ledger__notice u-muted">
      Loading spending…
    </p>

    <div
      class="c-ledger-grid ledger__grid"
      :class="history ? 'ledger__grid--history' : 'ledger__grid--today'"
    >
      <!-- History Month Calendar (Left column on >= 768px) -->
      <LedgerCalendar
        v-if="history"
        :first="first"
        :next="next"
        :day="day"
        :today="today"
        :loaded="loaded"
        :month-cents="totals.month"
        :cells="calendarDays"
        @select="selected = $event"
      />

      <!-- History Right Column / Today Grid Items -->
      <template v-if="history">
        <div class="ledger__history-detail">
          <p v-if="error" role="alert" class="ledger__notice">
            Couldn’t load purchases. Please reload.
          </p>
          <p v-else-if="!loaded" role="status" class="ledger__notice u-muted">Loading spending…</p>
          <template v-else>
            <LedgerSummary
              ref="summary"
              history
              :day="day"
              :today="today"
              :spent-cents="spent"
              :limit-cents="currentLimit"
              :disabled="!connected || busy"
              @add="open()"
            />

            <ExpenseList
              ref="list"
              :title="listTitle"
              :empty-text="emptyText"
              :total-label="totalLabel"
              :entries="entries"
              :removed="removed"
              :spent-cents="spent"
              :members="members"
              :time-zone="effectiveTimeZone"
              :guard="guard"
              :failure="sheet?.isOpen() ? '' : failure"
              @edit="open"
              @focus-add="focusAddButton"
            />
          </template>
        </div>

        <template v-if="household">
          <PaceChart
            v-if="loaded"
            class="ledger__pace"
            :month-start="first"
            :today="today"
            :budget="household"
            :sums="totals.sums"
          />
          <!-- Always the 12 months up to today, so it stays put while a month loads. -->
          <MonthsChart class="ledger__months" :today="today" :budget="household" />
        </template>
      </template>

      <!-- Today Layout -->
      <template v-else-if="loaded">
        <LedgerSummary
          ref="summary"
          class="ledger__hero"
          :day="day"
          :today="today"
          :spent-cents="spent"
          :limit-cents="currentLimit"
          :disabled="!connected || busy"
          @add="open()"
        />

        <div v-if="savedDate" class="ledger__saved">
          <AlertBanner
            tone="saved"
            :title="`Saved to ${savedDateShort}`"
            detail="Expense logged on a past date."
            action-label="View in History"
            :action-to="`/history?date=${savedDate}`"
          />
        </div>

        <ExpenseList
          ref="list"
          :title="listTitle"
          :empty-text="emptyText"
          :total-label="totalLabel"
          :entries="entries"
          :removed="removed"
          :spent-cents="spent"
          :members="members"
          :time-zone="effectiveTimeZone"
          :guard="guard"
          :failure="sheet?.isOpen() ? '' : failure"
          @edit="open"
          @focus-add="focusAddButton"
        />

        <div class="ledger__monthly c-ledger-span-full">
          <MonthlyOverview :today="today" :limits="days.map(limit)" :spent="totals.month" />
        </div>

        <WeekChart v-if="household" class="ledger__week" :today="today" :budget="household" />
      </template>
    </div>

    <!-- Add / Edit Expense Sheet -->
    <ExpenseSheet
      ref="sheet"
      :today="today"
      :month-start="first"
      :loaded="loaded"
      :sums="totals.sums"
      :limit="limit"
      :guard="guard"
      @saved="onSaved"
      @deleted="onDeleted"
    />
  </div>
</template>

<style scoped>
@layer blocks {
  .ledger {
    display: grid;
    gap: var(--space-lg);
    min-width: 0;
  }

  @media (min-width: 768px) {
    .ledger {
      gap: var(--space-xl);
    }
  }

  .ledger__header {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--space-md);
    min-width: 0;
  }

  .ledger__titles {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .ledger__overline {
    color: var(--text-muted);
  }

  .ledger__title {
    font-size: var(--text-screen-title);
    line-height: 1.08;
  }

  .ledger__header-actions {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    flex-shrink: 0;
  }

  .ledger__avatars-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
    border-radius: var(--radius-md);
    text-decoration: none;
  }

  .ledger__avatars-link:hover {
    text-decoration: none;
  }

  .ledger__header-add {
    display: none;
    min-height: 44px;
    padding-inline: var(--space-lg);
  }

  .ledger__notice {
    margin: 0;
  }

  /* Responsive Grids */
  .ledger__grid--today {
    display: grid;
    gap: var(--space-lg);
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:
      "hero"
      "spending"
      "monthly"
      "week";
  }

  .ledger__grid--today:has(.ledger__saved) {
    grid-template-areas:
      "hero"
      "saved"
      "spending"
      "monthly"
      "week";
  }

  .ledger__hero {
    grid-area: hero;
  }

  .ledger__saved {
    grid-area: saved;
  }

  .ledger__grid--today > .ledger__spending {
    grid-area: spending;
  }

  .ledger__monthly {
    grid-area: monthly;
    min-width: 0;
  }

  .ledger__week {
    grid-area: week;
  }

  .ledger__history-detail {
    display: grid;
    gap: var(--space-lg);
    min-width: 0;
    align-content: start;
  }

  @media (min-width: 768px) {
    .ledger__grid--today {
      gap: var(--space-xl);
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr);
      grid-template-areas:
        "hero spending"
        "monthly spending"
        "week spending";
      /* The last row absorbs the tall spending column. */
      grid-template-rows: auto auto 1fr;
      align-items: start;
    }

    .ledger__grid--today:has(.ledger__saved) {
      grid-template-areas:
        "hero spending"
        "saved spending"
        "monthly spending"
        "week spending";
      grid-template-rows: auto auto auto 1fr;
    }

    .ledger__grid--history {
      grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
      grid-template-areas:
        "calendar detail"
        "pace detail"
        "months months";
      grid-template-rows: auto 1fr auto;
    }

    .ledger__grid--history > .calendar {
      grid-area: calendar;
    }

    .ledger__history-detail {
      grid-area: detail;
    }

    .ledger__pace {
      grid-area: pace;
    }

    .ledger__months {
      grid-area: months;
    }
  }

  @media (min-width: 1200px) {
    .ledger__avatars-link {
      display: none;
    }

    .ledger__header-add {
      display: inline-flex;
    }

    .ledger__grid--today {
      grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr);
      grid-template-areas:
        "hero spending"
        "week spending"
        "monthly monthly";
      grid-template-rows: auto 1fr auto;
    }

    .ledger__grid--today:has(.ledger__saved) {
      grid-template-areas:
        "hero spending"
        "saved spending"
        "week spending"
        "monthly monthly";
      grid-template-rows: auto auto 1fr auto;
    }
  }
}
</style>
