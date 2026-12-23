<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { getLocalDayBounds } from "../../../shared/utils/local-date";
import UiAppSheet from "../ui/app-sheet.vue";
import {
  centsToInputValue,
  parseDollarInput,
  timestampToLocalDate,
  usePlanActions,
  usePlanContext,
  type GoalDoc,
  type GoalPriority,
} from "../../composables/use-plan";

const props = withDefaults(
  defineProps<{
    modelValue: boolean;
    goal?: GoalDoc | null;
    defaultStartSaving?: boolean;
  }>(),
  {
    goal: null,
    defaultStartSaving: true,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  saved: [goalId: string];
}>();

const { effectiveTimeZone } = usePlanContext();
const { createGoal, updateGoal, changeGoalStatus } = usePlanActions();

const name = ref("");
const costInput = ref("");
const targetDate = ref("");
const priority = ref<GoalPriority>("medium");
const notes = ref("");
const startSavingNow = ref(true);
const errorMessage = ref("");
const isSubmitting = ref(false);

const isEditing = computed(() => Boolean(props.goal));
const sheetTitle = computed(() => (isEditing.value ? "Edit plan" : "New plan"));
const sheetEyebrow = computed(() => (isEditing.value ? "UPDATE PLAN" : "SAVINGS QUEUE"));

const priorityOptions: { value: GoalPriority; label: string }[] = [
  { value: "high", label: "High" },
  { value: "medium", label: "Medium" },
  { value: "low", label: "Low" },
];

function resetForm() {
  errorMessage.value = "";
  const existing = props.goal;
  if (existing) {
    name.value = existing.name;
    costInput.value = centsToInputValue(existing.estimatedCostCents);
    targetDate.value =
      existing.targetDate !== undefined
        ? timestampToLocalDate(existing.targetDate, effectiveTimeZone.value)
        : "";
    priority.value = existing.priority;
    notes.value = existing.notes;
    startSavingNow.value = existing.status === "saving";
  } else {
    name.value = "";
    costInput.value = "";
    targetDate.value = "";
    priority.value = "medium";
    notes.value = "";
    startSavingNow.value = props.defaultStartSaving;
  }
}

watch(
  () => [props.modelValue, props.goal] as const,
  ([isOpen]) => {
    if (isOpen) {
      resetForm();
    }
  },
  { immediate: true },
);

const parsedCostCents = computed(() => parseDollarInput(costInput.value));

async function onSubmit() {
  if (isSubmitting.value) return;
  errorMessage.value = "";

  const trimmedName = name.value.trim();
  if (!trimmedName) {
    errorMessage.value = "Enter a name for this plan.";
    return;
  }

  const estimatedCostCents = parsedCostCents.value;
  if (!estimatedCostCents) {
    errorMessage.value = "Enter a valid estimated cost greater than $0.";
    return;
  }

  let targetTimestamp: number | undefined;
  if (targetDate.value) {
    try {
      targetTimestamp = getLocalDayBounds(targetDate.value, effectiveTimeZone.value).startTimestamp;
    } catch {
      errorMessage.value = "Enter a valid target date.";
      return;
    }
  }

  isSubmitting.value = true;

  try {
    if (props.goal) {
      const result = await updateGoal({
        goalId: props.goal._id,
        name: trimmedName,
        estimatedCostCents,
        priority: priority.value,
        targetDate: targetTimestamp ?? null,
        notes: notes.value.trim(),
      });

      if (!result.success) {
        errorMessage.value = result.error;
        return;
      }

      emit("saved", result.data._id);
      emit("update:modelValue", false);
      return;
    }

    const createResult = await createGoal({
      name: trimmedName,
      estimatedCostCents,
      priority: priority.value,
      ...(targetTimestamp !== undefined ? { targetDate: targetTimestamp } : {}),
      notes: notes.value.trim(),
    });

    if (!createResult.success) {
      errorMessage.value = createResult.error;
      return;
    }

    if (startSavingNow.value) {
      const statusResult = await changeGoalStatus({
        goalId: createResult.data._id,
        status: "saving",
      });

      if (!statusResult.success) {
        emit("saved", createResult.data._id);
        errorMessage.value = `Saved as an idea: ${statusResult.error}`;
        return;
      }
    }

    emit("saved", createResult.data._id);
    emit("update:modelValue", false);
  } finally {
    isSubmitting.value = false;
  }
}
</script>

<template>
  <UiAppSheet
    :model-value="modelValue"
    :eyebrow="sheetEyebrow"
    :title="sheetTitle"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <form class="goal-sheet c-stack" @submit.prevent="onSubmit">
      <div class="c-field">
        <label for="plan-goal-name">Name</label>
        <input
          id="plan-goal-name"
          v-model="name"
          type="text"
          autocomplete="off"
          placeholder="e.g. Weekend trip, New laptop"
          required
        />
      </div>

      <div class="goal-sheet__pair">
        <div class="c-field">
          <label for="plan-goal-cost">Estimated cost ($)</label>
          <input
            id="plan-goal-cost"
            v-model="costInput"
            class="u-mono u-tabular"
            type="text"
            inputmode="decimal"
            autocomplete="off"
            placeholder="0.00"
            required
          />
        </div>

        <div class="c-field">
          <label for="plan-goal-date">Target date (optional)</label>
          <input id="plan-goal-date" v-model="targetDate" class="u-mono" type="date" />
        </div>
      </div>

      <fieldset class="goal-sheet__priority">
        <legend class="u-overline">Priority</legend>
        <div class="goal-sheet__priority-grid">
          <button
            v-for="option in priorityOptions"
            :key="option.value"
            type="button"
            class="goal-sheet__priority-btn u-overline"
            :aria-pressed="priority === option.value"
            @click="priority = option.value"
          >
            {{ option.label }}
          </button>
        </div>
      </fieldset>

      <div class="c-field">
        <label for="plan-goal-notes">Notes (optional)</label>
        <textarea
          id="plan-goal-notes"
          v-model="notes"
          rows="3"
          placeholder="Links, model numbers, or what counts as ready."
        />
      </div>

      <label v-if="!isEditing" class="goal-sheet__toggle">
        <span class="goal-sheet__toggle-copy">
          <span class="goal-sheet__toggle-title">Start saving now</span>
          <span class="u-caption u-muted">
            Add straight to your active queue. Turn off to park in Ideas.
          </span>
        </span>
        <input v-model="startSavingNow" type="checkbox" class="goal-sheet__checkbox" />
      </label>

      <p v-if="errorMessage" class="goal-sheet__error" role="alert">
        {{ errorMessage }}
      </p>

      <button
        type="submit"
        class="btn"
        data-variant="primary"
        data-size="large"
        :disabled="isSubmitting"
      >
        {{ isSubmitting ? "Saving…" : isEditing ? "Save changes" : "Create plan" }}
      </button>
    </form>
  </UiAppSheet>
</template>

<style scoped>
@layer blocks {
  .goal-sheet {
    --stack-space: var(--space-lg);
  }

  .goal-sheet__pair {
    display: grid;
    gap: var(--space-md);
    grid-template-columns: minmax(0, 1fr);
  }

  @media (min-width: 460px) {
    .goal-sheet__pair {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  .goal-sheet__priority {
    display: grid;
    gap: 6px;
    border: 0;
    padding: 0;
    min-width: 0;
  }

  .goal-sheet__priority legend {
    color: var(--text-secondary);
  }

  .goal-sheet__priority-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--space-sm);
  }

  .goal-sheet__priority-btn {
    min-height: 44px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
    color: var(--text-secondary);
    transition:
      border-color 120ms ease,
      background-color 120ms ease,
      color 120ms ease;
  }

  .goal-sheet__priority-btn:hover:not([aria-pressed="true"]) {
    border-color: var(--border-strong);
    color: var(--text-primary);
  }

  .goal-sheet__priority-btn[aria-pressed="true"] {
    border-color: var(--border-ink);
    background-color: var(--bg-accent);
    color: var(--text-on-accent);
  }

  .goal-sheet__toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-md);
    min-height: 44px;
    padding: var(--space-md);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
    text-transform: none;
    letter-spacing: 0;
    font-family: var(--font-body);
    cursor: pointer;
  }

  .goal-sheet__toggle-copy {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .goal-sheet__toggle-title {
    font-size: var(--text-body);
    font-weight: 600;
    color: var(--text-primary);
  }

  .goal-sheet__checkbox {
    width: 20px;
    height: 20px;
    flex-shrink: 0;
    accent-color: var(--bg-accent);
  }

  .goal-sheet__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-caption);
  }
}
</style>
