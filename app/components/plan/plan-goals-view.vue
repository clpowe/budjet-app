<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { VueDraggable } from "vue-draggable-plus";
import type { Id } from "../../../convex/_generated/dataModel";
import { formatCents } from "../../../shared/utils/money-cents";
import UiAlertBanner from "../ui/alert-banner.vue";
import UiAllowanceRuler from "../ui/allowance-ruler.vue";
import UiBlueprintFrame from "../ui/blueprint-frame.vue";
import UiStatusBadge from "../ui/status-badge.vue";
import PlanGoalsProjection from "./plan-goals-projection.vue";
import {
  computeFundingPercent,
  formatCompactMoney,
  formatMediumLocalDate,
  formatPriorityUpper,
  formatRankTag,
  formatShortLocalDate,
  getGoalTargetDailyCents,
  timestampToLocalDate,
  usePlanActions,
  usePlanContext,
  type ActiveGoal,
  type GoalDoc,
  type GoalListResult,
  type SavingsEntry,
} from "../../composables/use-plan";

const props = defineProps<{
  goals: GoalListResult;
  /** Undefined while still loading. */
  entries: readonly SavingsEntry[] | undefined;
  entriesTruncated?: boolean;
}>();

const emit = defineEmits<{
  "add-money": [];
  withdraw: [];
  "new-plan": [];
  purchase: [goal: ActiveGoal];
}>();

const { effectiveTimeZone, todayLocalDate } = usePlanContext();
const { reorderGoals, changeGoalStatus, undoPurchase } = usePlanActions();

const localActive = ref<ActiveGoal[]>([]);
const dragSnapshot = ref<ActiveGoal[] | null>(null);
const isDragging = ref(false);
const isReordering = ref(false);
const busyGoalId = ref<string | null>(null);
const actionError = ref("");

watch(
  () => props.goals.active,
  (items) => {
    if (!isDragging.value && !isReordering.value) {
      localActive.value = [...items];
    }
  },
  { immediate: true },
);

const readyCount = computed(
  () => props.goals.active.filter((goal) => goal.remainingCents === 0n).length,
);

const totalAllocatedCents = computed(() =>
  props.goals.active.reduce((sum, goal) => sum + goal.allocatedCents, 0n),
);

const totalActiveCostCents = computed(() =>
  props.goals.active.reduce((sum, goal) => sum + goal.estimatedCostCents, 0n),
);

const totalRemainingCents = computed(() => {
  const diff = totalActiveCostCents.value - totalAllocatedCents.value;
  return diff > 0n ? diff : 0n;
});

const allQueueCovered = computed(
  () => props.goals.active.length > 0 && totalRemainingCents.value === 0n,
);

const poolBadgeTone = computed(() => (readyCount.value > 0 ? "payday" : "neutral"));
const poolBadgeLabel = computed(() => {
  if (readyCount.value > 0) {
    return `${readyCount.value} READY TO BUY`;
  }
  return `${props.goals.active.length} ACTIVE`;
});

const rulerRightScaleLabel = computed(() => {
  const count = props.goals.active.length;
  if (count === 0) return "$0";
  return `${count} ACTIVE · ${formatCompactMoney(totalActiveCostCents.value)}`;
});

const comingUpGoals = computed(() => {
  return props.goals.active
    .filter((goal): goal is ActiveGoal & { targetDate: number } => goal.targetDate !== undefined)
    .map((goal) => {
      const localDate = timestampToLocalDate(goal.targetDate, effectiveTimeZone.value);
      const isReady = goal.remainingCents === 0n;
      const pct = computeFundingPercent(goal.progressBasisPoints);
      const state = isReady ? "ready" : goal.allocatedCents > 0n ? "progress" : "queued";
      const statusText = isReady ? "READY" : goal.allocatedCents > 0n ? `${pct}% FUNDED` : "QUEUED";
      return {
        goal,
        localDate,
        shortDate: formatShortLocalDate(localDate),
        state,
        statusText,
      };
    })
    .sort((a, b) => a.localDate.localeCompare(b.localDate))
    .slice(0, 4);
});

