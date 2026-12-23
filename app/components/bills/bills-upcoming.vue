<script setup lang="ts">
import { computed } from "vue";
import type { ActiveForecast, ActiveOccurrence } from "../../../shared/utils/bill-active-forecast";
import { formatCents } from "../../../shared/utils/money-cents";
import { dateLabel, money } from "../../utils/bill-format";
import BillsDateGutter from "./bills-date-gutter.vue";

const props = defineProps<{
  forecast: ActiveForecast;
  start: string;
  current: string;
  today: string;
  shortMonthLabel: string;
  /** `seriesId:slot` of occurrences edited on their own. */
  exceptions: ReadonlySet<string>;
  canWrite: boolean;
  ready: boolean;
}>();

const emit = defineEmits<{
  resolve: [item: ActiveOccurrence];
  edit: [item: ActiveOccurrence];
  plan: [key: string];
  confirmPayday: [key: string];
}>();

const month = computed(() => props.start.slice(0, 7));
const past = computed(() => props.start < props.current);
const left = computed(() =>
  props.forecast.selected.scheduled.reduce(
    (sum, item) => (item.reimbursement ? sum : sum - item.amount),
    0n,
  ),
);

const rows = computed(() => {
  const running = new Map(props.forecast.timeline.map((row) => [row.id, row.running]));
  const isCurrent = props.start === props.current;
  const entries = props.forecast.occurrences
    // Overdue bills are listed above. Late income stays here until received.
    .filter(
      (item) =>
        !item.overdue &&
        (item.date.startsWith(month.value) ||
          (isCurrent && item.amount > 0n && item.date < props.start)),
    )
    .map((item) => {
      const late = item.date < props.today;
      return {
        key: item.id,
        date: item.date,
        order: item.amount > 0n ? 1 : 2,
        name: item.name,
        amount: item.amount,
        running: running.get(item.id),
        payday: undefined as string | undefined,
        item: item as ActiveOccurrence | undefined,
        note: [
          late ? "awaiting" : item.date === props.today ? "today" : "",
          item.reimbursement ? "excluded until received" : "",
          item.date !== item.originalDate
            ? `moved from ${dateLabel(item.originalDate, props.today)}`
            : "",
          props.exceptions.has(item.id) ? "changed" : "",
        ]
          .filter(Boolean)
          .join(" · "),
      };
    });
  const deposits = props.forecast.timeline
    .filter((row) => row.kind === "deposit" && row.date.startsWith(month.value))
    .map((row) => ({
      key: row.id,
      date: row.date,
      order: 0,
      name: "Payday",
      amount: row.amount,
      running: row.running,
      payday: row.paydayKey,
      item: undefined,
      note: row.date === props.today ? "today" : "expected",
    }));
  return [...deposits, ...entries].sort(
    (a, b) => a.date.localeCompare(b.date) || a.order - b.order || a.key.localeCompare(b.key),
  );
});

function open(row: (typeof rows.value)[number]) {
  if (row.payday) return emit("plan", row.payday);
  if (row.item!.amount < 0n) emit("resolve", row.item!);
  else emit("edit", row.item!);
}
</script>

