<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import type { Doc } from "@generated/dataModel";
import { formatCents } from "~~/shared/utils/money-cents";
import { countLocalDays, formatLocalDate } from "~~/shared/utils/local-date";
import type { ActiveAllocation } from "../../utils/goal-allocations";
import { getGoalGuidance } from "../../utils/goal-guidance";
import { getGoalStatusStrategy, type GoalStatus } from "../../utils/goal-status";

const props = defineProps<{
  item: Doc<"goals">;
  allocation?: ActiveAllocation;
  targetDate?: string;
  today: string;
  showBack: boolean;
  nextInQueue: boolean;
}>();
const emit = defineEmits<{
  back: [];
  edit: [item: Doc<"goals">];
  purchase: [item: Doc<"goals">];
  status: [item: { goalId: Doc<"goals">["_id"]; status: GoalStatus }];
}>();
const heading = useTemplateRef<HTMLElement>("heading");
const headingId = useId();
const compact = useMediaQuery("(width < 44rem)");
const targetLabel = computed(() =>
  props.targetDate ? formatLocalDate(props.targetDate, { dateStyle: "medium" }) : "No target date",
);
const daysUntilTarget = computed(() =>
  props.targetDate ? countLocalDays(props.today, props.targetDate) : 0,
);
const dailyNeed = computed(() => {
  if (!props.nextInQueue || !props.allocation || daysUntilTarget.value === 0) return;
  const guidance = getGoalGuidance({
    remaining: props.allocation.remainingCents,
    todayLocalDate: props.today,
    targetLocalDate: props.targetDate,
    recentDailyPace: 0n,
  });
  return guidance.kind === "target" ? guidance.daily : undefined;
});
defineExpose({ focusHeading: () => heading.value?.focus() });
</script>

<template>
  <aside class="l-card card plan-detail" :aria-labelledby="headingId">
    <Button v-if="showBack" class="button back" @click="emit('back')">‹ All plans</Button>
    <header>
      <p class="u-muted">
        {{ item.status === "saving" ? "Funding" : getGoalStatusStrategy(item.status).label }}
      </p>
      <component
        :is="compact && showBack ? 'h1' : 'h2'"
        :id="headingId"
        ref="heading"
        tabindex="-1"
        >{{ item.name }}</component
      >
      <p class="u-muted">{{ targetLabel }}</p>
    </header>

    <div v-if="allocation" class="detail-amount">
      <p>
        <strong>{{ formatCents(allocation.allocatedCents) }}</strong> of
        {{ formatCents(item.estimatedCostCents) }} funded
      </p>
      <PlanFundingProgress
        :name="item.name"
        :allocated="allocation.allocatedCents"
        :cost="item.estimatedCostCents"
        :basis-points="allocation.progressBasisPoints"
      />
    </div>
    <dl class="detail-fields">
      <div>
        <dt>Estimated cost</dt>
        <dd>{{ formatCents(item.estimatedCostCents) }}</dd>
      </div>
      <template v-if="allocation">
        <div>
          <dt>Allocated from savings</dt>
          <dd>{{ formatCents(allocation.allocatedCents) }}</dd>
        </div>
        <div>
          <dt>Still to fund</dt>
          <dd>{{ formatCents(allocation.remainingCents) }}</dd>
        </div>
      </template>
      <div v-if="dailyNeed !== undefined">
        <dt>Needed per day to reach target</dt>
        <dd>{{ formatCents(dailyNeed) }}</dd>
      </div>
      <div>
        <dt>Priority</dt>
        <dd class="priority">{{ item.priority }}</dd>
      </div>
    </dl>
    <p v-if="item.notes" class="plan-notes">{{ item.notes }}</p>

    <div class="detail-actions">
      <Button class="button" :aria-label="`Edit plan for ${item.name}`" @click="emit('edit', item)"
        >Edit plan</Button
      >
      <Button
        v-if="item.status === 'saving'"
        class="button"
        data-variant="primary"
        @click="emit('purchase', item)"
        >Record purchase</Button
      >
      <details v-if="getGoalStatusStrategy(item.status).allowedActions.length">
        <summary class="button">Change status</summary>
        <div class="status-actions">
          <Button
            v-for="status in getGoalStatusStrategy(item.status).allowedActions"
            :key="status"
            class="button"
            @click="emit('status', { goalId: item._id, status })"
            >{{ getGoalStatusStrategy(status).actionLabel }}</Button
          >
        </div>
      </details>
    </div>
  </aside>
</template>

<style scoped>
.back {
  justify-self: start;
}
.plan-detail :is(h1, h2) {
  font-size: clamp(1.4rem, 3cqi, 2rem);
}
.detail-amount {
  display: grid;
  gap: 0.6rem;
  padding: 1rem;
  border-radius: 0.85rem;
  background: var(--color-text);
  color: white;
  --plan-track: #666;
  --plan-fill: white;
}
.detail-amount strong {
  font-size: 1.55rem;
}
.detail-fields {
  display: grid;
  margin: 0;
}
.detail-fields div {
  display: flex;
  justify-content: space-between;
  gap: 0.6rem;
  padding: 0.7rem 0;
  border-bottom: 1px solid #ddd;
}
.detail-fields dd {
  margin: 0;
  text-align: end;
  font-weight: 700;
}
.priority {
  text-transform: capitalize;
}
.plan-notes {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.detail-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
}
.status-actions {
  display: grid;
  gap: 0.4rem;
  padding-block-start: 0.4rem;
}
</style>
