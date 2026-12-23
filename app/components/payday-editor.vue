<script setup lang="ts">
import { api } from "../../convex/_generated/api";
import {
  previewPaydayAdjustment,
  type ActiveBillsView,
} from "../../shared/utils/bill-active-forecast";
import type { Preferences, ProjectedPayday } from "../../shared/utils/paydays";
import { formatCents } from "../../shared/utils/money-cents";
import { formatLocalDate, getNextMonthStart, addLocalDays } from "../../shared/utils/local-date";
import { formatSignedFixedInput, parseCurrencyInput } from "../utils/money-input";
import UiAppSheet from "./ui/app-sheet.vue";

export type EditedPayday = Pick<ProjectedPayday, "key" | "date" | "projectedAmount"> & {
  late?: boolean;
  /** The one-payday override, when this slot has one. */
  override?: bigint | null;
};

const props = defineProps<{
  settings: Preferences;
  today: string;
  /** Set on a reviewed household, whose writes must name the account version. */
  accountVersion?: number;
  /** Used to preview a deposit change without saving it. */
  view?: ActiveBillsView;
}>();
const protect = useBillWrites();
let seenVersion: number | undefined;
const client = useConvexClient();
const connected = useConnected();
const sheet = ref<InstanceType<typeof UiAppSheet>>();
const mode = ref<"settings" | "confirm" | "move" | "plan" | "restore">("settings");
const slot = shallowRef<EditedPayday>();
const date = ref("");
const amount = ref("");
const deposit = ref("");
const settings = ref({ ...props.settings });
const { busy, error, run } = useGuardedAction();

const eyebrow = computed(
  () =>
    ({
      settings: "Schedule",
      move: "Adjust date",
      confirm: "Deposit",
      plan: "This payday only",
      restore: "This payday only",
    })[mode.value],
);

const title = computed(
  () =>
    ({
      settings: "Payday settings",
      move: "Change payday",
      confirm: "Confirm deposit",
      plan: "Plan deposit",
      restore: "Restore payday",
    })[mode.value],
);

function open(action: typeof mode.value, item?: EditedPayday) {
  seenVersion = props.accountVersion;
  mode.value = action;
  slot.value = item;
  settings.value = { ...props.settings };
  amount.value = action === "settings" ? formatSignedFixedInput(props.settings.cushion) : "";
  deposit.value = formatSignedFixedInput(props.settings.deposit);
  date.value = action === "move" && item ? item.date : props.today;
  if (action === "plan" && item) amount.value = formatSignedFixedInput(item.projectedAmount);
  error.value = "";
  sheet.value?.open();
}
defineExpose({ open });

const range = computed(() => {
  const key = slot.value?.key;
  if (!key) return;
  const month = key.slice(0, 7);
  return key.endsWith("-1")
    ? { min: month + "-01", max: month + "-20" }
    : { min: month + "-21", max: addLocalDays(getNextMonthStart(month + "-01"), -1) };
});

const planned = computed(() => {
  if (mode.value !== "plan") return null;
  try {
    return parseCurrencyInput(amount.value, { allowNegative: false });
  } catch {
    return null;
  }
});

/** What the household would see with this deposit. Writes nothing. */
const preview = computed(() => {
  const item = slot.value;
  const view = props.view;
  if (!item || !view || planned.value === null) return null;
  try {
    const { after } = previewPaydayAdjustment(
      view,
      props.today,
      view.funding?.preferences.cushion ?? 0n,
      { key: item.key, expected: planned.value },
    );
    const payday = after.guidance.paydays.find((entry) => entry.key === item.key);
    return payday
      ? {
          recommended: payday.recommended,
          gap: payday.fundingGap,
          low: after.guidance.horizon.low,
          complete: !after.incomplete.length,
        }
      : null;
  } catch {
    return null;
  }
});

async function plan(
  change: { type: "expect"; amount: bigint | null } | { type: "skip" } | { type: "restore" },
) {
  const item = slot.value;
  if (!item || busy.value || !connected.value || seenVersion === undefined) return;
  const args = { key: item.key, expected: item.date, change };
  await run(
    true,
    async () => {
      await client.mutation(api.bills.planPayday, {
        ...args,
        protect: protect(seenVersion, "planPayday", args).protect!,
      });
      sheet.value?.close();
    },
    "Couldn’t save. Reopen this payday to see its latest details and try again.",
  );
}

