<script setup lang="ts">
import { computed } from "vue";
import { billsTone } from "../../../shared/utils/bills";
import { formatLocalDate } from "../../../shared/utils/local-date";
import { formatCents, formatCompactMoney } from "../../../shared/utils/money-cents";
import type { ProjectedPayday } from "../../../shared/utils/paydays";
import type { BillsAccount, BillsForecast } from "../../composables/use-bills-month";
import { dateLabel, daysBetween, money } from "../../utils/bill-format";
import BillsBalanceChart from "../bills-balance-chart.vue";
import UiAllowanceRuler from "../ui/allowance-ruler.vue";
import UiBlueprintFrame from "../ui/blueprint-frame.vue";
import UiStatusBadge from "../ui/status-badge.vue";

const props = defineProps<{
  /** Writes are refused, so the payday actions are too. */
  readOnly?: boolean;
  account: BillsAccount;
  forecast: BillsForecast;
  today: string;
  start: string;
  current: string;
  future: boolean;
  past: boolean;
  nextDeposit?: ProjectedPayday;
  followingDeposit?: ProjectedPayday;
}>();

const emit = defineEmits<{
  movePayday: [deposit: ProjectedPayday];
  confirmPayday: [deposit: ProjectedPayday];
  selectMonth: [date: string];
}>();

const balanceText = computed(() => formatCents(props.forecast.opening));

const rulerBills = computed(() => props.forecast.due);
const rulerLimit = computed(() => {
  // Closing balance plus bills gives all funds available over the month.
  const pool = props.forecast.projected + rulerBills.value;
  return pool > 0n ? pool : 0n;
});

const rulerTone = computed(() =>
  billsTone(props.forecast.lowest, props.account.funding.preferences.cushion),
);

const rulerRemainingLabel = computed(() => {
  if (props.forecast.lowest < 0n) return `${formatCompactMoney(-props.forecast.lowest)} SHORT`;
  return `${formatCompactMoney(props.forecast.projected)} PROJECTED LEFT`;
});

const heroBadge = computed<{
  tone: "on-track" | "watch" | "over" | "payday" | "neutral";
  label: string;
}>(() => {
  // Unreviewed legacy entries make any verdict unreliable.
  if (props.account.rollout === "review" || props.account.rollout === "migrating")
    return { tone: "neutral", label: "ESTIMATE INCOMPLETE" };
  if (props.past) return { tone: "neutral", label: "PAST MONTH" };
  if (rulerTone.value === "danger") return { tone: "over", label: "PROJECTED SHORTFALL" };
  if (rulerTone.value === "warning") return { tone: "watch", label: "LOW BALANCE" };
  if (props.future) return { tone: "neutral", label: "PROJECTED" };
  if (props.start === props.current && props.nextDeposit) {
    const days = daysBetween(props.today, props.nextDeposit.date);
    const dayLabel = days <= 0 ? "TODAY" : `${days}D`;
    return {
      tone: "payday",
      label: `${dayLabel} · ${dateLabel(props.nextDeposit.date, props.today).toUpperCase()}`,
    };
  }
  return { tone: "on-track", label: "AVAILABLE" };
});
</script>

