<script setup lang="ts">
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import { formatCents } from "../../shared/utils/money-cents";
import { frequencies, type Frequency, type Schedule } from "../../shared/utils/bills";
import {
  formatAbsoluteFixedInput,
  formatSignedFixedInput,
  parseCurrencyInput,
  readAmount,
} from "../utils/money-input";
import MoneyDirectionSwitcher from "./money-direction-switcher.vue";
import UiAppSheet from "./ui/app-sheet.vue";

/** The one occurrence opened, and how its series reads there. */
export type EditedOccurrence = {
  slot: number;
  originalDate: string;
  name: string;
  notes: string;
  date: string;
  amount: bigint;
  series: Schedule;
};

const props = defineProps<{
  today: string;
  defaultDate: string;
  balance: bigint;
  /** Set on a reviewed household, whose writes must name the account version. */
  accountVersion?: number;
}>();
const protect = useBillWrites();
const occurrence = shallowRef<EditedOccurrence>();
const scope = ref<"this" | "following" | "all">("following");
/** The version the household saw when the sheet opened. */
let seenVersion: number | undefined;
const client = useConvexClient();
const connected = useConnected();
const sheet = ref<InstanceType<typeof UiAppSheet>>();
const mode = ref<"save" | "confirm" | "correct">("save");
const current = shallowRef<Doc<"billPlans">>();
const previous = ref(0n);
const name = ref(""),
  amount = ref(""),
  notes = ref(""),
  date = ref("");
const frequency = ref<Frequency>("Never");
const period = ref<1 | 2>(1);
const reimbursement = ref(false);
const secondDay = ref(15);
const incoming = ref(false),
  posted = ref(false),
  payday = ref(false);
type Operation = "save" | "skip" | "cancel";
const { pending, busy, error, run } = useGuardedAction<Operation>();
const removing = ref(false);

const eyebrow = computed(() =>
  mode.value === "correct"
    ? "Reconcile"
    : mode.value === "confirm"
      ? "Occurrence"
      : current.value
        ? "Schedule"
        : "New entry",
);

const title = computed(() =>
  removing.value
    ? "Remove schedule?"
    : mode.value === "correct"
      ? "Correct balance"
      : mode.value === "confirm"
        ? incoming.value
          ? "Confirm deposit"
          : "Confirm payment"
        : current.value
          ? "Edit schedule"
          : "Add entry",
);

function open(action: typeof mode.value, row?: Doc<"billPlans">, edited?: EditedOccurrence) {
  seenVersion = props.accountVersion;
  occurrence.value = edited;
  scope.value = "following";
  mode.value = action;
  current.value = row;
  previous.value = props.balance;
  name.value = row?.name ?? "";
  incoming.value = !!row && row.amount > 0n;
  amount.value =
    action === "correct"
      ? formatSignedFixedInput(props.balance)
      : row
        ? formatAbsoluteFixedInput(row.amount)
        : "";
  notes.value = row?.notes ?? "";
  date.value = action === "save" ? (row?.date ?? props.defaultDate) : props.today;
  frequency.value = row?.frequency ?? "Never";
  secondDay.value = row?.secondDay ?? 15;
  period.value = row?.period ?? 1;
  reimbursement.value = row?.reimbursement ?? /reimburs/i.test(row?.name ?? "");
  payday.value = row?.payday ?? false;
  posted.value = false;
  if (edited) {
    name.value = edited.name;
    notes.value = edited.notes;
    amount.value = formatAbsoluteFixedInput(edited.amount);
    incoming.value = edited.amount > 0n;
    // An undated bill stays undated: its shown date is only where payday puts it.
    if (action === "save") date.value = edited.series.date ? edited.date : "";
    reimbursement.value = edited.series.reimbursement ?? /reimburs/i.test(edited.name);
    frequency.value = edited.series.frequency;
    secondDay.value = edited.series.secondDay ?? 15;
    period.value = edited.series.period ?? 1;
    payday.value = edited.series.payday;
  }
  error.value = "";
  removing.value = false;
  sheet.value?.open();
}
defineExpose({ open });

const scoped = computed(() => !!occurrence.value && current.value?.frequency !== "Never");
/** The series pattern cannot change for one bill on its own. */
const patternLocked = computed(() => scoped.value && scope.value === "this");
/** Confirming and skipping through a schedule only ever act on its oldest occurrence. */
const oldest = computed(
  () => !occurrence.value || occurrence.value.slot === (current.value?.slot ?? 0),
);

