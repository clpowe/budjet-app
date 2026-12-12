<script setup lang="ts">
import { userErrorMessage } from "../../utils/user-error";
import { api } from "@generated/api";
import { formatLocalDate } from "~~/shared/utils/local-date";
import { formatCents, parseMoneyToCents } from "~~/shared/utils/money-cents";

type LeftoverOffer = { localDate: string; amount: bigint; monthEnded: boolean };

/** Asks whether yesterday's leftover budget goes to savings or stays in the budget. */
const props = defineProps<{ offer: LeftoverOffer }>();

const { mutate: move, isPending: isMoving } = useConvexMutation(api.savingsTransfers.moveLeftover);
const { mutate: keep, isPending: isKeeping } = useConvexMutation(api.savingsTransfers.keepLeftover);

const headingId = useId();
const amountId = useId();
const errorId = useId();

function centsToInput(cents: bigint) {
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

const amountInput = ref(centsToInput(props.offer.amount));
const error = ref("");
const isBusy = computed(() => isMoving.value || isKeeping.value);

watch(
  () => props.offer,
  (offer) => {
    amountInput.value = centsToInput(offer.amount);
    error.value = "";
  },
);

const dayLabel = computed(() =>
  formatLocalDate(props.offer.localDate, { weekday: "long", month: "short", day: "numeric" }),
);

async function onMove() {
  if (isBusy.value) return;
  error.value = "";

  let amountCents: bigint;
  try {
    amountCents = parseMoneyToCents(amountInput.value.trim());
  } catch {
    error.value = "Enter an amount like 12.50.";
    return;
  }

  try {
    await move({ forLocalDate: props.offer.localDate, amountCents });
  } catch (cause) {
    error.value = userErrorMessage(cause, "Could not move it. Try again.");
  }
}

async function onKeep() {
  if (isBusy.value) return;
  error.value = "";

  try {
    await keep({ forLocalDate: props.offer.localDate });
  } catch (cause) {
    error.value = userErrorMessage(cause, "Could not save your choice.");
  }
}
</script>

<template>
  <section class="l-card card leftover" :aria-labelledby="headingId">
    <h2 :id="headingId">{{ formatCents(offer.amount) }} left over</h2>
    <p v-if="offer.monthEnded">
      Last month ended with {{ formatCents(offer.amount) }} unspent. It won’t carry into this month,
      so move it to savings or let it go.
    </p>
    <p v-else>
      You have {{ formatCents(offer.amount) }} left from your budget after {{ dayLabel }}. Move it
      to savings, or carry it over to spend later this month.
    </p>
    <form class="leftover-form" @submit.prevent="onMove">
      <label :for="amountId">
        <span>Amount to move</span>
        <input
          :id="amountId"
          v-model="amountInput"
          inputmode="decimal"
          :aria-describedby="error ? errorId : undefined"
          :aria-invalid="Boolean(error) || undefined"
          :disabled="isBusy"
        />
      </label>
      <div class="l-actions">
        <button type="submit" class="button" data-variant="primary" :disabled="isBusy">
          Move to savings
        </button>
        <button type="button" class="button" :disabled="isBusy" @click="onKeep">
          {{ offer.monthEnded ? "Let it go" : "Carry over" }}
        </button>
      </div>
    </form>
    <p v-if="error" :id="errorId" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.leftover {
  display: grid;
  gap: 0.65rem;
  --card-border: var(--color-text);
}
.leftover h2 {
  font-size: 1.125rem;
}
.leftover-form {
  display: grid;
  gap: 0.65rem;
  justify-items: start;
}
.leftover-form label {
  display: grid;
  gap: 0.25rem;
}
</style>
