<script setup lang="ts">
withDefaults(
  defineProps<{
    layout?: "stacked" | "inline" | "mark";
    darkChrome?: boolean;
    subtitle?: string;
  }>(),
  {
    layout: "inline",
    darkChrome: false,
    subtitle: undefined,
  },
);
</script>

<template>
  <div
    class="brand-wordmark"
    :class="[`brand-wordmark--${layout}`, { 'brand-wordmark--dark': darkChrome }]"
  >
    <span class="brand-wordmark__mark u-wordmark" aria-hidden="true">m</span>
    <span v-if="layout !== 'mark'" class="brand-wordmark__text">
      <span class="brand-wordmark__name u-wordmark">the money talk</span>
      <span v-if="subtitle" class="brand-wordmark__subtitle u-overline">{{ subtitle }}</span>
    </span>
    <span v-else class="u-visually-hidden">the money talk</span>
  </div>
</template>

<style scoped>
@layer blocks {
  .brand-wordmark {
    display: inline-flex;
    align-items: center;
    gap: var(--space-sm);
    color: var(--text-primary);
    min-width: 0;
  }

  .brand-wordmark--stacked {
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: var(--space-md);
  }

  .brand-wordmark--mark {
    justify-content: center;
  }

  .brand-wordmark--dark {
    color: var(--nav-fg-active);
  }

  .brand-wordmark__mark {
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    flex-shrink: 0;
    border-radius: var(--radius-md);
    background-color: var(--bg-accent);
    color: var(--text-on-accent);
    font-size: 1.25rem;
    font-weight: 700;
    line-height: 1;
    padding-bottom: 2px;
  }

  .brand-wordmark--stacked .brand-wordmark__mark {
    width: 48px;
    height: 48px;
    border-radius: var(--radius-lg);
    font-size: 1.65rem;
    padding-bottom: 3px;
  }

  .brand-wordmark--dark .brand-wordmark__mark {
    background-color: var(--nav-monogram-bg);
    color: var(--nav-monogram-fg);
  }

  .brand-wordmark__text {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .brand-wordmark__name {
    font-size: 1rem;
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.15;
    white-space: nowrap;
  }

  .brand-wordmark--stacked .brand-wordmark__name {
    font-size: 1.375rem;
  }

  .brand-wordmark__subtitle {
    font-size: 0.625rem;
    letter-spacing: 0.1em;
    color: var(--text-muted);
  }

  .brand-wordmark--dark .brand-wordmark__subtitle {
    color: var(--nav-fg);
  }
}
</style>
