<script setup lang="ts">
import { computed, nextTick, type ComponentPublicInstance } from "vue";
import { api } from "../../../convex/_generated/api";
import type { Doc } from "../../../convex/_generated/dataModel";
import AlertBanner from "../ui/alert-banner.vue";
import { getMemberFirstName } from "../../utils/member-name";
import { formatCents } from "../../../shared/utils/money-cents";

const props = defineProps<{
  title: string;
  emptyText: string;
  totalLabel: string;
  entries: Doc<"expenses">[];
  removed: Doc<"expenses">[];
  spentCents: bigint;
  members: ReturnType<typeof useHousehold>["members"]["value"];
  timeZone: string;
  guard: ReturnType<typeof useGuardedAction<true>>;
  failure: string;
}>();

const emit = defineEmits<{ edit: [entry: Doc<"expenses">]; focusAdd: [] }>();

const client = useConvexClient();
const connected = useConnected();
const { busy, run } = props.guard;

const listSummary = computed(() => {
  const count = props.entries.length;
  if (count === 0) return "0 ENTRIES";
  const noun = count === 1 ? "ENTRY" : "ENTRIES";
  return `${count} ${noun} · ${formatCents(props.spentCents)}`;
});

function timeParts(entry: Doc<"expenses">) {
  const formatted = new Date(entry._creationTime).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: props.timeZone,
  });
  const [clock = formatted, period = ""] = formatted.split(/\s+/);
  return { clock, period: period.toUpperCase() };
}

function memberLabel(entry: Doc<"expenses">) {
  const person = props.members?.find((m) => m._id === entry.enteredBy);
  if (!person) return "";
  return getMemberFirstName(person.name) || person.email || "";
}

const undoBanners = new Map<string, InstanceType<typeof AlertBanner>>();

function setUndoBannerRef(id: string, el: Element | ComponentPublicInstance | null) {
  if (el && "focusAction" in el) {
    undoBanners.set(id, el as InstanceType<typeof AlertBanner>);
  } else {
    undoBanners.delete(id);
  }
}

defineExpose({
  /** Focuses the row's Undo action. False when it has no banner. */
  focusUndo(id: string) {
    const banner = undoBanners.get(id);
    banner?.focusAction();
    return Boolean(banner);
  },
});

async function write(action: "undo" | "discard", entry: Doc<"expenses">) {
  if (!connected.value || busy.value) return;
  const done = await run(
    true,
    async () => {
      if (action === "undo") {
        await client.mutation(api.expenses.toggleRemoval, { expenseId: entry._id, undo: true });
      } else if (entry.removedAt !== undefined) {
        await client.mutation(api.expenses.discardRemoved, {
          expenseId: entry._id,
          removedAt: entry.removedAt,
        });
      }
    },
    action === "undo"
      ? "Couldn’t restore this expense."
      : "Couldn’t delete permanently. Check the expense and try again.",
  );
  if (!done) return;

  await nextTick();
  const row = document.getElementById(`expense-${entry._id}`);
  if (row) row.focus();
  else emit("focusAdd");
}
</script>

