<script setup lang="ts">
import { computed } from "vue";
import { gutterParts } from "../../utils/bill-format";

const props = withDefaults(
  defineProps<{
    date: string;
    tone?: "neutral" | "payday" | "overdue" | "today" | "posted";
    tag?: string;
    as?: "div" | "span";
  }>(),
  {
    tone: "neutral",
    tag: undefined,
    as: "div",
  },
);

const parts = computed(() => gutterParts(props.date));
</script>

<template>
  <component :is="as" class="date-gutter" :class="`date-gutter--${tone}`" aria-hidden="true">
    <span class="date-gutter__mon">{{ parts.mon }}</span>
    <span class="date-gutter__day">{{ parts.day }}</span>
    <span v-if="tag" class="date-gutter__tag">{{ tag }}</span>
  </component>
</template>

<style scoped>
@layer blocks {
  .date-gutter {
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 1px;
    padding: var(--space-sm) var(--space-xs);
    border-right: 1px solid var(--border-subtle);
    font-family: var(--font-mono);
    line-height: 1.1;
    text-align: center;
    flex-shrink: 0;
  }

  .date-gutter--payday {
    border-right-color: var(--border-payday);
    color: var(--text-payday);
  }

  .date-gutter--overdue {
    background-color: var(--bg-danger-soft);
    border-right-color: var(--border-danger);
    color: var(--text-danger);
  }

  .date-gutter--today {
    background-color: var(--bg-accent-soft);
    color: var(--text-accent);
  }

  .date-gutter--posted {
    color: var(--text-secondary);
  }

  .date-gutter__mon {
    font-size: 0.625rem;
    font-weight: 500;
    letter-spacing: 0.08em;
  }

  .date-gutter__day {
    font-size: 1.0625rem;
    font-weight: 700;
    letter-spacing: -0.02em;
  }

  .date-gutter__tag {
    font-size: 0.5625rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    opacity: 0.9;
  }

  @container (width < 22rem) {
    .date-gutter {
      display: flex;
      justify-content: flex-start;
      gap: var(--space-sm);
      padding: var(--space-xs) var(--space-md);
      border-right: 0;
      border-bottom: 1px solid var(--border-subtle);
    }

    .date-gutter--payday {
      border-bottom-color: var(--border-payday);
    }

    .date-gutter--overdue {
      border-bottom-color: var(--border-danger);
    }
  }
}
</style>