<template>
  <UiBlueprintFrame as="section" strong guides class="account">
    <div class="account__inner c-stack">
      <div class="account__top c-split">
        <span class="u-overline u-muted">{{
          future ? "Carryover from last month" : "Available balance"
        }}</span>
        <UiStatusBadge :tone="heroBadge.tone" :label="heroBadge.label" />
      </div>

      <div
        class="balance u-tabular"
        :style="{ '--characters': balanceText.length }"
        :class="{ negative: forecast.opening < 0n }"
      >
        {{ balanceText }}
      </div>

      <div v-if="start === current && forecast.payday" class="account__runway c-split">
        <div class="account__runway-copy">
          <span class="u-overline u-secondary">
            Before payday · {{ dateLabel(forecast.payday, today) }}
          </span>
          <small>after {{ formatCents(forecast.billsBeforePayday) }} in upcoming bills</small>
        </div>
        <strong
          class="account__runway-amount u-tabular"
          :class="{ negative: forecast.beforePayday < 0n }"
        >
          {{ formatCents(forecast.beforePayday) }}
        </strong>
      </div>

      <div v-if="!future && account.pending.length" class="account__reconcile c-stack">
        <div class="account__metric c-split">
          <span class="u-caption u-muted">Posted balance</span>
          <strong class="u-tabular">{{ formatCents(account.postedBalance) }}</strong>
        </div>
        <div class="account__metric c-split">
          <span class="u-caption u-muted">Pending ({{ account.pending.length }})</span>
          <strong class="u-tabular">{{ money(account.balance - account.postedBalance) }}</strong>
        </div>
      </div>

      <UiAllowanceRuler
        v-if="!past"
        :spent-cents="rulerBills"
        :limit-cents="rulerLimit"
        :spent-label="`${formatCompactMoney(rulerBills)} DUE`"
        :remaining-label="rulerRemainingLabel"
        :right-scale-label="formatCompactMoney(rulerLimit)"
        :over="rulerTone === 'danger'"
        :tone="rulerTone"
        label="Bills compared to projected monthly funds"
      />

      <BillsBalanceChart
        v-if="!past"
        :forecast="forecast"
        :first-day="future ? start : today"
        :cushion="account.funding.preferences.cushion"
      />

      <template v-if="!past && nextDeposit">
        <details :key="nextDeposit.key" class="funding">
          <summary class="funding__summary">
            <span class="funding__title">
              <span
                >{{ future ? "Payday" : "Next payday" }} ·
                {{ dateLabel(nextDeposit.date, today) }}</span
              >
              <small>Projected deposit</small>
            </span>
            <strong class="recommended u-tabular">
              {{ formatCents(nextDeposit.projectedAmount) }}
            </strong>
            <span class="disclosure" aria-hidden="true" />
          </summary>

          <div class="funding__body c-stack">
            <div class="account__metric c-split">
              <span class="u-caption u-muted"
                >Through {{ dateLabel(nextDeposit.until, today) }}</span
              >
              <button
                type="button"
                class="btn bills__inline-btn"
                data-variant="secondary"
                data-size="compact"
                :disabled="readOnly"
                @click="emit('movePayday', nextDeposit)"
              >
                Change date
              </button>
            </div>
            <div class="account__metric c-split">
              <span class="u-caption u-muted">Bills to cover</span>
              <strong class="u-tabular">{{ formatCents(nextDeposit.bills) }}</strong>
            </div>
            <div class="account__metric c-split">
              <span class="u-caption u-muted">Balance before deposit</span>
              <strong class="u-tabular" :class="{ negative: nextDeposit.funds < 0n }">
                {{ formatCents(nextDeposit.funds) }}
              </strong>
            </div>
            <div class="account__metric c-split">
              <span class="u-caption u-muted">Minimum balance</span>
              <strong class="u-tabular">{{
                formatCents(account.funding.preferences.cushion)
              }}</strong>
            </div>
            <div class="account__metric c-split">
              <span class="u-caption u-muted">Projected low</span>
              <strong class="u-tabular" :class="{ negative: nextDeposit.lowest < 0n }">
                {{ formatCents(nextDeposit.lowest) }}
              </strong>
            </div>

            <button
              v-if="!future"
              type="button"
              class="btn"
              data-variant="primary"
              data-size="large"
              :disabled="readOnly"
              @click="emit('confirmPayday', nextDeposit)"
            >
              Confirm deposit
            </button>

            <div v-if="followingDeposit" class="funding__following c-split">
              <span class="u-caption u-muted">
                {{ dateLabel(followingDeposit.date, today) }} · Projected deposit
              </span>
              <strong class="u-tabular">{{ formatCents(followingDeposit.projectedAmount) }}</strong>
            </div>
          </div>
        </details>
      </template>

      <template v-if="!past">
        <details :key="start" class="projection">
          <summary class="funding__summary">
            <span>Projected month-end</span>
            <strong class="u-tabular" :class="{ negative: forecast.projected < 0n }">
              {{ formatCents(forecast.projected) }}
            </strong>
            <span class="disclosure" aria-hidden="true" />
          </summary>
          <div class="funding__body c-stack">
            <div v-if="future" class="account__metric c-split">
              <span class="u-caption u-muted">Projected opening</span>
              <strong class="u-tabular">{{ formatCents(forecast.opening) }}</strong>
            </div>
            <div class="account__metric c-split">
              <span class="u-caption u-muted">Scheduled bills</span>
              <strong class="u-tabular">{{ formatCents(forecast.due) }}</strong>
            </div>
            <div class="account__metric c-split">
              <span class="u-caption u-muted">Payday contributions</span>
              <strong class="u-tabular">{{ formatCents(forecast.monthTotal) }}</strong>
            </div>
          </div>
        </details>

        <button
          v-if="start === current && forecast.previousDue"
          type="button"
          class="btn bills__prev-due"
          data-variant="secondary"
          @click="emit('selectMonth', forecast.previousDue + '-01')"
        >
          Review outstanding entries from
          {{
            formatLocalDate(forecast.previousDue + "-01", {
              month: "long",
              year: "numeric",
            })
          }}
        </button>
      </template>
    </div>
  </UiBlueprintFrame>