function goalMetaLine(goal: ActiveGoal | GoalDoc): string {
  const parts = [formatPriorityUpper(goal.priority)];
  if (goal.targetDate !== undefined) {
    const localDate = timestampToLocalDate(goal.targetDate, effectiveTimeZone.value);
    parts.push(`TARGET ${formatShortLocalDate(localDate)}`);
  }
  return parts.join(" · ");
}

function goalDailyPaceLabel(goal: ActiveGoal): string | null {
  if (goal.targetDate === undefined || goal.remainingCents <= 0n) return null;
  const targetLocalDate = timestampToLocalDate(goal.targetDate, effectiveTimeZone.value);
  const dailyCents = getGoalTargetDailyCents({
    remainingCents: goal.remainingCents,
    todayLocalDate: todayLocalDate.value,
    targetLocalDate,
  });
  if (!dailyCents) return null;
  return `${formatCompactMoney(dailyCents)}/DAY`;
}

function purchasedDateLabel(goal: GoalDoc): string {
  if (goal.purchasedAt === undefined) return "BOUGHT";
  return formatMediumLocalDate(timestampToLocalDate(goal.purchasedAt, effectiveTimeZone.value));
}

function hasSameOrder(first: readonly ActiveGoal[], second: readonly ActiveGoal[]): boolean {
  return (
    first.length === second.length && first.every((item, index) => item._id === second[index]?._id)
  );
}

async function commitOrder(previousItems: ActiveGoal[], nextItems: ActiveGoal[]) {
  if (hasSameOrder(previousItems, nextItems)) return;
  actionError.value = "";
  isReordering.value = true;

  const result = await reorderGoals({
    expectedGoalIds: previousItems.map((item) => item._id),
    goalIds: nextItems.map((item) => item._id),
  });

  isReordering.value = false;

  if (!result.success) {
    actionError.value = result.error;
    localActive.value = [...props.goals.active];
  } else if (!result.data.success) {
    actionError.value = "Another household member updated the queue. Showing the latest order.";
    localActive.value = [...props.goals.active];
  }
}

function onDragStart() {
  if (isReordering.value) return;
  dragSnapshot.value = [...localActive.value];
  isDragging.value = true;
}

async function onDragEnd() {
  isDragging.value = false;
  if (isReordering.value) {
    dragSnapshot.value = null;
    localActive.value = [...props.goals.active];
    return;
  }
  const previous = dragSnapshot.value ?? [...props.goals.active];
  dragSnapshot.value = null;
  await commitOrder(previous, [...localActive.value]);
}

async function moveGoal(goalId: Id<"goals">, direction: -1 | 1) {
  if (isReordering.value) return;
  const currentIndex = localActive.value.findIndex((item) => item._id === goalId);
  const targetIndex = currentIndex + direction;
  if (currentIndex < 0 || targetIndex < 0 || targetIndex >= localActive.value.length) return;

  const previous = [...localActive.value];
  const next = [...localActive.value];
  const [moved] = next.splice(currentIndex, 1);
  if (!moved) return;
  next.splice(targetIndex, 0, moved);
  localActive.value = next;
  await commitOrder(previous, next);
}

async function startSaving(goalId: Id<"goals">) {
  if (busyGoalId.value) return;
  actionError.value = "";
  busyGoalId.value = goalId;
  const result = await changeGoalStatus({ goalId, status: "saving" });
  busyGoalId.value = null;
  if (!result.success) {
    actionError.value = result.error;
  }
}

async function handleUndoPurchase(goalId: Id<"goals">) {
  if (busyGoalId.value) return;
  actionError.value = "";
  busyGoalId.value = goalId;
  const result = await undoPurchase({ goalId });
  busyGoalId.value = null;
  if (!result.success) {
    actionError.value = result.error;
  }
}
</script>

