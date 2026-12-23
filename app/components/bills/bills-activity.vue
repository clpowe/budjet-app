<script setup lang="ts">
import { nextTick, ref, watch, type ComponentPublicInstance } from "vue";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { formatCents } from "../../../shared/utils/money-cents";
import type {
  ActivityDoc,
  ActivityTransaction,
  PendingEntry,
} from "../../composables/use-bills-month";
import { dateLabel, money } from "../../utils/bill-format";
import UiStatusBadge from "../ui/status-badge.vue";
import BillsDateGutter from "./bills-date-gutter.vue";

const props = defineProps<{
  pending: PendingEntry[];
  transactions: ActivityTransaction[];
  today: string;
  hasEarlier: boolean;
  limit: number;
  /** Owned by the page, so the lock and error survive switching tabs. */
  guard: ReturnType<typeof useGuardedAction<Id<"billPending">>>;
  /** Set on a reviewed household, whose writes must name the account version. */
  accountVersion?: number;
  readOnly?: boolean;
}>();

const emit = defineEmits<{
  editPosted: [item: ActivityDoc];
  loadEarlier: [];
}>();

const client = useConvexClient();
const connected = useConnected();
const protect = useBillWrites();
const { pending: settling, error: pendingError, run: runSettlement } = props.guard;

const releasing = ref<Id<"billPending"> | null>(null);
const keepButtons = new Map<Id<"billPending">, HTMLButtonElement>();
const releaseButtons = new Map<Id<"billPending">, HTMLButtonElement>();

function setButtonRef(
  map: Map<Id<"billPending">, HTMLButtonElement>,
  id: Id<"billPending">,
  el: Element | ComponentPublicInstance | null,
) {
  if (el instanceof HTMLButtonElement) {
    map.set(id, el);
  } else {
    map.delete(id);
  }
}

watch(
  () => props.pending,
  (items) => {
    if (releasing.value && !items.some((item) => item.id === releasing.value)) {
      releasing.value = null;
    }
  },
);

function onPendingToggle(id: Id<"billPending">, event: Event) {
  const details = event.currentTarget as HTMLDetailsElement;
  if (!details.open && releasing.value === id) {
    releasing.value = null;
  }
}

async function requestRelease(id: Id<"billPending">) {
  if (settling.value || !connected.value) return;
  pendingError.value = "";
  releasing.value = id;
  await nextTick();
  keepButtons.get(id)?.focus();
}

async function cancelRelease(id: Id<"billPending">) {
  if (releasing.value !== id) return;
  releasing.value = null;
  await nextTick();
  releaseButtons.get(id)?.focus();
}

function confirmPosting(id: Id<"billPending">, event: Event) {
  // Enter in the date field still submits while the release warning is open.
  if (releasing.value === id) return;
  const form = new FormData(event.currentTarget as HTMLFormElement);
  return settle(id, String(form.get("postedOn")));
}

async function settle(id: Id<"billPending">, date: string | null) {
  if (settling.value || !connected.value || props.readOnly) return;
  const args = { id, postedOn: date };
  const protection = protect(props.accountVersion, "settle", args);
  const ok = await runSettlement(
    id,
    async () => {
      await client.mutation(api.bills.settlePending, { ...args, ...protection });
    },
    "Couldn’t update this entry. Check the posting date and try again.",
  );
  if (ok && releasing.value === id) releasing.value = null;
}
</script>

