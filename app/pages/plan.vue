<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import type { FunctionArgs } from "convex/server";
import { computed, nextTick, ref, shallowRef, watch } from "vue";
import { api } from "@generated/api";
import type { Doc, Id } from "@generated/dataModel";
import { projectAllocations } from "../utils/goal-allocations";
import type { GoalStatus } from "../utils/goal-status";

type Goal = Doc<"goals">;
type GoalPriority = Goal["priority"];

type GoalFormModel = {
  name: string;
  estimatedCost: string;
  priority: GoalPriority | "";
  targetDate: string;
  notes: string;
};

type GoalSubmitValues = {
  name: string;
  estimatedCostCents: bigint;
  priority: GoalPriority;
  targetDate: number | undefined;
  notes: string;
};

type PurchaseDialogMode = "purchase" | "correct";

const {
  sections,
  history,
  summary,
  savingsHistory,
  isLoading,
  today,
  error: loadError,
  createItem,
  updateItem,
  changeStatus,
  reorder,
  purchase,
  correctPurchase,
  undoPurchase,
} = useGoalList();

const { formatDateInput } = useDate();
useHead({ title: "Plan" });

const selectedId = ref<Id<"goals">>();
const detail = useTemplateRef<{ focusHeading: () => void }>("detail");
const pageHeading = useTemplateRef<HTMLElement>("pageHeading");
const overviewTrigger = shallowRef<HTMLElement>();
const showSavingsHistory = ref(false);
const openPlans = computed(() => [
  ...sections.value.active,
  ...sections.value.ideas,
  ...sections.value.onHold,
]);
const explicitPlan = computed(() => openPlans.value.find((item) => item._id === selectedId.value));
const selectedPlan = computed(() => explicitPlan.value ?? openPlans.value[0]);
const nextPlan = computed(() => sections.value.active[0]);
const upcomingPlans = computed(() => [...sections.value.active, ...sections.value.ideas]);

function targetDate(item: Goal) {
  return item.targetDate === undefined ? undefined : formatDateInput(new Date(item.targetDate));
}

async function selectPlan(item: Goal) {
  overviewTrigger.value =
    document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  selectedId.value = item._id;
  await nextTick();
  detail.value?.focusHeading();
}

async function closeDetail() {
  selectedId.value = undefined;
  await nextTick();
  const trigger = overviewTrigger.value;
  if (trigger?.isConnected) trigger.focus();
  else pageHeading.value?.focus();
  overviewTrigger.value = undefined;
}

const isFormOpen = ref(false);
const isSavingForm = ref(false);
const isReordering = ref(false);
const editingItem = ref<Goal | null>(null);
const formError = ref("");
const reorderError = ref("");
const pageError = ref("");
const pageNotice = ref("");
const boughtError = ref("");
const purchaseItem = ref<Goal | null>(null);
const purchaseMode = ref<PurchaseDialogMode>("purchase");
const isSubmittingPurchase = ref(false);
const purchaseError = ref("");
const undoPendingItemId = ref<Id<"goals"> | undefined>();
const purchaseTrigger = shallowRef<HTMLElement | null>(null);
const formDialog = shallowRef<HTMLDialogElement | null>(null);

function emptyFormModel(): GoalFormModel {
  return {
    name: "",
    estimatedCost: "",
    priority: "",
    targetDate: "",
    notes: "",
  };
}

const formModel = ref<GoalFormModel>(emptyFormModel());

const hasItems = computed(() => {
  return (
    sections.value.active.length > 0 ||
    sections.value.ideas.length > 0 ||
    sections.value.onHold.length > 0 ||
    sections.value.purchased.length > 0
  );
});

const inactiveSections = [
  { key: "ideas", title: "Ideas" },
  { key: "onHold", title: "On hold" },
  { key: "purchased", title: "Purchase history" },
] as const;

function hasSectionStatus(key: (typeof inactiveSections)[number]["key"]) {
  const section = history[key];
  return (
    section.isInitialLoading.value ||
    section.isLoadingMore.value ||
    section.canLoadMore.value ||
    Boolean(section.error.value)
  );
}