</template>

<style scoped>
@layer blocks {
  .account {
    container-type: inline-size;
  }

  .account__inner {
    --stack-space: var(--space-md);
  }

  .account__top {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-sm);
  }

  .balance {
    font-family: var(--font-display);
    font-weight: 700;
    letter-spacing: -0.04em;
    line-height: 1.05;
    white-space: nowrap;
    font-size: clamp(16px, min(13cqi, calc(135cqi / max(var(--characters, 6), 6))), 3.5rem);
    color: var(--text-primary);
  }

  .account__runway {
    padding-block: var(--space-sm);
    border-top: 1px dashed var(--border-default);
    border-bottom: 1px dashed var(--border-default);
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .account__runway-copy {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .account__runway-amount {
    font-family: var(--font-mono);
    font-size: 1.125rem;
    font-weight: 700;
    white-space: nowrap;
  }

  .account__reconcile {
    --stack-space: var(--space-xs);
    padding-bottom: var(--space-xs);
  }

  .account__metric {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .account__metric strong {
    font-family: var(--font-mono);
    font-size: var(--text-body);
  }

  .funding,
  .projection {
    border-top: 1px solid var(--border-subtle);
  }

  .funding__summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs) var(--space-sm);
    min-height: 44px;
    padding-block: var(--space-sm);
    font-size: var(--text-body-strong);
    color: var(--text-primary);
  }

  .funding__summary::-webkit-details-marker {
    display: none;
  }

  .funding__title {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .funding__title small {
    font-family: var(--font-mono);
    font-size: var(--text-overline);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .recommended {
    margin-inline-start: auto;
    font-family: var(--font-mono);
    font-size: var(--text-card-title);
    color: var(--text-payday);
    white-space: nowrap;
  }

  .projection .funding__summary > strong {
    margin-inline-start: auto;
    font-family: var(--font-mono);
    white-space: nowrap;
  }

  .disclosure {
    flex-shrink: 0;
    width: 7px;
    height: 7px;
    border-top: 1.5px solid var(--text-muted);
    border-right: 1.5px solid var(--text-muted);
    transform: rotate(45deg);
    transition: transform 120ms ease;
  }

  details[open] > summary > .disclosure {
    transform: rotate(135deg);
  }

  .funding__body {
    --stack-space: var(--space-sm);
    padding: var(--space-sm) 0 var(--space-xs);
    border-top: 1px dashed var(--border-subtle);
  }

  .funding__following {
    padding-top: var(--space-sm);
    border-top: 1px solid var(--border-subtle);
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .bills__inline-btn {
    min-height: 44px;
  }

  .bills__prev-due {
    width: 100%;
    white-space: normal;
    text-align: center;
    padding-block: var(--space-sm);
  }

  .negative {
    color: var(--text-danger);
  }

  @container (width < 15rem) {
    .funding__title {
      flex-basis: 100%;
    }

    .recommended,
    .projection .funding__summary > strong {
      margin-inline-start: 0;
    }
  }
}
</style>
