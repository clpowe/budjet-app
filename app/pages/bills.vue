<script setup lang="ts">
import { computed, ref } from "vue";
import type { Id } from "../../convex/_generated/dataModel";
import { formatCents } from "../../shared/utils/money-cents";
import { dateLabel } from "../utils/bill-format";
import BillEditor from "../components/bill-editor.vue";
import BillsSetup from "../components/bills-setup.vue";
import PaydayEditor from "../components/payday-editor.vue";
import PostedEditor from "../components/posted-editor.vue";
import BillsAccountCard from "../components/bills/bills-account-card.vue";
import BillsActive from "../components/bills/bills-active.vue";
import BillsActivity from "../components/bills/bills-activity.vue";
import BillsAttention from "../components/bills/bills-attention.vue";
import BillsReview from "../components/bills/bills-review.vue";
import BillsSchedule from "../components/bills/bills-schedule.vue";
import UiAlertBanner from "../components/ui/alert-banner.vue";
import UiSegmentedSwitcher from "../components/ui/segmented-switcher.vue";

useHead({ title: "Bills · the money talk" });

const {
  today,
  activity,
  selected,
  limit,
  current,
  start,
  future,
  past,
  monthTitle,
  shortMonthLabel,
  viewTab,
  viewOptions,
  selectMonth,
  moveMonth,
  loadEarlier,
  data,
  error,
  reviewed,
  forecast,
  nextDeposit,
  followingDeposit,
  attentionBills,
  transactions,
  pending,
  hasEarlier,
} = useBillsMonth();

const settlement = useGuardedAction<Id<"billPending">>();

const paydayEditor = ref<InstanceType<typeof PaydayEditor>>();
const postedEditor = ref<InstanceType<typeof PostedEditor>>();
const editor = ref<InstanceType<typeof BillEditor>>();
const active = ref<InstanceType<typeof BillsActive>>();

/** Migration and review pause every write until the household is switched over. */
const writable = computed(() => {
  const rollout = data.value?.rollout;
  return rollout !== "migrating" && rollout !== "review" && rollout !== "paused";
});

const reload = () => window.location.reload();

const addEntry = () => (reviewed.value ? active.value?.add() : editor.value?.open("save"));
const openSettings = () =>
  reviewed.value ? active.value?.settings() : paydayEditor.value?.open("settings");
const correct = () => (reviewed.value ? active.value?.correct() : editor.value?.open("correct"));
</script>

<template>
  <div class="bills c-stack">
    <header v-if="error || data === undefined || data" class="bills__header c-split">
      <div class="bills__titles">
        <p class="u-overline u-muted">Cash runway · {{ monthTitle }}</p>
        <h1>Bills</h1>
      </div>
      <button
        v-if="data && writable"
        type="button"
        class="btn bills__add"
        data-variant="primary"
        data-size="compact"
        @click="addEntry"
      >
        + Add entry
      </button>
    </header>

    <div v-if="error" class="bills__failure c-stack">
      <UiAlertBanner tone="shortfall" role="alert" title="Couldn’t load the bills account." />
      <button type="button" class="btn" data-variant="secondary" @click="reload">Try again</button>
    </div>
    <p v-if="!error && data === undefined" role="status" class="bills__loading u-overline u-muted">
      Loading bills…
    </p>
    <BillsSetup v-else-if="!error && data === null" />

    <template v-if="data">
      <BillsReview
        v-if="data.rollout === 'migrating' || data.rollout === 'review'"
        :account="data"
        :today="today"
      />
      <div class="bills__controls c-stack">
        <UiSegmentedSwitcher v-model="viewTab" :options="viewOptions" aria-label="Bills view" />

        <div class="bills__toolbar">
          <div class="month-picker">
            <button
              type="button"
              class="btn month-picker__btn"
              data-variant="secondary"
              aria-label="Previous month"
              @click="moveMonth(false)"
            >
              ‹
            </button>
            <h2 aria-live="polite">{{ monthTitle }}</h2>
            <button
              type="button"
              class="btn month-picker__btn"
              data-variant="secondary"
              aria-label="Next month"
              @click="moveMonth(true)"
            >
              ›
            </button>
          </div>

          <div class="bills__toolbar-actions">
            <button
              v-if="selected"
              type="button"
              class="btn bills__util-btn"
              data-variant="ghost"
              data-size="compact"
              @click="selected = ''"
            >
              This month
            </button>
            <button
              v-if="writable"
              type="button"
              class="btn bills__util-btn"
              data-variant="secondary"
              data-size="compact"
              @click="openSettings"
            >
              Payday settings
            </button>
            <button
              v-if="writable"
              type="button"
              class="btn bills__util-btn"
              data-variant="secondary"
              data-size="compact"
              @click="correct"
            >
              Correct balance
            </button>
          </div>
        </div>
      </div>

      <BillsActive
        v-if="reviewed"
        ref="active"
        :account="data"
        :today="today"
        :start="start"
        :current="current"
        :activity="activity"
        :short-month-label="shortMonthLabel"
        :query-error="error ?? null"
        :pending="pending"
        :transactions="transactions"
        :has-earlier="hasEarlier"
        :limit="limit"
        :guard="settlement"
        @load-earlier="loadEarlier"
        @select-month="selectMonth"
      />

      <div v-else-if="forecast" class="bills__grid c-ledger-grid">
        <div class="bills__rail c-stack">
          <BillsAccountCard
            :account="data"
            :forecast="forecast"
            :today="today"
            :start="start"
            :current="current"
            :future="future"
            :past="past"
            :read-only="!writable"
            :next-deposit="nextDeposit"
            :following-deposit="followingDeposit"
            @move-payday="paydayEditor?.open('move', $event)"
            @confirm-payday="paydayEditor?.open('confirm', $event)"
            @select-month="selectMonth($event)"
          />

          <UiAlertBanner
            v-if="start === current && nextDeposit && forecast.shortfall > 0n"
            tone="shortfall"
            role="alert"
            :title="`${formatCents(forecast.shortfall)} needed before ${dateLabel(nextDeposit.date, today)}`"
            :detail="`The projected ${formatCents(nextDeposit.projectedAmount)} deposit arrives after this gap.`"
          />

          <!-- Disabled while a household is migrating: the server refuses every write. -->
          <fieldset class="bills__gate c-stack" :disabled="!writable">
            <div
              v-for="missed in start === current ? forecast.awaiting : []"
              :key="missed.key"
              class="bills__missed c-split"
            >
              <div class="bills__missed-copy">
                <span class="u-overline u-warning">Awaiting confirmation</span>
                <strong>{{ dateLabel(missed.date, today) }}</strong>
              </div>
              <button
                type="button"
                class="btn"
                data-variant="secondary"
                data-size="compact"
                @click="paydayEditor?.open('confirm', missed)"
              >
                Review
              </button>
            </div>

            <BillsAttention
              :bills="attentionBills"
              :today="today"
              @edit="editor?.open('save', $event)"
              @confirm="editor?.open('confirm', $event)"
            />
          </fieldset>
        </div>

        <fieldset v-if="!activity" class="bills__gate" :disabled="!writable">
          <BillsSchedule
            :timeline="forecast.timeline"
            :obligations="forecast.obligations"
            :short-month-label="shortMonthLabel"
            :today="today"
            :past="past"
            @confirm-payday="paydayEditor?.open('confirm', $event)"
            @edit-bill="editor?.open('save', $event)"
            @confirm-bill="editor?.open('confirm', $event)"
          />
        </fieldset>

        <BillsActivity
          v-else
          :read-only="!writable"
          :pending="pending"
          :transactions="transactions"
          :today="today"
          :has-earlier="hasEarlier"
          :limit="limit"
          :guard="settlement"
          @edit-posted="postedEditor?.open($event)"
          @load-earlier="loadEarlier"
        />
      </div>

      <PostedEditor
        v-if="!reviewed"
        ref="postedEditor"
        :today="today"
        @saved="selectMonth($event.slice(0, 7) + '-01')"
      />
      <PaydayEditor
        v-if="!reviewed"
        ref="paydayEditor"
        :settings="data.funding.preferences"
        :today="today"
      />
      <BillEditor
        v-if="!reviewed"
        ref="editor"
        :balance="data.balance"
        :today="today"
        :default-date="selected || today"
      />
    </template>
  </div>
