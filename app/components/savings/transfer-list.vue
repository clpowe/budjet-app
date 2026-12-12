<script setup lang="ts">
import { userErrorMessage } from "../../utils/user-error";
import { api } from "@generated/api";
import type { Doc } from "@generated/dataModel";
import { formatLocalDate } from "~~/shared/utils/local-date";
import { formatCents } from "~~/shared/utils/money-cents";

type Transfer = Doc<"savingsTransfers">;

const { data: transfers } = useConvexQuery(api.savingsTransfers.list, {});
const { mutate: remove } = useConvexMutation(api.savingsTransfers.remove);

const removingId = ref<Transfer["_id"]>();
const error = ref("");

async function onRemove(transfer: Transfer) {
  if (removingId.value) return;
  removingId.value = transfer._id;
  error.value = "";

  try {
    await remove({ transferId: transfer._id });
  } catch (cause) {
    error.value = userErrorMessage(cause, "Could not delete this entry.");
  } finally {
    removingId.value = undefined;
  }
}

function formatDay(localDate: string) {
  return formatLocalDate(localDate, { month: "short", day: "numeric", year: "numeric" });
}

function signedAmount(transfer: Transfer) {
  return `${transfer.kind === "withdrawal" ? "−" : "+"}${formatCents(transfer.amountCents)}`;
}

const KIND_LABELS: Record<Transfer["kind"], string> = {
  deposit: "Added",
  withdrawal: "Withdrawn",
  budgetLeftover: "Leftover budget",
};
</script>

<template>
  <section v-if="transfers?.length" class="l-card card transfers" aria-labelledby="transfers-title">
    <h2 id="transfers-title">Savings activity</h2>
    <p v-if="error" role="alert">{{ error }}</p>
    <ul>
      <li v-for="transfer in transfers" :key="transfer._id">
        <div>
          <strong>{{ transfer.name }}</strong>
          <span class="u-muted"
            >{{ KIND_LABELS[transfer.kind] }} · {{ formatDay(transfer.localDate) }}</span
          >
        </div>
        <span class="amount" :data-kind="transfer.kind">{{ signedAmount(transfer) }}</span>
        <AppDialog :title="`Edit ${transfer.name}`" lazy styled>
          <template #trigger="{ open }">
            <div class="l-actions">
              <button
                v-if="transfer.kind !== 'budgetLeftover'"
                type="button"
                class="button"
                :aria-label="`Edit ${transfer.name}`"
                @click="open"
              >
                Edit
              </button>
              <button
                type="button"
                class="button"
                :aria-label="`Delete ${transfer.name}`"
                :disabled="removingId === transfer._id"
                @click="onRemove(transfer)"
              >
                Delete
              </button>
            </div>
          </template>
          <template #default="{ close }">
            <SavingsTransferForm :transfer="transfer" @saved="close" />
          </template>
        </AppDialog>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.transfers ul {
  display: grid;
  gap: 0.65rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.transfers li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.35rem 0.75rem;
}
.transfers li div:first-child {
  display: grid;
  min-width: 0;
}
.transfers li .l-actions {
  grid-column: 1 / -1;
}
.amount {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
</style>
