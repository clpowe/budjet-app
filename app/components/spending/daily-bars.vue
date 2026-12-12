<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { barY, defineChart, ruleY } from "@tanstack/charts";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleBand } from "@tanstack/charts/scales/band";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/charts/vue";
import { formatLocalDate } from "~~/shared/utils/local-date";
import { formatCents } from "~~/shared/utils/money-cents";
import type { SpendingDay, SpendingFunding } from "../../utils/spending-ledger";

const props = defineProps<{
  days: SpendingDay[];
  funding?: SpendingFunding;
  allowance?: bigint;
  label: string;
  through?: string;
}>();
const emit = defineEmits<{ day: [date: string] }>();

const rows = computed(() =>
  props.days.map((day) => ({
    ...day,
    value: Number(props.funding ? day[props.funding] : day.total) / 100,
  })),
);
const recordedDays = computed(() => {
  const through = props.through;
  return through ? rows.value.filter((day) => day.date <= through) : rows.value;
});
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

const definition = computed(() => {
  const data = rows.value;
  const cutoff = !props.funding || props.funding === "allowance" ? props.allowance : undefined;
  const limit = Number(cutoff ?? 0n) / 100;
  const ticks = data.filter(
    (_, index) => data.length <= 7 || index % 7 === 0 || index === data.length - 1,
  );
  return defineChart(
    {
      marks: [
        barY(recordedDays.value, {
          x: "date",
          y: "value",
          key: "date",
          fill: (day) => (cutoff !== undefined && day.allowance > cutoff ? "#202020" : "#787878"),
          inset: 0.5,
        }),
        ...(limit > 0
          ? [decorative(ruleY([limit], { stroke: "#545454", strokeDasharray: "4 3" }))]
          : []),
      ],
      x: {
        scale: () =>
          scaleBand<string>()
            .domain(data.map((day) => day.date))
            .padding(0.17),
        axis: {
          ticks: {
            values: ticks.map((day) => day.date),
            format: (date) => date.slice(8).replace(/^0/, ""),
          },
        },
      },
      y: {
        scale: () =>
          scaleLinear().domain([0, Math.max(1, limit, ...data.map((day) => day.value)) * 1.12]),
        grid: true,
        axis: { ticks: { count: 3, format: (value) => money.format(value) } },
      },
      margin: { left: 68, right: 9, top: 12, bottom: 27 },
      keyboard: true,
    },
    {
      tooltip: {
        use: tooltip,
        format: ({ datum }) =>
          `${formatLocalDate(datum.date, { month: "short", day: "numeric" })} · ${money.format(datum.value)}`,
      },
    },
  );
});
</script>

<template>
  <Chart
    :definition="definition"
    :aria-label="label"
    aria-description="Use the arrow keys to explore, then press Enter to open a day."
    :height="218"
    :initial-width="560"
    :on-select="
      (point) => {
        if (point) emit('day', point.datum.date);
      }
    "
  />
  <details class="chart-values">
    <summary>Daily amounts</summary>
    <ul>
      <li v-for="day in recordedDays" :key="day.date">
        <Button type="button" @click="emit('day', day.date)">
          {{ formatLocalDate(day.date, { month: "short", day: "numeric" }) }}
          <strong>{{ formatCents(funding ? day[funding] : day.total) }}</strong>
        </Button>
      </li>
    </ul>
  </details>
</template>

<style scoped>
.chart-values {
  border-top: 1px solid #ddd;
  padding-top: 0.5rem;
}
.chart-values summary {
  width: fit-content;
}
ul {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr));
  gap: 0.35rem;
  padding: 0;
  margin: 0.5rem 0 0;
  list-style: none;
}
button {
  display: flex;
  justify-content: space-between;
  gap: 0.3rem;
  width: 100%;
  min-height: 2.5rem;
  padding: 0.4rem;
  background: #fff;
  color: inherit;
  border: 1px solid #999;
  border-radius: 0.5rem;
}
</style>
