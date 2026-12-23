<script setup lang="ts">
const { signOut } = useBudgetAuth();
const failed = ref(false);

async function exit() {
  failed.value = false;
  const result = await signOut();
  if (result.success) await navigateTo("/", { replace: true });
  else failed.value = true;
}
</script>

<template>
  <div class="account-exit c-stack">
    <button
      type="button"
      class="btn account-exit__btn"
      data-variant="danger"
      data-size="large"
      @click="exit"
    >
      Sign out
    </button>
    <p v-if="failed" role="alert" class="u-caption">Couldn’t sign out. Try again.</p>
  </div>
</template>

<style scoped>
@layer blocks {
  .account-exit {
    --stack-space: var(--space-sm);
  }

  .account-exit__btn {
    width: 100%;
    min-height: 48px;
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    border: 1px solid var(--border-danger);
  }

  .account-exit__btn:hover:not(:disabled) {
    background-color: var(--bg-danger);
    border-color: var(--bg-danger);
    color: var(--text-on-accent);
  }
}
</style>
