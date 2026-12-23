<script setup lang="ts">
import { computed } from "vue";
import { formatCents, formatCompactMoney } from "../../../shared/utils/money-cents";
import UiBlueprintFrame from "../ui/blueprint-frame.vue";
import PlanSavingsChart from "./plan-savings-chart.vue";
import {
  usePlanContext,
  type SavingsEntry,
  type SavingsHistoryPoint,
  type SavingsSummary,
} from "../../composables/use-plan";
import { formatShortLocalDate, formatSignedCents } from "../../utils/plan-format";

const props = defineProps<{
  summary: SavingsSummary;
  entries: SavingsEntry[];
  history: SavingsHistoryPoint[];
}>();

const emit = defineEmits<{
  "add-deposit": [];
  withdraw: [];
  "edit-entry": [entry: SavingsEntry];
}>();

const { resolveMemberName } = usePlanContext();

const entryCountLabel = computed(() => {
  const count = props.entries.length;
  return count === 1 ? "1 ENTRY" : `${count} ENTRIES`;
});

function kindLabel(kind: SavingsEntry["kind"]): string {
  switch (kind) {
    case "deposit":
      return "DEPOSIT";
    case "withdrawal":
      return "WITHDRAW";
    case "purchase":
      return "PURCHASE";
  }
}

function entrySubtitle(entry: SavingsEntry): string {
  const parts: string[] = [];
  const member = resolveMemberName(entry.enteredBy);
  if (member) parts.push(member.toUpperCase());
  if (entry.notes.trim()) parts.push(entry.notes.trim().toUpperCase());
  return parts.join(" · ");
}

function entryAmountClass(entry: SavingsEntry): string {
  if (entry.kind === "deposit") return "u-payday";
  if (entry.kind === "withdrawal") return "u-danger";
  return "";
}
</script>

<template>
  <div class="plan-savings c-ledger-grid">
    <!-- Left Column: Available Savings Hero + History Chart -->
    <div class="plan-savings__rail c-stack">
      <UiBlueprintFrame strong guides class="savings-hero c-stack">
        <div class="savings-hero__top c-split">
          <span class="u-overline u-muted">AVAILABLE SAVINGS</span>
          <button type="button" class="savings-hero__withdraw u-overline" @click="emit('withdraw')">
            WITHDRAW →
          </button>
        </div>

        <p class="savings-hero__amount u-tabular">
          {{ formatCents(summary.availableSavingsCents) }}
        </p>

        <dl class="savings-hero__totals u-tabular">
          <div class="savings-hero__total-cell">
            <dt class="u-overline u-muted">DEPOSITS</dt>
            <dd class="savings-hero__total-val u-payday">
              +{{ formatCompactMoney(summary.depositsCents) }}
            </dd>
          </div>
          <div class="savings-hero__total-cell">
            <dt class="u-overline u-muted">WITHDRAWN</dt>
            <dd class="savings-hero__total-val">
              -{{ formatCompactMoney(summary.withdrawalsCents) }}
            </dd>
          </div>
          <div class="savings-hero__total-cell">
            <dt class="u-overline u-muted">BOUGHT</dt>
            <dd class="savings-hero__total-val">
              -{{ formatCompactMoney(summary.purchasesCents) }}
            </dd>
          </div>
        </dl>
      </UiBlueprintFrame>

      <PlanSavingsChart
        :points="history"
        :available-cents="summary.availableSavingsCents"
        :has-entries="entries.length > 0"
      />
    </div>

    <!-- Right Column: Savings Activity Ledger -->
    <section class="activity-section c-stack" aria-labelledby="plan-activity-heading">
      <header class="activity-section__header c-split">
        <h2 id="plan-activity-heading" class="activity-section__title">Savings activity</h2>
        <span class="u-overline u-muted">{{ entryCountLabel }}</span>
      </header>

      <div v-if="entries.length === 0" class="activity-empty c-card c-stack">
        <p class="activity-empty__title">No savings entries yet</p>
        <p class="u-caption u-muted">
          Track deposits, windfalls, withdrawals, and purchased plans in this independent ledger.
        </p>
        <div>
          <button type="button" class="btn" data-variant="primary" @click="emit('add-deposit')">
            + Add first deposit
          </button>
        </div>
      </div>

      <ul v-else class="activity-list">
        <li v-for="entry in entries" :key="entry._id" class="activity-list__item">
          <NuxtLink
            v-if="entry.kind === 'purchase' && entry.goalId"
            :to="`/plan/${entry.goalId}`"
            class="activity-row"
          >
            <span class="activity-row__gutter">
              <span class="activity-row__date u-overline u-tabular">
                {{ formatShortLocalDate(entry.localDate) }}
              </span>
              <span class="activity-row__kind u-overline u-muted">
                {{ kindLabel(entry.kind) }}
              </span>
            </span>

            <span class="activity-row__body">
              <span class="activity-row__label u-truncate">{{ entry.label }}</span>
              <span
                v-if="entrySubtitle(entry)"
                class="activity-row__sub u-overline u-muted u-truncate"
              >
                {{ entrySubtitle(entry) }}
              </span>
            </span>

            <span class="activity-row__right">
              <span class="activity-row__amount u-mono u-tabular" :class="entryAmountClass(entry)">
                {{ formatSignedCents(entry.amountCents) }}
              </span>
              <span class="activity-row__chevron" aria-hidden="true">›</span>
            </span>
          </NuxtLink>

          <div v-else-if="entry.kind === 'purchase'" class="activity-row activity-row--static">
            <span class="activity-row__gutter">
              <span class="activity-row__date u-overline u-tabular">
                {{ formatShortLocalDate(entry.localDate) }}
              </span>
              <span class="activity-row__kind u-overline u-muted">
                {{ kindLabel(entry.kind) }}
              </span>
            </span>

            <span class="activity-row__body">
              <span class="activity-row__label u-truncate">{{ entry.label }}</span>
              <span
                v-if="entrySubtitle(entry)"
                class="activity-row__sub u-overline u-muted u-truncate"
              >
                {{ entrySubtitle(entry) }}
              </span>
            </span>

            <span class="activity-row__right">
              <span class="activity-row__amount u-mono u-tabular">
                {{ formatSignedCents(entry.amountCents) }}
              </span>
            </span>
          </div>

          <button
            v-else
            type="button"
            class="activity-row activity-row--button"
            @click="emit('edit-entry', entry)"
          >
            <span class="activity-row__gutter">
              <span class="activity-row__date u-overline u-tabular">
                {{ formatShortLocalDate(entry.localDate) }}
              </span>
              <span
                class="activity-row__kind u-overline"
                :class="entry.kind === 'deposit' ? 'u-payday' : 'u-warning'"
              >
                {{ kindLabel(entry.kind) }}
              </span>
            </span>

            <span class="activity-row__body">
              <span class="activity-row__label u-truncate">{{ entry.label }}</span>
              <span
                v-if="entrySubtitle(entry)"
                class="activity-row__sub u-overline u-muted u-truncate"
              >
                {{ entrySubtitle(entry) }}
              </span>
            </span>

            <span class="activity-row__right">
              <span class="activity-row__amount u-mono u-tabular" :class="entryAmountClass(entry)">
                {{ formatSignedCents(entry.amountCents) }}
              </span>
              <span class="activity-row__chevron" aria-hidden="true">›</span>
            </span>
          </button>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped>