const hasPendingSections = computed(() =>
  inactiveSections.some(({ key }) => hasSectionStatus(key)),
);

const activeAllocations = computed(() => {
  return projectAllocations(summary.value?.balance ?? 0n, sections.value.active);
});

const allocationsByPlan = computed(
  () => new Map(activeAllocations.value.map((entry) => [entry.goalId, entry])),
);
const nextAllocation = computed(() =>
  nextPlan.value ? allocationsByPlan.value.get(nextPlan.value._id) : undefined,
);

const formTitle = computed(() => {
  return editingItem.value ? `Edit ${editingItem.value.name}` : "New plan";
});

function centsToInput(cents: bigint): string {
  const wholeDollars = cents / 100n;
  const fractionalCents = (cents % 100n).toString().padStart(2, "0");

  return `${wholeDollars}.${fractionalCents}`;
}

function clearFeedback() {
  formError.value = "";
  pageError.value = "";
  pageNotice.value = "";
}

function openPurchase(item: Goal, mode: PurchaseDialogMode = "purchase") {
  if (import.meta.client && document.activeElement instanceof HTMLElement) {
    purchaseTrigger.value = document.activeElement;
  }

  pageError.value = "";
  pageNotice.value = "";
  purchaseError.value = "";
  purchaseMode.value = mode;
  purchaseItem.value = item;
}

function closePurchaseDialog(force = false) {
  if (isSubmittingPurchase.value && !force) return;

  purchaseError.value = "";
  purchaseItem.value = null;

  void nextTick(() => {
    if (purchaseTrigger.value?.isConnected) purchaseTrigger.value.focus();
    else pageHeading.value?.focus();
    purchaseTrigger.value = null;
  });
}

async function submitPurchase(
  value:
    | {
        goalId: Id<"goals">;
        actualAmountCents: bigint;
        purchaseLocalDate: string;
      }
    | {
        goalId: Id<"goals">;
        actualAmountCents: bigint;
      },
) {
  if (!purchaseItem.value || isSubmittingPurchase.value) return;

  isSubmittingPurchase.value = true;
  purchaseError.value = "";

  try {
    if (purchaseMode.value === "correct") {
      const result = await correctPurchase({
        goalId: value.goalId,
        actualAmountCents: value.actualAmountCents,
      });

      if (!result.success) {
        purchaseError.value = result.error;
        return;
      }

      pageNotice.value = "Purchase correction saved.";
      closePurchaseDialog(true);
      return;
    }

    if (!("purchaseLocalDate" in value)) return;

    const result = await purchase(value);

    if (!result.success) {
      purchaseError.value = result.error;
      return;
    }

    pageNotice.value = `${formatCents(value.actualAmountCents)} total · ${formatCents(result.data.fromSavings)} from savings · ${formatCents(result.data.fromAllowance)} from allowance.`;
    closePurchaseDialog(true);
    void closeDetail();
  } finally {
    isSubmittingPurchase.value = false;
  }
}

async function undoPurchaseFromHistory(goalId: Id<"goals">) {
  if (undoPendingItemId.value) return;

  undoPendingItemId.value = goalId;
  boughtError.value = "";
  pageNotice.value = "";

  try {
    const result = await undoPurchase({ goalId });

    if (!result.success) {
      boughtError.value = result.error;
      return;
    }

    pageNotice.value = "Purchase undone. The goal is back at the bottom of Saving for.";
  } finally {
    undoPendingItemId.value = undefined;
  }
}

function openCreateForm() {
  clearFeedback();
  editingItem.value = null;
  formModel.value = emptyFormModel();
  isFormOpen.value = true;
}

function openEditForm(item: Goal) {
  clearFeedback();
  editingItem.value = item;
  formModel.value = {
    name: item.name,
    estimatedCost: centsToInput(item.estimatedCostCents),
    priority: item.priority,
    targetDate: item.targetDate === undefined ? "" : formatDateInput(new Date(item.targetDate)),
    notes: item.notes,
  };
  isFormOpen.value = true;
}

function closeForm() {
  if (isSavingForm.value) return;

  isFormOpen.value = false;
  editingItem.value = null;
  formError.value = "";
}

