<script setup lang="ts">
defineOptions({ inheritAttrs: false });

const props = defineProps<{ title: string; lazy?: boolean; styled?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const dialog = useTemplateRef<HTMLDialogElement>("dialog");
const headingId = useId();
const opened = ref(false);

async function open() {
  if (opened.value || !dialog.value) return;

  opened.value = true;
  if (props.lazy) await nextTick();
  dialog.value?.showModal();
}

function close() {
  dialog.value?.close();
}

function onClose() {
  opened.value = false;
  emit("close");
}

defineExpose({ open, close });
</script>

<template>
  <slot name="trigger" :open="open" />
  <dialog
    v-bind="$attrs"
    ref="dialog"
    :class="{ 'dialog-surface': styled }"
    :aria-labelledby="headingId"
    @close="onClose"
  >
    <header class="l-cluster l-split">
      <h2 :id="headingId">{{ title }}</h2>
      <form method="dialog">
        <button type="submit" :class="{ button: styled }">Close</button>
      </form>
    </header>
    <slot v-if="!lazy || opened" :close="close" />
  </dialog>
</template>
