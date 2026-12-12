<script setup lang="ts">
import { Progress, ProgressIndicator, ProgressTrack } from "@ui-sdk/vue/progress";
import { formatCents } from "~~/shared/utils/money-cents";

defineProps<{ name: string; allocated: bigint; cost: bigint; basisPoints: number }>();
</script>

<template>
  <Progress
    :value="basisPoints / 100"
    :aria-label="`${name} funding progress`"
    :get-value-label="() => `${formatCents(allocated)} of ${formatCents(cost)} funded`"
  >
    <ProgressTrack class="track">
      <ProgressIndicator class="indicator" />
    </ProgressTrack>
  </Progress>
</template>

<style scoped>
.track {
  height: 0.5rem;
  background: var(--plan-track, #e1e1e1);
  border-radius: 1rem;
}
.indicator {
  height: 100%;
  background: var(--plan-fill, var(--color-text));
  border-radius: inherit;
}
@media (forced-colors: active) {
  .track {
    border: 1px solid CanvasText;
  }
  .indicator {
    background: Highlight;
    forced-color-adjust: none;
  }
}
</style>