watch(isFormOpen, async (open) => {
  await nextTick();

  if (open && !formDialog.value?.open) {
    formDialog.value?.showModal();
  } else if (!open && formDialog.value?.open) {
    formDialog.value.close();
  }
});

function onFormDialogClose() {
  if (isFormOpen.value) closeForm();
}

function onFormDialogCancel(event: Event) {
  if (isSavingForm.value) event.preventDefault();
}

async function saveGoal(values: GoalSubmitValues) {
  if (isSavingForm.value) return;

  isSavingForm.value = true;
  formError.value = "";

  try {
    if (editingItem.value) {
      const result = await updateItem({
        goalId: editingItem.value._id,
        name: values.name,
        estimatedCostCents: values.estimatedCostCents,
        priority: values.priority,
        targetDate: values.targetDate ?? null,
        notes: values.notes,
      });

      if (!result.success) {
        formError.value = result.error;
        return;
      }

      pageNotice.value = `${values.name.trim()} updated.`;
    } else {
      const result = await createItem({
        name: values.name,
        estimatedCostCents: values.estimatedCostCents,
        priority: values.priority,
        notes: values.notes,
        ...(values.targetDate === undefined ? {} : { targetDate: values.targetDate }),
      });

      if (!result.success) {
        formError.value = result.error;
        return;
      }

      pageNotice.value = `${values.name.trim()} added to Ideas.`;
    }

    isFormOpen.value = false;
    editingItem.value = null;
    formModel.value = emptyFormModel();
  } finally {
    isSavingForm.value = false;
  }
}

async function updateStatus(value: { goalId: Id<"goals">; status: GoalStatus }) {
  pageError.value = "";
  pageNotice.value = "";

  const result = await changeStatus(value);

  if (!result.success) {
    pageError.value = result.error;
    return;
  }

  pageNotice.value = "Plan status updated.";
}

async function saveOrder(order: FunctionArgs<typeof api.goals.reorder>) {
  if (isReordering.value) return;

  isReordering.value = true;
  reorderError.value = "";
  pageNotice.value = "";

  try {
    const result = await reorder(order);

    if (!result.success) {
      reorderError.value = result.error;
      return;
    }

    if (!result.data.success) {
      reorderError.value =
        "The queue changed while you were reordering. Review the latest order and try again.";
      return;
    }

    pageNotice.value = "Plan order saved.";
  } finally {
    isReordering.value = false;
  }
}
</script>

