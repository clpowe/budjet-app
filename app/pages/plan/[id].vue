<script setup lang="ts">
import { computed, ref } from "vue";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { formatCents } from "../../../shared/utils/money-cents";
import PlanGoalSheet from "../../components/plan/plan-goal-sheet.vue";
import PlanPurchaseSheet from "../../components/plan/plan-purchase-sheet.vue";
import UiAlertBanner from "../../components/ui/alert-banner.vue";
import UiAllowanceRuler from "../../components/ui/allowance-ruler.vue";
import UiBlueprintFrame from "../../components/ui/blueprint-frame.vue";
import UiHouseholdAvatars from "../../components/ui/household-avatars.vue";
import UiStatusBadge from "../../components/ui/status-badge.vue";
import {
  computeFundingPercent,
  formatCompactMoney,
  formatDaysRemainingLabel,
  formatMediumLocalDate,
  formatPriorityTitle,
  formatRankTag,
  formatShortLocalDate,
  getGoalTargetDailyCents,
  timestampToLocalDate,
  usePlanActions,
  usePlanContext,
  type GoalStatus,
} from "../../composables/use-plan";

const route = useRoute();
const router = useRouter();
const { members, effectiveTimeZone, todayLocalDate } = usePlanContext();
const { changeGoalStatus, removeGoal, undoPurchase } = usePlanActions();

const goalId = computed(() => route.params.id as Id<"goals">);

const {
  data: goal,
  isPending,
  error: queryError,
} = useConvexQuery(
  api.goals.getById,
  computed(() => ({ goalId: goalId.value })),
);

useHead({
  title: computed(() =>
    goal.value ? `${goal.value.name} · Plan · the money talk` : "Plan · the money talk",
  ),
});

const editSheetOpen = ref(false);
const purchaseSheetOpen = ref(false);
const purchaseMode = ref<"purchase" | "correct">("purchase");
const actionError = ref("");
const isActing = ref(false);
const confirmDelete = ref(false);

const isPurchased = computed(() => goal.value?.status === "purchased");
const isSaving = computed(() => goal.value?.status === "saving");
const isReady = computed(
  () => Boolean(goal.value) && !isPurchased.value && goal.value!.remainingCents === 0n,
);

const statusOverline = computed(() => {
  const current = goal.value;
  if (!current) return "PLAN";
  switch (current.status) {
    case "saving":
      return current.queuePosition !== null
        ? `SAVING FOR · ${formatRankTag(current.queuePosition)} IN QUEUE`
        : "SAVING FOR";
    case "idea":
      return "IDEA";
    case "on_hold":
      return "ON HOLD";
    case "purchased":
      return "PURCHASED";
  }
});

const targetLocalDate = computed(() => {
  if (goal.value?.targetDate === undefined) return undefined;
  return timestampToLocalDate(goal.value.targetDate, effectiveTimeZone.value);
});

const targetLine = computed(() => {
  if (!targetLocalDate.value || isPurchased.value) return "";
  return `TARGET ${formatMediumLocalDate(targetLocalDate.value).toUpperCase()} · ${formatDaysRemainingLabel(todayLocalDate.value, targetLocalDate.value)}`;
});

const purchasedDateLabel = computed(() => {
  if (goal.value?.purchasedAt === undefined) return "—";
  return formatMediumLocalDate(
    timestampToLocalDate(goal.value.purchasedAt, effectiveTimeZone.value),
  );
});

const neededDailyCents = computed(() => {
  const current = goal.value;
  if (!current || isPurchased.value || !targetLocalDate.value || current.remainingCents <= 0n) {
    return undefined;
  }
  return getGoalTargetDailyCents({
    remainingCents: current.remainingCents,
    todayLocalDate: todayLocalDate.value,
    targetLocalDate: targetLocalDate.value,
  });
});

const fundingPercent = computed(() =>
  goal.value ? computeFundingPercent(goal.value.progressBasisPoints) : 0,
);

const heroBadgeTone = computed(() => {
  if (isPurchased.value || isReady.value) return "payday";
  return "neutral";
});

const heroBadgeLabel = computed(() => {
  if (isPurchased.value) return "PURCHASED";
  if (isReady.value) return "READY";
  return `${fundingPercent.value}% FUNDED`;
});

const paceCallout = computed(() => {
  if (!neededDailyCents.value || !targetLocalDate.value) return "";
  return `Set aside ${formatCents(neededDailyCents.value)}/day to reach ${formatShortLocalDate(targetLocalDate.value)}, or add a deposit to finish early.`;
});