<template>
  <div class="bills__activity c-stack">
    <section v-if="pending.length" class="bills__section c-stack">
      <div class="bills__section-head c-split">
        <h2 class="list-title">Pending</h2>
        <UiStatusBadge tone="watch" :label="`${pending.length} PENDING`" />
      </div>
      <p class="u-caption u-muted">Already reflected in your available balance.</p>

      <section class="entries c-stack activity-list">
        <details
          v-for="item in pending"
          :key="item.id"
          class="pending-card"
          @toggle="onPendingToggle(item.id, $event)"
        >
          <summary class="details pending-card__summary">
            <span class="entry-label">
              <strong class="entry-title">{{ item.name }}</strong>
              <small class="u-mono">{{ dateLabel(item.date, today) }}</small>
            </span>
            <strong class="entry-amount u-tabular" :class="{ positive: item.amount > 0n }">
              {{ money(item.amount) }}
            </strong>
            <span class="disclosure" aria-hidden="true" />
          </summary>
          <form
            class="pending-card__form c-stack"
            @submit.prevent="confirmPosting(item.id, $event)"
          >
            <label class="c-field">
              <span>Posting date</span>
              <input type="date" name="postedOn" :value="today" :max="today" required />
            </label>
            <div
              v-if="releasing === item.id"
              class="pending-card__confirm c-stack"
              role="group"
              aria-label="Confirm release"
            >
              <p :id="`release-warning-${item.id}`">
                Release this pending entry? Its amount will be removed from the available balance
                calculation.
              </p>
              <div class="pending-card__actions c-split">
                <button
                  :ref="(el) => setButtonRef(keepButtons, item.id, el)"
                  type="button"
                  class="btn"
                  data-variant="secondary"
                  :aria-describedby="`release-warning-${item.id}`"
                  :disabled="!!settling"
                  @click="cancelRelease(item.id)"
                >
                  Keep pending
                </button>
                <button
                  type="button"
                  class="btn"
                  data-variant="danger"
                  :disabled="!!settling || !connected || readOnly"
                  @click="settle(item.id, null)"
                >
                  Release entry
                </button>
              </div>
            </div>
            <div v-else class="pending-card__actions c-split">
              <button
                :ref="(el) => setButtonRef(releaseButtons, item.id, el)"
                type="button"
                class="btn"
                data-variant="secondary"
                :disabled="!!settling || !connected || readOnly"
                @click="requestRelease(item.id)"
              >
                Release
              </button>
              <button
                class="btn"
                data-variant="primary"
                :disabled="!!settling || !connected || readOnly"
              >
                Mark posted
              </button>
            </div>
            <p v-if="settling === item.id" role="status" class="u-caption u-muted">Saving…</p>
          </form>
        </details>
        <p v-if="pendingError" role="alert" class="bills__error">{{ pendingError }}</p>
      </section>
    </section>

    <slot name="posted">
      <section class="bills__section c-stack">
        <div class="bills__section-head c-split">
          <h2 class="list-title">Posted</h2>
          <span class="u-overline u-muted u-tabular">
            {{ transactions.length }}
            {{ transactions.length === 1 ? "entry" : "entries" }}
          </span>
        </div>

        <section class="entries c-stack activity-list">
          <p v-if="!transactions.length" class="empty">
            {{
              hasEarlier
                ? limit < 1000
                  ? "Loading activity…"
                  : "Older activity unavailable."
                : "No posted entries this month."
            }}
          </p>

          <button
            v-for="item in transactions"
            :key="item._id"
            type="button"
            class="details posted"
            aria-haspopup="dialog"
            :disabled="readOnly"
            @click="emit('editPosted', item)"
          >
            <span class="entry-label">
              <strong class="entry-title">{{ item.name }}</strong>
              <small class="u-mono">
                {{ dateLabel(item.date, today) }}{{ item.included ? " · In opening balance" : "" }}
              </small>
              <small v-if="item.notes">{{ item.notes }}</small>
            </span>
            <span class="entry-values">
              <strong class="entry-amount u-tabular" :class="{ positive: item.amount > 0n }">
                {{ item.included ? formatCents(-item.amount) : money(item.amount) }}
              </strong>
              <small v-if="!item.included" class="u-tabular">
                After
                <span :class="{ negative: item.balance < 0n }">{{
                  formatCents(item.balance)
                }}</span>
              </small>
            </span>
            <span class="edit-label u-overline">Edit</span>
            <BillsDateGutter as="span" :date="item.date" tone="posted" />
          </button>

          <button
            v-if="hasEarlier && limit < 1000 && transactions.length"
            type="button"
            class="btn show-earlier"
            data-variant="secondary"
            @click="emit('loadEarlier')"
          >
            Show earlier activity
          </button>
        </section>
      </section>
    </slot>
  </div>
</template>

