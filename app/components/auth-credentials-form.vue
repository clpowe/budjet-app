<script setup lang="ts">
import { useForm } from "@tanstack/vue-form";

type AuthMode = "sign-in" | "sign-up";

const props = defineProps<{
  mode: AuthMode;
}>();

const route = useRoute();
const { isPending: isSessionPending, signIn, signUp } = useBudgetAuth();

const authGate = useAuthGate();

const showPassword = shallowRef(false);
const submitError = shallowRef<string | null>(null);

const isSignUp = computed(() => props.mode === "sign-up");

const heading = computed(() => (isSignUp.value ? "Create your account" : "Welcome back"));

const description = computed(() => {
  return isSignUp.value
    ? "Start tracking your household budget together."
    : "Sign in to your shared household budget.";
});

const primaryLabel = computed(() => (isSignUp.value ? "Create account" : "Sign in"));

const switchPrompt = computed(() =>
  isSignUp.value ? "Already have an account?" : "New to the money talk?",
);

const switchLinkLabel = computed(() => (isSignUp.value ? "Sign in →" : "Create an account →"));

const secondaryRoute = computed(() => (isSignUp.value ? "/auth/sign-in" : "/auth/sign-up"));

const destination = computed(() => {
  if (authGate.status.value === "needs-onboarding") {
    return "/onboarding";
  }

  return getSafeAuthRedirect(route.query.redirect) ?? "/home";
});

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const form = useForm({
  defaultValues: {
    name: "",
    email: "",
    password: "",
  },
  onSubmit: async ({ value }) => {
    submitError.value = null;

    const email = value.email.trim().toLocaleLowerCase();

    const authenticate = isSignUp.value
      ? () => signUp({ name: value.name.trim(), email, password: value.password })
      : () => signIn({ email, password: value.password });

    const result = await authenticate();

    if (!result.success) {
      submitError.value = result.error;
      return;
    }

    await navigateTo(destination.value, {
      replace: true,
    });
  },
});
</script>

<template>
  <main class="auth-screen c-stack" :aria-labelledby="`${mode}-heading`">
    <header class="auth-screen__header c-stack">
      <NuxtLink to="/" class="auth-screen__brand" aria-label="the money talk home">
        <UiBrandWordmark layout="inline" subtitle="SHARED HOUSEHOLD LEDGER" />
      </NuxtLink>

      <div class="auth-screen__copy c-stack">
        <h1 :id="`${mode}-heading`" class="auth-screen__title">
          {{ heading }}
        </h1>
        <p class="auth-screen__subtitle">
          {{ description }}
        </p>
      </div>
    </header>

    <UiBlueprintFrame strong guides class="auth-card">
      <form class="auth-form c-stack" novalidate @submit.prevent.stop="form.handleSubmit">
        <form.Field
          v-if="isSignUp"
          name="name"
          :validators="{
            onChange: ({ value }) => (value.trim() ? undefined : 'Enter your name.'),
          }"
        >
          <template #default="{ field }">
            <div class="c-field">
              <label :for="field.name">Name</label>
              <input
                :id="field.name"
                :name="field.name"
                type="text"
                autocomplete="name"
                placeholder="Alex Rivera"
                :value="field.state.value"
                :aria-invalid="!field.state.meta.isValid"
                :aria-describedby="
                  field.state.meta.errors.length > 0 ? `${field.name}-error` : undefined
                "
                :disabled="isSessionPending"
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
            </div>
          </template>
        </form.Field>

        <form.Field
          name="email"
          :validators="{
            onChange: ({ value }) => {
              const email = value.trim();

              if (!email) return 'Enter your email address.';
              if (!emailPattern.test(email)) return 'Enter a valid email address.';

              return undefined;
            },
          }"
        >
          <template #default="{ field }">
            <div class="c-field">
              <label :for="field.name">Email</label>
              <input
                :id="field.name"
                :name="field.name"
                type="email"
                inputmode="email"
                autocomplete="email"
                placeholder="you@example.com"
                :value="field.state.value"
                :aria-invalid="!field.state.meta.isValid"
                :aria-describedby="
                  field.state.meta.errors.length > 0 ? `${field.name}-error` : undefined
                "
                :disabled="isSessionPending"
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
            </div>
          </template>
        </form.Field>

        <form.Field
          name="password"
          :validators="{
            onChange: ({ value }) =>
              value.length >= 8 ? undefined : 'Password must be at least 8 characters.',
          }"
        >
          <template #default="{ field }">
            <div class="password-field">
              <div class="password-field__row c-split">
                <label :for="field.name">Password</label>
                <button
                  type="button"
                  class="password-field__toggle u-overline"
                  :aria-label="showPassword ? 'Hide password' : 'Show password'"
                  :aria-pressed="showPassword"
                  :disabled="isSessionPending"
                  @click="showPassword = !showPassword"
                >
                  {{ showPassword ? "Hide" : "Show" }}
                </button>
              </div>
              <input
                :id="field.name"
                :name="field.name"
                :type="showPassword ? 'text' : 'password'"
                :autocomplete="isSignUp ? 'new-password' : 'current-password'"
                :value="field.state.value"
                :aria-invalid="!field.state.meta.isValid"
                :aria-describedby="
                  field.state.meta.errors.length > 0
                    ? `${field.name}-error`
                    : isSignUp
                      ? `${field.name}-help`
                      : undefined
                "
                :disabled="isSessionPending"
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
              <p v-else-if="isSignUp" :id="`${field.name}-help`" class="u-caption u-muted">
                Use at least 8 characters.
              </p>
            </div>
          </template>
        </form.Field>

        <p v-if="submitError" role="alert" aria-live="polite" class="auth-form__error">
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
              :disabled="!canSubmit || isSubmitting || isSessionPending"
            >
              {{ isSubmitting ? "Please wait…" : primaryLabel }}
            </button>
          </template>
        </form.Subscribe>
      </form>

      <div class="auth-divider" aria-hidden="true">
        <span class="auth-divider__rule" />
        <span class="auth-divider__label u-overline">or</span>
        <span class="auth-divider__rule" />
      </div>

      <div class="auth-switch">
        <span class="u-caption u-muted">{{ switchPrompt }}</span>
        <NuxtLink :to="secondaryRoute" class="auth-switch__link u-overline">
          {{ switchLinkLabel }}
        </NuxtLink>
      </div>
    </UiBlueprintFrame>

    <p class="auth-screen__footer u-overline u-muted">Real-time household sync · iOS &amp; web</p>
  </main>
