<script setup lang="ts">
import { computed } from "vue";
import type { ActiveForecast } from "../../../shared/utils/bill-active-forecast";
import { formatCents } from "../../../shared/utils/money-cents";
import { urgentShortfall, type StatusView } from "../../utils/bill-active-view";
import { dateLabel } from "../../utils/bill-format";
import BillsBalanceChart from "../bills-balance-chart.vue";
import UiBlueprintFrame from "../ui/blueprint-frame.vue";
import UiStatusBadge from "../ui/status-badge.vue";

const props = defineProps<{
  balance: bigint;
  pendingCount: number;
  cushion: bigint;
  status: StatusView;
  /** Null when the estimate could not be calculated. */
  forecast: ActiveForecast | null;
  today: string;
  start: string;
  current: string;
  overdueCount: number;
  canWrite: boolean;
}>();

const emit = defineEmits<{
  plan: [key: string];
  move: [key: string];
  confirm: [key: string];
  restore: [key: string];
  review: [seriesId: string, slot: number];
  overdue: [];
  reload: [];
}>();

const isCurrent = computed(() => props.start === props.current);
const future = computed(() => props.start > props.current);
const past = computed(() => props.start < props.current);
const month = computed(() => props.start.slice(0, 7));
const summary = computed(() => props.forecast?.months.find((item) => item.month === month.value));
const guidance = computed(() => props.forecast?.guidance);
/** Only figures that are current and complete may be shown as available. */
const trustworthy = computed(
  () => !["stale", "incomplete", "unavailable"].includes(props.status.status),
);
const balanceText = computed(() => formatCents(props.balance));

const paydays = computed(
  () => guidance.value?.paydays.filter((item) => item.date >= props.start) ?? [],
);
const payday = computed(() => (past.value ? undefined : paydays.value[0]));
const following = computed(() => (past.value ? undefined : paydays.value[1]));
const skipped = computed(
  () => guidance.value?.skipped.filter((item) => item.date >= props.today).slice(0, 3) ?? [],
);
const confirmed = computed(() => guidance.value?.confirmed.slice(-3).reverse() ?? []);

const shortfall = computed(() => props.forecast && urgentShortfall(props.forecast));
/** Risk further ahead, when nothing more urgent is already shown. */
const later = computed(() => (shortfall.value ? null : guidance.value?.horizon.shortfall));

/** The one thing to do next. */
const next = computed(() => {
  if (!props.canWrite) return null;
  const missed = guidance.value?.missed[0];
  if (missed)
    return {
      label: `Review the ${dateLabel(missed.date, props.today)} payday`,
      run: () => emit("confirm", missed.key),
    };
  if (props.overdueCount)
    return {
      label: `Resolve ${props.overdueCount} overdue ${props.overdueCount === 1 ? "bill" : "bills"}`,
      run: () => emit("overdue"),
    };
  const gap = guidance.value?.paydays.find((item) => item.fundingGap > 0n);
  if (gap && trustworthy.value)
    return {
      label: `Plan the ${dateLabel(gap.date, props.today)} deposit`,
      run: () => emit("plan", gap.key),
    };
  return null;
});
</script>

