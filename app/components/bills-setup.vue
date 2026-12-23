<script setup lang="ts">
import { api } from "../../convex/_generated/api";
import { formatCents, parseMoneyToCents } from "../../shared/utils/money-cents";
import { formatLocalDate } from "../../shared/utils/local-date";
import UiBlueprintFrame from "./ui/blueprint-frame.vue";
import UiHouseholdAvatars from "./ui/household-avatars.vue";
import UiAlertBanner from "./ui/alert-banner.vue";

const { members } = useHousehold();
const client = useConvexClient();
const connected = useState<boolean>("connected");
const balance = ref("");
const busy = ref(false);
const fileState = ref<"ready" | "reading" | "invalid">("ready");
const message = ref("");
const bills = ref<{ name: string; amount: bigint; date: string; notes: string; paid: boolean }[]>(
  [],
);
const total = computed(() => bills.value.reduce((sum, bill) => sum - bill.amount, 0n));
const checkedCount = computed(() => bills.value.filter((bill) => bill.paid).length);

async function load(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || busy.value || fileState.value === "reading") return;
  input.value = "";
  bills.value = [];
  fileState.value = "reading";
  message.value = "";
  try {
    if (file.size > 200000) throw Error();
    const rows: unknown = JSON.parse(await file.text());
    if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw Error();
    bills.value = rows.map(({ name, date, cents, notes }) => {
      if (
        typeof name !== "string" ||
        !name.trim() ||
        typeof date !== "string" ||
        typeof notes !== "string" ||
        !Number.isSafeInteger(cents) ||
        cents <= 0
      )
        throw Error();
      if (date) formatLocalDate(date, {});
      return { name, date, amount: -BigInt(cents), notes, paid: false };
    });
    fileState.value = "ready";
  } catch {
    fileState.value = "invalid";
  }
}

async function openAccount() {
  if (busy.value || !connected.value || fileState.value !== "ready") return;
  message.value = "";
  let cents: bigint;
  try {
    cents = parseMoneyToCents(balance.value.trim().replace(/[$,]/g, ""), { allowNegative: true });
  } catch {
    message.value = "Enter the current balance in dollars, including cents.";
    return;
  }
  busy.value = true;
  try {
    await client.mutation(api.bills.openAccount, { balance: cents, bills: bills.value });
  } catch {
    message.value = "Couldn’t open the account. Check the entries and try again.";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="bills-setup c-stack">
    <header class="bills-setup__header c-split">
      <div class="bills-setup__titles">
        <p class="u-overline u-muted">Cash runway · Setup</p>
        <h1>Bills</h1>
      </div>
      <UiHouseholdAvatars :members="members ?? []" />
    </header>

    <UiBlueprintFrame strong guides>
      <form class="bills-setup__form c-stack" @submit.prevent="openAccount">
        <div class="bills-setup__intro">
          <h2>Set up your bills account</h2>
          <p>Shared with your household. Nothing here changes your daily budget.</p>
        </div>

        <label class="c-field">
          <span>Current account balance</span>
          <input
            v-model="balance"
            inputmode="text"
            placeholder="0.00"
            required
            class="bills-setup__balance-input u-tabular"
          />
        </label>

        <div class="bills-setup__import c-stack">
          <label class="c-field">
            <span>Load saved bills</span>
            <input
              type="file"
              accept=".json,application/json"
              :disabled="busy || fileState === 'reading'"
              class="bills-setup__file-input"
              @change="load"
            />
          </label>
          <p v-if="fileState === 'reading'" role="status" class="u-caption u-muted">
            Checking bills…
          </p>
          <UiAlertBanner
            v-if="fileState === 'invalid'"
            tone="shortfall"
            role="alert"
            title="No bills loaded. Choose a valid bills JSON file or skip the import."
            action-label="Skip import"
            @action="fileState = 'ready'"
          />
        </div>

        <section v-if="bills.length" class="bills-setup__checklist c-stack">
          <div class="bills-setup__checklist-head c-split">
            <p class="u-overline u-secondary">Already in balance?</p>
            <strong class="u-overline u-tabular">
              {{ bills.length }} {{ bills.length === 1 ? "bill" : "bills" }} ·
              {{ formatCents(total) }}
            </strong>
          </div>
          <p class="u-caption u-muted">
            Check payments already reflected in your balance. They won’t be deducted again.
            <span v-if="checkedCount" class="u-tabular"> ({{ checkedCount }} checked)</span>
          </p>
          <div class="bills-setup__rows c-row-list">
            <label v-for="(bill, i) in bills" :key="i" class="bills-setup__row">
              <input v-model="bill.paid" type="checkbox" class="bills-setup__checkbox" />
              <span class="bills-setup__row-main">
                <span class="bills-setup__row-name">{{ bill.name }}</span>
                <small class="u-mono">{{ bill.date || "Unscheduled" }}</small>
              </span>
              <span class="bills-setup__row-amount u-tabular">{{ formatCents(-bill.amount) }}</span>
            </label>
          </div>
        </section>

        <p v-if="message" role="alert" class="bills-setup__error">{{ message }}</p>

        <button
          class="btn"
          data-variant="primary"
          data-size="large"
          :disabled="busy || !connected || fileState !== 'ready'"
        >
          {{ busy ? "Saving…" : bills.length ? "Set up account" : "Start without bills" }}
        </button>
      </form>
    </UiBlueprintFrame>
  </div>
</template>

<style scoped>
@layer blocks {
  .bills-setup {
    --stack-space: var(--space-lg);
    max-width: 560px;
    width: 100%;
    margin-inline: auto;
  }

  .bills-setup__header {
    align-items: flex-end;
  }

  .bills-setup__titles {
    display: grid;
    gap: 4px;
  }

  .bills-setup__form {
    --stack-space: var(--space-lg);
  }

  .bills-setup__intro {
    display: grid;
    gap: 4px;
  }

  .bills-setup__balance-input {
    font-family: var(--font-mono);
    font-size: 1.125rem;
    font-weight: 600;
  }

  .bills-setup__import {
    --stack-space: var(--space-sm);
  }

  .bills-setup__file-input {
    padding: var(--space-sm) var(--space-md);
    border-style: dashed;
    border-color: var(--border-strong);
    background-color: var(--bg-subtle);
    font-size: var(--text-body);
    cursor: pointer;
  }

  .bills-setup__checklist {
    --stack-space: var(--space-sm);
    padding-top: var(--space-md);
    border-top: 1px dashed var(--border-default);
  }

  .bills-setup__checklist-head {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .bills-setup__rows {
    background-color: var(--bg-subtle);
    border-inline: 1px solid var(--border-subtle);
  }

  .bills-setup__row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    gap: var(--space-md);
    min-height: 48px;
    padding: var(--space-sm) var(--space-md);
    font-family: var(--font-body);
    font-size: var(--text-body);
    font-weight: 500;
    letter-spacing: 0;
    text-transform: none;
    color: var(--text-primary);
    cursor: pointer;
  }

  .bills-setup__checkbox {
    width: 20px;
    height: 20px;
    min-height: 20px;
    accent-color: var(--bg-accent);
    cursor: pointer;
  }

  .bills-setup__row-main {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .bills-setup__row-name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .bills-setup__row-amount {
    font-family: var(--font-mono);
    font-size: var(--text-body);
    font-weight: 600;
    white-space: nowrap;
  }

  .bills-setup__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-body);
  }
}
</style>
