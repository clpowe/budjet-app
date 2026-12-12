<script setup lang="ts">
const route = useRoute();
const dashboard = computed(() => {
  if (route.path === "/plan" || route.path === "/plan/") return "plan";
  if (route.path === "/spending" || route.path === "/spending/") return "spending";
  if (route.matched.some((record) => record.path === "/home")) return "home";
});
</script>

<template>
  <div class="main-layout" :class="{ 'dashboard-layout': dashboard }">
    <AppHeader :dashboard="dashboard" />
    <main class="main-region">
      <slot />
    </main>
  </div>
</template>

<style scoped>
.main-layout {
  display: grid;
  grid-template-areas: "main" "nav";
  grid-template-columns: 1fr;
  grid-template-rows: 1fr auto;
  min-height: 100dvh;
  container-type: inline-size;
  container-name: main-container;

  @media (width >= 500px) {
    grid-template-areas: "nav main";
    grid-template-columns: min-content auto;
    grid-template-rows: 1fr;
  }
}

.dashboard-layout {
  position: relative;
  grid-template-areas: "main" "nav";
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr) auto;
}

@media (min-width: 75rem) {
  .dashboard-layout {
    grid-template-areas: "nav main";
    grid-template-columns: 7rem minmax(0, 1fr);
    grid-template-rows: 1fr;
  }
}

.main-region {
  grid-area: main;
}
</style>