function openPurchaseSheet(mode: "purchase" | "correct") {
  purchaseMode.value = mode;
  purchaseSheetOpen.value = true;
}

async function handleChangeStatus(status: GoalStatus) {
  if (!goal.value || isActing.value) return;
  actionError.value = "";
  confirmDelete.value = false;
  isActing.value = true;
  const result = await changeGoalStatus({ goalId: goal.value._id, status });
  isActing.value = false;
  if (!result.success) {
    actionError.value = result.error;
  }
}

async function handleDelete() {
  if (!goal.value || isActing.value) return;
  if (!confirmDelete.value) {
    confirmDelete.value = true;
    return;
  }
  actionError.value = "";
  isActing.value = true;
  const result = await removeGoal({ goalId: goal.value._id });
  isActing.value = false;
  if (!result.success) {
    actionError.value = result.error;
    return;
  }
  await router.push("/plan");
}

async function handleUndoPurchase() {
  if (!goal.value || isActing.value) return;
  actionError.value = "";
  isActing.value = true;
  const result = await undoPurchase({ goalId: goal.value._id });
  isActing.value = false;
  if (!result.success) {
    actionError.value = result.error;
  }
}
</script>

<template>
  <div class="plan-detail c-stack">
    <nav class="plan-detail__nav c-split" aria-label="Plan navigation">
      <NuxtLink to="/plan" class="plan-detail__back u-overline"> ← ALL PLANS </NuxtLink>

      <button
        v-if="goal && !isPurchased"
        type="button"
        class="btn plan-detail__edit"
        data-variant="secondary"
        @click="editSheetOpen = true"
      >
        Edit plan
      </button>
    </nav>

    <div v-if="isPending && !goal" class="plan-detail__loading c-card" role="status">
      <p class="u-overline u-muted">LOADING PLAN…</p>
    </div>

    <section v-else-if="queryError || !goal" class="plan-detail__missing c-card c-stack">
      <p class="u-overline u-muted">PLAN NOT FOUND</p>
      <h1>Could not find this plan</h1>
      <p>It may have been deleted by another member of your household.</p>
      <div>
        <NuxtLink to="/plan" class="btn" data-variant="primary">Back to Plan</NuxtLink>
      </div>
    </section>

    <template v-else>
      <header class="plan-detail__header">
        <p class="u-overline u-muted">{{ statusOverline }}</p>
        <h1 class="plan-detail__title">{{ goal.name }}</h1>
        <p v-if="targetLine" class="plan-detail__target u-overline u-accent u-tabular">
          {{ targetLine }}
        </p>
      </header>

      <UiAlertBanner v-if="actionError" tone="shortfall" :title="actionError" role="alert" />

      <div class="plan-detail__grid c-ledger-grid">
        <!-- Left Column: Blueprint Allocation / Purchased Hero -->
        <div class="plan-detail__left c-stack">
          <UiBlueprintFrame strong guides class="detail-hero c-stack">
            <template v-if="isPurchased">
              <div class="detail-hero__top c-split">
                <span class="u-overline u-muted">FINAL PURCHASE</span>
                <UiStatusBadge tone="payday" label="PURCHASED" />
              </div>

              <div class="detail-hero__figures">
                <p class="detail-hero__paid u-tabular">
                  {{ formatCents(goal.actualCostCents ?? goal.estimatedCostCents) }}
                </p>
                <p class="u-caption u-muted">
                  Recorded on {{ purchasedDateLabel }}
                  <span v-if="goal.purchasedByName"> by {{ goal.purchasedByName }}</span
                  >.
                </p>
              </div>
            </template>

            <template v-else>
              <div class="detail-hero__top c-split">
                <span class="u-overline u-muted">ALLOCATED FROM POOL</span>
                <UiStatusBadge :tone="heroBadgeTone" :label="heroBadgeLabel" />
              </div>

              <p class="detail-hero__allocation u-tabular">
                <span class="detail-hero__primary">{{ formatCents(goal.allocatedCents) }}</span>
                <span class="detail-hero__of u-muted">
                  of {{ formatCompactMoney(goal.estimatedCostCents) }}
                </span>
              </p>

              <UiAllowanceRuler
                :spent-cents="goal.allocatedCents"
                :limit-cents="goal.estimatedCostCents"
                :spent-label="`${formatCompactMoney(goal.allocatedCents)} FUNDED`"
                :remaining-label="
                  isReady ? 'READY TO BUY' : `${formatCompactMoney(goal.remainingCents)} LEFT`
                "
                left-scale-label="$0"
                :right-scale-label="formatCompactMoney(goal.estimatedCostCents)"
                :tone="isReady ? 'payday' : 'default'"
                :over="false"
                :label="`${goal.name} allocation progress`"
              />

              <div v-if="paceCallout" class="detail-hero__callout">
                <p class="u-overline u-accent">PACE TO TARGET</p>
                <p class="detail-hero__callout-copy">{{ paceCallout }}</p>
              </div>
            </template>
          </UiBlueprintFrame>
        </div>

        <!-- Right Column: Breakdown + Notes + Actions -->
        <div class="plan-detail__right c-stack">
          <section class="breakdown c-card" aria-labelledby="plan-breakdown-heading">
            <h2 id="plan-breakdown-heading" class="breakdown__title">Funding breakdown</h2>

            <dl class="breakdown__list">
              <template v-if="isPurchased">
                <div class="breakdown__row">
                  <dt class="u-overline u-muted">Actual cost</dt>
                  <dd class="u-mono u-tabular u-payday">
                    {{ formatCents(goal.actualCostCents ?? goal.estimatedCostCents) }}
                  </dd>
                </div>
                <div class="breakdown__row">
                  <dt class="u-overline u-muted">Estimated cost</dt>
                  <dd class="u-mono u-tabular">{{ formatCents(goal.estimatedCostCents) }}</dd>
                </div>
                <div class="breakdown__row">
                  <dt class="u-overline u-muted">Purchased by</dt>
                  <dd>{{ goal.purchasedByName ?? "Household" }}</dd>
                </div>
                <div class="breakdown__row">
                  <dt class="u-overline u-muted">Purchased on</dt>
                  <dd class="u-mono u-tabular">{{ purchasedDateLabel }}</dd>
                </div>
              </template>

              <template v-else>
                <div class="breakdown__row">
                  <dt class="u-overline u-muted">Estimated cost</dt>
                  <dd class="u-mono u-tabular">{{ formatCents(goal.estimatedCostCents) }}</dd>
                </div>
                <div class="breakdown__row">
                  <dt class="u-overline u-muted">Allocated from savings</dt>
                  <dd class="u-mono u-tabular">{{ formatCents(goal.allocatedCents) }}</dd>
                </div>
                <div class="breakdown__row">
                  <dt class="u-overline u-muted">Still to fund</dt>
                  <dd class="u-mono u-tabular" :class="isReady ? 'u-payday' : ''">
                    {{ isReady ? "$0.00" : formatCents(goal.remainingCents) }}
                  </dd>
                </div>
                <div class="breakdown__row">
                  <dt class="u-overline u-muted">Needed per day</dt>
                  <dd class="u-mono u-tabular" :class="neededDailyCents ? 'u-accent' : 'u-muted'">
                    {{ neededDailyCents ? `${formatCents(neededDailyCents)}/day` : "—" }}
                  </dd>
                </div>
                <div class="breakdown__row">
                  <dt class="u-overline u-muted">Priority</dt>
                  <dd>{{ formatPriorityTitle(goal.priority) }}</dd>
                </div>
                <div class="breakdown__row">
                  <dt class="u-overline u-muted">Added by</dt>
                  <dd>{{ goal.createdByName ?? "Household" }}</dd>
                </div>
              </template>
            </dl>
          </section>

          <section v-if="goal.notes.trim()" class="notes-card c-card c-stack">
            <header class="notes-card__header c-split">
              <h2 class="notes-card__title">Notes</h2>
              <UiHouseholdAvatars :members="members" />
            </header>
            <p class="notes-card__body">{{ goal.notes }}</p>
          </section>

          <section class="detail-actions c-stack" aria-label="Plan actions">
            <template v-if="isSaving">
              <button
                type="button"
                class="btn"
                data-variant="primary"
                data-size="large"
                :disabled="isActing"
                @click="openPurchaseSheet('purchase')"
              >
                Record purchase
              </button>

              <div class="detail-actions__pair">
                <button
                  type="button"
                  class="btn"
                  data-variant="secondary"
                  :disabled="isActing"
                  @click="handleChangeStatus('idea')"
                >
                  Move to Ideas
                </button>
                <button
                  type="button"
                  class="btn"
                  data-variant="secondary"
                  :disabled="isActing"
                  @click="handleChangeStatus('on_hold')"
                >
                  Put on hold
                </button>
              </div>

              <button
                type="button"
                class="btn detail-actions__delete"
                data-variant="danger"
                data-size="large"
                :disabled="isActing"
                @click="handleDelete"
              >
                {{ confirmDelete ? "Tap again to delete plan" : "Delete plan" }}
              </button>
            </template>

            <template v-else-if="isPurchased">
              <button
                type="button"
                class="btn"
                data-variant="secondary"
                data-size="large"
                :disabled="isActing"
                @click="openPurchaseSheet('correct')"
              >
                Correct actual amount
              </button>

              <button
                type="button"
                class="btn"
                data-variant="danger"
                data-size="large"
                :disabled="isActing"
                @click="handleUndoPurchase"
              >
                Undo purchase
              </button>
            </template>

            <template v-else>
              <button
                type="button"
                class="btn"
                data-variant="primary"
                data-size="large"
                :disabled="isActing"
                @click="handleChangeStatus('saving')"
              >
                Start saving
              </button>

              <button
                type="button"
                class="btn detail-actions__delete"
                data-variant="danger"
                data-size="large"
                :disabled="isActing"
                @click="handleDelete"
              >
                {{ confirmDelete ? "Tap again to delete plan" : "Delete plan" }}
              </button>
            </template>
          </section>
        </div>
      </div>

      <PlanGoalSheet v-model="editSheetOpen" :goal="goal" />

      <PlanPurchaseSheet
        v-model="purchaseSheetOpen"
        :goal="goal"
        :available-savings-cents="goal.availableSavingsCents"
        :mode="purchaseMode"
      />
    </template>
  </div>