</template>

<style scoped>
@layer blocks {
  .auth-screen {
    --stack-space: var(--space-xl);
    width: min(100%, 440px);
    margin-inline: auto;
  }

  .auth-screen__header {
    --stack-space: var(--space-lg);
  }

  .auth-screen__brand {
    display: inline-flex;
    align-items: center;
    align-self: flex-start;
    min-height: 44px;
    text-decoration: none;
  }

  .auth-screen__brand:hover {
    text-decoration: none;
  }

  .auth-screen__copy {
    --stack-space: var(--space-xs);
  }

  .auth-screen__title {
    font-size: var(--text-screen-title);
  }

  .auth-screen__subtitle {
    color: var(--text-muted);
    font-size: var(--text-body);
  }

  .auth-card {
    padding: var(--space-2xl) var(--space-xl);
  }

  .auth-form {
    --stack-space: var(--space-lg);
  }

  .password-field {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .password-field__row {
    --split-space: var(--space-sm);
    align-items: center;
    min-height: 44px;
    margin-bottom: -6px;
  }

  .password-field__toggle {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    flex-shrink: 0;
    min-width: 44px;
    min-height: 44px;
    padding: 0 var(--space-xs);
    border: 0;
    background: transparent;
    color: var(--text-accent);
    white-space: nowrap;
  }

  .password-field__toggle:hover:not(:disabled) {
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .password-field > p {
    margin-top: 4px;
  }

  .auth-form__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-body);
  }

  .auth-divider {
    display: flex;
    align-items: center;
    gap: var(--space-md);
    margin-block: var(--space-lg) var(--space-xs);
  }

  .auth-divider__rule {
    flex: 1 1 0;
    height: 1px;
    background-color: var(--border-subtle);
  }

  .auth-divider__label {
    color: var(--text-muted);
    font-size: var(--text-overline);
  }

  .auth-switch {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-md);
  }

  .auth-switch__link {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
    color: var(--text-accent);
    white-space: nowrap;
  }

  .auth-screen__footer {
    text-align: center;
    letter-spacing: 0.1em;
    font-size: var(--text-overline);
  }
}
</style>