<template>
  <div
    class="l-dashboard dashboard plan-page"
    :class="{ 'detail-open': explicitPlan, 'has-detail': selectedPlan }"
    :aria-busy="isLoading || undefined"
  >
    <header class="plan-heading plan-overview">
      <div>
        <h1 class="dashboard-title" ref="pageHeading" tabindex="-1">Plan</h1>
        <p class="u-muted">Plan purchases together and track what shared savings can cover.</p>
      </div>
      <Button class="button" data-variant="primary" @click="openCreateForm">+ New plan</Button>
    </header>

    <div v-if="loadError" class="plan-overview plan-overview-content" role="alert">
      Couldn’t load plans. {{ loadError.message }}
    </div>
    <div v-else-if="isLoading" class="plan-overview plan-overview-content" role="status">
      Loading plans…
    </div>

    <template v-else>
      <div class="plan-overview plan-overview-content">
        <GoalsSavingsSummary v-if="summary" :summary="summary" />

        <div class="l-cluster savings-actions">
          <AppDialog title="Add to savings" lazy styled>
            <template #trigger="{ open }">
              <Button class="button" @click="open">+ Add to savings</Button>
            </template>
            <template #default="{ close }">
              <SavingsTransferForm kind="deposit" @saved="close" />
            </template>
          </AppDialog>
          <AppDialog title="Withdraw from savings" lazy styled>
            <template #trigger="{ open }">
              <Button class="button" :disabled="!summary || summary.balance <= 0n" @click="open"
                >Withdraw</Button
              >
            </template>
            <template #default="{ close }">
              <SavingsTransferForm kind="withdrawal" @saved="close" />
            </template>
          </AppDialog>
        </div>

        <section v-if="nextPlan && nextAllocation" class="l-card card next-plan">
          <p>Next in the savings queue</p>
          <h2>{{ nextPlan.name }}</h2>
          <PlanFundingProgress
            :name="nextPlan.name"
            :allocated="nextAllocation.allocatedCents"
            :cost="nextPlan.estimatedCostCents"
            :basis-points="nextAllocation.progressBasisPoints"
          />
          <p>
            {{ formatCents(nextAllocation.allocatedCents) }} of
            {{ formatCents(nextPlan.estimatedCostCents) }} funded
          </p>
          <Button
            class="button"
            :aria-label="`View funding for ${nextPlan.name}`"
            @click="selectPlan(nextPlan)"
            >View funding</Button
          >
        </section>

        <PlanUpcoming
          :items="upcomingPlans"
          :today="today"
          :format-date="formatDateInput"
          @select="selectPlan"
        />
      </div>

      <div v-if="pageError || pageNotice" class="plan-feedback">
        <p v-if="pageError" role="alert">{{ pageError }}</p>
        <p v-if="pageNotice" role="status">{{ pageNotice }}</p>
      </div>

      <section class="plan-overview plan-queue" aria-label="Your plans">
        <h2>Your plans</h2>
        <div v-if="!hasItems && !hasPendingSections" class="l-card card">
          <h3>No plans yet</h3>
          <p>Add an idea, then start saving when your household is ready.</p>
        </div>
        <GoalsList
          v-if="sections.active.length"
          title="Saving for"
          :items="sections.active"
          :allocations="activeAllocations"
          :selected-id="selectedPlan?._id"
          :format-target-date="formatDateInput"
          reorderable
          :reorder-pending="isReordering"
          :reorder-error="reorderError"
          @reorder="saveOrder"
          @select="selectPlan"
        />

        <template v-for="{ key, title } in inactiveSections" :key="key">
          <div v-if="sections[key].length || hasSectionStatus(key)" class="plan-section">
            <GoalsPurchaseHistory
              v-if="key === 'purchased' && sections[key].length"
              :items="sections[key]"
              :pending-item-id="undoPendingItemId"
              :error="boughtError"
              @correct="openPurchase($event, 'correct')"
              @undo="undoPurchaseFromHistory"
            />
            <GoalsList
              v-else-if="sections[key].length"
              :title="title"
              :items="sections[key]"
              :selected-id="selectedPlan?._id"
              :format-target-date="formatDateInput"
              @select="selectPlan"
            />
            <div v-if="history[key].error.value">
              <p role="alert">Could not load {{ title }}.</p>
              <Button class="button" @click="history[key].retry()">Retry {{ title }}</Button>
            </div>
            <p v-else-if="history[key].isInitialLoading.value" role="status">
              Loading {{ title }}…
            </p>
            <Button
              v-else-if="history[key].canLoadMore.value || history[key].isLoadingMore.value"
              class="button"
              :disabled="history[key].isLoadingMore.value"
              @click="history[key].loadMore()"
            >
              {{
                history[key].isLoadingMore.value ? `Loading ${title}…` : `Load more from ${title}`
              }}
            </Button>
          </div>
        </template>

        <details
          v-if="summary && savingsHistory"
          class="l-card card savings-history"
          @toggle="showSavingsHistory = ($event.currentTarget as HTMLDetailsElement).open"
        >
          <summary>Savings history</summary>
          <LazyGoalsSavingsChart
            v-if="showSavingsHistory"
            :points="savingsHistory"
            :available="summary.balance"
          />
        </details>

        <SavingsTransferList />
      </section>

      <PlanDetail
        v-if="selectedPlan"
        ref="detail"
        :item="selectedPlan"
        :allocation="allocationsByPlan.get(selectedPlan._id)"
        :target-date="targetDate(selectedPlan)"
        :today="today"
        :next-in-queue="selectedPlan._id === nextPlan?._id"
        :show-back="Boolean(explicitPlan)"
        @back="closeDetail"
        @edit="openEditForm"
        @purchase="openPurchase"
        @status="updateStatus"
      />
    </template>

    <dialog
      class="dialog-surface"
      ref="formDialog"
      aria-labelledby="goal-form-title"
      @close="onFormDialogClose"
      @cancel="onFormDialogCancel"
    >
      <header class="l-cluster l-split">
        <h2 id="goal-form-title">{{ formTitle }}</h2>
        <Button class="button" :disabled="isSavingForm" @click="closeForm">Cancel</Button>
      </header>

      <GoalsForm
        v-if="isFormOpen"
        v-model="formModel"
        :submit-label="editingItem ? 'Save changes' : 'Save as idea'"
        :is-submitting="isSavingForm"
        :error="formError"
        @submit="saveGoal"
      />
    </dialog>

    <GoalsPurchaseDialog
      v-if="purchaseItem"
      :open="Boolean(purchaseItem)"
      :item="purchaseItem"
      :mode="purchaseMode"
      :purchase-local-date="today"
      :is-submitting="isSubmittingPurchase"
      :error="purchaseError"
      :active-goals="sections.active"
      :available-savings-cents="summary?.balance ?? 0n"
      @submit="submitPurchase"
      @close="closePurchaseDialog"
    />
  </div>