async function save() {
  if (busy.value || !connected.value) return;
  if (mode.value === "restore") return plan({ type: "restore" });
  await run(
    true,
    async () => {
      const readDollars = (raw: string) => parseCurrencyInput(raw, { allowNegative: false });
      if (mode.value === "plan") {
        const item = slot.value!;
        const args = {
          key: item.key,
          expected: item.date,
          change: { type: "expect" as const, amount: readDollars(amount.value) },
        };
        await client.mutation(api.bills.planPayday, {
          ...args,
          protect: protect(seenVersion, "planPayday", args).protect!,
        });
      } else if (mode.value === "settings") {
        const next = {
          ...settings.value,
          cushion: readDollars(amount.value),
          deposit: readDollars(deposit.value),
        };
        await client.mutation(api.bills.preferences, {
          settings: next,
          ...protect(seenVersion, "preferences", next),
        });
      } else if (slot.value) {
        const args = {
          key: slot.value.key,
          expected: slot.value.date,
          date: date.value,
          amount: mode.value === "confirm" ? readDollars(amount.value) : undefined,
        };
        await client.mutation(api.bills.updatePayday, {
          ...args,
          ...protect(seenVersion, "updatePayday", args),
        });
      }
      sheet.value?.close();
    },
    "Couldn’t save. Check the amount and date, or reopen this payday if it changed.",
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
    <form class="payday-editor c-stack" @submit.prevent="save">
      <template v-if="mode === 'settings'">
        <p class="u-caption u-muted">Shared by your household. Only affects Bills.</p>
        <div class="payday-editor__row">
          <label class="c-field">
            <span>First payday</span>
            <select v-model.number="settings.first">
              <option v-for="n in 16" :key="n" :value="n + 4">Day {{ n + 4 }}</option>
            </select>
          </label>
          <label class="c-field">
            <span>Second payday</span>
            <select v-model.number="settings.second">
              <option v-for="n in 7" :key="n" :value="n + 24">
                {{ n === 7 ? "Last day" : "Day " + (n + 24) }}
              </option>
            </select>
          </label>
        </div>
        <label class="c-field">
          <span>Expected deposit per payday ($)</span>
          <input
            v-model="deposit"
            inputmode="decimal"
            required
            class="payday-editor__amount u-tabular"
          />
        </label>
        <label class="c-field">
          <span>Minimum balance ($)</span>
          <input
            v-model="amount"
            inputmode="decimal"
            required
            class="payday-editor__amount u-tabular"
          />
        </label>
        <label class="payday-editor__check">
          <input v-model="settings.adjust" type="checkbox" />
          <span>Move weekends and US bank holidays to the previous business day</span>
        </label>
      </template>

      <template v-else-if="slot">
        <div class="payday-editor__when c-split">
          <p class="payday-editor__slot u-overline u-muted">
            Payday ·
            {{ formatLocalDate(slot.date, { month: "long", day: "numeric", year: "numeric" }) }}
          </p>
          <button
            v-if="mode === 'confirm' && !slot.late && accountVersion === undefined"
            type="button"
            class="btn payday-editor__move"
            data-variant="secondary"
            data-size="compact"
            :disabled="busy"
            @click="open('move', slot)"
          >
            Change date
          </button>
        </div>

        <template v-if="mode === 'confirm'">
          <div id="deposit-recommendation" class="payday-editor__recommendation c-split">
            <span class="u-overline u-payday">{{
              slot.late ? "Missed deposit excluded" : "Projected deposit"
            }}</span>
            <strong class="u-mono u-tabular">{{ formatCents(slot.projectedAmount) }}</strong>
          </div>
          <label class="c-field">
            <span>Actual deposit ($)</span>
            <input
              v-model="amount"
              inputmode="decimal"
              aria-describedby="deposit-recommendation"
              required
              placeholder="0.00"
              class="payday-editor__amount u-tabular"
            />
          </label>
          <label class="c-field">
            <span>Date received</span>
            <input v-model="date" type="date" :max="today" required />
          </label>
          <p class="u-caption u-muted">
            Only enter money already transferred. Enter $0 to close this payday without a deposit.
          </p>
        </template>

        <template v-else-if="mode === 'plan'">
          <label class="c-field">
            <span>Expected deposit ($)</span>
            <input
              v-model="amount"
              inputmode="decimal"
              required
              class="payday-editor__amount u-tabular"
            />
          </label>
          <div v-if="preview" class="payday-editor__preview" role="status">
            <template v-if="preview.complete">
              <p>
                Recommended <strong>{{ formatCents(preview.recommended) }}</strong>
                <template v-if="preview.gap > 0n">
                  · short by {{ formatCents(preview.gap) }}
                </template>
              </p>
              <p>Lowest balance ahead {{ formatCents(preview.low) }}</p>
              <button
                v-if="preview.gap > 0n"
                type="button"
                class="btn"
                data-variant="secondary"
                @click="amount = formatSignedFixedInput(preview.recommended)"
              >
                Use recommended
              </button>
            </template>
            <p v-else>No recommendation while the estimate is incomplete.</p>
          </div>
          <p class="u-caption u-muted">
            Changes this payday only. Your default stays {{ formatCents(props.settings.deposit) }}.
          </p>
          <div class="payday-editor__secondary">
            <button
              v-if="slot.override !== undefined && slot.override !== null"
              type="button"
              class="btn"
              data-variant="secondary"
              :disabled="busy || !connected"
              @click="plan({ type: 'expect', amount: null })"
            >
              Use default
            </button>
            <button
              type="button"
              class="btn"
              data-variant="secondary"
              :disabled="busy || !connected"
              @click="plan({ type: 'skip' })"
            >
              Skip this payday
            </button>
          </div>
        </template>

        <p v-else-if="mode === 'restore'" class="u-caption u-muted">
          This payday will be expected again. No money moves.
        </p>

        <template v-else>
          <label class="c-field">
            <span>New payday</span>
            <input v-model="date" type="date" :min="range?.min" :max="range?.max" required />
          </label>
          <p class="u-caption u-muted">Only this payday will change.</p>
        </template>
      </template>

      <p v-if="error" role="alert" class="payday-editor__error">{{ error }}</p>

      <button class="btn" data-variant="primary" data-size="large" :disabled="busy || !connected">
        {{
          busy
            ? "Saving…"
            : mode === "confirm"
              ? "Record deposit"
              : mode === "restore"
                ? "Restore payday"
                : "Save"
        }}
      </button>
    </form>
  </UiAppSheet>
</template>

<style scoped>
@layer blocks {
  .payday-editor {
    --stack-space: var(--space-md);
  }

  .payday-editor__row {
    display: grid;
    gap: var(--space-md);
    grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  }

  .payday-editor__amount {
    font-family: var(--font-mono);
    font-size: 1.125rem;
    font-weight: 600;
  }

  .payday-editor__when {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .payday-editor__slot {
    font-size: var(--text-caption);
  }

  .payday-editor__move {
    min-height: 44px;
  }

  .payday-editor__recommendation {
    padding: var(--space-md);
    border: 1px solid var(--border-payday);
    border-radius: var(--radius-md);
    background-color: var(--bg-payday-soft);
    color: var(--text-payday);
  }

  .payday-editor__recommendation strong {
    color: var(--text-payday);
    font-size: 1.0625rem;
  }

  .payday-editor__check {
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

  .payday-editor__check:hover {
    background-color: var(--bg-subtle);
  }

  .payday-editor__check input {
    width: 20px;
    height: 20px;
    min-height: 20px;
    flex: none;
    accent-color: var(--bg-accent);
    cursor: pointer;
  }

  .payday-editor__preview {
    display: grid;
    gap: var(--space-xs);
    padding: var(--space-md);
    border: 1px solid var(--border-payday);
    border-radius: var(--radius-md);
    background-color: var(--bg-payday-soft);
    font-size: var(--text-body);
  }

  .payday-editor__secondary {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
  }

  .payday-editor__secondary .btn,
  .payday-editor__preview .btn {
    flex: 1 1 140px;
    min-height: 44px;
  }

  .payday-editor__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-body);
  }
}
</style>
