<script setup lang="ts">
import BlueprintFrame from "./ui/blueprint-frame.vue";
import StatusBadge from "./ui/status-badge.vue";
import { formatLocalDate } from "../../shared/utils/local-date";
import { formatCents } from "../../shared/utils/money-cents";
import { monthlyPace, type MonthlyPaceStatus } from "../../shared/utils/monthly-pace";

const PACE_META: Record<
  MonthlyPaceStatus,
  { label: string; badge: "payday" | "watch" | "over"; tone: "on-track" | "watch" | "over" }
> = {
  "on-track": { label: "On track", badge: "payday", tone: "on-track" },
  watch: { label: "Watch spending", badge: "watch", tone: "watch" },
  used: { label: "Budget used", badge: "watch", tone: "watch" },
  "off-track": { label: "Off track", badge: "over", tone: "over" },
  over: { label: "Over budget", badge: "over", tone: "over" },
};

const props = defineProps<{ today: string; limits: bigint[]; spent: bigint }>();

const month = computed(() => formatLocalDate(props.today, { month: "long" }));
const pace = computed(() => monthlyPace(props.limits, Number(props.today.slice(-2)), props.spent));
const paceMeta = computed(() => PACE_META[pace.value.status]);

function ratio(amount: bigint) {
  if (pace.value.budget <= 0n) return 0;
  const raw = (Number(amount) / Number(pace.value.budget)) * 100;
  return Math.max(0, Math.min(100, raw));
}

const spentPercent = computed(() => `${ratio(props.spent)}%`);
const expectedPercent = computed(() => ratio(pace.value.expected));
const expectedLabelAlign = computed(() => {
  if (expectedPercent.value <= 18) return "start";
  if (expectedPercent.value >= 82) return "end";
  return "center";
});

const varianceLabel = computed(() => {
  if (pace.value.difference > 0n) return `${formatCents(pace.value.difference)} over pace`;
  if (pace.value.difference < 0n) return `${formatCents(-pace.value.difference)} under pace`;
  return "Right on pace";
});
</script>

<template>
  <BlueprintFrame
    as="section"
    class="monthly"
    aria-labelledby="month-title"
    :data-tone="paceMeta.tone"
  >
    <div class="monthly__head">
      <div class="monthly__title-group">
        <h2 id="month-title" class="monthly__title">
          {{ month }}<span class="u-visually-hidden"> overview</span>
        </h2>
        <StatusBadge :tone="paceMeta.badge" :label="paceMeta.label" />
      </div>

      <div class="monthly__link-wrap">
        <span class="monthly__summary u-mono u-tabular">
          <strong>{{ formatCents(spent) }}</strong>
          <span class="u-visually-hidden"> spent of </span>
          <span class="monthly__budget-part">{{ formatCents(pace.budget) }}</span>
        </span>
        <NuxtLink to="/history" class="monthly__link" aria-label="View spending history">
          <span class="monthly__chevron" aria-hidden="true">›</span>
        </NuxtLink>
      </div>
    </div>

    <div class="monthly__bar-block">
      <div class="monthly__marker-row" aria-hidden="true">
        <span
          class="monthly__marker-label u-overline u-tabular"
          :data-align="expectedLabelAlign"
          :style="{ left: `${expectedPercent}%` }"
        >
          BY TODAY {{ formatCents(pace.expected) }}
        </span>
      </div>

      <div class="monthly__track" aria-hidden="true">
        <div class="monthly__fill" :style="{ width: spentPercent }" />
        <i class="monthly__marker" :style="{ left: `${expectedPercent}%` }" />
      </div>

      <div class="monthly__ticks" aria-hidden="true">
        <span class="monthly__major-ticks" />
      </div>
    </div>

    <dl class="monthly__metrics">
      <div class="monthly__metric monthly__metric--left">
        <dt class="u-overline">
          <span class="monthly__label-short">
            {{ pace.remaining < 0n ? "Over budget" : "Left" }}
          </span>
          <span class="monthly__label-wide">
            {{ pace.remaining < 0n ? "Over budget" : "Left this month" }}
          </span>
        </dt>
        <dd class="u-mono u-tabular">
          {{ formatCents(pace.remaining < 0n ? -pace.remaining : pace.remaining) }}
        </dd>
      </div>

      <div class="monthly__metric monthly__metric--pace pace">
        <dt class="u-overline">Pace</dt>
        <dd class="u-mono u-tabular">
          <span class="monthly__pace-expected u-overline u-muted">
            By today {{ formatCents(pace.expected) }}
          </span>
          <strong class="monthly__pace-value">{{ varianceLabel }}</strong>
        </dd>
      </div>

      <div class="monthly__metric monthly__metric--projected">
        <dt class="u-overline">Projected</dt>
        <dd class="u-mono u-tabular">{{ formatCents(pace.projected) }}</dd>
      </div>

      <div class="monthly__metric monthly__metric--daily daily">
        <dt class="u-overline">
          {{ pace.daysLeft ? "Daily target" : "Left today" }}
        </dt>
        <dd class="u-mono u-tabular">{{ formatCents(pace.daily) }}</dd>
      </div>
    </dl>

    <p v-if="pace.remaining <= 0n" class="monthly__note">
      No budget left for {{ month }}. You can still log expenses.
    </p>
    <p v-else-if="!pace.daysLeft" class="monthly__note">Today is the last day of {{ month }}.</p>
    <p v-else-if="pace.difference > 0n" class="monthly__note">
      Starting tomorrow, spend {{ formatCents(pace.reduction) }} less per day to finish within
      budget.
    </p>
  </BlueprintFrame>