<style scoped>
@layer blocks {
  .bills__activity,
  .bills__section {
    --stack-space: var(--space-md);
    min-width: 0;
  }

  .bills__section-head {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .entries {
    --stack-space: var(--space-sm);
    min-width: 0;
  }

  .empty {
    padding: var(--space-2xl) var(--space-lg);
    text-align: center;
    border: 1px dashed var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-surface);
    color: var(--text-muted);
    font-size: var(--text-body);
  }

  .pending-card {
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-card);
    min-width: 0;
  }

  .disclosure {
    flex-shrink: 0;
    width: 7px;
    height: 7px;
    border-top: 1.5px solid var(--text-muted);
    border-right: 1.5px solid var(--text-muted);
    transform: rotate(45deg);
    transition: transform 120ms ease;
  }

  details[open] > summary > .disclosure {
    transform: rotate(135deg);
  }

  .details {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--space-sm) var(--space-md);
    width: 100%;
    padding: var(--space-md) var(--space-lg);
    background: transparent;
    border: 0;
    text-align: start;
    color: var(--text-primary);
    min-width: 0;
  }

  @media (hover: hover) {
    button.details:not(:disabled):hover,
    summary.details:hover {
      background-color: var(--bg-subtle);
    }
  }

  .entry-label,
  .entry-values {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .entry-values {
    text-align: end;
    white-space: nowrap;
  }

  .entry-title {
    font-size: var(--text-card-title);
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.25;
  }

  .entry-amount {
    font-family: var(--font-mono);
    font-size: var(--text-card-title);
    font-weight: 700;
    color: var(--text-primary);
  }

  .pending-card__summary {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    gap: var(--space-md);
    min-height: 52px;
    list-style: none;
  }

  .pending-card__summary::-webkit-details-marker {
    display: none;
  }

  .pending-card__form {
    --stack-space: var(--space-md);
    padding: var(--space-md) var(--space-lg) var(--space-lg);
    border-top: 1px dashed var(--border-default);
  }

  .pending-card__confirm {
    --stack-space: var(--space-sm);
    padding: var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
  }

  .pending-card__confirm p {
    color: var(--text-danger);
    font-size: var(--text-body);
  }

  .pending-card__actions {
    flex-wrap: wrap;
    gap: var(--space-sm);
  }

  .pending-card__actions > .btn {
    flex: 1 1 120px;
  }

  .posted {
    display: grid;
    grid-template-columns: 56px minmax(0, 1fr) auto;
    grid-template-areas:
      "gutter label values"
      "gutter label edit";
    align-items: center;
    gap: 2px var(--space-md);
    padding: 0 var(--space-md) 0 0;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-card);
  }

  .posted .date-gutter--posted {
    grid-area: gutter;
    align-self: stretch;
    border-right: 1px solid var(--border-subtle);
    color: var(--text-secondary);
  }

  .posted .entry-label {
    grid-area: label;
    padding-block: var(--space-md);
  }

  .posted .entry-values {
    grid-area: values;
    padding-top: var(--space-md);
  }

  .posted .edit-label {
    grid-area: edit;
    justify-self: end;
    padding-bottom: var(--space-md);
    color: var(--text-accent);
    font-size: 0.625rem;
  }

  .show-earlier {
    width: 100%;
  }

  .negative {
    color: var(--text-danger);
  }

  .positive {
    color: var(--text-payday);
  }

  .bills__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-body);
  }

  @container (width < 22rem) {
    .details {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-xs);
    }

    .entry-values {
      text-align: start;
    }

    .posted {
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas:
        "gutter"
        "label"
        "values"
        "edit";
      padding: 0;
    }

    .posted .date-gutter--posted {
      border-right: 0;
      border-bottom: 1px solid var(--border-subtle);
    }

    .posted .entry-label,
    .posted .entry-values,
    .posted .edit-label {
      padding-inline: var(--space-md);
    }

    .posted .entry-label {
      padding-block: var(--space-sm) 0;
    }

    .posted .entry-values {
      padding-top: var(--space-xs);
    }

    .posted .edit-label {
      justify-self: start;
      padding-bottom: var(--space-sm);
    }
  }
}
</style>
