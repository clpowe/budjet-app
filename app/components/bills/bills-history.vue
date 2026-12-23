<script setup lang="ts">
import { computed, ref } from "vue";
import type { Id } from "../../../convex/_generated/dataModel";
import { formatCents } from "../../../shared/utils/money-cents";
import type { ActivityDoc, ActivityTransaction } from "../../composables/use-bills-month";
import { actionLabels, groupByRequest } from "../../utils/bill-active-view";
import { dateLabel, money } from "../../utils/bill-format";
import UiAppSheet from "../ui/app-sheet.vue";
import BillsUndoBody from "./bills-undo-body.vue";

const props = defineProps<{
  transactions: ActivityTransaction[];
  today: string;
  hasEarlier: boolean;
  limit: number;
  canWrite: boolean;
  memberName: (id?: Id<"users">) => string;
}>();

const emit = defineEmits<{ editPosted: [item: ActivityDoc]; loadEarlier: [] }>();

const sheet = ref<InstanceType<typeof UiAppSheet>>();
const undoing = ref<Id<"billActivity">>();

const reversed = computed(
  () => new Set(props.transactions.flatMap((item) => item.originalId ?? [])),
);

const groups = computed(() =>
  groupByRequest(
    props.transactions.map((item) => {
      const now = item.current ?? item;
      const resolution =
        ((item.actionType === "payment" ||
          item.actionType === "reflected" ||
          item.actionType === "skip") &&
          !item.pendingId &&
          item.planId !== undefined) ||
        (item.actionType === "pending_post" && !!item.pendingId);
      const editable =
        !item.originalId &&
        !item.current?.removed &&
        (!!now.amount ||
          !item.actionType ||
          item.actionType === "opening" ||
          item.actionType === "payday_confirm");
      return {
        ...item,
        name: now.name,
        notes: now.notes,
        date: now.date,
        amount: now.amount,
        record: item,
        // A removed payment may still have its bill to restore; the preview decides.
        undoable: resolution && !(item.current?.removed && !reversed.value.has(item._id)),
        editable,
        note: [
          item.actionType ? (actionLabels[item.actionType] ?? item.actionType) : "",
          item.current?.removed ? "undone or removed" : item.current ? "corrected" : "",
          item.included ? "in opening balance" : "",
          props.memberName(item.actorId) && `by ${props.memberName(item.actorId)}`,
        ]
          .filter(Boolean)
          .join(" · "),
      };
    }),
  ),
);

function undo(id: Id<"billActivity">) {
  undoing.value = id;
  sheet.value?.open();
}
</script>

<template>
  <section class="history c-stack" aria-labelledby="history-title">
    <div class="history__head c-split">
      <h2 id="history-title" class="list-title">Posted</h2>
      <span class="u-overline u-muted u-tabular">
        {{ transactions.length }} {{ transactions.length === 1 ? "entry" : "entries" }}
      </span>
    </div>

    <p v-if="!groups.length" class="empty">
      {{
        hasEarlier
          ? limit < 1000
            ? "Loading activity…"
            : "Older activity unavailable."
          : "No activity this month."
      }}
    </p>

    <component
      :is="group.items.length > 1 ? 'details' : 'div'"
      v-for="group in groups"
      :key="group.key"
      class="history__group"
    >
      <summary v-if="group.items.length > 1">
        <span>
          {{ group.items.length }} bills ·
          {{ actionLabels[group.items[0]!.actionType!] }}
        </span>
        <strong class="u-tabular">
          {{ money(group.items.reduce((sum, item) => sum + item.amount, 0n)) }}
        </strong>
      </summary>
      <article v-for="item in group.items" :key="item._id" class="record">
        <div class="record__main">
          <span class="record__label">
            <strong>{{ item.name }}</strong>
            <small class="u-mono">{{ dateLabel(item.date, today) }}</small>
            <small v-if="item.note" class="u-muted">{{ item.note }}</small>
            <small v-if="item.notes">{{ item.notes }}</small>
          </span>
          <span class="record__values u-tabular">
            <strong :class="{ positive: item.amount > 0n }">
              {{ item.included ? formatCents(-item.amount) : money(item.amount) }}
            </strong>
            <small v-if="!item.included">
              After
              <span :class="{ negative: item.balance < 0n }">{{ formatCents(item.balance) }}</span>
            </small>
          </span>
        </div>
        <div v-if="canWrite && (item.editable || item.undoable)" class="record__actions">
          <button
            v-if="item.undoable"
            type="button"
            class="btn"
            data-variant="secondary"
            data-size="compact"
            aria-haspopup="dialog"
            :aria-label="`Undo · ${item.name}`"
            @click="undo(item._id)"
          >
            Undo
          </button>
          <button
            v-if="item.editable"
            type="button"
            class="btn"
            data-variant="ghost"
            data-size="compact"
            aria-haspopup="dialog"
            :aria-label="`Correct · ${item.name}`"
            @click="emit('editPosted', item.record)"
          >
            Correct
          </button>
        </div>
      </article>
    </component>

    <button
      v-if="hasEarlier && limit < 1000 && transactions.length"
      type="button"
      class="btn"
      data-variant="secondary"
      @click="emit('loadEarlier')"
    >
      Show earlier activity
    </button>

    <UiAppSheet
      ref="sheet"
      eyebrow="Activity"
      title="Undo"
      cancel-label="Close"
      @close="undoing = undefined"
    >
      <BillsUndoBody
        v-if="undoing"
        :key="undoing"
        :activity-id="undoing"
        :today="today"
        @done="sheet?.close()"
      />
    </UiAppSheet>
  </section>
</template>

<style scoped>
@layer blocks {
  .history {
    --stack-space: var(--space-sm);
    min-width: 0;
  }

  .history__head {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .empty {
    padding: var(--space-2xl) var(--space-lg);
    text-align: center;
    border: 1px dashed var(--border-default);
    border-radius: var(--radius-md);
    color: var(--text-muted);
    font-size: var(--text-body);
  }

  .history__group {
    display: grid;
    gap: var(--space-xs);
    min-width: 0;
  }

  summary {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: var(--space-sm);
    min-height: 48px;
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
    cursor: pointer;
  }

  .record {
    min-width: 0;
    margin-top: var(--space-xs);
    padding: var(--space-md);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-surface);
    box-shadow: var(--shadow-card);
  }

  .record__main {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-md);
  }

  .record__label,
  .record__values {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .record__values {
    justify-items: end;
    margin-inline-start: auto;
    font-family: var(--font-mono);
    white-space: nowrap;
  }

  .record__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-xs);
    margin-top: var(--space-sm);
  }

  .record__actions .btn {
    min-height: 44px;
  }

  .negative {
    color: var(--text-danger);
  }

  .positive {
    color: var(--text-payday);
  }
}
</style>
