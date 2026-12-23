<script setup lang="ts">
definePageMeta({
  layout: "auth",
});

useHead({
  title: "Create account · the money talk",
  meta: [
    {
      name: "description",
      content: "Create a the money talk account and start tracking your household budget together.",
    },
  ],
});
</script>

<template>
  <AuthCredentialsForm mode="sign-up" />
</template>
