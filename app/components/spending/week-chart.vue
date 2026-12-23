<script setup lang="ts">
import { barY, defineChart, tickY } from "@tanstack/charts";
import { focusGroupX } from "@tanstack/charts/focus";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleBand } from "@tanstack/charts/scales/band";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/charts/vue";
import { computed } from "vue";
import { api } from "../../../convex/_generated/api";
import { addLocalDays, formatLocalDate } from "../../../shared/utils/local-date";
import { formatCents } from "../../../shared/utils/money-cents";
import { axisLabels, chartTheme, formatAxisDollars, toDollars } from "../../utils/chart-options";
import { sumByDate, weekRows } from "../../utils/spending-charts";
import type { BudgetSource } from "../../utils/spending-charts";
import ChartCard from "../ui/chart-card.vue";

const props = defineProps<{ today: string; budget: BudgetSource }>();

const { data, error } = useConvexQuery(
  api.expenses.listMyExpenses,
  computed(() =>
    // An empty range until the household date is known.
    props.today
      ? {
          startLocalDate: addLocalDays(props.today, -6),
          endExclusiveLocalDate: addLocalDays(props.today, 1),
        }
      : { startLocalDate: "", endExclusiveLocalDate: "" },
  ),
);

const rows = computed(() =>
  props.today
    ? weekRows(props.today, props.budget, sumByDate(data.value ?? [])).map((row) => ({
        ...row,
        spent: toDollars(row.spentCents),
        allowance: toDollars(row.budgetCents),
      }))
    : [],
);

const overDays = computed(() => rows.value.filter((row) => row.over).length);
const summary = computed(() =>
  overDays.value ? `${overDays.value} of 7 days over allowance.` : "All 7 days within allowance.",
);

const weekday = (date: string) =>
  date === props.today ? "Today" : formatLocalDate(date, { weekday: "short" });
const longDay = (date: string) =>
  formatLocalDate(date, { weekday: "short", month: "short", day: "numeric" });

const definition = computed(() => {
  const chartRows = rows.value;
  const high = Math.max(0, ...chartRows.flatMap((row) => [row.spent, row.allowance]));

  return defineChart(
    {
      marks: [
        barY(chartRows, {
          id: "week-spent",
          x: "date",
          y1: 0,
          y2: "spent",
          key: "date",
          maxThickness: 24,
          radius: 2,
          fill: (row) => (row.over ? "var(--text-danger)" : "var(--text-accent)"),
        }),
        decorative(
          tickY(chartRows, {
            id: "week-allowance",
            x: "date",
            y: "allowance",
            key: "date",
            span: 1,
            stroke: "var(--text-secondary)",
            strokeWidth: 1.5,
          }),
        ),
      ],
      x: {
        scale: scaleBand<string>()
          .domain(chartRows.map((row) => row.date))
          .padding(0.25),
        axis: {
          line: false,
          ticks: { size: 0, padding: 10, format: weekday },
          tickLabels: axisLabels,
        },
      },
      y: {
        scale: scaleLinear().domain([0, high * 1.08 || 1]),
        grid: true,
        axis: {
          line: false,
          ticks: { count: 3, size: 0, padding: 6, format: formatAxisDollars },
          tickLabels: axisLabels,
        },
      },
      theme: chartTheme,
      margin: { top: 10, right: 8, bottom: 28, left: 54 },
      focus: focusGroupX,
      keyboard: true,
      maxFocusDistance: Number.POSITIVE_INFINITY,
    },
    {
      tooltip: {
        use: tooltip,
        anchor: "point",
        format: ({ datum }) =>
          `${longDay(datum.date)} · ${formatCents(datum.spentCents)} of ${formatCents(datum.budgetCents)}`,
      },
    },
  );
});
</script>

<template>
  <ChartCard v-if="today" title="Last 7 days">
    <template v-if="data" #legend>
      <span class="chart-key">
        <i aria-hidden="true" data-mark="bar" style="--key: var(--text-accent)"></i>Within allowance
      </span>
      <span v-if="overDays" class="chart-key">
        <i aria-hidden="true" data-mark="bar" style="--key: var(--text-danger)"></i>Over allowance
      </span>
      <span class="chart-key">
        <i aria-hidden="true" data-mark="line" style="--key: var(--text-secondary)"></i>Daily
        allowance
      </span>
    </template>

    <template v-if="data">
      <Chart
        :definition="definition"
        :height="200"
        :initial-width="340"
        aria-label="Spending on each of the last 7 days against the daily allowance"
        aria-description="Use the left and right arrow keys to inspect each day."
      />
      <div class="u-visually-hidden">
        <table>
          <caption>
            Spending over the last 7 days
          </caption>
          <thead>
            <tr>
              <th scope="col">Day</th>
              <th scope="col">Spent</th>
              <th scope="col">Allowance</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.date">
              <th scope="row">{{ longDay(row.date) }}</th>
              <td>{{ formatCents(row.spentCents) }}</td>
              <td>{{ formatCents(row.budgetCents) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    <p v-else-if="error" role="alert" class="u-caption">Couldn’t load the last 7 days.</p>
    <p v-else role="status" class="u-caption u-muted">Loading the last 7 days…</p>

    <template #footer>
      <p v-if="data" class="u-caption u-muted">{{ summary }}</p>
    </template>
  </ChartCard>
</template>