</template>

<style scoped>
@layer blocks {
  .plan-detail {
    --stack-space: var(--space-lg);
  }

  .plan-detail__nav {
    align-items: center;
  }

  .plan-detail__back {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    color: var(--text-accent);
    text-decoration: none;
  }

  .plan-detail__back:hover {
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .plan-detail__edit {
    min-height: 44px;
  }

  .plan-detail__loading,
  .plan-detail__missing {
    padding: var(--space-2xl);
  }

  .plan-detail__header {
    display: grid;
    gap: 6px;
  }

  .plan-detail__title {
    font-size: var(--text-screen-title);
  }

  .plan-detail__target {
    font-size: 0.6875rem;
  }

  .plan-detail__grid {
    --grid-cols: minmax(0, 1fr) minmax(0, 1fr);
  }

  .plan-detail__left,
  .plan-detail__right {
    --stack-space: var(--space-lg);
  }

  /* Hero Frame */
  .detail-hero {
    --stack-space: var(--space-lg);
  }

  .detail-hero__top {
    align-items: center;
  }

  .detail-hero__figures {
    display: grid;
    gap: 8px;
  }

  .detail-hero__paid {
    font-family: var(--font-display);
    font-size: var(--text-display-balance);
    font-weight: 700;
    letter-spacing: -0.04em;
    line-height: 1;
    color: var(--text-primary);
  }

  .detail-hero__allocation {
    display: flex;
    flex-wrap: baseline;
    align-items: baseline;
    gap: var(--space-sm);
    line-height: 1.05;
  }

  .detail-hero__primary {
    font-family: var(--font-display);
    font-size: var(--text-display-compact);
    font-weight: 700;
    letter-spacing: -0.035em;
    color: var(--text-primary);
  }

  .detail-hero__of {
    font-family: var(--font-mono);
    font-size: var(--text-section-title);
  }

  .detail-hero__callout {
    display: grid;
    gap: 4px;
    padding: var(--space-md);
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
  }

  .detail-hero__callout-copy {
    font-size: var(--text-body);
    color: var(--text-primary);
  }

  /* Breakdown Card */
  .breakdown {
    display: grid;
    gap: var(--space-md);
  }

  .breakdown__title {
    font-size: var(--text-section-title);
  }

  .breakdown__list {
    display: grid;
    border-top: 1px solid var(--border-subtle);
  }

  .breakdown__row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-md);
    padding: var(--space-md) 0;
    border-bottom: 1px solid var(--border-subtle);
  }

  .breakdown__row dd {
    font-size: var(--text-body-strong);
    font-weight: 600;
    color: var(--text-primary);
    text-align: right;
  }

  /* Notes Card */
  .notes-card {
    --stack-space: var(--space-sm);
  }

  .notes-card__header {
    align-items: center;
  }

  .notes-card__title {
    font-size: var(--text-section-title);
  }

  .notes-card__body {
    font-size: var(--text-body);
    color: var(--text-secondary);
    white-space: pre-wrap;
  }

  /* Actions */
  .detail-actions {
    --stack-space: var(--space-sm);
  }

  .detail-actions__pair {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-sm);
  }

  .detail-actions__delete {
    margin-top: var(--space-xs);
  }
}
</style>
