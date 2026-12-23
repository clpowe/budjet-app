<script setup lang="ts">
defineProps<{
  modelValue: string;
  options: { value: string; label: string }[];
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();
</script>

<template>
  <div class="segmented-switcher" role="group">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      class="segmented-switcher__option u-overline"
      :aria-pressed="modelValue === option.value"
      @click="emit('update:modelValue', option.value)"
    >
      {{ option.label }}
    </button>
  </div>
</template>

<style scoped>
@layer blocks {
  .segmented-switcher {
    display: flex;
    gap: 2px;
    padding: 3px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
    min-width: 0;
  }

  .segmented-switcher__option {
    flex: 1 1 0;
    min-height: 44px;
    padding: 0 var(--space-md);
    border: 1px solid transparent;
    border-radius: var(--radius-sm);
    font-size: 0.6875rem;
    font-weight: 500;
    letter-spacing: 0.08em;
    color: var(--text-muted);
    background-color: transparent;
    white-space: nowrap;
    transition:
      background-color 120ms ease,
      border-color 120ms ease,
      color 120ms ease;
  }

  .segmented-switcher__option:hover:not([aria-pressed="true"]) {
    color: var(--text-primary);
  }

  .segmented-switcher__option[aria-pressed="true"] {
    background-color: var(--bg-surface);
    border-color: var(--border-ink);
    color: var(--text-primary);
    box-shadow: var(--shadow-pill);
  }
}
</style>