async function submit(operation: Operation) {
  if (busy.value || !connected.value) return;
  const row = current.value;
  const reference = row ? { id: row._id, revision: row.revision } : undefined;
  const version = seenVersion;
  await run(
    operation,
    async () => {
      if (operation !== "save" && reference) {
        const action = { type: operation, ref: reference };
        await client.mutation(api.bills.change, {
          action,
          ...protect(version, "change", action),
        });
      } else if (mode.value === "correct") {
        const balance = parseCurrencyInput(amount.value, { allowNegative: true });
        if (balance === previous.value) {
          error.value = "The balance is already correct.";
          return;
        }
        const args = { balance, previous: previous.value };
        await client.mutation(api.bills.correctBalance, {
          ...args,
          ...protect(version, "correct", args),
        });
      } else {
        const cents = readAmount(amount.value);
        if (!cents) {
          error.value = "Enter an amount greater than zero.";
          return;
        }
        if (mode.value === "confirm" && reference) {
          const action = {
            type: "confirm" as const,
            ref: reference,
            amount: cents,
            date: date.value,
          };
          await client.mutation(api.bills.change, {
            action,
            ...protect(version, "change", action),
          });
        } else {
          if (!patternLocked.value && frequency.value === "Twice monthly") {
            const first =
              row?.frequency === frequency.value && row.date === date.value
                ? row.anchor
                : Number(date.value.slice(-2));
            if (first > 27 || secondDay.value <= first) {
              error.value = "Choose the earlier date first (day 1–27), then a later second day.";
              return;
            }
          }
          const action = {
            type: "save" as const,
            ref: reference,
            posted: posted.value,
            ...(occurrence.value && {
              slot: occurrence.value.slot,
              scope: scoped.value ? scope.value : ("following" as const),
            }),
            plan: {
              name: name.value,
              amount: incoming.value ? cents : -cents,
              notes: notes.value,
              date: date.value,
              frequency: patternLocked.value ? occurrence.value!.series.frequency : frequency.value,
              payday: patternLocked.value
                ? occurrence.value!.series.payday
                : incoming.value && payday.value && !reimbursement.value,
              period: patternLocked.value
                ? occurrence.value!.series.period
                : !incoming.value && !date.value
                  ? period.value
                  : undefined,
              reimbursement: patternLocked.value
                ? occurrence.value!.series.reimbursement
                : incoming.value
                  ? reimbursement.value
                  : undefined,
              secondDay: patternLocked.value
                ? occurrence.value!.series.secondDay
                : frequency.value === "Twice monthly"
                  ? secondDay.value
                  : undefined,
            },
          };
          await client.mutation(api.bills.change, {
            action,
            ...protect(version, "change", action),
          });
        }
      }
      sheet.value?.close();
    },
    "Couldn’t save. Check the amount and date or reopen the entry if it changed.",
  );
}
</script>

