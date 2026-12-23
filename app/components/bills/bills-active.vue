<script setup lang="ts">
import { computed, nextTick, ref, toRef } from "vue";
import type { Id } from "../../../convex/_generated/dataModel";
import type { ActiveOccurrence } from "../../../shared/utils/bill-active-forecast";
import { obligationKey, type ObligationKey } from "../../../shared/utils/bill-obligations";
import { useActiveBills } from "../../composables/use-active-bills";
import type {
  ActivityDoc,
  ActivityTransaction,
  BillsAccount,
  PendingEntry,
} from "../../composables/use-bills-month";
import { seriesFactsAt } from "../../utils/bill-active-view";
import BillEditor from "../bill-editor.vue";
import PaydayEditor, { type EditedPayday } from "../payday-editor.vue";
import PostedEditor from "../posted-editor.vue";
import BillsActivity from "./bills-activity.vue";
import BillsHistory from "./bills-history.vue";
import BillsOverdue from "./bills-overdue.vue";
import BillsResolveSheet from "./bills-resolve-sheet.vue";
import BillsStatusCard from "./bills-status-card.vue";
import BillsUpcoming from "./bills-upcoming.vue";

const props = defineProps<{
  account: BillsAccount;
  today: string;
  start: string;
  current: string;
  activity: boolean;
  shortMonthLabel: string;
  queryError: Error | null;
  pending: PendingEntry[];
  transactions: ActivityTransaction[];
  hasEarlier: boolean;
  limit: number;
  guard: ReturnType<typeof useGuardedAction<Id<"billPending">>>;
}>();

const emit = defineEmits<{ loadEarlier: []; selectMonth: [date: string] }>();

const { members } = useHousehold();
const connected = useConnected();
const account = toRef(props, "account");
const { forecast, backlog, backlogError, snapshot, overdue, status, canLoadMore, loadMore } =
  useActiveBills(account, toRef(props, "today"), toRef(props, "start"), toRef(props, "queryError"));

/** A paused household reads its records but cannot change them. */
const canWrite = computed(() => props.account.rollout === "active");
const version = computed(() => props.account.accountVersion ?? 0);
const exceptions = computed(() => {
  const series = new Map(props.account.plans.map((plan) => [plan._id, plan.seriesId ?? plan._id]));
  return new Set(
    (props.account.exceptions ?? [])
      .filter((row) => row.kind === "this")
      .map((row) => `${series.get(row.planId)}:${row.slot}`),
  );
});

function memberName(id?: Id<"users">) {
  return (id && members.value?.find((member) => member._id === id)?.name) || "";
}

function resolvedBy(seriesId: string, slot: number) {
  const entry = props.account.activity.find(
    (item) =>
      item.planId === seriesId &&
      item.slot === slot &&
      (item.actionType === "payment" ||
        item.actionType === "reflected" ||
        item.actionType === "skip"),
  );
  return memberName(entry?.actorId);
}

const editor = ref<InstanceType<typeof BillEditor>>();
const paydayEditor = ref<InstanceType<typeof PaydayEditor>>();
const postedEditor = ref<InstanceType<typeof PostedEditor>>();
const resolver = ref<InstanceType<typeof BillsResolveSheet>>();
const overdueList = ref<InstanceType<typeof BillsOverdue>>();
const overdueAnchor = ref<HTMLElement>();

const occurrenceOf = (seriesId: string, slot: number) =>
  forecast.value?.occurrences.find((item) => item.seriesId === seriesId && item.slot === slot);

function edit(item: ActiveOccurrence) {
  const plan = props.account.plans.find((row) => row._id === item.planId);
  if (!plan || !canWrite.value) return;
  editor.value?.open("save", plan, {
    ...item,
    series: seriesFactsAt(plan, props.account.exceptions ?? [], item.planId, item.slot),
  });
}

function editOccurrence(seriesId: string, slot: number) {
  const item = occurrenceOf(seriesId, slot);
  if (item) edit(item);
}

function resolve(keys: ObligationKey[]) {
  // A list of several is already a choice made; one bill also offers its schedule.
  const only = keys.length === 1 ? keys[0] : undefined;
  const editable = !!forecast.value?.occurrences.some((item) => item.id === only);
  resolver.value?.open(keys, { editable });
}

function review(seriesId: string, slot: number) {
  resolve([obligationKey({ seriesId, slot })]);
}

function payday(key: string): EditedPayday | undefined {
  const guidance = forecast.value?.guidance;
  const planned = guidance?.paydays.find((item) => item.key === key);
  if (planned)
    return {
      key,
      date: planned.date,
      projectedAmount: planned.expected,
      override: planned.expectedOverride,
    };
  const missed = guidance?.missed.find((item) => item.key === key);
  if (missed) return { key, date: missed.date, projectedAmount: missed.expected, late: true };
  const skipped = guidance?.skipped.find((item) => item.key === key);
  return skipped && { key, date: skipped.date, projectedAmount: 0n };
}