<template>
  <UiBlueprintFrame as="section" strong guides class="account">
    <div class="account__inner c-stack">
      <div class="account__top c-split">
        <span class="u-overline u-muted">Recorded balance</span>
        <UiStatusBadge :tone="status.tone" :label="status.badge" />
      </div>

      <div
        class="balance u-tabular"
        :style="{ '--characters': balanceText.length }"
        :class="{ negative: balance < 0n }"
      >
        {{ balanceText }}
      </div>

      <div class="status" role="status" :data-status="status.status">
        <strong>{{ status.title }}</strong>
        <p>{{ status.detail }}</p>
        <button
          v-if="status.status === 'unavailable'"
          type="button"
          class="btn status__action"
          data-variant="secondary"
          @click="emit('reload')"
        >
          Try again
        </button>
        <button
          v-if="next"
          type="button"
          class="btn status__action"
          data-variant="primary"
          @click="next.run()"
        >
          {{ next.label }}
        </button>
      </div>

      <p v-if="pendingCount" class="u-caption u-muted">
        {{ pendingCount }} pending {{ pendingCount === 1 ? "payment is" : "payments are" }} already
        reflected in this balance.
      </p>

      <template v-if="forecast && guidance">
        <div v-if="shortfall && !past" class="explain c-stack">
          <p>
            First short {{ dateLabel(shortfall.firstNegativeDate, today) }} ·
            {{ formatCents(shortfall.largestDeficit) }} at its worst on
            {{ dateLabel(shortfall.largestDeficitDate, today) }} ·
            {{
              shortfall.recoveryDate
                ? `recovers ${dateLabel(shortfall.recoveryDate, today)}`
                : "no recovery in the forecast"
            }}
          </p>
          <ul v-if="shortfall.triggeringBills.length" aria-label="Bills causing the shortfall">
            <li v-for="bill in shortfall.triggeringBills.slice(0, 3)" :key="bill.id">
              <button
                v-if="bill.seriesId && bill.slot !== undefined && canWrite"
                type="button"
                class="explain__bill"
                aria-haspopup="dialog"
                @click="emit('review', bill.seriesId, bill.slot)"
              >
                <span>{{ bill.name ?? "Bill" }}</span>
                <strong class="u-tabular">{{ formatCents(-bill.amount) }}</strong>
              </button>
              <span v-else class="explain__bill">
                <span>{{ bill.name ?? "Pending payment" }}</span>
                <strong class="u-tabular">{{ formatCents(-bill.amount) }}</strong>
              </span>
            </li>
          </ul>
        </div>
        <p v-else-if="later && trustworthy" class="explain u-caption">
          Later risk: short {{ formatCents(later.largestDeficit) }} from
          {{ dateLabel(later.firstNegativeDate, today) }}.
        </p>

        <details v-if="isCurrent" class="disclose">
          <summary>
            <span>Available now</span>
            <strong class="u-tabular">
              {{ trustworthy ? formatCents(guidance.availability.available) : "—" }}
            </strong>
          </summary>
          <dl class="disclose__body">
            <div>
              <dt>Recorded balance</dt>
              <dd>{{ formatCents(guidance.availability.recorded) }}</dd>
            </div>
            <div>
              <dt>Overdue bills</dt>
              <dd>{{ formatCents(guidance.availability.overdue) }}</dd>
            </div>
            <div>
              <dt>Bills before next payday</dt>
              <dd>{{ formatCents(guidance.availability.billsBeforeNextDeposit) }}</dd>
            </div>
            <div>
              <dt>Carried over for later bills</dt>
              <dd>{{ formatCents(guidance.availability.extraCarryover) }}</dd>
            </div>
            <div>
              <dt>Cushion (minimum balance)</dt>
              <dd>{{ formatCents(guidance.availability.cushion) }}</dd>
            </div>
            <div v-if="guidance.availability.gap > 0n">
              <dt>Funding gap</dt>
              <dd class="negative">{{ formatCents(guidance.availability.gap) }}</dd>
            </div>
          </dl>
        </details>

        <BillsBalanceChart
          v-if="!past && summary"
          :forecast="{
            opening: summary.opening,
            timeline: forecast.timeline.filter((row) => row.date.startsWith(month)),
          }"
          :first-day="future ? start : today"
          :cushion="cushion"
        />

        <details v-if="payday" :key="payday.key" class="disclose">
          <summary>
            <span>
              {{ future ? "Payday" : "Next payday" }} · {{ dateLabel(payday.date, today) }}
              <small>{{
                payday.expectedOverride === null ? "Expected deposit" : "Expected · changed"
              }}</small>
            </span>
            <strong class="u-tabular">{{ formatCents(payday.expected) }}</strong>
          </summary>
          <dl class="disclose__body">
            <div>
              <dt>Recommended deposit</dt>
              <dd>{{ trustworthy ? formatCents(payday.recommended) : "—" }}</dd>
            </div>
            <div>
              <dt>Funding gap</dt>
              <dd :class="{ negative: payday.fundingGap > 0n }">
                {{ trustworthy ? formatCents(payday.fundingGap) : "—" }}
              </dd>
            </div>
            <div>
              <dt>Balance before deposit</dt>
              <dd :class="{ negative: payday.before < 0n }">{{ formatCents(payday.before) }}</dd>
            </div>
            <div>
              <dt>Bills need through {{ dateLabel(payday.windowEnd, today) }}</dt>
              <dd>{{ formatCents(payday.peakNeed) }}</dd>
            </div>
            <div>
              <dt>Cushion</dt>
              <dd>{{ formatCents(payday.cushion) }}</dd>
            </div>
          </dl>
          <p class="u-caption u-muted">
            The recommendation covers the largest need over 30 days plus your cushion. It never
            replaces what you expect to deposit.
          </p>
          <div v-if="canWrite" class="disclose__actions">
            <button
              type="button"
              class="btn"
              data-variant="secondary"
              @click="emit('plan', payday.key)"
            >
              Plan deposit
            </button>
            <button
              type="button"
              class="btn"
              data-variant="secondary"
              @click="emit('move', payday.key)"
            >
              Change date
            </button>
            <button
              v-if="!future"
              type="button"
              class="btn"
              data-variant="primary"
              @click="emit('confirm', payday.key)"
            >
              Confirm deposit
            </button>
          </div>
          <p v-if="following" class="u-caption u-muted">
            Then {{ dateLabel(following.date, today) }} · {{ formatCents(following.expected) }}
          </p>
        </details>

        <ul v-if="skipped.length && canWrite" class="notes" aria-label="Skipped paydays">
          <li v-for="item in skipped" :key="item.key">
            <span>{{ dateLabel(item.date, today) }} payday skipped</span>
            <button
              type="button"
              class="btn"
              data-variant="secondary"
              data-size="compact"
              @click="emit('restore', item.key)"
            >
              Restore
            </button>
          </li>
        </ul>

        <details v-if="summary && !past" :key="month" class="disclose">
          <summary>
            <span>Projected month-end</span>
            <strong class="u-tabular" :class="{ negative: summary.closing < 0n }">
              {{ formatCents(summary.closing) }}
            </strong>
          </summary>
          <dl class="disclose__body">
            <div>
              <dt>{{ future ? "Projected opening" : "Opening" }}</dt>
              <dd>{{ formatCents(summary.opening) }}</dd>
            </div>
            <div>
              <dt>Bills</dt>
              <dd>{{ formatCents(summary.bills) }}</dd>
            </div>
            <div>
              <dt>Deposits and income</dt>
              <dd>{{ formatCents(summary.income) }}</dd>
            </div>
            <div>
              <dt>Lowest point</dt>
              <dd :class="{ negative: summary.low < 0n }">{{ formatCents(summary.low) }}</dd>
            </div>
          </dl>
        </details>

        <details v-if="confirmed.length" class="disclose">
          <summary><span>Recent deposits</span></summary>
          <dl class="disclose__body">
            <div v-for="item in confirmed" :key="item.key">
              <dt>{{ dateLabel(item.date, today) }} · expected {{ formatCents(item.expected) }}</dt>
              <dd>{{ formatCents(item.actual) }}</dd>
            </div>
          </dl>
        </details>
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

  .status {
    display: grid;
    gap: 2px;
    padding-block: var(--space-sm);
    border-top: 1px dashed var(--border-default);
    border-bottom: 1px dashed var(--border-default);
  }

  .status p {
    color: var(--text-secondary);
    font-size: var(--text-body);
  }

  .status__action {
    justify-self: stretch;
    min-height: 44px;
    margin-top: var(--space-sm);
    white-space: normal;
  }

  .explain {
    --stack-space: var(--space-xs);
    font-size: var(--text-body);
  }

  .explain ul,
  .notes {
    display: grid;
    gap: var(--space-xs);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .explain__bill {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: var(--space-xs) var(--space-md);
    width: 100%;
    min-height: 44px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--text-primary);
    font-family: var(--font-body);
    letter-spacing: 0;
    text-transform: none;
  }

  .notes li {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: var(--space-sm);
    font-size: var(--text-body);
  }

  .notes .btn,
  .disclose__actions .btn {
    min-height: 44px;
  }

  .disclose {
    border-top: 1px solid var(--border-subtle);
  }

  .disclose summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs) var(--space-sm);
    min-height: 44px;
    padding-block: var(--space-sm);
    font-size: var(--text-body-strong);
    color: var(--text-primary);
    cursor: pointer;
  }

  .disclose summary::after {
    content: "";
    width: 7px;
    height: 7px;
    border-top: 1.5px solid var(--text-muted);
    border-right: 1.5px solid var(--text-muted);
    transform: rotate(45deg);
  }

  .disclose[open] > summary::after {
    transform: rotate(135deg);
  }

  .disclose summary::-webkit-details-marker {
    display: none;
  }

  .disclose summary > span {
    display: grid;
    min-width: 0;
  }

  .disclose summary small {
    font-family: var(--font-mono);
    font-size: var(--text-overline);
    letter-spacing: 0.06em;
    text-transform: uppercase;
  }

  .disclose summary > strong {
    margin-inline-start: auto;
    font-family: var(--font-mono);
    white-space: nowrap;
  }

  .disclose__body {
    display: grid;
    gap: var(--space-sm);
    margin: 0;
    padding: var(--space-sm) 0;
    border-top: 1px dashed var(--border-subtle);
  }

  .disclose__body div {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-md);
  }

  .disclose__body dt {
    font-size: var(--text-caption);
    color: var(--text-muted);
  }

  .disclose__body dd {
    margin: 0;
    font-family: var(--font-mono);
    font-weight: 700;
  }

  .disclose__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
    padding-block: var(--space-sm);
  }

  .disclose__actions .btn {
    flex: 1 1 140px;
  }

  .negative {
    color: var(--text-danger);
  }
}
</style>
