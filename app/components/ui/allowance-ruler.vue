<script setup lang="ts">
import { computed } from "vue";
import { formatCents } from "../../../shared/utils/money-cents";

const props = withDefaults(
  defineProps<{
    spentCents: bigint;
    limitCents: bigint;
    spentLabel?: string;
    remainingLabel?: string;
    leftScaleLabel?: string;
    rightScaleLabel?: string;
    over?: boolean;
    tone?: "default" | "payday" | "warning" | "danger";
    label?: string;
  }>(),
  {
    spentLabel: undefined,
    remainingLabel: undefined,
    leftScaleLabel: "$0",
    rightScaleLabel: undefined,
    over: undefined,
    tone: "default",
    label: "Allowance progress",
  },
);

function formatCompactMoney(cents: bigint): string {
  const formatted = formatCents(cents);
  return formatted.endsWith(".00") ? formatted.slice(0, -3) : formatted;
}

const isOver = computed(() => {
  if (props.over !== undefined) return props.over;
  return props.limitCents > 0n ? props.spentCents > props.limitCents : props.spentCents > 0n;
});

const effectiveTone = computed(() => {
  if (isOver.value || props.tone === "danger") return "danger";
  if (props.tone === "warning") return "warning";
  if (props.tone === "payday") return "payday";
  return "default";
});

const fillPercent = computed(() => {
  if (props.limitCents <= 0n) {
    return props.spentCents > 0n ? 100 : 0;
  }
  const scaled = (props.spentCents * 1000n) / props.limitCents;
  const clamped = scaled < 0n ? 0n : scaled > 1000n ? 1000n : scaled;
  return Number(clamped) / 10;
});

const resolvedSpentLabel = computed(
  () => props.spentLabel ?? `${formatCompactMoney(props.spentCents)} SPENT`,
);

const resolvedRemainingLabel = computed(() => {
  if (props.remainingLabel !== undefined) return props.remainingLabel;
  const diff = props.limitCents - props.spentCents;
  if (diff < 0n) {
    return `+${formatCompactMoney(-diff)} OVER`;
  }
  return `${formatCompactMoney(diff)} LEFT`;
});

const resolvedRightScaleLabel = computed(
  () => props.rightScaleLabel ?? formatCompactMoney(props.limitCents),
);

const ariaValueText = computed(
  () => `${resolvedSpentLabel.value}, ${resolvedRemainingLabel.value}`,
);
</script>

<template>
  <div class="allowance-ruler" :class="`allowance-ruler--${effectiveTone}`">
    <div class="allowance-ruler__header u-overline u-tabular">
      <span class="allowance-ruler__dim-label allowance-ruler__dim-label--start">
        {{ resolvedSpentLabel }}
      </span>
      <span class="allowance-ruler__dim-line" aria-hidden="true" />
      <span class="allowance-ruler__dim-label allowance-ruler__dim-label--end">
        {{ resolvedRemainingLabel }}
      </span>
    </div>

    <div
      class="allowance-ruler__track"
      role="progressbar"
      :aria-label="label"
      :aria-valuenow="Math.round(fillPercent)"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuetext="ariaValueText"
    >
      <div class="allowance-ruler__fill" :style="{ width: `${fillPercent}%` }" />
    </div>

    <div class="allowance-ruler__ticks" aria-hidden="true">
      <span class="allowance-ruler__major-ticks" />
    </div>

    <div class="allowance-ruler__scale u-overline u-tabular">
      <span>{{ leftScaleLabel }}</span>
      <span>{{ resolvedRightScaleLabel }}</span>
    </div>
  </div>
</template>

<style scoped>
@layer blocks {
  .allowance-ruler {
    --ruler-fill: var(--bg-accent);
    --ruler-soft: var(--bg-accent-soft);
    --ruler-end-text: var(--text-accent);
    display: grid;
    gap: 5px;
    min-width: 0;
  }

  .allowance-ruler--payday {
    --ruler-fill: var(--bg-payday);
    --ruler-soft: var(--bg-payday-soft);
    --ruler-end-text: var(--text-payday);
  }

  .allowance-ruler--warning {
    --ruler-fill: var(--bg-warning);
    --ruler-soft: var(--bg-warning-soft);
    --ruler-end-text: var(--text-warning);
  }

  .allowance-ruler--danger {
    --ruler-fill: var(--bg-danger);
    --ruler-soft: var(--bg-danger-soft);
    --ruler-end-text: var(--text-danger);
  }

  .allowance-ruler__header {
    display: grid;
    grid-template-columns: auto minmax(12px, 1fr) auto;
    align-items: center;
    gap: var(--space-sm);
    font-size: 0.625rem;
    letter-spacing: 0.08em;
    color: var(--text-secondary);
  }

  .allowance-ruler__dim-label--end {
    color: var(--ruler-end-text);
  }

  .allowance-ruler__dim-line {
    position: relative;
    height: 1px;
    background-color: var(--ruler-dim-line);
  }

  .allowance-ruler__dim-line::before,
  .allowance-ruler__dim-line::after {
    content: "";
    position: absolute;
    top: -3px;
    width: 1px;
    height: 7px;
    background-color: var(--ruler-dim-line);
  }

  .allowance-ruler__dim-line::before {
    left: 0;
  }

  .allowance-ruler__dim-line::after {
    right: 0;
  }

  .allowance-ruler__track {
    position: relative;
    height: 12px;
    width: 100%;
    background-color: var(--ruler-soft);
    border: 1px solid var(--border-ink);
    overflow: hidden;
  }

  .allowance-ruler__fill {
    height: 100%;
    background-color: var(--ruler-fill);
    transition: width 180ms ease;
  }

  .allowance-ruler__ticks {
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

  .allowance-ruler__major-ticks {
    position: absolute;
    inset: 0;
    background-image: linear-gradient(to right, var(--border-ink) 0 1px, transparent 1px);
    background-size: 25% 6px;
    background-repeat: repeat-x;
    border-right: 1px solid var(--border-ink);
  }

  .allowance-ruler__scale {
    display: flex;
    justify-content: space-between;
    font-size: 0.625rem;
    color: var(--text-muted);
  }
}
</style>
