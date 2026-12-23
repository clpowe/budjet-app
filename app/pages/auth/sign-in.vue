<script setup lang="ts">
definePageMeta({
  layout: "auth",
});

useHead({
  title: "Sign in · the money talk",
  meta: [
    {
      name: "description",
      content: "Sign in to your shared household budget on the money talk.",
    },
  ],
});
</script>

<template>
  <AuthCredentialsForm mode="sign-in" />
</template>