function openPayday(mode: "plan" | "move" | "confirm" | "restore", key: string) {
  const item = payday(key);
  if (item && canWrite.value) paydayEditor.value?.open(mode, item);
}

async function showOverdue() {
  emit("selectMonth", props.current);
  await nextTick();
  overdueAnchor.value?.scrollIntoView({ block: "start", behavior: "smooth" });
  overdueAnchor.value?.focus({ preventScroll: true });
}

const reload = () => window.location.reload();

defineExpose({
  add: () => editor.value?.open("save"),
  correct: () => editor.value?.open("correct"),
  settings: () => paydayEditor.value?.open("settings"),
});
</script>

<template>
  <div class="bills__grid c-ledger-grid">
    <div class="bills__rail c-stack">
      <p v-if="!canWrite" role="status" class="active__notice">
        Changes are paused for this household. Your balance and Activity are still available.
      </p>
      <BillsStatusCard
        :balance="account.balance"
        :pending-count="account.pending.length"
        :cushion="account.funding.preferences.cushion"
        :status="status"
        :forecast="forecast"
        :today="today"
        :start="start"
        :current="current"
        :overdue-count="overdue.length"
        :can-write="canWrite && connected"
        @plan="openPayday('plan', $event)"
        @move="openPayday('move', $event)"
        @confirm="openPayday('confirm', $event)"
        @restore="openPayday('restore', $event)"
        @review="review"
        @overdue="showOverdue"
        @reload="reload"
      />
    </div>

    <div class="active__main c-stack">
      <template v-if="!activity">
        <div ref="overdueAnchor" tabindex="-1" class="active__anchor">
          <div v-if="!backlog && backlogError" role="alert" class="c-stack">
            <p class="u-caption">Couldn’t load overdue bills.</p>
            <button type="button" class="btn" data-variant="secondary" @click="reload">
              Try again
            </button>
          </div>
          <p v-else-if="!backlog" role="status" class="u-muted u-caption">
            Checking for overdue bills…
          </p>
          <BillsOverdue
            v-else
            ref="overdueList"
            :items="overdue"
            :today="today"
            :incomplete="backlog.incomplete"
            :can-load-more="canLoadMore"
            :ready="!!snapshot && canWrite"
            @resolve="resolve"
            @load-more="loadMore"
          />
        </div>
        <BillsUpcoming
          v-if="forecast"
          :forecast="forecast"
          :start="start"
          :current="current"
          :today="today"
          :short-month-label="shortMonthLabel"
          :exceptions="exceptions"
          :can-write="canWrite"
          :ready="!!snapshot"
          @resolve="review($event.seriesId, $event.slot)"
          @edit="edit"
          @plan="openPayday('plan', $event)"
          @confirm-payday="openPayday('confirm', $event)"
        />
        <p v-else role="alert" class="active__notice">
          The schedule couldn’t be calculated. Your balance and Activity are still available.
        </p>
      </template>

      <BillsActivity
        v-else
        :pending="pending"
        :transactions="transactions"
        :today="today"
        :has-earlier="hasEarlier"
        :limit="limit"
        :guard="guard"
        :account-version="version"
        :read-only="!canWrite"
      >
        <template #posted>
          <BillsHistory
            :transactions="transactions"
            :today="today"
            :has-earlier="hasEarlier"
            :limit="limit"
            :can-write="canWrite"
            :member-name="memberName"
            @edit-posted="(item: ActivityDoc) => postedEditor?.open(item)"
            @load-earlier="emit('loadEarlier')"
          />
        </template>
      </BillsActivity>
    </div>

    <BillsResolveSheet
      ref="resolver"
      :snapshot="snapshot"
      :balance="account.balance"
      :today="today"
      :read-only="!canWrite"
      :resolved-by="resolvedBy"
      @resolved="overdueList?.stop()"
      @edit="editOccurrence"
    />
    <PostedEditor
      ref="postedEditor"
      :today="today"
      :account-version="version"
      @saved="emit('selectMonth', $event.slice(0, 7) + '-01')"
    />
    <PaydayEditor
      ref="paydayEditor"
      :settings="account.funding.preferences"
      :today="today"
      :account-version="version"
      :view="account"
    />
    <BillEditor
      ref="editor"
      :balance="account.balance"
      :today="today"
      :default-date="start === current ? today : start"
      :account-version="version"
    />
  </div>
</template>

<style scoped>
@layer blocks {
  .bills__grid {
    --grid-cols: minmax(0, 1fr) minmax(0, 1.15fr);
  }

  .bills__rail,
  .active__main {
    --stack-space: var(--space-md);
    min-width: 0;
  }

  .active__anchor {
    scroll-margin-top: var(--space-lg);
  }

  .active__notice {
    padding: var(--space-md);
    border: 1px solid var(--border-warning);
    border-radius: var(--radius-md);
    background-color: var(--bg-warning-soft);
    font-size: var(--text-body);
  }
}
</style>
