<script setup lang="ts">
withDefaults(
  defineProps<{
    as?: string;
    strong?: boolean;
    guides?: boolean;
    compact?: boolean;
  }>(),
  {
    as: "div",
    strong: false,
    guides: false,
    compact: false,
  },
);
</script>

<template>
  <component
    :is="as"
    class="blueprint-frame"
    :class="{
      'blueprint-frame--strong': strong,
      'blueprint-frame--guides': guides,
      'blueprint-frame--compact': compact,
    }"
  >
    <span class="blueprint-frame__corner blueprint-frame__corner--tl" aria-hidden="true" />
    <span class="blueprint-frame__corner blueprint-frame__corner--tr" aria-hidden="true" />
    <span class="blueprint-frame__corner blueprint-frame__corner--bl" aria-hidden="true" />
    <span class="blueprint-frame__corner blueprint-frame__corner--br" aria-hidden="true" />
    <slot />
  </component>
</template>

<style scoped>
@layer blocks {
  .blueprint-frame {
    position: relative;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    padding: var(--space-xl);
    box-shadow: var(--shadow-card);
    min-width: 0;
  }

  .blueprint-frame--strong {
    border-color: var(--border-ink);
  }

  .blueprint-frame--compact {
    padding: var(--space-md) var(--space-lg);
  }

  .blueprint-frame--guides {
    background-image:
      linear-gradient(to right, var(--guide-line) 50%, transparent 50%),
      linear-gradient(to right, var(--guide-line) 50%, transparent 50%);
    background-size: 6px 1px;
    background-repeat: repeat-x;
    background-position:
      0 14px,
      0 calc(100% - 14px);
  }

  .blueprint-frame__corner {
    position: absolute;
    width: 5px;
    height: 5px;
    border: 1px solid var(--border-ink);
    background-color: var(--bg-surface);
    pointer-events: none;
    z-index: 1;
  }

  .blueprint-frame__corner--tl {
    top: -3px;
    left: -3px;
  }

  .blueprint-frame__corner--tr {
    top: -3px;
    right: -3px;
  }

  .blueprint-frame__corner--bl {
    bottom: -3px;
    left: -3px;
  }

  .blueprint-frame__corner--br {
    bottom: -3px;
    right: -3px;
  }
}
</style>