<template>
  <UiAppSheet
    ref="sheet"
    :eyebrow="eyebrow"
    :title="title"
    cancel-label="Close"
    @cancel="busy && $event.preventDefault()"
  >
    <form class="bill-editor c-stack" @submit.prevent="submit('save')">
      <template v-if="removing">
        <div class="bill-editor__callout bill-editor__callout--danger">
          <p>
            Remove <strong>{{ name }}</strong> and all its future occurrences? Past activity will
            stay in your account.
          </p>
        </div>
        <div class="bill-editor__actions c-stack">
          <button
            type="button"
            class="btn"
            data-variant="danger"
            data-size="large"
            :disabled="busy || !connected"
            @click="submit('cancel')"
          >
            {{ busy ? "Removing…" : "Remove schedule" }}
          </button>
          <button
            type="button"
            class="btn"
            data-variant="secondary"
            data-size="large"
            :disabled="busy"
            @click="removing = false"
          >
            Back
          </button>
        </div>
      </template>

      <template v-else>
        <template v-if="mode === 'save' && scoped && occurrence">
          <label class="c-field">
            <span>Apply to</span>
            <select v-model="scope" name="scope">
              <option value="this">This one only</option>
              <option value="following">This and future</option>
              <option value="all">All unresolved</option>
            </select>
          </label>
          <p v-if="occurrence.date !== occurrence.originalDate" class="u-caption u-muted">
            Originally due {{ occurrence.originalDate }}.
          </p>
          <p v-if="scope === 'all' && !oldest" class="u-caption u-muted">
            To change the date for all unresolved bills, edit the oldest unpaid one.
          </p>
        </template>
        <template v-if="mode === 'save'">
          <MoneyDirectionSwitcher v-model:incoming="incoming" aria-label="Entry type" />
          <label class="c-field">
            <span>Name</span>
            <input v-model.trim="name" required maxlength="100" />
          </label>
        </template>
        <div v-else-if="mode === 'confirm'" class="bill-editor__callout">
          <p>
            <strong>{{ name }}</strong> · This occurrence only
          </p>
        </div>
        <div v-else class="bill-editor__callout">
          <p>
            Current balance <strong class="u-tabular">{{ formatCents(previous) }}</strong
            >. The difference will appear in Activity.
          </p>
        </div>

        <label class="c-field">
          <span>{{ mode === "correct" ? "Actual balance" : "Amount" }}</span>
          <input
            v-model="amount"
            :inputmode="mode === 'correct' ? 'text' : 'decimal'"
            required
            placeholder="0.00"
            class="bill-editor__amount u-tabular"
          />
        </label>

        <label v-if="mode !== 'correct'" class="c-field">
          <span>Date</span>
          <input
            v-model="date"
            type="date"
            min="2000-01-01"
            :max="posted || mode === 'confirm' ? today : '2099-12-31'"
            :required="
              mode === 'confirm' || posted || incoming || !['Monthly', 'Never'].includes(frequency)
            "
          />
        </label>

        <template v-if="mode === 'save'">
          <label class="c-field">
            <span>Repeat</span>
            <select v-model="frequency" :disabled="patternLocked">
              <option v-for="f in frequencies" :key="f">{{ f }}</option>
            </select>
          </label>

          <label v-if="frequency === 'Twice monthly' && !patternLocked" class="c-field">
            <span>Second day of month</span>
            <input v-model.number="secondDay" type="number" required min="2" max="31" />
          </label>

          <label class="c-field">
            <span>Notes</span>
            <input v-model="notes" maxlength="500" placeholder="Optional" />
          </label>

          <label v-if="!incoming && !date && !patternLocked" class="c-field">
            <span>Fund from</span>
            <select v-model.number="period">
              <option :value="1">First payday</option>
              <option :value="2">Second payday</option>
            </select>
          </label>

          <div v-if="!patternLocked" class="bill-editor__checks c-stack">
            <label v-if="incoming" class="bill-editor__check">
              <input v-model="reimbursement" type="checkbox" />
              <span>Reimbursement · count only when received</span>
            </label>
            <label v-if="incoming && !reimbursement" class="bill-editor__check">
              <input v-model="payday" type="checkbox" />
              <span>Use as payday</span>
            </label>
            <label v-if="!current" class="bill-editor__check">
              <input v-model="posted" type="checkbox" />
              <span>{{ incoming ? "Already received" : "Already paid" }}</span>
            </label>
          </div>

          <p v-if="current && !occurrence && frequency !== 'Never'" class="u-caption u-muted">
            Changes apply to this and future occurrences.
          </p>
        </template>

        <p v-if="error" role="alert" class="bill-editor__error">{{ error }}</p>

        <button class="btn" data-variant="primary" data-size="large" :disabled="busy || !connected">
          {{
            pending === "save"
              ? "Saving…"
              : mode === "confirm"
                ? incoming
                  ? "Mark received"
                  : "Mark paid"
                : "Save"
          }}
        </button>

        <div v-if="current && mode === 'save'" class="bill-editor__footer c-split">
          <!-- Reviewed households resolve bills from the schedule, with a balance preview. -->
          <button
            v-if="!occurrence || (oldest && current.amount > 0n)"
            type="button"
            class="btn"
            data-variant="secondary"
            :disabled="busy"
            @click="open('confirm', current, occurrence)"
          >
            {{ current.amount > 0n ? "Mark received" : "Mark paid" }}
          </button>
          <button
            v-if="current.frequency !== 'Never' && (!occurrence || (oldest && current.amount > 0n))"
            type="button"
            class="btn"
            data-variant="secondary"
            :disabled="busy || !connected"
            @click="submit('skip')"
          >
            {{ pending === "skip" ? "Skipping…" : "Skip this time" }}
          </button>
          <button
            type="button"
            class="btn"
            data-variant="danger"
            :disabled="busy"
            @click="removing = true"
          >
            Remove
          </button>
        </div>
      </template>

      <p v-if="removing && error" role="alert" class="bill-editor__error">{{ error }}</p>
    </form>
  </UiAppSheet>
</template>

<style scoped>
@layer blocks {
  .bill-editor {
    --stack-space: var(--space-md);
  }

  .bill-editor__amount {
    font-family: var(--font-mono);
    font-size: 1.125rem;
    font-weight: 600;
  }

  .bill-editor__callout {
    padding: var(--space-md);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
  }

  .bill-editor__callout p {
    color: var(--text-secondary);
    font-size: var(--text-body);
  }

  .bill-editor__callout--danger {
    border-color: var(--border-danger);
    background-color: var(--bg-danger-soft);
  }

  .bill-editor__callout--danger p {
    color: var(--text-danger);
  }

  .bill-editor__checks {
    --stack-space: var(--space-xs);
  }

  .bill-editor__check {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    min-height: 44px;
    padding: var(--space-xs) var(--space-sm);
    border-radius: var(--radius-md);
    font-family: var(--font-body);
    font-size: var(--text-body);
    font-weight: 500;
    letter-spacing: 0;
    text-transform: none;
    color: var(--text-primary);
    cursor: pointer;
  }

  .bill-editor__check:hover {
    background-color: var(--bg-subtle);
  }

  .bill-editor__check input {
    width: 20px;
    height: 20px;
    min-height: 20px;
    flex: none;
    accent-color: var(--bg-accent);
    cursor: pointer;
  }

  .bill-editor__actions {
    --stack-space: var(--space-sm);
  }

  .bill-editor__footer {
    flex-wrap: wrap;
    padding-top: var(--space-sm);
    border-top: 1px solid var(--border-subtle);
  }

  .bill-editor__footer > .btn {
    flex: 1 1 auto;
  }

  .bill-editor__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-body);
  }
}
</style>