</template>

<style scoped>
@layer blocks {
  .bills {
    --stack-space: var(--space-lg);
    container-type: inline-size;
    overflow-wrap: anywhere;
  }

  .bills__header {
    align-items: flex-end;
    flex-wrap: wrap;
    gap: var(--space-sm) var(--space-md);
  }

  .bills__titles {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .bills__add {
    min-height: 44px;
    padding-inline: var(--space-lg);
  }

  .bills__loading {
    padding: var(--space-xl) 0;
  }

  .bills__controls {
    --stack-space: var(--space-sm);
  }

  .bills__toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm) var(--space-md);
  }

  .month-picker {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    min-width: 0;
  }

  .month-picker h2 {
    min-width: 0;
    text-align: center;
    white-space: nowrap;
    font-size: var(--text-section-title);
    padding-inline: var(--space-xs);
  }

  .month-picker__btn {
    flex: 0 0 44px;
    width: 44px;
    min-height: 44px;
    padding: 0;
    font-size: 1.375rem;
    line-height: 1;
  }

  .bills__toolbar-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs);
  }

  .bills__util-btn {
    min-height: 44px;
  }

  .bills__grid {
    --grid-cols: minmax(0, 1fr) minmax(0, 1.15fr);
  }

  .bills__rail {
    --stack-space: var(--space-md);
  }

  .bills__gate {
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  .bills__missed {
    padding: var(--space-md) var(--space-lg);
    border: 1px solid var(--border-warning);
    border-radius: var(--radius-md);
    background-color: var(--bg-warning-soft);
  }

  .bills__missed-copy {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  @container (width < 22rem) {
    .bills__toolbar {
      flex-direction: column;
      align-items: stretch;
    }

    .month-picker {
      display: grid;
      grid-template-columns: 44px minmax(0, 1fr) 44px;
      width: 100%;
    }

    .month-picker h2 {
      overflow-wrap: normal;
      white-space: nowrap;
    }

    .bills__toolbar-actions {
      width: 100%;
    }

    .bills__util-btn {
      flex: 1 1 auto;
      white-space: normal;
      text-align: center;
      line-height: 1.2;
      padding-block: var(--space-xs);
    }
  }

  @container (width < 15rem) {
    .month-picker {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--space-xs);
    }

    .month-picker h2 {
      grid-column: 1 / -1;
      order: -1;
      font-size: clamp(16px, 8.5cqi, 1.25rem);
    }

    .month-picker__btn {
      width: 100%;
    }

    .bills__add {
      white-space: normal;
      text-align: center;
    }
  }
}
</style>
