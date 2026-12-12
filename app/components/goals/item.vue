<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import type { Doc, Id } from "@generated/dataModel";
import { formatLocalDate } from "~~/shared/utils/local-date";
import { formatCents } from "~~/shared/utils/money-cents";
import type { ActiveAllocation } from "../../utils/goal-allocations";
import { getGoalStatusStrategy } from "../../utils/goal-status";

defineProps<{
  item: Doc<"goals">;
  allocation?: ActiveAllocation;
  targetDate?: string;
  selected?: boolean;
  reorderable?: boolean;
  reorderPending?: boolean;
  isFirst?: boolean;
  isLast?: boolean;
}>();

const emit = defineEmits<{
  select: [item: Doc<"goals">];
  moveUp: [id: Id<"goals">];
  moveDown: [id: Id<"goals">];
}>();
</script>

<template>
  <article class="plan-row" :class="{ selected }" data-test="goal-item">
    <div class="row-head">
      <div>
        <h3>
          <Button
            class="item-name"
            :aria-label="`Open ${item.name}`"
            @click="emit('select', item)"
            >{{ item.name }}</Button
          >
        </h3>
        <p class="u-muted">
          {{ targetDate ? formatLocalDate(targetDate, { dateStyle: "medium" }) : "No target date" }}
          · {{ formatCents(item.estimatedCostCents) }}
        </p>
      </div>
      <span class="row-status">
        {{
          allocation
            ? allocation.remainingCents === 0n
              ? "Ready"
              : `${formatCents(allocation.remainingCents)} to go`
            : getGoalStatusStrategy(item.status).label
        }}
      </span>
    </div>

    <div v-if="allocation" class="row-progress">
      <PlanFundingProgress
        :name="item.name"
        :allocated="allocation.allocatedCents"
        :cost="item.estimatedCostCents"
        :basis-points="allocation.progressBasisPoints"
      />
      <p class="u-muted">{{ formatCents(allocation.allocatedCents) }} allocated from savings</p>
    </div>

    <div v-if="reorderable && (!isFirst || !isLast)" class="move-actions">
      <Button
        v-if="!isFirst"
        class="button"
        :aria-label="`Move ${item.name} up`"
        :disabled="reorderPending"
        @click="emit('moveUp', item._id)"
        >↑</Button
      >
      <Button
        v-if="!isLast"
        class="button"
        :aria-label="`Move ${item.name} down`"
        :disabled="reorderPending"
        @click="emit('moveDown', item._id)"
        >↓</Button
      >
    </div>
  </article>
</template>

<style scoped>
.plan-row {
  display: grid;
  gap: 0.6rem;
  padding: 0.75rem;
  border: 1px solid #c8c8c8;
  border-radius: 0.9rem;
  background: white;
}
.plan-row.selected {
  border-color: var(--color-text);
  box-shadow: 0 0 0 1px var(--color-text);
}
.row-head {
  display: flex;
  justify-content: space-between;
  align-items: start;
  gap: 0.65rem;
}
.row-head > div {
  min-width: 0;
}
.row-status {
  flex: none;
  padding: 0.18rem 0.55rem;
  background: #efefef;
  border-radius: 1rem;
  font-size: 0.78rem;
  font-weight: 700;
}
.item-name {
  min-height: 2rem;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: start;
  font-weight: 750;
  overflow-wrap: anywhere;
}
.item-name:hover {
  text-decoration: underline;
}
.row-progress {
  display: grid;
  gap: 0.3rem;
}
.move-actions {
  display: flex;
  justify-content: end;
  gap: 0.4rem;
}
</style>
