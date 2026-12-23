<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { api } from "../../../convex/_generated/api";
import PlanGoalsView from "../../components/plan/plan-goals-view.vue";
import PlanGoalSheet from "../../components/plan/plan-goal-sheet.vue";
import PlanPurchaseSheet from "../../components/plan/plan-purchase-sheet.vue";
import PlanSavingsEntrySheet from "../../components/plan/plan-savings-entry-sheet.vue";
import PlanSavingsView from "../../components/plan/plan-savings-view.vue";
import UiSegmentedSwitcher from "../../components/ui/segmented-switcher.vue";
import {
  formatMonthYearUpper,
  SAVINGS_HISTORY_DAYS,
  usePlanContext,
  type ActiveGoal,
  type ManualSavingsKind,
  type SavingsEntry,
} from "../../composables/use-plan";

type PlanTab = "goals" | "savings";

const SAVINGS_ENTRY_LIMIT = 100;

useHead({ title: "Plan · the money talk" });

const route = useRoute();
const router = useRouter();
const { todayLocalDate } = usePlanContext();

const activeTab = computed<PlanTab>(() => (route.query.tab === "savings" ? "savings" : "goals"));

function setTab(nextTab: string) {
  const normalized: PlanTab = nextTab === "savings" ? "savings" : "goals";
  if (normalized === activeTab.value) return;
  router.replace({
    path: route.path,
    query:
      normalized === "savings"
        ? { ...route.query, tab: "savings" }
        : { ...route.query, tab: undefined },
  });
}

const tabOptions: { value: PlanTab; label: string }[] = [
  { value: "goals", label: "Goals" },
  { value: "savings", label: "Savings" },
];

const historyNow = useState<number>("plan-savings-history-now", () => Date.now());
watch(todayLocalDate, (nextDate, prevDate) => {
  if (prevDate && nextDate !== prevDate) {
    historyNow.value = Date.now();
  }
});

const { data: goalsData, isPending: isGoalsPending } = useConvexQuery(api.goals.list, {});
const { data: summaryData, isPending: isSummaryPending } = useConvexQuery(
  api.savings.getSummary,
  {},
);
const { data: entriesData, isPending: isEntriesPending } = useConvexQuery(api.savings.listEntries, {
  limit: SAVINGS_ENTRY_LIMIT,
});
const { data: historyData } = useConvexQuery(
  api.savings.getHistory,
  computed(() => ({ now: historyNow.value, days: SAVINGS_HISTORY_DAYS })),
);

const availableSavingsCents = computed(
  () => summaryData.value?.availableSavingsCents ?? goalsData.value?.availableSavingsCents ?? 0n,
);

const monthYearLabel = computed(() => formatMonthYearUpper(todayLocalDate.value));

const headerOverline = computed(() => {
  const prefix = activeTab.value === "savings" ? "SAVINGS LEDGER" : "SHARED SAVINGS";
  return monthYearLabel.value ? `${prefix} · ${monthYearLabel.value}` : prefix;
});

// Sheets state
const goalSheetOpen = ref(false);
const entrySheetOpen = ref(false);
const entryInitialKind = ref<ManualSavingsKind>("deposit");
const editingEntry = ref<SavingsEntry | null>(null);
const purchaseSheetOpen = ref(false);
const purchaseTarget = ref<ActiveGoal | null>(null);

function openNewPlan() {
  goalSheetOpen.value = true;
}

function openAddMoney(kind: ManualSavingsKind = "deposit") {
  editingEntry.value = null;
  entryInitialKind.value = kind;
  entrySheetOpen.value = true;
}

function openEditEntry(entry: SavingsEntry) {
  editingEntry.value = entry;
  entryInitialKind.value = entry.kind === "withdrawal" ? "withdrawal" : "deposit";
  entrySheetOpen.value = true;
}

function openPurchase(goal: ActiveGoal) {
  purchaseTarget.value = goal;
  purchaseSheetOpen.value = true;
}

function onHeaderAction() {
  if (activeTab.value === "savings") {
    openAddMoney("deposit");
  } else {
    openNewPlan();
  }
}

const isGoalsLoading = computed(() => isGoalsPending.value && !goalsData.value);
const isSavingsLoading = computed(
  () =>
    (isSummaryPending.value || isEntriesPending.value) &&
    (!summaryData.value || !entriesData.value),
);
</script>

<template>
  <div class="plan-page c-stack">
    <header class="plan-page__header">
      <div class="plan-page__titles">
        <p class="u-overline u-muted">{{ headerOverline }}</p>
        <h1 class="plan-page__title">Plan</h1>
      </div>

      <button
        type="button"
        class="btn plan-page__cta"
        data-variant="primary"
        @click="onHeaderAction"
      >
        {{ activeTab === "savings" ? "+ Add money" : "+ New plan" }}
      </button>
    </header>

    <div class="plan-page__switcher-wrap">
      <UiSegmentedSwitcher
        :model-value="activeTab"
        :options="tabOptions"
        aria-label="Plan section"
        @update:model-value="setTab"
      />
    </div>

    <template v-if="activeTab === 'goals'">
      <div v-if="isGoalsLoading" class="plan-page__loading c-card" role="status">
        <p class="u-overline u-muted">LOADING SAVINGS QUEUE…</p>
      </div>
      <PlanGoalsView
        v-else-if="goalsData"
        :goals="goalsData"
        :entries="entriesData"
        :entries-truncated="(entriesData?.length ?? 0) >= SAVINGS_ENTRY_LIMIT"
        @add-money="openAddMoney('deposit')"
        @withdraw="openAddMoney('withdrawal')"
        @new-plan="openNewPlan"
        @purchase="openPurchase"
      />
    </template>

    <template v-else>
      <div v-if="isSavingsLoading" class="plan-page__loading c-card" role="status">
        <p class="u-overline u-muted">LOADING SAVINGS LEDGER…</p>
      </div>
      <PlanSavingsView
        v-else-if="summaryData"
        :summary="summaryData"
        :entries="entriesData ?? []"
        :history="historyData ?? []"
        @add-deposit="openAddMoney('deposit')"
        @withdraw="openAddMoney('withdrawal')"
        @edit-entry="openEditEntry"
      />
    </template>

    <PlanGoalSheet v-model="goalSheetOpen" :default-start-saving="true" />

    <PlanSavingsEntrySheet
      v-model="entrySheetOpen"
      :initial-kind="entryInitialKind"
      :entry="editingEntry"
      :available-savings-cents="availableSavingsCents"
    />

    <PlanPurchaseSheet
      v-model="purchaseSheetOpen"
      :goal="purchaseTarget"
      :available-savings-cents="availableSavingsCents"
      mode="purchase"
    />
  </div>
</template>

<style scoped>
@layer blocks {
  .plan-page {
    --stack-space: var(--space-lg);
  }

  .plan-page__header {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--space-md);
  }

  .plan-page__titles {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .plan-page__title {
    font-size: var(--text-screen-title);
  }

  .plan-page__cta {
    flex-shrink: 0;
    min-height: 44px;
    padding-inline: var(--space-lg);
    font-size: var(--text-body);
  }

  .plan-page__switcher-wrap {
    width: 100%;
  }

  @media (min-width: 768px) {
    .plan-page__switcher-wrap {
      max-width: 340px;
    }
  }

  .plan-page__loading {
    padding: var(--space-2xl);
    text-align: center;
  }
}
</style>