@layer blocks {
  .plan-savings {
    --grid-cols: minmax(0, 0.92fr) minmax(0, 1.2fr);
  }

  .plan-savings__rail {
    --stack-space: var(--space-lg);
  }

  /* Available Savings Hero */
  .savings-hero {
    --stack-space: var(--space-lg);
  }

  .savings-hero__top {
    align-items: center;
  }

  .savings-hero__withdraw {
    min-height: 44px;
    padding-inline: var(--space-xs);
    margin-block: -10px;
    border: 0;
    background: transparent;
    color: var(--text-accent);
    font-size: 0.6875rem;
  }

  .savings-hero__withdraw:hover {
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .savings-hero__amount {
    font-family: var(--font-display);
    font-size: var(--text-display-balance);
    font-weight: 700;
    letter-spacing: -0.04em;
    line-height: 1;
    color: var(--text-primary);
  }

  .savings-hero__totals {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    padding-top: var(--space-md);
    border-top: 1px solid var(--border-subtle);
  }

  .savings-hero__total-cell {
    display: grid;
    gap: 4px;
    padding-inline: var(--space-sm);
    min-width: 0;
  }

  .savings-hero__total-cell:first-child {
    padding-inline-start: 0;
  }

  .savings-hero__total-cell:last-child {
    padding-inline-end: 0;
  }

  .savings-hero__total-cell + .savings-hero__total-cell {
    border-left: 1px solid var(--border-subtle);
  }

  .savings-hero__total-val {
    font-family: var(--font-mono);
    font-size: var(--text-body-strong);
    font-weight: 600;
    color: var(--text-primary);
  }

  /* Activity Ledger */
  .activity-section {
    --stack-space: var(--space-sm);
  }

  .activity-section__header {
    align-items: baseline;
    padding-inline: 2px;
  }

  .activity-section__title {
    font-size: var(--text-section-title);
  }

  .activity-empty {
    --stack-space: var(--space-sm);
  }

  .activity-empty__title {
    font-weight: 600;
    color: var(--text-primary);
  }

  .activity-list {
    list-style: none;
    display: grid;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-card);
    overflow: hidden;
  }

  .activity-list__item + .activity-list__item {
    border-top: 1px solid var(--border-subtle);
  }

  .activity-row {
    width: 100%;
    min-height: 60px;
    display: grid;
    grid-template-columns: 76px minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-sm) var(--space-md);
    text-align: left;
    text-decoration: none;
    color: var(--text-primary);
    background-color: transparent;
    border: 0;
    transition: background-color 120ms ease;
  }

  .activity-row:not(.activity-row--static):hover {
    background-color: var(--bg-subtle);
    text-decoration: none;
  }

  .activity-row__gutter {
    display: grid;
    gap: 2px;
    padding-right: var(--space-sm);
    border-right: 1px solid var(--border-subtle);
  }

  .activity-row__date {
    font-size: 0.625rem;
    color: var(--text-primary);
  }

  .activity-row__kind {
    font-size: 0.5625rem;
  }

  .activity-row__body {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .activity-row__label {
    font-size: var(--text-body-strong);
    font-weight: 600;
    color: var(--text-primary);
  }

  .activity-row__sub {
    font-size: 0.625rem;
  }

  .activity-row__right {
    display: inline-flex;
    align-items: center;
    gap: var(--space-xs);
    flex-shrink: 0;
  }

  .activity-row__amount {
    font-size: var(--text-body-strong);
    font-weight: 600;
    white-space: nowrap;
  }

  .activity-row__chevron {
    color: var(--text-muted);
    font-size: 1.125rem;
    line-height: 1;
  }
}
</style>
