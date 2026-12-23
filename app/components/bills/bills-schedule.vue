<script setup lang="ts">
import { computed } from "vue";
import { formatCents } from "../../../shared/utils/money-cents";
import type { ProjectedPayday } from "../../../shared/utils/paydays";
import type { PlanDoc, TimelineRow } from "../../composables/use-bills-month";
import { billRowStatus, dateLabel, money } from "../../utils/bill-format";
import BillsDateGutter from "./bills-date-gutter.vue";

const props = defineProps<{
  timeline: TimelineRow[];
  obligations: bigint;
  shortMonthLabel: string;
  today: string;
  past: boolean;
}>();

const emit = defineEmits<{
  confirmPayday: [deposit: ProjectedPayday];
  editBill: [plan: PlanDoc];
  confirmBill: [plan: PlanDoc];
}>();

const rows = computed(() =>
  props.timeline.map((row) => {
    if (row.kind === "deposit") {
      const { deposit } = row;
      return {
        key: deposit.key,
        kind: row.kind,
        date: deposit.date,
        name: "Payday",
        amount: deposit.projectedAmount,
        running: row.running,
        tone: "payday" as const,
        label: "",
        due: deposit.date <= props.today,
        disabled: false,
        action: "Confirm deposit",
        open: () => emit("confirmPayday", deposit),
        confirm: () => emit("confirmPayday", deposit),
      };
    }
    const { plan, date, preview, amount } = row.event;
    return {
      key: plan._id + date,
      kind: row.kind,
      date,
      name: plan.name,
      amount: plan.amount,
      running: row.running,
      ...billRowStatus(date, { hasDueDate: !!plan.date, preview, excluded: !amount }, props.today),
      disabled: preview,
      action: plan.amount > 0n ? "Mark received" : "Mark paid",
      open: () => emit("editBill", plan),
      confirm: () => emit("confirmBill", plan),
    };
  }),
);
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
      <p v-if="!rows.length" class="empty">No outstanding entries this month.</p>

      <article
        v-for="row in rows"
        :key="row.key"
        class="entry"
        :class="{ deposit: row.kind === 'deposit' }"
      >
        <button type="button" class="details" :disabled="row.disabled" @click="row.open">
          <BillsDateGutter as="span" compact :date="row.date" :tone="row.tone" />

          <span class="entry-label">
            <strong class="entry-title">{{ row.name }}</strong>
            <span class="u-visually-hidden">{{ dateLabel(row.date, today) }}</span>
            <span class="entry-line u-tabular">
              <span class="entry-amount" :class="{ positive: row.amount > 0n }">{{
                money(row.amount)
              }}</span>
              <span v-if="row.label" class="entry-status" :class="`entry-status--${row.tone}`">{{
                row.label
              }}</span>
            </span>
          </span>

          <span v-if="!row.due && !past" class="entry-after u-tabular">
            <small>Balance after</small>
            <span :class="{ negative: row.running < 0n }">{{ formatCents(row.running) }}</span>
          </span>
        </button>

        <button
          v-if="row.due"
          type="button"
          class="btn entry-confirm"
          data-variant="secondary"
          data-size="compact"
          :aria-label="`${row.action} · ${row.name}`"
          @click="row.confirm"
        >
          {{ row.action }}
        </button>
      </article>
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

  .details {
    display: grid;
    grid-template-columns: 48px minmax(0, 1fr) auto;
    align-items: center;
    align-self: stretch;
    flex: 1;
    min-width: 0;
    padding: 0;
    background: transparent;
    border: 0;
    text-align: start;
    color: var(--text-primary);
  }

  .details:disabled {
    opacity: 1;
    cursor: default;
  }

  /* The card clips its corners, so keep the focus ring inside it. */
  .details:focus-visible {
    outline-offset: -2px;
  }

  @media (hover: hover) {
    .details:not(:disabled):hover {
      background-color: var(--bg-subtle);
    }
  }

  .entry-label {
    display: grid;
    gap: 2px;
    min-width: 0;
    padding: var(--space-sm) var(--space-md);
  }

  .entry-title {
    font-size: var(--text-card-title);
    font-weight: 600;
    line-height: 1.33;
  }

  .entry-line {
    display: flex;
    flex-wrap: wrap;
    column-gap: var(--space-sm);
    font-family: var(--font-mono);
    font-size: 0.8125rem;
    font-weight: 500;
    line-height: 1.3;
  }

  .entry-amount {
    white-space: nowrap;
  }

  .entry-status {
    color: var(--text-muted);
  }

  .entry-status--overdue {
    color: var(--text-danger);
  }

  .entry-status--today {
    color: var(--text-accent);
  }

  .entry-after {
    display: grid;
    gap: 2px;
    justify-items: end;
    padding-inline-end: var(--space-md);
    font-family: var(--font-mono);
    font-size: 0.8125rem;
    line-height: 1.3;
    white-space: nowrap;
    color: var(--text-muted);
  }

  .entry-after small {
    font-size: var(--text-overline);
  }

  .entry-confirm {
    flex-shrink: 0;
    min-height: 44px;
    margin: var(--space-sm) var(--space-md) var(--space-sm) 0;
    font-family: var(--font-body);
    font-size: 0.8125rem;
    letter-spacing: 0;
    text-transform: none;
  }

  .negative {
    color: var(--text-danger);
  }

  .positive {
    color: var(--text-payday);
  }

  /* Very narrow columns or enlarged text: move the trailing slot below the bill. */
  @container (width < 16rem) {
    .entry {
      flex-wrap: wrap;
    }

    .details {
      flex-basis: 100%;
      grid-template-columns: 48px minmax(0, 1fr);
    }

    .details > .date-gutter {
      grid-row: 1 / span 2;
    }

    .entry-after {
      grid-column: 2;
      justify-items: start;
      padding: 0 var(--space-md) var(--space-sm);
    }

    .entry-confirm {
      flex: 1;
      margin-inline-start: var(--space-md);
    }
  }
}
</style>
