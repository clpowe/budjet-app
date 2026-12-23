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
import { formatLocalDate } from "../../../shared/utils/local-date";
import { formatCents } from "../../../shared/utils/money-cents";
import { axisLabels, chartTheme, formatAxisDollars, toDollars } from "../../utils/chart-options";
import { monthRows } from "../../utils/spending-charts";
import type { BudgetSource } from "../../utils/spending-charts";
import ChartCard from "../ui/chart-card.vue";

const props = defineProps<{ today: string; budget: BudgetSource }>();

const { data, error } = useConvexQuery(
  api.expenses.spendingByMonth,
  computed(() => ({
    // The server rejects an empty date, so ask for a harmless month until today is known.
    end: props.today ? `${props.today.slice(0, 7)}-01` : "1970-01-01",
    months: 12,
  })),
);

const rows = computed(() =>
  monthRows(data.value ?? [], props.today, props.budget).map((row) => ({
    ...row,
    spent: toDollars(row.spentCents),
    monthBudget: toDollars(row.budgetCents),
  })),
);

const hasComparison = computed(() => rows.value.length >= 2);
const hasOver = computed(() => rows.value.some((row) => row.over));
const current = computed(() => rows.value.find((row) => row.inProgress));

const longMonth = (start: string) => formatLocalDate(start, { month: "short", year: "numeric" });

const definition = computed(() => {
  const chartRows = rows.value;
  const high = Math.max(0, ...chartRows.flatMap((row) => [row.spent, row.monthBudget]));

  return defineChart(
    {
      marks: [
        barY(chartRows, {
          id: "months-spent",
          x: "start",
          y1: 0,
          y2: "spent",
          key: "start",
          maxThickness: 24,
          radius: 2,
          fill: (row) => (row.over ? "var(--text-danger)" : "var(--text-accent)"),
        }),
        decorative(
          tickY(chartRows, {
            id: "months-budget",
            x: "start",
            y: "monthBudget",
            key: "start",
            span: 1,
            stroke: "var(--text-secondary)",
            strokeWidth: 1.5,
          }),
        ),
      ],
      x: {
        scale: scaleBand<string>()
          .domain(chartRows.map((row) => row.start))
          .padding(0.25),
        axis: {
          line: false,
          ticks: {
            size: 0,
            padding: 10,
            format: (start) => chartRows.find((row) => row.start === start)?.label ?? "",
          },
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
          `${longMonth(datum.start)} · ${formatCents(datum.spentCents)} of ${formatCents(datum.budgetCents)}${datum.inProgress ? " · so far" : ""}`,
      },
    },
  );
});
</script>

<template>
  <ChartCard title="Month by month">
    <template v-if="hasComparison" #legend>
      <span class="chart-key">
        <i aria-hidden="true" data-mark="bar" style="--key: var(--text-accent)"></i>Within budget
      </span>
      <span v-if="hasOver" class="chart-key">
        <i aria-hidden="true" data-mark="bar" style="--key: var(--text-danger)"></i>Over budget
      </span>
      <span class="chart-key">
        <i aria-hidden="true" data-mark="line" style="--key: var(--text-secondary)"></i>Monthly
        budget
      </span>
    </template>

    <template v-if="hasComparison">
      <Chart
        :definition="definition"
        :height="200"
        :initial-width="340"
        aria-label="Total spending in each month against that month’s budget"
        aria-description="Use the left and right arrow keys to inspect each month."
      />
      <div class="u-visually-hidden">
        <table>
          <caption>
            Spending month by month
          </caption>
          <thead>
            <tr>
              <th scope="col">Month</th>
              <th scope="col">Spent</th>
              <th scope="col">Budget</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in rows" :key="row.start">
              <th scope="row">{{ longMonth(row.start) }}</th>
              <td>{{ formatCents(row.spentCents) }}{{ row.inProgress ? " so far" : "" }}</td>
              <td>{{ formatCents(row.budgetCents) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    <p v-else-if="error" role="alert" class="u-caption">Couldn’t load your months.</p>
    <p v-else-if="!data" role="status" class="u-caption u-muted">Loading your months…</p>
    <p v-else class="u-caption u-muted">
      Your month comparison starts after a second month of spending.
    </p>

    <template #footer>
      <p v-if="hasComparison && current" class="u-caption u-muted">
        {{ formatLocalDate(current.start, { month: "long" }) }} is still in progress.
      </p>
    </template>
  </ChartCard>
</template>
