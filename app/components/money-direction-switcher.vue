<script setup lang="ts">
import { computed } from "vue";
import UiSegmentedSwitcher from "./ui/segmented-switcher.vue";

const incoming = defineModel<boolean>("incoming", { required: true });

const options = [
  { value: "out", label: "Money out" },
  { value: "in", label: "Money in" },
];

const direction = computed({
  get: () => (incoming.value ? "in" : "out"),
  set: (value: string) => {
    incoming.value = value === "in";
  },
});
</script>

<template>
  <UiSegmentedSwitcher v-model="direction" :options="options" />
</template>
