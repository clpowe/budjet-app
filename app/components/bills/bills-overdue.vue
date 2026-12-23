<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  MAX_OBLIGATION_BATCH_SIZE,
  obligationKey,
  type BillObligation,
  type ObligationKey,
} from "../../../shared/utils/bill-obligations";
import { formatCents } from "../../../shared/utils/money-cents";
import { dateLabel } from "../../utils/bill-format";
import BillsDateGutter from "./bills-date-gutter.vue";

const props = defineProps<{
  items: readonly BillObligation<Id<"billPlans">>[];
  today: string;
  /** More is owed than `items` holds. */
  incomplete: boolean;
  canLoadMore: boolean;
  /** Resolving waits until the list matches the account. */
  ready: boolean;
}>();

const emit = defineEmits<{ resolve: [keys: ObligationKey[]]; loadMore: [] }>();

const COLLAPSED = 8;
const selecting = ref(false);
const expanded = ref(false);
const picked = ref(new Set<ObligationKey>());

const shown = computed(() => (expanded.value ? props.items : props.items.slice(0, COLLAPSED)));
const total = computed(() => props.items.reduce((sum, item) => sum + item.amount, 0n));
const full = computed(() => picked.value.size >= MAX_OBLIGATION_BATCH_SIZE);

watch(
  () => props.items,
  (items) => {
    const keys = new Set(items.map(obligationKey));
    picked.value = new Set([...picked.value].filter((key) => keys.has(key)));
  },
);

function toggle(key: ObligationKey) {
  const next = new Set(picked.value);
  if (!next.delete(key)) next.add(key);
  picked.value = next;
}

function selectOldest() {
  picked.value = new Set(props.items.slice(0, MAX_OBLIGATION_BATCH_SIZE).map(obligationKey));
  expanded.value = true;
}

function stop() {
  selecting.value = false;
  picked.value = new Set();
}
defineExpose({ stop });
</script>

<template>
  <section
    v-if="items.length || incomplete"
    class="overdue c-stack"
    aria-labelledby="overdue-title"
  >
    <div class="overdue__head c-split">
      <h2 id="overdue-title">Overdue</h2>
      <p class="u-overline u-danger u-tabular">
        {{ items.length }}{{ incomplete ? "+" : "" }} · {{ incomplete ? "at least " : ""
        }}{{ formatCents(total) }}
      </p>
    </div>

    <div v-if="items.length > 1" class="overdue__tools">
      <button
        v-if="!selecting"
        type="button"
        class="btn"
        data-variant="secondary"
        data-size="compact"
        @click="selecting = true"
      >
        Select several
      </button>
      <template v-else>
        <button
          type="button"
          class="btn"
          data-variant="secondary"
          data-size="compact"
          @click="selectOldest"
        >
          Select oldest {{ Math.min(items.length, MAX_OBLIGATION_BATCH_SIZE) }}
        </button>
        <button type="button" class="btn" data-variant="ghost" data-size="compact" @click="stop">
          Done selecting
        </button>
      </template>
    </div>

    <ul class="overdue__list">
      <li v-for="item in shown" :key="obligationKey(item)" class="overdue__item">
        <label v-if="selecting" class="overdue__row">
          <input
            type="checkbox"
            :checked="picked.has(obligationKey(item))"
            :disabled="full && !picked.has(obligationKey(item))"
            @change="toggle(obligationKey(item))"
          />
          <span class="overdue__label">
            <strong>{{ item.name }}</strong>
            <small class="u-mono">due {{ dateLabel(item.date, today) }}</small>
          </span>
          <strong class="overdue__amount u-tabular">{{ formatCents(item.amount) }}</strong>
        </label>
        <button
          v-else
          type="button"
          class="overdue__row"
          aria-haspopup="dialog"
          :disabled="!ready"
          @click="emit('resolve', [obligationKey(item)])"
        >
          <BillsDateGutter as="span" compact :date="item.date" tone="overdue" />
          <span class="overdue__label">
            <strong>{{ item.name }}</strong>
            <small class="u-mono">
              due {{ dateLabel(item.date, today) }}
              <template v-if="item.date !== item.originalDate">
                · moved from {{ dateLabel(item.originalDate, today) }}
              </template>
            </small>
          </span>
          <strong class="overdue__amount u-tabular">{{ formatCents(item.amount) }}</strong>
        </button>
      </li>
    </ul>

    <button
      v-if="!expanded && items.length > COLLAPSED"
      type="button"
      class="btn"
      data-variant="secondary"
      @click="expanded = true"
    >
      Show all {{ items.length }}
    </button>
    <button
      v-if="canLoadMore"
      type="button"
      class="btn"
      data-variant="secondary"
      @click="emit('loadMore')"
    >
      Load more overdue bills
    </button>
    <p v-else-if="incomplete" class="u-caption u-muted">
      Resolve the oldest bills to bring the rest into view.
    </p>

    <div v-if="selecting && picked.size" class="overdue__bar">
      <button
        type="button"
        class="btn"
        data-variant="primary"
        data-size="large"
        aria-haspopup="dialog"
        :disabled="!ready"
        @click="emit('resolve', [...picked])"
      >
        Resolve {{ picked.size }} selected
      </button>
      <p v-if="full" role="status" class="u-caption u-muted">
        Up to {{ MAX_OBLIGATION_BATCH_SIZE }} at a time.
      </p>
    </div>
  </section>
</template>

<style scoped>
@layer blocks {
  .overdue {
    --stack-space: var(--space-sm);
    min-width: 0;
  }

  .overdue__head,
  .overdue__tools {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .overdue__tools .btn {
    min-height: 44px;
  }

  .overdue__list {
    display: grid;
    gap: var(--space-sm);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .overdue__row {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    width: 100%;
    min-height: 56px;
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-surface);
    color: var(--text-primary);
    font-family: var(--font-body);
    font-size: var(--text-body);
    letter-spacing: 0;
    text-align: start;
    text-transform: none;
  }

  .overdue__row input {
    width: 20px;
    height: 20px;
    min-height: 20px;
    flex: none;
    accent-color: var(--bg-accent);
  }

  .overdue__label {
    display: grid;
    flex: 1;
    min-width: 0;
  }

  .overdue__amount {
    font-family: var(--font-mono);
    white-space: nowrap;
  }

  /* Stays reachable at the end of a long list, above the app navigation. */
  .overdue__bar {
    position: sticky;
    bottom: calc(72px + env(safe-area-inset-bottom));
    display: grid;
    gap: var(--space-xs);
  }
}
</style>
