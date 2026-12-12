<script setup lang="ts">
import { userErrorMessage } from "../../utils/user-error";
import { api } from "@generated/api";
import type { Doc } from "@generated/dataModel";
import { legacyDollarsToCents } from "~~/shared/utils/money-cents";

type Transfer = Doc<"savingsTransfers">;

/** Adds money to savings or withdraws it (`kind`), or edits `transfer` when given. */
const props = withDefaults(
  defineProps<{ kind?: "deposit" | "withdrawal"; transfer?: Transfer }>(),
  { kind: "deposit", transfer: undefined },
);
const emit = defineEmits<{ saved: [] }>();

const { currentDate, formatDateInput } = useDate();

const makeFormState = (transfer?: Transfer) => ({
  name: transfer?.name ?? "",
  notes: transfer?.notes ?? "",
  amount: transfer ? Number(transfer.amountCents) / 100 : 0,
  date: (transfer?.localDate ?? formatDateInput(currentDate.value)) as string | null,
});

const formState = ref(makeFormState(props.transfer));
const submitError = ref("");

const { mutate: add, isPending: isAdding } = useConvexMutation(api.savingsTransfers.add);
const { mutate: update, isPending: isUpdating } = useConvexMutation(api.savingsTransfers.update);
const isSaving = computed(() => isAdding.value || isUpdating.value);

const submitLabel = computed(() => {
  if (props.transfer) return "Save changes";
  return props.kind === "withdrawal" ? "Withdraw" : "Add to savings";
});

watch(
  () => props.transfer,
  (transfer) => {
    if (transfer) formState.value = makeFormState(transfer);
  },
  { deep: true },
);

async function handleSubmit() {
  if (isSaving.value) return;
  submitError.value = "";

  const { name, notes, amount, date } = formState.value;
  const fields = {
    name: name.trim(),
    notes,
    amountCents: legacyDollarsToCents(amount),
    localDate: date ?? "",
  };

  try {
    if (props.transfer) {
      await update({ transferId: props.transfer._id, ...fields });
    } else {
      await add({ kind: props.kind, ...fields });
      formState.value = makeFormState();
    }
  } catch (error) {
    submitError.value = userErrorMessage(error, "Could not save to savings. Try again.");
    return;
  }

  emit("saved");
}
</script>

<template>
  <transactions-form
    v-model="formState"
    :show-date="true"
    :is-submitting="isSaving"
    :errors="{ form: submitError || undefined }"
    :submit-label="submitLabel"
    @submit="handleSubmit"
  />
</template>
