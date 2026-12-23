<script setup lang="ts">
import { useForm } from "@tanstack/vue-form";

type SetupMode = "create" | "join";

definePageMeta({
  layout: "auth",
});

useHead({
  title: "Set up household · the money talk",
  meta: [
    {
      name: "description",
      content: "Create a household or join one with an invite code on the money talk.",
    },
  ],
});

const budget = ref("55");
const mode = shallowRef<SetupMode>("create");
const submitError = shallowRef<string | null | undefined>(null);

const setupOptions = [
  { value: "create", label: "Create new" },
  { value: "join", label: "Join existing" },
];

const { createHousehold, joinHousehold } = useHousehold();

const selectMode = (nextMode: string) => {
  mode.value = nextMode === "join" ? "join" : "create";
  submitError.value = null;
};

const form = useForm({
  defaultValues: {
    householdName: "",
    inviteCode: "",
  },
  onSubmit: async ({ value }) => {
    submitError.value = null;

    const cents = readAmount(budget.value);
    if (mode.value === "create" && !cents) {
      submitError.value = "Enter a positive daily budget.";
      return;
    }
    const result =
      mode.value === "create"
        ? await createHousehold(value.householdName.trim(), cents)
        : await joinHousehold(value.inviteCode.trim().toUpperCase());

    if (!result.success) {
      submitError.value = result.error;
      return;
    }

    await navigateTo("/home", {
      replace: true,
    });
  },
});
</script>

<template>
  <main class="onboarding-screen c-stack" aria-labelledby="onboarding-heading">
    <header class="onboarding-screen__header c-stack">
      <UiBrandWordmark layout="inline" subtitle="SHARED HOUSEHOLD LEDGER" />

      <div class="onboarding-screen__copy c-stack">
        <p class="u-overline u-muted">One last step</p>
        <h1 id="onboarding-heading" class="onboarding-screen__title">Set up your household</h1>
        <p class="onboarding-screen__subtitle">
          Share one daily budget and see purchases as they happen.
        </p>
      </div>
    </header>

    <UiSegmentedSwitcher
      :model-value="mode"
      :options="setupOptions"
      aria-label="Household setup method"
      @update:model-value="selectMode"
    />

    <UiBlueprintFrame strong guides class="onboarding-card">
      <form class="onboarding-form c-stack" novalidate @submit.prevent.stop="form.handleSubmit">
        <form.Field
          v-if="mode === 'create'"
          name="householdName"
          :validators="{
            onChange: ({ value }) => {
              const name = value.trim();

              if (!name) return 'Enter a household name.';
              if (name.length < 2) return 'Use at least 2 characters.';
              if (name.length > 60) return 'Use 60 characters or fewer.';

              return undefined;
            },
          }"
        >
          <template #default="{ field }">
            <div class="c-field">
              <label :for="field.name">Household name</label>
              <input
                :id="field.name"
                :name="field.name"
                type="text"
                autocomplete="organization"
                maxlength="60"
                placeholder="Rivera family"
                :value="field.state.value"
                :aria-invalid="!field.state.meta.isValid"
                :aria-describedby="
                  field.state.meta.errors.length > 0 ? `${field.name}-error` : `${field.name}-help`
                "
                @blur="field.handleBlur"
                @input="field.handleChange(($event.target as HTMLInputElement).value)"
              />
              <p
                v-if="field.state.meta.isTouched && field.state.meta.errors.length > 0"
                :id="`${field.name}-error`"
                role="alert"
                class="u-caption"
              >
                {{ field.state.meta.errors.join(", ") }}
              </p>
              <p v-else :id="`${field.name}-help`" class="u-caption u-muted">
                Choose a name you both recognize.
              </p>
            </div>
          </template>
        </form.Field>

        <form.Field
          v-else
          name="inviteCode"
          :validators="{
            onChange: ({ value }) => {
              const code = value.trim();

              if (!code) return 'Enter your invite code.';
              if (code.length !== 6) return 'Invite codes contain 6 characters.';

              return undefined;
            },
          }"
        >
          <template #default="{ field }">
            <div class="c-field">
              <label :for="field.name">Invite code</label>
              <input
                :id="field.name"
                :name="field.name"
                type="text"
                class="onboarding-code-input u-mono"
                inputmode="text"
                autocapitalize="characters"
                autocomplete="off"
                maxlength="6"
                placeholder="ABC123"
                :value="field.state.value"
                :aria-invalid="!field.state.meta.isValid"
                :aria-describedby="
                  field.state.meta.errors.length > 0 ? `${field.name}-error` : `${field.name}-help`
                "
                @blur="field.handleBlur"
                @input="field.handleChange(($event.target as HTMLInputElement).value.toUpperCase())"
              />
              <p
                v-if="field.state.meta.isTouched && field.state.meta.errors.length > 0"
                :id="`${field.name}-error`"
                role="alert"
                class="u-caption"
              >
                {{ field.state.meta.errors.join(", ") }}
              </p>
              <p v-else :id="`${field.name}-help`" class="u-caption u-muted">
                Ask a household member to share their code.
              </p>
            </div>
          </template>
        </form.Field>

        <div v-if="mode === 'create'" class="c-field">
          <label for="onboarding-daily-budget">Daily budget</label>
          <div class="money-input">
            <span class="money-input__affix u-mono u-muted" aria-hidden="true">$</span>
            <input
              id="onboarding-daily-budget"
              v-model="budget"
              class="money-input__field u-tabular"
              inputmode="decimal"
              aria-describedby="onboarding-budget-help"
            />
            <span class="money-input__affix u-overline u-muted" aria-hidden="true">/ DAY</span>
          </div>
          <p id="onboarding-budget-help" class="u-caption u-muted">
            You can adjust this anytime in Settings.
          </p>
        </div>

        <p v-if="submitError" role="alert" aria-live="polite" class="onboarding-form__error">
          {{ submitError }}
        </p>

        <form.Subscribe
          :selector="
            (state) => ({
              canSubmit: state.canSubmit,
              isSubmitting: state.isSubmitting,
            })
          "
        >
          <template #default="{ canSubmit, isSubmitting }">
            <button
              type="submit"
              class="btn"
              data-variant="primary"
              data-size="large"
              :disabled="!canSubmit || isSubmitting"
            >
              {{
                isSubmitting ? "Saving…" : mode === "create" ? "Create household" : "Join household"
              }}
            </button>
          </template>
        </form.Subscribe>
      </form>
    </UiBlueprintFrame>

    <p class="onboarding-screen__footer u-overline u-muted">
      Real-time household sync · iOS &amp; web
    </p>
  </main>