</template>

<style scoped>
.plan-page {
  --dashboard-padding: clamp(1rem, 4vw, 2.6rem) clamp(1rem, 4vw, 2.6rem) 2.5rem;
  --dashboard-title-size: clamp(1.85rem, 4vw, 2.85rem);
  container: plan / inline-size;
}

.plan-heading {
  display: flex;
  min-width: 0;
  align-items: start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 0.65rem;
  grid-area: header;
}
.plan-heading .dashboard-title {
  margin-bottom: 0.3rem;
}
.plan-overview-content {
  display: grid;
  align-content: start;
  gap: 1rem;
  min-width: 0;
  grid-area: overview;
}
.plan-queue {
  display: grid;
  align-content: start;
  gap: 1rem;
  min-width: 0;
  grid-area: queue;
}
.plan-feedback {
  grid-area: feedback;
}
.plan-section {
  display: grid;
  align-content: start;
  justify-items: start;
  gap: 0.65rem;
}
.plan-section :deep(section) {
  width: 100%;
}
.plan-page .plan-detail {
  grid-area: detail;
}
.plan-page .next-plan {
  background: var(--color-text);
  color: white;
  --plan-track: #666;
  --plan-fill: white;
}
.next-plan .button,
.savings-actions {
  justify-self: start;
}
.savings-history summary {
  font-weight: 700;
}
.savings-history[open] summary {
  margin-bottom: 0.75rem;
}
.savings-history :deep(.panel) {
  border: 0;
  padding: 0;
}
.plan-page {
  grid-template-areas: "header" "feedback" "overview" "queue" "detail";
}
@media (width < 44rem) {
  .plan-page:not(.detail-open) .plan-detail,
  .detail-open .plan-overview {
    display: none;
  }
  .detail-open {
    grid-template-areas: "feedback" "detail";
    padding-top: 4rem;
  }
  .plan-heading {
    padding-inline-end: 3.25rem;
  }
}
@media (width >= 44rem) {
  .plan-page {
    grid-template-areas: "header header" "feedback feedback" "overview overview" "queue detail";
    grid-template-columns: minmax(0, 1fr) minmax(16rem, 0.9fr);
  }
  .plan-heading {
    padding-inline-end: 3.25rem;
  }
  .plan-page .next-plan {
    display: none;
  }
  .plan-page .plan-detail {
    align-self: start;
  }
}
@media (min-width: 75rem) {
  .plan-page {
    grid-template-areas: "header detail" "feedback detail" "overview detail" "queue detail";
    grid-template-columns: minmax(0, 1.8fr) minmax(19rem, 1fr);
    column-gap: 1.6rem;
  }
  .plan-heading {
    padding-inline-end: 0;
  }
  .plan-page:not(.has-detail) {
    grid-template-areas: "header" "feedback" "overview" "queue";
    grid-template-columns: minmax(0, 1fr);
  }
  .plan-page .plan-detail {
    position: sticky;
    inset-block-start: 1rem;
  }
}
</style>
