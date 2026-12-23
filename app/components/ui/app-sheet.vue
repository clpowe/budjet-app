<script setup lang="ts">
import { ref, useId, watch } from "vue";

const props = withDefaults(
  defineProps<{
    modelValue?: boolean;
    eyebrow?: string;
    title: string;
    cancelLabel?: string;
  }>(),
  {
    modelValue: undefined,
    eyebrow: undefined,
    cancelLabel: "Cancel",
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  close: [];
}>();

const titleId = useId();
const dialogEl = ref<HTMLDialogElement | null>(null);
let lastFocused: HTMLElement | null = null;

function open() {
  const dialog = dialogEl.value;
  if (!dialog || dialog.open) return;
  if (import.meta.client && document.activeElement instanceof HTMLElement) {
    lastFocused = document.activeElement;
  }
  dialog.showModal();
  emit("update:modelValue", true);
}

function close() {
  const dialog = dialogEl.value;
  if (!dialog || !dialog.open) return;
  dialog.close();
}

function onNativeClose() {
  emit("update:modelValue", false);
  emit("close");
  const target = lastFocused;
  lastFocused = null;
  if (target && target.isConnected) {
    target.focus();
  }
}

function onBackdropClick(event: MouseEvent) {
  if (event.target === dialogEl.value) {
    close();
  }
}

watch(
  () => props.modelValue,
  (isOpen) => {
    if (isOpen === undefined) return;
    if (isOpen) {
      open();
    } else {
      close();
    }
  },
  { flush: "post", immediate: true },
);

defineExpose({
  open,
  close,
  el: dialogEl,
});
</script>

<template>
  <dialog
    ref="dialogEl"
    class="app-sheet"
    :aria-labelledby="titleId"
    @close="onNativeClose"
    @click="onBackdropClick"
  >
    <div class="app-sheet__surface">
      <div class="app-sheet__handle" aria-hidden="true" />

      <header class="app-sheet__header">
        <div class="app-sheet__titles">
          <p v-if="eyebrow" class="app-sheet__eyebrow u-overline">{{ eyebrow }}</p>
          <h2 :id="titleId" class="app-sheet__title">{{ title }}</h2>
        </div>

        <button
          type="button"
          class="app-sheet__close btn"
          data-variant="ghost"
          data-size="compact"
          @click="close"
        >
          {{ cancelLabel }}
        </button>
      </header>

      <div class="app-sheet__body">
        <slot />
      </div>
    </div>
  </dialog>
</template>

<style scoped>
@layer blocks {
  .app-sheet {
    position: fixed;
    inset: auto 0 0 0;
    margin: auto auto 0;
    width: min(100%, 520px);
    max-width: 100%;
    max-height: 92dvh;
    background-color: var(--bg-surface);
    color: var(--text-primary);
    border: 1px solid var(--border-ink);
    border-bottom: 0;
    border-radius: var(--radius-sheet) var(--radius-sheet) 0 0;
    box-shadow: var(--shadow-sheet);
    overflow: auto;
  }

  .app-sheet::backdrop {
    background-color: var(--bg-backdrop);
  }

  .app-sheet__surface {
    display: grid;
    gap: var(--space-lg);
    padding: var(--space-md) var(--space-xl) calc(var(--space-xl) + env(safe-area-inset-bottom));
  }

  .app-sheet__handle {
    justify-self: center;
    width: 36px;
    height: 4px;
    border-radius: var(--radius-pill);
    background-color: var(--border-strong);
  }

  .app-sheet__header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-md);
    padding-bottom: var(--space-md);
    border-bottom: 1px solid var(--border-subtle);
  }

  .app-sheet__titles {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .app-sheet__eyebrow {
    font-size: 0.625rem;
    color: var(--text-muted);
  }

  .app-sheet__title {
    font-size: var(--text-section-title);
    line-height: 1.2;
  }

  .app-sheet__close {
    flex-shrink: 0;
    min-width: 44px;
    min-height: 44px;
  }

  .app-sheet__body {
    display: grid;
    gap: var(--space-lg);
    min-width: 0;
  }

  @media (min-width: 768px) {
    .app-sheet {
      inset: 0;
      margin: auto;
      width: min(calc(100% - 32px), 480px);
      border-bottom: 1px solid var(--border-ink);
      border-radius: var(--radius-lg);
    }

    .app-sheet__handle {
      display: none;
    }

    .app-sheet__surface {
      padding: var(--space-xl);
    }
  }
}
</style>
