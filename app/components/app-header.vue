<script setup lang="ts">
defineProps<{ dashboard?: "home" | "spending" | "plan" }>();

const { user, signOut } = useBudgetAuth();

const accountPopoverId = useId();
const accountPopover = useTemplateRef<HTMLDivElement>("accountPopover");
const isSigningOut = shallowRef(false);
const signOutError = shallowRef<string | null>(null);

const displayName = computed(() => user.value?.name?.trim() || "Account");

const handleSignOut = async () => {
  if (isSigningOut.value) {
    return;
  }

  isSigningOut.value = true;
  signOutError.value = null;

  try {
    const result = await signOut();

    if (!result.success) {
      signOutError.value = result.error;
      return;
    }

    accountPopover.value?.hidePopover();

    await navigateTo("/", {
      replace: true,
    });
  } finally {
    isSigningOut.value = false;
  }
};
const transactionDialog = useTemplateRef<{ open: () => Promise<void> }>("transactionDialog");
</script>

<template>
  <header class="site-header" :data-layout="dashboard ? 'dashboard' : undefined">
    <div v-if="dashboard" class="home-rail">
      <NuxtLink class="home-brand" to="/home" aria-label="Daily Funds home">❞</NuxtLink>
      <nav aria-label="Primary" class="home-links">
        <NuxtLink to="/home/today" :aria-current="dashboard === 'home' ? 'page' : undefined"
          >Home</NuxtLink
        >
        <NuxtLink to="/spending">Spending</NuxtLink>
        <button
          class="home-add"
          type="button"
          aria-label="Add expense"
          @click="transactionDialog?.open()"
        >
          +
        </button>
        <NuxtLink to="/plan">Plan</NuxtLink>
        <NuxtLink to="/mydebts">Snowball</NuxtLink>
      </nav>
      <button
        type="button"
        class="account-trigger home-account"
        :popovertarget="accountPopoverId"
        aria-label="Open account menu"
      >
        {{ displayName.slice(0, 1).toUpperCase() }}
      </button>
    </div>
    <div v-else>
      <NuxtLink to="/home" aria-label="Daily Funds home">Daily</NuxtLink>

      <nav class="l-stack site-nav" aria-label="Primary">
        <NuxtLink to="/home">Home</NuxtLink>
        <NuxtLink to="/spending">Transactions</NuxtLink>
        <NuxtLink to="/plan">Plan</NuxtLink>
        <NuxtLink to="/household">Household</NuxtLink>
      </nav>
      <div class="l-actions">
        <button type="button" aria-label="Add expense" @click="transactionDialog?.open()">+</button>
      </div>
      <button
        type="button"
        class="account-trigger"
        :popovertarget="accountPopoverId"
        aria-label="Open account menu"
      >
        U
      </button>
    </div>
    <AppDialog ref="transactionDialog" title="Add expense">
      <ExpensesAdd />
    </AppDialog>

    <div
      :id="accountPopoverId"
      ref="accountPopover"
      class="account-popover l-stack"
      :data-dashboard="dashboard ? '' : undefined"
      popover
      role="group"
      aria-label="Account"
    >
      <p class="account-email">{{ user?.email }}</p>
      <NuxtLink v-if="dashboard" to="/household" @click="accountPopover?.hidePopover()"
        >Household settings</NuxtLink
      >
      <p v-if="signOutError" role="alert" aria-live="polite">{{ signOutError }}</p>
      <button class="button" type="button" :disabled="isSigningOut" @click="handleSignOut">
        {{ isSigningOut ? "Signing out…" : "Sign out" }}
      </button>
    </div>
  </header>
</template>

<style scoped>
.site-header {
  grid-area: nav;
  z-index: 1;
}

.site-header:not([data-layout="dashboard"]) {
  display: flex;
  position: sticky;
  bottom: 0;
  gap: 0.75rem;
  padding: 0.75rem 1rem;
  background: Canvas;
  border-block-start: 1px solid currentColor;
}

