<script setup lang="ts">
import { useId } from "vue";

defineProps<{ title: string; meta?: string }>();

const titleId = useId();
</script>

<template>
  <section class="chart-card c-card c-stack" :aria-labelledby="titleId">
    <header class="chart-card__header c-split">
      <h2 :id="titleId" class="chart-card__title">{{ title }}</h2>
      <span v-if="meta" class="u-overline u-muted">{{ meta }}</span>
    </header>

    <div v-if="$slots.legend" class="chart-card__legend">
      <slot name="legend" />
    </div>

    <div class="chart-card__plot">
      <slot />
    </div>

    <slot name="footer" />
  </section>
</template>

<style scoped>
@layer blocks {
  .chart-card {
    --stack-space: var(--space-md);
    align-content: start;
  }

  .chart-card__header {
    align-items: baseline;
  }

  .chart-card__title {
    font-size: var(--text-section-title);
  }

  .chart-card__legend {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
    font-size: var(--text-caption);
    color: var(--text-secondary);
  }

  .chart-card__legend :deep(.chart-key) {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .chart-card__legend :deep(.chart-key i[data-mark]) {
    display: inline-block;
    width: 14px;
  }

  .chart-card__legend :deep(.chart-key i[data-mark="line"]) {
    border-top: 2px solid var(--key);
  }

  .chart-card__legend :deep(.chart-key i[data-mark="dash"]) {
    border-top: 2px dashed var(--key);
  }

  .chart-card__legend :deep(.chart-key i[data-mark="bar"]) {
    width: 10px;
    height: 10px;
    border-radius: 2px;
    background-color: var(--key);
  }

  .chart-card__plot {
    width: 100%;
    min-width: 0;
    color: var(--text-primary);
    font-family: var(--font-mono);
  }

  .chart-card__plot :deep(svg) {
    stroke: none;
    stroke-width: 0;
  }

  .chart-card__plot :deep(text) {
    font-family: var(--font-mono);
    fill: var(--text-muted);
    stroke: none;
    stroke-width: 0;
  }
}
</style>