<template>
  <div class="plan-goals c-ledger-grid">
    <!-- Left Column: Pool Hero + Coming Up Timeline -->
    <div class="plan-goals__rail c-stack">
      <UiBlueprintFrame strong guides class="pool-hero c-stack">
        <div class="pool-hero__top c-split">
          <span class="u-overline u-muted">SAVINGS POOL</span>
          <UiStatusBadge :tone="poolBadgeTone" :label="poolBadgeLabel" />
        </div>

        <div class="pool-hero__figure-group">
          <p class="pool-hero__amount u-tabular">
            {{ formatCents(goals.availableSavingsCents) }}
          </p>
          <p class="pool-hero__subtitle">Funds your queue from #1 down. Never drops below $0.</p>
        </div>

        <UiAllowanceRuler
          :spent-cents="totalAllocatedCents"
          :limit-cents="totalActiveCostCents"
          :spent-label="`${formatCompactMoney(totalAllocatedCents)} FUNDED`"
          :remaining-label="
            allQueueCovered ? '100% COVERED' : `${formatCompactMoney(totalRemainingCents)} LEFT`
          "
          left-scale-label="$0"
          :right-scale-label="rulerRightScaleLabel"
          :tone="allQueueCovered ? 'payday' : 'default'"
          :over="false"
          label="Active queue funding progress"
        />

        <div class="pool-hero__actions">
          <button type="button" class="btn" data-variant="primary" @click="emit('add-money')">
            + Add / Windfall
          </button>
          <button type="button" class="btn" data-variant="secondary" @click="emit('withdraw')">
            Withdraw
          </button>
        </div>
      </UiBlueprintFrame>

      <section
        v-if="comingUpGoals.length > 0"
        class="coming-up c-card c-stack"
        aria-labelledby="plan-coming-up-heading"
      >
        <header class="coming-up__header c-split">
          <h2 id="plan-coming-up-heading" class="coming-up__title">Coming up</h2>
          <span class="u-overline u-muted">TARGET DATES</span>
        </header>

        <ol class="coming-up__track" :style="{ '--node-count': comingUpGoals.length }">
          <li v-for="item in comingUpGoals" :key="item.goal._id" class="coming-up__item">
            <NuxtLink
              :to="`/plan/${item.goal._id}`"
              class="coming-up__link"
              :data-state="item.state"
            >
              <span class="coming-up__date u-overline u-tabular">{{ item.shortDate }}</span>
              <span class="coming-up__dot" aria-hidden="true" />
              <span class="coming-up__name u-truncate">{{ item.goal.name }}</span>
              <span
                class="coming-up__status u-overline u-tabular"
                :class="item.state === 'ready' ? 'u-payday' : 'u-muted'"
              >
                {{ item.statusText }}
              </span>
            </NuxtLink>
          </li>
        </ol>
      </section>

      <PlanGoalsProjection
        v-if="entries"
        :goals="goals.active"
        :available-cents="goals.availableSavingsCents"
        :entries="entries"
        :truncated="entriesTruncated"
        :today="todayLocalDate"
        :time-zone="effectiveTimeZone"
      />
    </div>

    <!-- Right Column: Queue, Ideas, On Hold, Purchased -->
    <div class="plan-goals__content c-stack">
      <UiAlertBanner v-if="actionError" tone="shortfall" :title="actionError" role="alert" />

      <!-- Saving For Queue -->
      <section class="queue-section c-stack" aria-labelledby="plan-queue-heading">
        <header class="queue-section__header c-split">
          <h2 id="plan-queue-heading" class="queue-section__title">Saving for</h2>
          <span class="u-overline u-muted">
            {{ isReordering ? "SAVING ORDER…" : `${localActive.length} ACTIVE · DRAG ORDER` }}
          </span>
        </header>

        <div v-if="localActive.length === 0" class="queue-empty c-card c-stack">
          <p class="queue-empty__title">Your savings queue is empty</p>
          <p class="u-caption u-muted">
            Add a goal you are saving toward, or promote an idea below to start allocating from the
            pool.
          </p>
          <div>
            <button type="button" class="btn" data-variant="primary" @click="emit('new-plan')">
              + New plan
            </button>
          </div>
        </div>

        <VueDraggable
          v-else
          v-model="localActive"
          tag="div"
          class="queue-list"
          handle=".queue-card__drag"
          :animation="150"
          :disabled="isReordering"
          @start="onDragStart"
          @end="onDragEnd"
        >
          <article
            v-for="(goal, index) in localActive"
            :key="goal._id"
            class="queue-card"
            :class="{ 'queue-card--ready': goal.remainingCents === 0n }"
          >
            <div class="queue-card__main">
              <div class="queue-card__gutter">
                <button
                  type="button"
                  class="queue-card__drag"
                  :disabled="isReordering"
                  :aria-label="`Drag ${goal.name} to reorder`"
                >
                  <span class="queue-card__rank u-overline u-tabular">
                    {{ formatRankTag(index + 1) }}
                  </span>
                  <svg class="queue-card__grip" viewBox="0 0 12 16" aria-hidden="true">
                    <circle cx="3" cy="3" r="1.25" />
                    <circle cx="9" cy="3" r="1.25" />
                    <circle cx="3" cy="8" r="1.25" />
                    <circle cx="9" cy="8" r="1.25" />
                    <circle cx="3" cy="13" r="1.25" />
                    <circle cx="9" cy="13" r="1.25" />
                  </svg>
                </button>
              </div>

              <div class="queue-card__body">
                <div class="queue-card__top">
                  <div class="queue-card__titles">
                    <NuxtLink :to="`/plan/${goal._id}`" class="queue-card__title">
                      {{ goal.name }}
                    </NuxtLink>
                    <p class="queue-card__meta u-overline u-muted">
                      {{ goalMetaLine(goal) }}
                    </p>
                  </div>

                  <div class="queue-card__aside">
                    <UiStatusBadge v-if="goal.remainingCents === 0n" tone="payday" label="READY" />
                    <NuxtLink
                      v-else
                      :to="`/plan/${goal._id}`"
                      class="queue-card__cost-link u-mono u-tabular"
                      :aria-label="`Open ${goal.name}, estimated ${formatCompactMoney(goal.estimatedCostCents)}`"
                    >
                      <span>{{ formatCompactMoney(goal.estimatedCostCents) }}</span>
                      <span class="queue-card__chevron" aria-hidden="true">›</span>
                    </NuxtLink>
                  </div>
                </div>

                <div
                  class="queue-card__bar"
                  role="progressbar"
                  :aria-label="`${goal.name} funding progress`"
                  :aria-valuenow="computeFundingPercent(goal.progressBasisPoints)"
                  aria-valuemin="0"
                  aria-valuemax="100"
                >
                  <div
                    class="queue-card__bar-fill"
                    :class="{ 'queue-card__bar-fill--ready': goal.remainingCents === 0n }"
                    :style="{ width: `${computeFundingPercent(goal.progressBasisPoints)}%` }"
                  />
                </div>

                <div class="queue-card__metrics u-overline u-tabular">
                  <template v-if="goal.remainingCents === 0n">
                    <span class="u-secondary">
                      {{ formatCompactMoney(goal.allocatedCents) }} /
                      {{ formatCompactMoney(goal.estimatedCostCents) }} FUNDED
                    </span>
                    <span class="u-payday">100%</span>
                  </template>
                  <template v-else>
                    <span class="u-secondary">
                      {{ formatCompactMoney(goal.allocatedCents) }} SAVED ·
                      {{ formatCompactMoney(goal.remainingCents) }} LEFT
                    </span>
                    <span v-if="goalDailyPaceLabel(goal)" class="u-accent">
                      {{ goalDailyPaceLabel(goal) }}
                    </span>
                    <span v-else class="u-muted">
                      {{ computeFundingPercent(goal.progressBasisPoints) }}%
                    </span>
                  </template>
                </div>

                <div v-if="localActive.length > 1" class="queue-card__move-row">
                  <button
                    type="button"
                    class="queue-card__move-btn u-overline"
                    :disabled="isReordering || index === 0"
                    :aria-label="`Move ${goal.name} up in queue`"
                    @click="moveGoal(goal._id, -1)"
                  >
                    ↑ Up
                  </button>
                  <button
                    type="button"
                    class="queue-card__move-btn u-overline"
                    :disabled="isReordering || index === localActive.length - 1"
                    :aria-label="`Move ${goal.name} down in queue`"
                    @click="moveGoal(goal._id, 1)"
                  >
                    ↓ Down
                  </button>
                </div>
              </div>
            </div>

            <footer v-if="goal.remainingCents === 0n" class="queue-card__ready-bar">
              <span class="u-overline u-payday">FULLY COVERED BY POOL</span>
              <button
                type="button"
                class="btn queue-card__purchase-btn"
                data-variant="primary"
                @click="emit('purchase', goal)"
              >
                Record purchase
              </button>
            </footer>
          </article>
        </VueDraggable>
      </section>

      <!-- Ideas Section -->
      <section class="group-section c-stack" aria-labelledby="plan-ideas-heading">
        <header class="group-section__header c-split">
          <h2 id="plan-ideas-heading" class="group-section__title">Ideas</h2>
          <span class="u-overline u-muted">{{ goals.ideas.length }} CONSIDERING</span>
        </header>

        <div v-if="goals.ideas.length === 0" class="group-empty u-caption u-muted">
          No parked ideas right now. Turn off “Start saving now” when creating a plan to keep it
          here.
        </div>

        <ul v-else class="group-list">
          <li v-for="goal in goals.ideas" :key="goal._id" class="group-row">
            <span class="group-row__gutter u-overline u-muted">IDEA</span>
            <div class="group-row__body">
              <NuxtLink :to="`/plan/${goal._id}`" class="group-row__title">
                {{ goal.name }}
              </NuxtLink>
              <span class="group-row__meta u-overline u-muted u-tabular">
                {{ formatPriorityUpper(goal.priority) }} ·
                {{ formatCompactMoney(goal.estimatedCostCents) }}
              </span>
            </div>
            <button
              type="button"
              class="btn group-row__action"
              data-variant="secondary"
              :disabled="busyGoalId === goal._id"
              @click="startSaving(goal._id)"
            >
              SAVE →
            </button>
          </li>
        </ul>
      </section>

      <!-- On Hold Section -->
      <section
        v-if="goals.onHold.length > 0"
        class="group-section c-stack"
        aria-labelledby="plan-hold-heading"
      >
        <header class="group-section__header c-split">
          <h2 id="plan-hold-heading" class="group-section__title">On hold</h2>
          <span class="u-overline u-muted">{{ goals.onHold.length }} PAUSED</span>
        </header>

        <ul class="group-list">
          <li v-for="goal in goals.onHold" :key="goal._id" class="group-row">
            <span class="group-row__gutter u-overline u-muted">HOLD</span>
            <div class="group-row__body">
              <NuxtLink :to="`/plan/${goal._id}`" class="group-row__title">
                {{ goal.name }}
              </NuxtLink>
              <span class="group-row__meta u-overline u-muted u-tabular">
                {{ formatPriorityUpper(goal.priority) }} ·
                {{ formatCompactMoney(goal.estimatedCostCents) }}
              </span>
            </div>
            <button
              type="button"
              class="btn group-row__action"
              data-variant="secondary"
              :disabled="busyGoalId === goal._id"
              @click="startSaving(goal._id)"
            >
              RESUME →
            </button>
          </li>
        </ul>
      </section>

      <!-- Purchased Section (collapsible) -->
      <details v-if="goals.purchased.length > 0" class="purchased-section">
        <summary class="purchased-section__summary">
          <span class="purchased-section__heading">Purchased</span>
          <span class="u-overline u-muted">{{ goals.purchased.length }} BOUGHT</span>
        </summary>

        <ul class="group-list purchased-section__list">
          <li v-for="goal in goals.purchased" :key="goal._id" class="group-row">
            <span class="group-row__gutter u-overline u-payday">DONE</span>
            <div class="group-row__body">
              <NuxtLink :to="`/plan/${goal._id}`" class="group-row__title">
                {{ goal.name }}
              </NuxtLink>
              <span class="group-row__meta u-overline u-muted u-tabular">
                {{ formatCents(goal.actualCostCents ?? goal.estimatedCostCents) }} ·
                {{ purchasedDateLabel(goal) }}
              </span>
            </div>
            <button
              type="button"
              class="btn group-row__action"
              data-variant="ghost"
              :disabled="busyGoalId === goal._id"
              @click="handleUndoPurchase(goal._id)"
            >
              Undo
            </button>
          </li>
        </ul>
      </details>
    </div>
  </div>