</template>

<style scoped>
@layer blocks {
  .onboarding-screen {
    --stack-space: var(--space-xl);
    width: min(100%, 440px);
    margin-inline: auto;
  }

  .onboarding-screen__header {
    --stack-space: var(--space-lg);
  }

  .onboarding-screen__copy {
    --stack-space: var(--space-xs);
  }

  .onboarding-screen__title {
    font-size: var(--text-screen-title);
  }

  .onboarding-screen__subtitle {
    color: var(--text-muted);
    font-size: var(--text-body);
  }

  .onboarding-card {
    padding: var(--space-2xl) var(--space-xl);
  }

  .onboarding-form {
    --stack-space: var(--space-lg);
  }

  .onboarding-code-input {
    font-size: var(--text-mono-code);
    letter-spacing: 0.2em;
    text-align: center;
    text-transform: uppercase;
  }

  .money-input {
    display: flex;
    align-items: center;
    min-height: 44px;
    padding-inline: var(--space-md);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-input);
    transition: border-color 120ms ease;
  }

  .money-input:hover {
    border-color: var(--border-strong);
  }

  .money-input:focus-within {
    border-color: var(--border-ink);
    outline: 2px solid var(--text-accent);
    outline-offset: 1px;
  }

  .money-input__field {
    flex: 1 1 auto;
    border: 0;
    background: transparent;
    padding-inline: var(--space-sm);
    font-weight: 600;
  }

  .money-input__field:hover,
  .money-input__field:focus-visible {
    border: 0;
    outline: 0;
  }

  .money-input__affix {
    flex-shrink: 0;
    white-space: nowrap;
  }

  .onboarding-form__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-body);
  }

  .onboarding-screen__footer {
    text-align: center;
    letter-spacing: 0.1em;
    font-size: var(--text-overline);
  }
}
</style>