.site-nav {
  display: flex;
}

@media (width >= 500px) {
  .site-header:not([data-layout="dashboard"]) {
    position: relative;
    inset-block-end: auto;
    display: grid;
    width: 5rem;
    border-block-start: 0;
    border-inline-end: 1px solid currentColor;
  }

  .site-nav {
    display: grid;
  }
}

.account-popover {
  --space: 0.65rem;
  inline-size: max-content;
  min-inline-size: min(13rem, calc(100% - 2rem));
  max-inline-size: min(18rem, calc(100% - 2rem));
  border-color: var(--color-border);
  border-radius: var(--radius-card);
  background: var(--color-surface);
  color: var(--color-text);
  box-shadow: 0 0.5rem 1.5rem rgb(0 0 0 / 0.14);
}

.account-email {
  font-weight: 700;
  overflow-wrap: anywhere;
}

.account-popover a {
  color: inherit;
  text-underline-offset: 0.15em;
}

@supports (position-area: block-end span-inline-start) {
  .account-popover {
    inset: auto;
    margin: 0.5rem;
    position-area: block-end span-inline-end;
    position-try-fallbacks:
      flip-block,
      flip-inline,
      flip-block flip-inline;
  }

  .account-popover[data-dashboard] {
    position-area: block-end span-inline-start;
  }

  @media (min-width: 75rem) {
    .account-popover[data-dashboard] {
      position-area: inline-end span-block-start;
    }
  }
}

.site-header[data-layout="dashboard"] {
  display: block;
  position: static;
  width: 100%;
  padding: 0;
  border: 0;
  color: var(--color-text);
  background: white;
}
.home-links {
  display: flex;
  align-items: center;
  justify-content: space-around;
  gap: 0.15rem;
  max-width: 36rem;
  margin-inline: auto;
}
.home-links a,
.home-brand {
  display: grid;
  align-content: center;
  min-height: 2.75rem;
  padding: 0.25rem;
  border-radius: 0.75rem;
  color: inherit;
  font-size: clamp(0.7rem, 2.8vw, 0.9rem);
  text-align: center;
  text-decoration: none;
}
.home-links a[aria-current="page"] {
  background: #eee;
}
.home-add,
.home-account,
.home-brand {
  display: grid;
  place-items: center;
  flex: none;
  width: 2.9rem;
  height: 2.9rem;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--color-text);
  color: white;
  font-size: 1.55rem;
}
.home-brand {
  display: none;
}
.home-account {
  position: absolute;
  z-index: 1;
  inset-block-start: 1.1rem;
  inset-inline-end: clamp(1rem, 4vw, 2.5rem);
  background: #535353;
  font-size: 1.05rem;
  font-weight: 700;
}
@media (width < 75rem) {
  .home-links {
    position: fixed;
    z-index: 1;
    inset: auto 0 0;
    max-width: none;
    padding: 0.6rem max(0.5rem, calc((100vw - 36rem) / 2))
      calc(0.6rem + env(safe-area-inset-bottom));
    border-top: 1px solid var(--color-border);
    background: white;
  }
  .site-header[data-layout="dashboard"] {
    min-height: calc(4.2rem + env(safe-area-inset-bottom));
  }
}
@media (min-width: 75rem) {
  .site-header[data-layout="dashboard"] {
    border-inline-end: 1px solid var(--color-border);
  }
  .home-rail {
    position: sticky;
    top: 0;
    display: grid;
    justify-items: center;
    gap: 1.1rem;
    padding: 1.5rem 0.6rem;
    border: 0;
  }
  .home-links {
    display: grid;
    justify-items: center;
    gap: 0.45rem;
    width: 100%;
  }
  .home-links a {
    width: 100%;
  }
  .home-add {
    order: 1;
    margin-top: 0.35rem;
  }
  .home-account {
    position: static;
  }
  .home-brand {
    display: grid;
    border-radius: 0.8rem;
  }
}
</style>
