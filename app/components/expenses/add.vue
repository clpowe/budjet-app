<script setup lang="ts">
import { api } from "../../../convex/_generated/api";
import { legacyDollarsToCents } from "../../../shared/utils/money-cents";

const props = defineProps<{ initialDate?: string }>();

const emit = defineEmits<{ saved: [] }>();

const { data: user, isPending: userLoading } = useConvexQuery(api.users.getCurrentUser, {});
const { currentDate, formatDateInput } = useDate();

const makeFormState = (date: string) => ({
  name: "",
  notes: "",
  amount: Number.NaN,
  date,
});

const defaultDate = computed(() => props.initialDate ?? formatDateInput(currentDate.value));
const formState = ref(makeFormState(defaultDate.value));
const submitError = ref("");

watch(defaultDate, (date) => {
  formState.value = {
    ...formState.value,
    date,
  };
});

const {
  mutate,
  isPending: isSaving,
  error: createError,
} = useConvexMutation(api.expenses.createExpense);

const accountMessage = computed(() => {
  if (userLoading.value) return "Loading your account...";
  if (!user.value?.householdId) {
    return "Finish household setup before adding an expense.";
  }
  return "";
});

const formError = computed(() => submitError.value || createError.value?.message || "");
const isDisabled = computed(() => userLoading.value || isSaving.value || !user.value?.householdId);

async function handleSubmit() {
  submitError.value = "";
  if (isDisabled.value) return;

  const householdId = user.value?.householdId;
  if (!householdId) {
    submitError.value = "Finish household setup before adding an expense.";
    return;
  }

  const { name, notes, amount, date } = formState.value;
  if (!Number.isFinite(amount)) return;

  try {
    await mutate({
      name,
      notes,
      amountCents: legacyDollarsToCents(amount),
      localDate: date,
    });

    formState.value = makeFormState(date);
    emit("saved");
  } catch (error) {
    submitError.value =
      error instanceof Error ? error.message : "Could not add spending. Try again.";
  }
}
</script>

<template>
  <transactions-form
    v-model="formState"
    :show-date="true"
    :show-priority="false"
    :is-submitting="isSaving"
    :disabled="isDisabled"
    :errors="{ form: formError || undefined }"
    submit-label="Add expense"
    @submit="handleSubmit"
  />

  <p v-if="accountMessage">
    {{ accountMessage }}
  </p>
</template>
