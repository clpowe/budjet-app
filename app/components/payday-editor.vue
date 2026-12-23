<script setup lang="ts">
import { api } from "../../convex/_generated/api";
import type { Preferences, ProjectedPayday } from "../../shared/utils/paydays";
import { formatCents } from "../../shared/utils/money-cents";
import { formatLocalDate, getNextMonthStart, addLocalDays } from "../../shared/utils/local-date";
import { formatSignedFixedInput, parseCurrencyInput } from "../utils/money-input";
import UiAppSheet from "./ui/app-sheet.vue";

const props = defineProps<{ settings: Preferences; today: string }>();
const client = useConvexClient();
const connected = useConnected();
const sheet = ref<InstanceType<typeof UiAppSheet>>();
const mode = ref<"settings" | "confirm" | "move">("settings");
const slot = shallowRef<ProjectedPayday>();
const date = ref("");
const amount = ref("");
const deposit = ref("");
const settings = ref({ ...props.settings });
const { busy, error, run } = useGuardedAction();

const eyebrow = computed(() =>
  mode.value === "settings" ? "Schedule" : mode.value === "move" ? "Adjust date" : "Deposit",
);

const title = computed(() =>
  mode.value === "settings"
    ? "Payday settings"
    : mode.value === "move"
      ? "Change payday"
      : "Confirm deposit",
);

function open(action: typeof mode.value, item?: ProjectedPayday) {
  mode.value = action;
  slot.value = item;
  settings.value = { ...props.settings };
  amount.value = action === "settings" ? formatSignedFixedInput(props.settings.cushion) : "";
  deposit.value = formatSignedFixedInput(props.settings.deposit);
  date.value = action === "move" && item ? item.date : props.today;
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

async function save() {
  if (busy.value || !connected.value) return;
  await run(
    true,
    async () => {
      const readDollars = (raw: string) => parseCurrencyInput(raw, { allowNegative: false });
      if (mode.value === "settings") {
        await client.mutation(api.bills.preferences, {
          settings: {
            ...settings.value,
            cushion: readDollars(amount.value),
            deposit: readDollars(deposit.value),
          },
        });
      } else if (slot.value) {
        await client.mutation(api.bills.updatePayday, {
          key: slot.value.key,
          expected: slot.value.date,
          date: date.value,
          amount: mode.value === "confirm" ? readDollars(amount.value) : undefined,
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
            v-if="mode === 'confirm' && !slot.late"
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
        {{ busy ? "Saving…" : mode === "confirm" ? "Record deposit" : "Save" }}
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