</template>

<style scoped>
@layer blocks {
  .monthly {
    container-type: inline-size;
    display: grid;
    gap: var(--space-lg);
    overflow-wrap: anywhere;
  }

  .monthly__head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-sm);
  }

  .monthly__title-group {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .monthly__title {
    font-size: clamp(0.9375rem, 4.5cqi, var(--text-section-title));
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--text-primary);
  }

  .monthly__link-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding-inline: 2px;
    white-space: nowrap;
  }

  .monthly__summary {
    display: inline-flex;
    align-items: center;
    font-size: var(--text-caption);
    font-weight: 500;
    color: var(--text-muted);
  }

  .monthly__link-wrap:hover .monthly__summary,
  .monthly__link-wrap:hover .monthly__chevron {
    color: var(--text-accent);
  }

  .monthly__summary strong {
    color: var(--text-primary);
    font-weight: 600;
  }

  .monthly__link {
    display: inline-flex;
    align-items: center;
    color: var(--text-muted);
    text-decoration: none;
  }

  .monthly__link::after {
    content: "";
    position: absolute;
    inset-inline: -4px;
    top: 50%;
    min-height: 44px;
    transform: translateY(-50%);
  }

  .monthly__link:hover {
    text-decoration: none;
  }

  .monthly__budget-part::before {
    content: "/";
    margin-inline: 4px;
    color: var(--text-muted);
  }

  .monthly__chevron {
    margin-inline-start: 4px;
    font-size: 1rem;
    line-height: 1;
    color: var(--text-muted);
  }

  @container (width < 24rem) {
    .monthly__summary {
      font-size: 0.6875rem;
      letter-spacing: -0.02em;
    }

    .monthly__budget-part::before {
      margin-inline: 2px;
    }

    .monthly__chevron {
      margin-inline-start: 2px;
    }
  }

  .monthly__bar-block {
    display: grid;
    gap: 6px;
    min-width: 0;
  }

  .monthly__marker-row {
    position: relative;
    height: 16px;
  }

  .monthly__marker-label {
    position: absolute;
    top: 0;
    font-size: 0.625rem;
    letter-spacing: 0.06em;
    color: var(--text-accent);
    white-space: nowrap;
    transform: translateX(-50%);
  }

  .monthly__marker-label[data-align="start"] {
    transform: translateX(0);
  }

  .monthly__marker-label[data-align="end"] {
    transform: translateX(-100%);
  }

  .monthly__track {
    position: relative;
    height: 12px;
    width: 100%;
    background-color: var(--track-empty);
    border: 1px solid var(--border-ink);
  }

  .monthly__fill {
    height: 100%;
    background-color: var(--tone-solid, var(--bg-accent));
    transition: width 180ms ease;
  }

  .monthly__marker {
    position: absolute;
    top: -5px;
    bottom: -5px;
    width: 2px;
    transform: translateX(-50%);
    background-color: var(--text-accent);
    box-shadow: 0 0 0 1px var(--bg-surface);
  }

  .monthly__ticks {
    position: relative;
    height: 6px;
    background-image: repeating-linear-gradient(
      to right,
      var(--ruler-dim-line) 0 1px,
      transparent 1px 5%
    );
    background-size: 100% 3px;
    background-repeat: no-repeat;
    background-position: top left;
  }

  .monthly__major-ticks {
    position: absolute;
    inset: 0;
    background-image: linear-gradient(to right, var(--border-ink) 0 1px, transparent 1px);
    background-size: 25% 6px;
    background-repeat: repeat-x;
    border-right: 1px solid var(--border-ink);
  }

  .monthly__metrics {
    margin: 0;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    border-top: 1px solid var(--border-subtle);
    padding-top: var(--space-md);
    row-gap: var(--space-md);
  }

  .monthly__metric {
    display: grid;
    gap: 4px;
    align-content: start;
    min-width: 0;
  }

  .monthly__metric dt {
    font-size: 0.625rem;
    letter-spacing: 0.08em;
    color: var(--text-muted);
  }

  .monthly__metric dd {
    margin: 0;
    font-size: var(--text-body-strong);
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.25;
  }

  .monthly__label-wide {
    display: none;
  }

  /* On mobile/tablet, pace variance sits as a full-width top row inside the metrics strip */
  .monthly__metric--pace {
    order: -1;
    grid-column: 1 / -1;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-sm);
    padding-bottom: var(--space-md);
    border-bottom: 1px dashed var(--border-default);
  }

  .monthly__metric--pace dd {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-sm);
    flex: 1 1 auto;
  }

  .monthly__pace-expected {
    font-size: 0.625rem;
    color: var(--text-muted);
  }

  .monthly__pace-value {
    color: var(--tone-fg, var(--text-primary));
    font-size: var(--text-caption);
    font-weight: 600;
  }

  .monthly__metric--projected {
    padding-inline: var(--space-md);
    border-inline: 1px solid var(--border-subtle);
  }

  .monthly__metric--left {
    padding-inline-end: var(--space-md);
  }

  .monthly__metric--daily {
    padding-inline-start: var(--space-md);
  }

  .monthly__note {
    margin: 0;
    font-size: var(--text-caption);
    color: var(--text-muted);
    padding-top: var(--space-sm);
    border-top: 1px dashed var(--border-subtle);
  }

  @container (width < 18rem) {
    .monthly__metrics {
      grid-template-columns: minmax(0, 1fr);
    }

    .monthly__metric--left,
    .monthly__metric--projected,
    .monthly__metric--daily {
      padding-inline: 0;
      border-inline: 0;
      padding-top: var(--space-sm);
      border-top: 1px solid var(--border-subtle);
    }
  }

  @media (min-width: 1200px) {
    .monthly__metrics {
      grid-template-columns: repeat(4, minmax(0, 1fr));
      padding-top: var(--space-lg);
      row-gap: 0;
    }

    .monthly__label-short {
      display: none;
    }

    .monthly__label-wide {
      display: inline;
    }

    .monthly__metric--pace {
      order: 0;
      grid-column: auto;
      display: grid;
      gap: 4px;
      padding-bottom: 0;
      border-bottom: 0;
      padding-inline: var(--space-xl);
      border-inline-start: 1px solid var(--border-subtle);
    }

    .monthly__metric--pace dd {
      display: block;
    }

    .monthly__pace-expected {
      display: none;
    }

    .monthly__pace-value {
      font-size: var(--text-body-strong);
    }

    .monthly__metric--left {
      padding-inline-end: var(--space-xl);
    }

    .monthly__metric--daily {
      order: 2;
      padding-inline: var(--space-xl);
      border-inline-start: 1px solid var(--border-subtle);
    }

    .monthly__metric--projected {
      order: 3;
      padding-inline-start: var(--space-xl);
      padding-inline-end: 0;
      border-inline-start: 1px solid var(--border-subtle);
      border-inline-end: 0;
    }

    .monthly__metric dd {
      font-size: 1.25rem;
      letter-spacing: -0.025em;
    }
  }
}
</style>
