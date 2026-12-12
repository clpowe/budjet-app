<script setup lang="ts">
import type { FunctionArgs } from "convex/server";
import { computed, ref, useId, watch } from "vue";
import { VueDraggable } from "vue-draggable-plus";
import type { Doc, Id } from "@generated/dataModel";

import GoalsItem from "./item.vue";
import type { ActiveAllocation } from "../../utils/goal-allocations";
import type { api } from "~~/convex/_generated/api";

type Goal = Doc<"goals">;

const props = withDefaults(
  defineProps<{
    title: string;
    items: Goal[];
    allocations?: ActiveAllocation[];
    reorderable?: boolean;
    selectedId?: Id<"goals">;
    formatTargetDate?: (date: Date) => string;
    reorderPending?: boolean;
    reorderError?: string;
  }>(),
  {
    allocations: () => [],
    reorderable: false,
    reorderPending: false,
    reorderError: "",
  },
);

const emit = defineEmits<{
  (event: "reorder", order: FunctionArgs<typeof api.goals.reorder>): void;
  (event: "select", item: Goal): void;
}>();

const headingId = useId();
const instructionsId = useId();
const localItems = ref<Goal[]>([]);
const dragSnapshot = ref<Goal[] | null>(null);
const isDragging = ref(false);

const allocationsByItem = computed(() => {
  return new Map(props.allocations.map((allocation) => [allocation.goalId, allocation]));
});

watch(
  () => props.items,
  (items) => {
    if (!isDragging.value) {
      localItems.value = [...items];
    }
  },
  { immediate: true },
);

watch(
  () => props.reorderError,
  (error) => {
    if (!error) return;

    isDragging.value = false;
    dragSnapshot.value = null;
    localItems.value = [...props.items];
  },
);

function hasSameOrder(first: Goal[], second: Goal[]) {
  return (
    first.length === second.length && first.every((item, index) => item._id === second[index]?._id)
  );
}

function emitCurrentOrder(previousItems: Goal[]) {
  emit("reorder", {
    expectedGoalIds: previousItems.map((item) => item._id),
    goalIds: localItems.value.map((item) => item._id),
  });
}

function onDragStart() {
  if (props.reorderPending) return;

  dragSnapshot.value = [...localItems.value];
  isDragging.value = true;
}

function onDragEnd() {
  isDragging.value = false;

  if (props.reorderPending) {
    dragSnapshot.value = null;
    localItems.value = [...props.items];
    return;
  }

  const previousOrder = dragSnapshot.value ?? [...props.items];
  dragSnapshot.value = null;

  if (hasSameOrder(previousOrder, localItems.value)) {
    localItems.value = [...props.items];
    return;
  }

  emitCurrentOrder(previousOrder);
}

function moveItem(goalId: Id<"goals">, direction: -1 | 1) {
  if (props.reorderPending) return;

  const currentIndex = localItems.value.findIndex((item) => item._id === goalId);
  const targetIndex = currentIndex + direction;

  if (currentIndex < 0 || targetIndex < 0 || targetIndex >= localItems.value.length) {
    return;
  }

  const previousItems = localItems.value;
  const nextItems = [...previousItems];
  const [movedItem] = nextItems.splice(currentIndex, 1);

  if (!movedItem) return;

  nextItems.splice(targetIndex, 0, movedItem);
  localItems.value = nextItems;
  emitCurrentOrder(previousItems);
}
</script>

<template>
  <section
    class="l-stack"
    :aria-labelledby="headingId"
    :aria-label="title"
    :aria-busy="reorderPending ? 'true' : undefined"
  >
    <header class="l-cluster l-split">
      <div>
        <h2 :id="headingId">
          {{ title }}
        </h2>

        <p v-if="reorderable" :id="instructionsId">Drag to reorder or use the arrow buttons.</p>
      </div>

      <p v-if="reorderPending" role="status" aria-live="polite">Saving order…</p>
    </header>

    <p v-if="reorderError" role="alert" aria-live="polite">
      {{ reorderError }}
    </p>

    <p v-if="localItems.length === 0">No items in {{ title }}.</p>

    <VueDraggable
      v-else
      v-model="localItems"
      tag="div"
      class="plan-rows"
      handle=".goal-drag-handle"
      :animation="150"
      :disabled="!reorderable || reorderPending"
      @start="onDragStart"
      @end="onDragEnd"
    >
      <div class="plan-row-group" v-for="(item, index) in localItems" :key="item._id">
        <button
          v-if="reorderable && localItems.length > 1"
          class="goal-drag-handle button"
          type="button"
          :disabled="reorderPending"
          :aria-label="`Drag ${item.name} to reorder`"
          :aria-describedby="instructionsId"
        >
          Drag
        </button>

        <GoalsItem
          :item="item"
          :selected="selectedId === item._id"
          :target-date="
            item.targetDate === undefined
              ? undefined
              : formatTargetDate?.(new Date(item.targetDate))
          "
          :allocation="allocationsByItem.get(item._id)"
          :reorderable="reorderable"
          :reorder-pending="reorderPending"
          :is-first="index === 0"
          :is-last="index === localItems.length - 1"
          @move-up="moveItem($event, -1)"
          @move-down="moveItem($event, 1)"
          @select="emit('select', $event)"
        />
      </div>
    </VueDraggable>
  </section>
</template>

<style scoped>
.plan-rows {
  display: grid;
  gap: 0.75rem;
}
.plan-row-group {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: stretch;
  gap: 0.35rem;
}
.plan-row-group:has(.goal-drag-handle) {
  grid-template-columns: auto minmax(0, 1fr);
  align-items: center;
}
.goal-drag-handle {
  cursor: grab;
}
</style>