<template>
  <section class="ledger__spending" aria-labelledby="ledger-list-title">
    <div class="ledger__list-head">
      <h2 id="ledger-list-title" class="ledger__list-title">{{ title }}</h2>
      <span class="ledger__list-summary u-overline u-tabular">{{ listSummary }}</span>
    </div>

    <div class="rows">
      <div v-if="!entries.length" class="rows__empty">
        <p>{{ emptyText }}</p>
      </div>
      <button
        v-for="row in entries"
        :id="`expense-${row._id}`"
        :key="row._id"
        type="button"
        class="c-card row-card"
        @click="emit('edit', row)"
      >
        <span class="row-card__time u-mono u-tabular">
          <span class="row-card__clock">{{ timeParts(row).clock }}</span>
          <span v-if="timeParts(row).period" class="row-card__period u-overline">
            {{ timeParts(row).period }}
          </span>
        </span>
        <span class="row-card__body">
          <span class="row-card__name u-truncate">{{ row.name || "Expense" }}</span>
          <span v-if="memberLabel(row)" class="row-card__member u-overline u-muted">
            {{ memberLabel(row) }}
          </span>
        </span>
        <span class="row-card__amount-wrap">
          <b class="row-card__amount u-mono u-tabular">{{ formatCents(row.amountCents) }}</b>
          <span class="row-card__chevron" aria-hidden="true">›</span>
        </span>
      </button>
      <div v-if="entries.length" class="rows__footer u-overline u-tabular">
        <span>{{ totalLabel }}</span>
        <strong>{{ formatCents(spentCents) }}</strong>
      </div>
    </div>

    <div v-for="row in removed" :key="row._id" class="removed-wrap">
      <AlertBanner
        :ref="(el) => setUndoBannerRef(row._id, el)"
        tone="deleted"
        title="Expense deleted"
        :detail="`${row.name || 'expense'} · ${formatCents(row.amountCents)} removed`"
        action-label="Undo"
        @action="write('undo', row)"
      />
      <button
        type="button"
        class="btn removed-wrap__discard"
        data-variant="ghost"
        data-size="compact"
        :disabled="!connected || busy"
        @click="write('discard', row)"
      >
        Delete forever
      </button>
    </div>

    <p v-if="failure" role="alert">{{ failure }}</p>
  </section>
</template>

<style scoped>
@layer blocks {
  /* Spending List */
  .ledger__spending {
    display: grid;
    gap: var(--space-md);
    min-width: 0;
    align-content: start;
  }

  .ledger__list-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-md);
  }

  .ledger__list-title {
    font-size: var(--text-section-title);
    font-weight: 700;
    color: var(--text-primary);
  }

  .ledger__list-summary {
    color: var(--text-muted);
    font-size: 0.6875rem;
  }

  .rows {
    display: grid;
    gap: var(--space-sm);
    min-width: 0;
  }

  .rows__empty {
    padding: var(--space-xl) var(--space-lg);
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
    text-align: center;
  }

  .rows__empty p {
    margin: 0;
    font-size: var(--text-body);
    color: var(--text-muted);
  }

  .row-card {
    display: flex;
    align-items: stretch;
    gap: 0;
    width: 100%;
    min-height: 56px;
    padding: 0;
    text-align: start;
    overflow: hidden;
    color: var(--text-primary);
    transition:
      border-color 120ms ease,
      background-color 120ms ease;
  }

  .row-card:hover {
    border-color: var(--border-ink);
  }

  .row-card__time {
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 2px;
    width: 64px;
    flex-shrink: 0;
    padding: var(--space-xs) var(--space-sm);
    background-color: var(--bg-subtle);
    border-inline-end: 1px solid var(--border-subtle);
    color: var(--text-secondary);
  }

  .row-card__clock {
    font-size: var(--text-caption);
    font-weight: 600;
    line-height: 1.1;
  }

  .row-card__period {
    font-size: 0.625rem;
    color: var(--text-muted);
    line-height: 1;
  }

  .row-card__body {
    flex: 1 1 auto;
    display: grid;
    align-content: center;
    gap: 2px;
    min-width: 0;
    padding: var(--space-sm) var(--space-md);
  }

  .row-card__name {
    font-size: var(--text-body-strong);
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.25;
  }

  .row-card__member {
    font-size: 0.625rem;
    color: var(--text-muted);
  }

  .row-card__amount-wrap {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    flex-shrink: 0;
    padding: var(--space-sm) var(--space-md) var(--space-sm) var(--space-xs);
  }

  .row-card__amount {
    font-size: var(--text-body);
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
  }

  .row-card__chevron {
    font-size: 1rem;
    line-height: 1;
    color: var(--text-muted);
  }

  .rows__footer {
    display: none;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-sm) var(--space-md);
    border: 1px dashed var(--border-default);
    border-radius: var(--radius-md);
    color: var(--text-muted);
    font-size: 0.6875rem;
  }

  .rows__footer strong {
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: var(--text-caption);
  }

  @media (min-width: 768px) {
    .rows__footer {
      display: flex;
    }
  }

  .removed-wrap {
    display: grid;
    gap: 4px;
    justify-items: stretch;
  }

  .removed-wrap__discard {
    justify-self: end;
    min-height: 44px;
    color: var(--text-danger);
  }
}
</style>
