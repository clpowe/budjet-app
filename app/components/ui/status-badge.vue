<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    tone?: "on-track" | "watch" | "over" | "payday" | "neutral";
    label?: string;
  }>(),
  {
    tone: "neutral",
    label: undefined,
  },
);

const defaultLabels: Record<NonNullable<typeof props.tone>, string> = {
  "on-track": "ON TRACK",
  watch: "WATCH",
  over: "OVER",
  payday: "PAYDAY",
  neutral: "STATUS",
};
</script>

<template>
  <span class="status-badge u-overline" :data-tone="tone">
    <slot>{{ label ?? defaultLabels[tone] }}</slot>
  </span>
</template>

<style scoped>
@layer blocks {
  .status-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 7px;
    border: 1px solid var(--tone-border, var(--border-default));
    border-radius: var(--radius-md);
    background-color: var(--tone-bg, var(--bg-subtle));
    color: var(--tone-fg, var(--text-secondary));
    font-size: 0.625rem;
    font-weight: 500;
    letter-spacing: 0.08em;
    line-height: 1.2;
    white-space: nowrap;
  }

  .status-badge::before {
    content: "";
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background-color: var(--tone-solid, var(--text-secondary));
    flex-shrink: 0;
  }
}
</style>
