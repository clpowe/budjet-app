<script setup lang="ts">
import BlueprintFrame from "../ui/blueprint-frame.vue";
import { addLocalDays, formatLocalDate } from "../../../shared/utils/local-date";
import { formatCents } from "../../../shared/utils/money-cents";

defineProps<{
  first: string;
  next: string;
  day: string;
  today: string;
  loaded: boolean;
  monthCents: bigint;
  cells: { date: string; over: boolean; label: string; total: string }[];
}>();

const emit = defineEmits<{ select: [date: string] }>();
</script>

<template>
  <BlueprintFrame as="section" class="calendar">
    <div class="calendar__nav">
      <button
        type="button"
        class="calendar__nav-btn"
        aria-label="Previous month"
        @click="emit('select', addLocalDays(first, -1))"
      >
        <span aria-hidden="true">‹</span>
      </button>
      <div class="calendar__heading">
        <h2 class="calendar__month-title">
          {{ formatLocalDate(first, { month: "long", year: "numeric" }) }}
        </h2>
        <p v-if="loaded" class="calendar__month-total u-overline u-tabular">
          <strong>{{ formatCents(monthCents) }}</strong> spent this month
        </p>
      </div>
      <button
        type="button"
        class="calendar__nav-btn"
        aria-label="Next month"
        :disabled="next > today"
        @click="emit('select', next)"
      >
        <span aria-hidden="true">›</span>
      </button>
    </div>

    <div class="grid">
      <span
        v-for="weekday in ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']"
        :key="weekday"
        class="calendar__weekday u-overline"
      >
        {{ weekday }}
      </span>
      <button
        v-for="(cell, i) in cells"
        :key="cell.date"
        type="button"
        class="calendar__day"
        :class="{
          over: cell.over,
          'is-today': cell.date === today,
          'is-selected': cell.date === day,
        }"
        :style="{
          gridColumnStart: i === 0 ? new Date(cell.date).getUTCDay() + 1 : undefined,
        }"
        :aria-label="cell.label"
        :aria-pressed="cell.date === day"
        :disabled="cell.date > today"
        @click="emit('select', cell.date)"
      >
        <span class="calendar__day-num u-tabular">{{ i + 1 }}</span>
        <small v-if="cell.total" class="calendar__day-total u-mono u-tabular">{{
          cell.total
        }}</small>
      </button>
    </div>
  </BlueprintFrame>
</template>

<style scoped>
@layer blocks {
  /* History Calendar */
  .calendar {
    container-type: inline-size;
    display: grid;
    gap: var(--space-md);
    min-width: 0;
  }

  .calendar__nav {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .calendar__nav-btn {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    flex-shrink: 0;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    font-size: 1.25rem;
    line-height: 1;
  }

  .calendar__nav-btn:hover:not(:disabled) {
    border-color: var(--border-ink);
    background-color: var(--bg-subtle);
  }

  .calendar__heading {
    display: grid;
    justify-items: center;
    gap: 2px;
    min-width: 0;
    text-align: center;
  }

  .calendar__month-title {
    font-size: var(--text-section-title);
    color: var(--text-primary);
  }

  .calendar__month-total {
    margin: 0;
    font-size: 0.625rem;
    color: var(--text-muted);
  }

  .calendar__month-total strong {
    color: var(--text-primary);
    font-weight: 600;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 2px;
    min-width: 0;
  }

  @media (min-width: 768px) {
    .grid {
      gap: 4px;
    }
  }

  .calendar__weekday {
    text-align: center;
    padding-block: 4px;
    font-size: 0.625rem;
    color: var(--text-muted);
  }

  .calendar__day {
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 2px;
    min-height: 48px;
    min-width: 0;
    padding: 4px 1px;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    transition:
      border-color 120ms ease,
      background-color 120ms ease;
  }

  .calendar__day:hover:not(:disabled):not(.is-selected) {
    border-color: var(--border-ink);
    background-color: var(--bg-subtle);
  }

  .calendar__day:disabled {
    background-color: var(--bg-subtle);
    border-color: transparent;
    color: var(--text-muted);
    opacity: 0.45;
  }

  .calendar__day-num {
    font-size: var(--text-caption);
    font-weight: 600;
    line-height: 1.1;
  }

  .calendar__day-total {
    font-size: clamp(0.5625rem, 2.75cqi, 0.6875rem);
    letter-spacing: -0.03em;
    line-height: 1.1;
    color: var(--text-muted);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .calendar__day.over .calendar__day-total {
    color: var(--text-danger);
    font-weight: 600;
  }

  .calendar__day.is-today {
    background-color: var(--bg-accent-soft);
    border-color: var(--text-accent);
  }

  .calendar__day.is-today .calendar__day-num {
    color: var(--text-accent);
  }

  .calendar__day.is-selected {
    background-color: var(--bg-accent);
    border-color: var(--bg-accent);
    color: var(--text-on-accent);
  }

  .calendar__day.is-selected .calendar__day-num,
  .calendar__day.is-selected .calendar__day-total {
    color: var(--text-on-accent);
  }

  .calendar__day.is-selected.over .calendar__day-total {
    text-decoration: underline;
    text-decoration-thickness: 1.5px;
    text-underline-offset: 2px;
  }

  @container (width < 19rem) {
    .calendar__day-total {
      display: none;
    }

    .calendar__day {
      min-height: 44px;
    }
  }
}
</style>
