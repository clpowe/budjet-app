<script setup lang="ts">
import { formatCents } from "../../../shared/utils/money-cents";
import type { ProjectedPayday } from "../../../shared/utils/paydays";
import type { PlanDoc, TimelineRow } from "../../composables/use-bills-month";
import { billGutterStatus, dateLabel, money } from "../../utils/bill-format";
import BillsDateGutter from "./bills-date-gutter.vue";

defineProps<{
  timeline: TimelineRow[];
  obligations: bigint;
  shortMonthLabel: string;
  today: string;
  past: boolean;
}>();

const emit = defineEmits<{
  movePayday: [deposit: ProjectedPayday];
  confirmPayday: [deposit: ProjectedPayday];
  editBill: [plan: PlanDoc];
  confirmBill: [plan: PlanDoc];
}>();
</script>

<template>
  <section class="bills__schedule c-stack" aria-label="Schedule">
    <div class="bills__section-head c-split">
      <h2>Schedule</h2>
      <p class="u-overline u-muted u-tabular">
        Left to pay in {{ shortMonthLabel }} · {{ formatCents(obligations) }}
      </p>
    </div>

    <section class="entries c-stack">
      <p v-if="!timeline.length" class="empty">No outstanding entries this month.</p>

      <template
        v-for="row in timeline"
        :key="row.kind === 'deposit' ? row.deposit.key : row.event.plan._id + row.event.date"
      >
        <article v-if="row.kind === 'deposit'" class="deposit">
          <div class="deposit__row">
            <BillsDateGutter :date="row.deposit.date" tone="payday" tag="PAYDAY" />
            <div class="details deposit__details">
              <span class="entry-label">
                <strong class="entry-title"
                  >Payday · {{ dateLabel(row.deposit.date, today) }}</strong
                >
                <small class="u-mono"
                  >Pay period through {{ dateLabel(row.deposit.until, today) }}</small
                >
              </span>
              <span class="entry-values">
                <strong class="entry-amount positive u-tabular">{{
                  money(row.deposit.projectedAmount)
                }}</strong>
                <small class="u-tabular">
                  After
                  <span :class="{ negative: row.running < 0n }">{{
                    formatCents(row.running)
                  }}</span>
                </small>
              </span>
            </div>
          </div>
          <div class="deposit-actions">
            <button
              type="button"
              class="btn bills__inline-btn"
              data-variant="secondary"
              data-size="compact"
              @click="emit('movePayday', row.deposit)"
            >
              Change date
            </button>
            <button
              type="button"
              class="btn bills__inline-btn"
              data-variant="primary"
              data-size="compact"
              @click="emit('confirmPayday', row.deposit)"
            >
              Confirm deposit
            </button>
          </div>
        </article>

        <article
          v-else
          class="entry"
          :data-state="
            row.event.date < today && row.event.plan.date
              ? 'overdue'
              : row.event.date === today
                ? 'today'
                : undefined
          "
        >
          <div class="entry__row">
            <BillsDateGutter
              :date="row.event.date"
              :tone="billGutterStatus(row.event.date, !!row.event.plan.date, today).state"
              :tag="billGutterStatus(row.event.date, !!row.event.plan.date, today).text"
            />

            <button
              type="button"
              class="details"
              :disabled="row.event.preview"
              @click="emit('editBill', row.event.plan)"
            >
              <span class="entry-label">
                <strong class="entry-title">{{ row.event.plan.name }}</strong>
                <small :class="{ negative: row.event.date < today && row.event.plan.date }">
                  {{
                    row.event.date < today && row.event.plan.date
                      ? "Overdue · "
                      : row.event.date === today
                        ? "Today · "
                        : ""
                  }}{{
                    row.event.plan.date
                      ? dateLabel(row.event.date, today)
                      : dateLabel(row.event.date, today) + " payday · No due date"
                  }}{{ row.event.preview ? " · Forecast" : "" }}
                </small>
                <small v-if="row.event.plan.frequency !== 'Never'" class="u-mono">
                  {{ row.event.plan.frequency }}
                </small>
                <small v-if="row.event.amount === 0n">Excluded until received</small>
                <small v-if="row.event.plan.notes">{{ row.event.plan.notes }}</small>
              </span>
              <span class="entry-values">
                <strong
                  class="entry-amount u-tabular"
                  :class="{ positive: row.event.plan.amount > 0n }"
                >
                  {{ money(row.event.plan.amount) }}
                </strong>
                <small v-if="!past" class="u-tabular">
                  After
                  <span :class="{ negative: row.running < 0n }">{{
                    formatCents(row.running)
                  }}</span>
                </small>
              </span>
            </button>
          </div>

          <div v-if="!row.event.preview" class="entry__footer">
            <button
              type="button"
              class="btn bills__inline-btn confirm"
              data-variant="secondary"
              data-size="compact"
              :aria-label="
                (row.event.plan.amount > 0n ? 'Mark received' : 'Mark paid') +
                ' · ' +
                row.event.plan.name
              "
              @click="emit('confirmBill', row.event.plan)"
            >
              {{ row.event.plan.amount > 0n ? "Mark received" : "Mark paid" }}
            </button>
          </div>
        </article>
      </template>
    </section>
  </section>
</template>

<style scoped>
@layer blocks {
  .bills__schedule {
    --stack-space: var(--space-md);
    min-width: 0;
  }

  .bills__section-head {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .bills__inline-btn {
    min-height: 44px;
  }

  .entries {
    --stack-space: var(--space-sm);
    min-width: 0;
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

  .entry,
  .deposit {
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-card);
    min-width: 0;
  }

  .entry[data-state="overdue"] {
    border-color: var(--border-danger);
  }

  .entry[data-state="today"] {
    border-color: var(--border-ink);
  }

  .deposit {
    border-color: var(--border-payday);
    background-color: var(--bg-payday-soft);
  }

  .entry__row,
  .deposit__row {
    display: grid;
    grid-template-columns: 64px minmax(0, 1fr);
    align-items: stretch;
  }

  .details {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--space-sm) var(--space-md);
    width: 100%;
    padding: var(--space-md) var(--space-lg);
    background: transparent;
    border: 0;
    text-align: start;
    color: var(--text-primary);
    min-width: 0;
  }

  .details:disabled {
    opacity: 1;
    cursor: default;
  }

  @media (hover: hover) {
    button.details:not(:disabled):hover {
      background-color: var(--bg-subtle);
    }
  }

  .entry-label,
  .entry-values {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .entry-values {
    text-align: end;
    white-space: nowrap;
  }

  .entry-title {
    font-size: var(--text-card-title);
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.25;
  }

  .entry-amount {
    font-family: var(--font-mono);
    font-size: var(--text-card-title);
    font-weight: 700;
    color: var(--text-primary);
  }

  .entry__footer,
  .deposit-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
    border-top: 1px solid var(--border-subtle);
  }

  .deposit-actions {
    justify-content: space-between;
    border-top-color: var(--border-payday);
  }

  .negative {
    color: var(--text-danger);
  }

  .positive {
    color: var(--text-payday);
  }

  @container (width < 22rem) {
    .entry__row,
    .deposit__row {
      grid-template-columns: minmax(0, 1fr);
    }

    .details {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-xs);
    }

    .entry-values {
      text-align: start;
    }
  }
}
</style>
