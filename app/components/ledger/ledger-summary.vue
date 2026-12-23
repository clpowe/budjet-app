<script setup lang="ts">
import { computed, ref } from "vue";
import BlueprintFrame from "../ui/blueprint-frame.vue";
import AllowanceRuler from "../ui/allowance-ruler.vue";
import StatusBadge from "../ui/status-badge.vue";
import { formatLocalDate } from "../../../shared/utils/local-date";
import { formatCents, formatCompactMoney } from "../../../shared/utils/money-cents";

const props = defineProps<{
  history?: boolean;
  day: string;
  today: string;
  spentCents: bigint;
  limitCents: bigint;
  disabled: boolean;
}>();

const emit = defineEmits<{ add: [] }>();

const addButton = ref<HTMLButtonElement>();
defineExpose({ addButton });

const balance = computed(() => props.limitCents - props.spentCents);
const isOver = computed(() => balance.value < 0n);
const balanceText = computed(() => formatCents(isOver.value ? -balance.value : balance.value));

const percentUsed = computed(() => {
  if (props.limitCents <= 0n) return props.spentCents > 0n ? 100 : 0;
  return Math.round((Number(props.spentCents) / Number(props.limitCents)) * 100);
});

const spentLabel = computed(() => `${formatCompactMoney(props.spentCents)} SPENT`);
const remainingLabel = computed(() =>
  isOver.value
    ? `+${formatCompactMoney(-balance.value)} OVER`
    : `${formatCompactMoney(balance.value)} LEFT`,
);
const rightScaleLabel = computed(() => formatCompactMoney(props.limitCents));

const heroOverline = computed(() => {
  if (props.history) {
    return `${formatLocalDate(props.day, { weekday: "long" })} · ${formatLocalDate(props.day, { month: "short", day: "numeric" })}`;
  }
  return isOver.value ? "Over daily allowance" : "Left today";
});

const heroCaption = computed(() => {
  const formattedLimit = formatCents(props.limitCents);
  if (isOver.value) {
    return props.day === props.today
      ? `over today’s ${formattedLimit} budget`
      : `over that day’s ${formattedLimit} budget`;
  }
  return props.day === props.today
    ? `left of ${formattedLimit} today`
    : `left of ${formattedLimit} that day`;
});
</script>

<template>
  <BlueprintFrame
    as="section"
    strong
    guides
    class="summary"
    :class="{ compact: history, over: isOver }"
  >
    <div class="summary__top">
      <p class="summary__overline u-overline u-muted">{{ heroOverline }}</p>
      <StatusBadge
        :tone="isOver ? 'over' : 'payday'"
        :label="isOver ? `Over budget · ${percentUsed}%` : `On track · ${percentUsed}%`"
      />
    </div>

    <div class="summary__figure">
      <div class="summary__balance-wrap">
        <div
          class="balance u-tabular"
          :class="{ 'is-over': isOver }"
          :style="{ '--characters': balanceText.length }"
        >
          {{ balanceText }}
        </div>
      </div>
      <p class="summary__caption">{{ heroCaption }}</p>
    </div>

    <AllowanceRuler
      :spent-cents="spentCents"
      :limit-cents="limitCents"
      :over="isOver"
      :spent-label="spentLabel"
      :remaining-label="remainingLabel"
      left-scale-label="$0"
      :right-scale-label="rightScaleLabel"
      label="Daily spending progress"
    />

    <button
      ref="addButton"
      type="button"
      class="btn summary__add"
      :class="{ 'summary__add--today': !history }"
      data-variant="primary"
      data-size="large"
      :disabled="disabled"
      @click="emit('add')"
    >
      <span aria-hidden="true">+</span> Add expense
    </button>
  </BlueprintFrame>
</template>

<style scoped>
@layer blocks {
  /* Hero Summary Card */
  .summary {
    display: grid;
    gap: var(--space-lg);
    min-width: 0;
  }

  .summary.compact {
    gap: var(--space-md);
  }

  .summary__top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .summary__overline {
    font-size: 0.6875rem;
    color: var(--text-muted);
  }

  .summary__figure {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .summary__balance-wrap {
    container-type: inline-size;
    width: 100%;
    min-width: 0;
  }

  .balance {
    font-family: var(--font-display);
    font-size: min(var(--text-display-balance), max(0.75rem, 150cqi / var(--characters, 6)));
    font-weight: 700;
    letter-spacing: -0.04em;
    line-height: 1.05;
    white-space: nowrap;
    color: var(--text-primary);
  }

  .balance.is-over {
    color: var(--text-danger);
  }

  .summary__caption {
    margin: 0;
    font-size: var(--text-body);
    color: var(--text-muted);
  }

  @media (min-width: 1200px) {
    .summary__add--today {
      display: none;
    }
  }
}
</style>