</template>

<style scoped>
@layer blocks {
  .plan-goals {
    --grid-cols: minmax(0, 0.92fr) minmax(0, 1.2fr);
  }

  .plan-goals__rail,
  .plan-goals__content {
    --stack-space: var(--space-lg);
  }

  /* Pool Hero */
  .pool-hero {
    --stack-space: var(--space-lg);
  }

  .pool-hero__top {
    align-items: center;
  }

  .pool-hero__figure-group {
    display: grid;
    gap: 6px;
  }

  .pool-hero__amount {
    font-family: var(--font-display);
    font-size: var(--text-display-balance);
    font-weight: 700;
    letter-spacing: -0.04em;
    line-height: 1;
    color: var(--text-primary);
  }

  .pool-hero__subtitle {
    font-size: var(--text-body);
    color: var(--text-muted);
  }

  .pool-hero__actions {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-sm);
    padding-top: var(--space-xs);
  }

  @media (max-width: 380px) {
    .pool-hero__actions {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  /* Coming Up Timeline */
  .coming-up {
    --stack-space: var(--space-md);
  }

  .coming-up__header {
    align-items: baseline;
  }

  .coming-up__title {
    font-size: var(--text-section-title);
  }

  .coming-up__track {
    list-style: none;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
    gap: var(--space-sm);
    padding: var(--space-xs) 0 0;
  }

  .coming-up__item {
    position: relative;
    min-width: 0;
  }

  .coming-up__link {
    display: grid;
    gap: 6px;
    justify-items: start;
    min-height: 44px;
    padding: var(--space-sm);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
    color: var(--text-primary);
    text-decoration: none;
    transition: border-color 120ms ease;
  }

  .coming-up__link:hover {
    border-color: var(--border-ink);
    text-decoration: none;
  }

  .coming-up__date {
    font-size: 0.625rem;
    color: var(--text-muted);
  }

  .coming-up__dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 2px solid var(--border-strong);
    background-color: var(--bg-surface);
  }

  .coming-up__link[data-state="ready"] .coming-up__dot {
    border-color: var(--border-ink);
    background-color: var(--bg-accent);
  }

  .coming-up__link[data-state="progress"] .coming-up__dot {
    border-color: var(--border-ink);
    background-color: var(--bg-surface);
  }

  .coming-up__name {
    max-width: 100%;
    font-size: var(--text-caption);
    font-weight: 600;
    color: var(--text-primary);
  }

  .coming-up__status {
    font-size: 0.625rem;
  }

  /* Saving For Queue */
  .queue-section,
  .group-section {
    --stack-space: var(--space-sm);
  }

  .queue-section__header,
  .group-section__header {
    align-items: baseline;
    padding-inline: 2px;
  }

  .queue-section__title,
  .group-section__title {
    font-size: var(--text-section-title);
  }

  .queue-empty {
    --stack-space: var(--space-sm);
    text-align: left;
  }

  .queue-empty__title {
    font-weight: 600;
    color: var(--text-primary);
  }

  .queue-list {
    display: grid;
    gap: var(--space-sm);
  }

  .queue-card {
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-card);
    overflow: hidden;
  }

  .queue-card--ready {
    border-color: var(--border-ink);
  }

  .queue-card__main {
    display: grid;
    grid-template-columns: 52px minmax(0, 1fr);
    min-width: 0;
  }

  .queue-card__gutter {
    display: flex;
    align-items: stretch;
    border-right: 1px solid var(--border-subtle);
    background-color: var(--bg-subtle);
  }

  .queue-card__drag {
    width: 100%;
    min-width: 44px;
    min-height: 44px;
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 6px;
    padding: var(--space-sm) 4px;
    border: 0;
    background: transparent;
    color: var(--text-muted);
    cursor: grab;
    touch-action: none;
  }

  .queue-card__drag:active {
    cursor: grabbing;
  }

  .queue-card__rank {
    font-size: 0.625rem;
    color: var(--text-secondary);
  }

  .queue-card__grip {
    width: 10px;
    height: 14px;
    fill: currentColor;
  }

  .queue-card__body {
    display: grid;
    gap: var(--space-sm);
    padding: var(--space-md) var(--space-lg);
    min-width: 0;
  }

  .queue-card__top {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-md);
    min-width: 0;
  }

  .queue-card__titles {
    display: grid;
    gap: 3px;
    min-width: 0;
  }

  .queue-card__title {
    font-size: var(--text-card-title);
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.25;
  }

  .queue-card__meta {
    font-size: 0.625rem;
  }

  .queue-card__aside {
    flex-shrink: 0;
    display: flex;
    align-items: center;
  }

  .queue-card__cost-link {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 44px;
    padding-inline: 4px;
    font-size: var(--text-body-strong);
    font-weight: 600;
    color: var(--text-primary);
    text-decoration: none;
    margin-block: -10px;
  }

  .queue-card__chevron {
    color: var(--text-muted);
    font-size: 1.125rem;
    line-height: 1;
  }

  .queue-card__bar {
    height: 5px;
    width: 100%;
    background-color: var(--track-empty);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }

  .queue-card__bar-fill {
    height: 100%;
    background-color: var(--bg-inverse);
    transition: width 180ms ease;
  }

  .queue-card__bar-fill--ready {
    background-color: var(--bg-payday);
  }

  .queue-card__metrics {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    font-size: 0.625rem;
  }

  .queue-card__move-row {
    display: flex;
    gap: var(--space-xs);
    padding-top: 2px;
  }

  .queue-card__move-btn {
    min-height: 44px;
    min-width: 44px;
    padding: 0 var(--space-sm);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background-color: var(--bg-subtle);
    color: var(--text-secondary);
    font-size: 0.625rem;
  }

  .queue-card__move-btn:hover:not(:disabled) {
    border-color: var(--border-ink);
    color: var(--text-primary);
  }

  .queue-card__ready-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-md);
    padding: var(--space-sm) var(--space-lg);
    border-top: 1px solid var(--border-payday);
    background-color: var(--bg-payday-soft);
  }

  .queue-card__purchase-btn {
    min-height: 44px;
    padding-inline: var(--space-md);
    font-size: var(--text-caption);
  }

  /* Secondary Groups (Ideas / On Hold / Purchased) */
  .group-empty {
    padding: var(--space-lg);
    border: 1px dashed var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
  }

  .group-list {
    list-style: none;
    display: grid;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-card);
  }

  .group-row {
    display: grid;
    grid-template-columns: 52px minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md) var(--space-sm) 0;
  }

  .group-row + .group-row {
    border-top: 1px solid var(--border-subtle);
  }

  .group-row__gutter {
    text-align: center;
    font-size: 0.625rem;
    padding-inline: 4px;
  }

  .group-row__body {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .group-row__title {
    font-size: var(--text-body-strong);
    font-weight: 600;
    color: var(--text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .group-row__meta {
    font-size: 0.625rem;
  }

  .group-row__action {
    min-height: 44px;
    padding: 0 var(--space-md);
    font-family: var(--font-mono);
    font-size: 0.625rem;
    letter-spacing: 0.06em;
  }

  /* Purchased collapsible */
  .purchased-section {
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-surface);
    overflow: hidden;
  }

  .purchased-section__summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-md);
    min-height: 48px;
    padding: 0 var(--space-lg);
  }

  .purchased-section__heading {
    font-size: var(--text-card-title);
    font-weight: 600;
    color: var(--text-primary);
  }

  .purchased-section__list {
    border: 0;
    border-top: 1px solid var(--border-subtle);
    border-radius: 0;
    box-shadow: none;
  }
}
</style>
