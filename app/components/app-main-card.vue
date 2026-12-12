<script setup lang="ts">
defineProps<{
  title: string;
  subtitle?: string;
  amount?: number;
}>();
const headingId = useId();
</script>

<template>
  <section class="panel l-stack" :aria-labelledby="headingId">
    <div class="l-stack">
      <div>
        <h2 :id="headingId">{{ title }}</h2>
        <div>
          <p v-if="amount !== undefined" class="metric">{{ formatMoney(amount) }}</p>
          <p v-if="subtitle">{{ subtitle }}</p>
        </div>
      </div>

      <div v-if="$slots.items" class="l-grid">
        <slot name="items" />
      </div>

      <div v-if="$slots.actions" class="l-actions">
        <slot name="actions"></slot>
      </div>
    </div>
  </section>
</template>