<template>
  <section class="upcoming c-stack" aria-labelledby="upcoming-title">
    <div class="upcoming__head c-split">
      <h2 id="upcoming-title">Schedule</h2>
      <p class="u-overline u-muted u-tabular">
        Left to pay in {{ shortMonthLabel }} · {{ formatCents(left) }}
      </p>
    </div>

    <p v-if="!rows.length" class="empty">
      {{
        past
          ? "Unresolved bills from earlier months are listed under Overdue."
          : "No outstanding entries this month."
      }}
    </p>

    <ul v-else class="upcoming__list">
      <li v-for="row in rows" :key="row.key" class="entry" :class="{ deposit: row.payday }">
        <button
          type="button"
          class="entry__main"
          aria-haspopup="dialog"
          :disabled="!canWrite || (!row.payday && row.amount < 0n && !ready)"
          @click="open(row)"
        >
          <BillsDateGutter
            as="span"
            compact
            :date="row.date"
            :tone="row.payday ? 'payday' : row.date === today ? 'today' : 'neutral'"
          />
          <span class="entry__label">
            <strong>{{ row.name }}</strong>
            <span class="u-visually-hidden">{{ dateLabel(row.date, today) }}</span>
            <span class="entry__line u-tabular">
              <span :class="{ positive: row.amount > 0n }">{{ money(row.amount) }}</span>
              <span v-if="row.note" class="u-muted">{{ row.note }}</span>
            </span>
          </span>
          <span v-if="row.running !== undefined && row.date > today" class="entry__after u-tabular">
            <small>Balance after</small>
            <span :class="{ negative: row.running < 0n }">{{ formatCents(row.running) }}</span>
          </span>
        </button>

        <button
          v-if="canWrite && row.date <= today"
          type="button"
          class="btn entry__action"
          data-variant="secondary"
          data-size="compact"
          aria-haspopup="dialog"
          :aria-label="`${
            row.payday ? 'Confirm deposit' : row.amount > 0n ? 'Mark received' : 'Mark paid'
          } · ${row.name}`"
          :disabled="!row.payday && row.amount < 0n && !ready"
          @click="row.payday ? emit('confirmPayday', row.payday) : open(row)"
        >
          {{ row.payday ? "Confirm" : row.amount > 0n ? "Received" : "Mark paid" }}
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
@layer blocks {
  .upcoming {
    --stack-space: var(--space-md);
    container-type: inline-size;
    min-width: 0;
  }

  .upcoming__head {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .upcoming__list {
    display: grid;
    gap: var(--space-sm);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .empty {
    padding: var(--space-2xl) var(--space-lg);
    text-align: center;
    border: 1px dashed var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-surface);
    color: var(--text-muted);
    font-size: var(--text-body);
  }

  .entry {
    display: flex;
    align-items: center;
    min-width: 0;
    min-height: 62px;
    overflow: hidden;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-card);
  }

  .entry__main {
    display: flex;
    align-items: center;
    align-self: stretch;
    flex: 1;
    min-width: 0;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font-family: var(--font-body);
    letter-spacing: 0;
    text-align: start;
    text-transform: none;
  }

  .entry__main:disabled {
    opacity: 1;
    cursor: default;
  }

  .entry__main:focus-visible {
    outline-offset: -2px;
  }

  .entry__label {
    display: grid;
    flex: 1;
    gap: 2px;
    min-width: 0;
    padding: var(--space-sm) var(--space-md);
  }

  .entry__label strong {
    font-size: var(--text-card-title);
    font-weight: 600;
  }

  .entry__line {
    display: flex;
    flex-wrap: wrap;
    column-gap: var(--space-sm);
    font-family: var(--font-mono);
    font-size: 0.8125rem;
  }

  .entry__after {
    display: grid;
    justify-items: end;
    padding-inline-end: var(--space-md);
    font-family: var(--font-mono);
    font-size: 0.8125rem;
    white-space: nowrap;
    color: var(--text-muted);
  }

  .entry__after small {
    font-size: var(--text-overline);
  }

  .entry__action {
    flex-shrink: 0;
    min-height: 44px;
    margin-inline-end: var(--space-md);
  }

  .negative {
    color: var(--text-danger);
  }

  .positive {
    color: var(--text-payday);
  }

  @container (width < 20rem) {
    .entry {
      flex-wrap: wrap;
    }

    .entry__main {
      flex-basis: 100%;
      flex-wrap: wrap;
    }

    .entry__after {
      justify-items: start;
      padding: 0 var(--space-md) var(--space-sm);
    }

    .entry__action {
      flex: 1;
      margin: 0 var(--space-md) var(--space-sm);
    }
  }
}
</style>
