<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import {
  Timeline,
  TimelineItem,
  TimelineMarker,
  TimelineTime,
  TimelineTitle,
} from "@ui-sdk/vue/timeline";
import type { Doc } from "@generated/dataModel";
import { formatLocalDate } from "~~/shared/utils/local-date";

const props = defineProps<{
  items: Doc<"goals">[];
  today: string;
  formatDate: (date: Date) => string;
}>();
const emit = defineEmits<{ select: [item: Doc<"goals">] }>();
const upcoming = computed(() =>
  props.items
    .flatMap((item) => {
      if (item.targetDate === undefined) return [];
      const date = props.formatDate(new Date(item.targetDate));
      return date >= props.today ? [{ item, date }] : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date)),
);
const headingId = useId();
</script>

<template>
  <section class="l-card card coming-up" :aria-labelledby="headingId">
    <h2 :id="headingId">Coming up</h2>
    <Timeline
      v-if="upcoming.length"
      class="timeline"
      orientation="horizontal"
      :loop="false"
      :aria-labelledby="headingId"
    >
      <TimelineItem v-for="{ item, date } in upcoming" :key="item._id" class="milestone">
        <TimelineTitle>
          <Button
            class="milestone-name"
            :aria-label="`View plan for ${item.name}`"
            @click="emit('select', item)"
          >
            {{ item.name }}
          </Button>
        </TimelineTitle>
        <TimelineMarker class="milestone-marker" />
        <TimelineTime :datetime="date">{{
          formatLocalDate(date, { month: "short", day: "numeric", year: "numeric" })
        }}</TimelineTime>
        <span v-if="item.status === 'idea'">Idea</span>
      </TimelineItem>
    </Timeline>
    <p v-else class="u-muted">Plans with upcoming target dates will appear here.</p>
  </section>
</template>

<style scoped>
.timeline {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(8.5rem, 1fr);
  overflow-x: auto;
  padding: 0.25rem 0.25rem 0.4rem;
}
.milestone {
  position: relative;
  display: grid;
  align-content: start;
  justify-items: start;
  gap: 0.35rem;
  padding-inline: 0.6rem;
}
.milestone::before {
  position: absolute;
  inset: 2.75rem 0 auto;
  border-top: 1px solid #bcbcbc;
  content: "";
}
.milestone-marker {
  z-index: 1;
  width: 0.75rem;
  height: 0.75rem;
  border: 2px solid white;
  border-radius: 50%;
  background: var(--color-text);
  box-shadow: 0 0 0 1px var(--color-text);
}
.milestone-name {
  min-height: 2rem;
  padding: 0;
  border: 0;
  color: inherit;
  background: none;
  font-weight: 700;
  text-align: start;
  overflow-wrap: anywhere;
}
.milestone-name:hover {
  text-decoration: underline;
}
.milestone :is(time, span) {
  font-size: 0.82rem;
  color: var(--color-muted);
}
</style>
