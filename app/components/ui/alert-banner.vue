<script setup lang="ts">
import { ref } from "vue";

withDefaults(
  defineProps<{
    tone: "offline" | "shortfall" | "saved" | "deleted";
    title: string;
    detail?: string;
    actionLabel?: string;
    actionTo?: string;
    role?: "status" | "alert";
  }>(),
  {
    detail: undefined,
    actionLabel: undefined,
    actionTo: undefined,
    role: "status",
  },
);

const emit = defineEmits<{
  action: [];
}>();

const actionEl = ref<HTMLButtonElement | null>(null);

defineExpose({
  focusAction: () => {
    actionEl.value?.focus();
  },
});
</script>

<template>
  <div class="alert-banner" :class="`alert-banner--${tone}`" :role="role">
    <div class="alert-banner__icon" aria-hidden="true">
      <svg v-if="tone === 'offline'" viewBox="0 0 24 24" width="16" height="16">
        <path
          d="M2 2l20 20M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5.2-2.6M19 13a10 10 0 0 0-2.1-1.7M12 20h.01"
        />
      </svg>
      <svg v-else-if="tone === 'shortfall'" viewBox="0 0 24 24" width="16" height="16">
        <path
          d="M12 9v4m0 4h.01M10.3 3.9 2.8 17a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"
        />
      </svg>
      <svg v-else-if="tone === 'saved'" viewBox="0 0 24 24" width="16" height="16">
        <path d="M20 6 9 17l-5-5" />
      </svg>
      <svg v-else viewBox="0 0 24 24" width="16" height="16">
        <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
      </svg>
    </div>

    <div class="alert-banner__copy">
      <p class="alert-banner__title">{{ title }}</p>
      <p v-if="detail" class="alert-banner__detail">{{ detail }}</p>
    </div>

    <NuxtLink v-if="actionLabel && actionTo" :to="actionTo" class="alert-banner__action u-overline">
      {{ actionLabel }}
    </NuxtLink>
    <button
      v-else-if="actionLabel"
      ref="actionEl"
      type="button"
      class="alert-banner__action u-overline"
      @click="emit('action')"
    >
      {{ actionLabel }}
    </button>
  </div>
</template>

<style scoped>
@layer blocks {
  .alert-banner {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    padding: var(--space-md) var(--space-lg);
    border: 1px solid var(--banner-border, var(--border-default));
    border-radius: var(--radius-md);
    background-color: var(--banner-bg, var(--bg-subtle));
    color: var(--banner-fg, var(--text-primary));
    min-width: 0;
  }

  .alert-banner--offline {
    --banner-bg: var(--bg-warning-soft);
    --banner-border: var(--border-warning);
    --banner-fg: var(--text-warning);
    --banner-action-border: var(--border-warning);
  }

  .alert-banner--shortfall {
    --banner-bg: var(--bg-danger-soft);
    --banner-border: var(--border-danger);
    --banner-fg: var(--text-danger);
    --banner-action-border: var(--border-danger);
  }

  .alert-banner--saved {
    --banner-bg: var(--bg-payday-soft);
    --banner-border: var(--border-payday);
    --banner-fg: var(--text-payday);
    --banner-action-border: var(--border-payday);
  }

  .alert-banner--deleted {
    --banner-bg: var(--bg-inverse);
    --banner-border: var(--bg-inverse);
    --banner-fg: var(--text-inverse);
    --banner-detail: var(--text-inverse-muted);
    --banner-action-border: var(--border-inverse);
  }

  .alert-banner__icon {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    color: var(--banner-fg);
  }

  .alert-banner__copy {
    flex: 1 1 auto;
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .alert-banner__title {
    font-size: var(--text-body);
    font-weight: 600;
    color: var(--banner-fg);
    line-height: 1.3;
  }

  .alert-banner__detail {
    font-size: var(--text-caption);
    color: var(--banner-detail, var(--banner-fg));
    opacity: 0.9;
    line-height: 1.3;
  }

  .alert-banner__action {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
    padding: 0 var(--space-md);
    border: 1px solid var(--banner-action-border, var(--border-default));
    border-radius: var(--radius-md);
    color: var(--banner-fg);
    background-color: transparent;
    text-decoration: none;
    white-space: nowrap;
  }

  .alert-banner--deleted .alert-banner__action:focus-visible {
    outline-color: var(--text-inverse);
  }

  .alert-banner__action:hover {
    text-decoration: none;
    opacity: 0.85;
  }

  @media (max-width: 420px) {
    .alert-banner {
      flex-wrap: wrap;
    }

    .alert-banner__action {
      width: 100%;
    }
  }
}
</style>
