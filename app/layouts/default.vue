<script setup lang="ts">
import AppNav from "../components/ui/app-nav.vue";
import AlertBanner from "../components/ui/alert-banner.vue";

const client = useConvexClient();
const connected = useState("connected", () => false);
const online = useOnline();

function refresh() {
  connected.value = online.value && client.connectionState().isWebSocketConnected;
}

watch(online, refresh, { immediate: true });
onScopeDispose(client.subscribeToConnectionState(refresh));
</script>

<template>
  <div class="c-shell">
    <main class="c-page">
      <AlertBanner
        v-if="!connected"
        tone="offline"
        role="status"
        title="Disconnected · Balances may be out of date. Saving is paused."
      />
      <slot />
    </main>
    <AppNav />
  </div>
</template>
