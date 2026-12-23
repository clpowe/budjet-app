<script setup lang="ts">
import { crosshair, defineChart, dot, lineY } from "@tanstack/charts";
import { focusGroupX } from "@tanstack/charts/focus";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/charts/vue";
import { computed } from "vue";
import { api } from "../../../convex/_generated/api";
import { formatLocalDate } from "../../../shared/utils/local-date";
import { formatCents } from "../../../shared/utils/money-cents";
import { axisLabels, chartTheme, formatAxisDollars, toDollars } from "../../utils/chart-options";
import { paceRows, previousMonthStart, sumByDate } from "../../utils/spending-charts";
import type { BudgetSource } from "../../utils/spending-charts";
import ChartCard from "../ui/chart-card.vue";

const props = defineProps<{
  monthStart: string;
  today: string;
  budget: BudgetSource;
  sums: Record<string, bigint>;
}>();

const previousStart = computed(() => previousMonthStart(props.monthStart));
const { data } = useConvexQuery(
  api.expenses.spendingMonth,
  computed(() => ({ start: previousStart.value })),
);

const rows = computed(() => {
  // The query keeps the old month's data while its args change.
  const loaded = data.value?.start === previousStart.value ? data.value : undefined;
  return paceRows({
    monthStart: props.monthStart,
    today: props.today,
    budget: props.budget,
    sums: props.sums,
    previousSums: loaded ? sumByDate(loaded.entries) : {},
  }).map((row) => ({
    ...row,
    budget: toDollars(row.budgetCents),
    spent: row.spentCents === null ? null : toDollars(row.spentCents),
    previous: row.previousCents === null ? null : toDollars(row.previousCents),
  }));
});

const hasPrevious = computed(() => rows.value.some((row) => row.previous !== null));
const previousName = computed(() => formatLocalDate(previousStart.value, { month: "long" }));
const meta = computed(() => formatLocalDate(props.monthStart, { month: "long", year: "numeric" }));

const summary = computed(() => {
  const row = rows.value.findLast((item) => item.spentCents !== null);
  if (!row || row.spentCents === null) return "";
  const difference = row.spentCents - row.budgetCents;
  const amount = formatCents(difference < 0n ? -difference : difference);
  if (props.monthStart.slice(0, 7) < props.today.slice(0, 7)) {
    const month = formatLocalDate(props.monthStart, { month: "long" });
    if (difference === 0n) return `Finished ${month} right on budget.`;
    return `Finished ${month} ${amount} ${difference > 0n ? "over" : "under"} budget.`;
  }
  const date = formatLocalDate(row.date, { month: "short", day: "numeric" });
  if (difference === 0n) return `Right on pace on ${date}.`;
  return `${amount} ${difference > 0n ? "over" : "under"} pace on ${date}.`;
});

const definition = computed(() => {
  const chartRows = rows.value;
  const spentRows = chartRows.filter((row) => row.spentCents !== null);
  const last = chartRows.length;
  const high = Math.max(
    0,
    ...chartRows.flatMap((row) => [row.budget, row.spent ?? 0, row.previous ?? 0]),
  );
  const previousShort = formatLocalDate(previousStart.value, { month: "short" });
  const dayLabel = (day: number) => {
    const row = chartRows[day - 1];
    return row ? formatLocalDate(row.date, { month: "short", day: "numeric" }) : "";
  };

  return defineChart(
    {
      marks: [
        ...(hasPrevious.value
          ? [
              decorative(
                lineY(chartRows, {
                  id: "pace-previous",
                  x: "day",
                  y: "previous",
                  key: "date",
                  stroke: "var(--border-inverse)",
                  strokeWidth: 1.5,
                }),
              ),
            ]
          : []),
        decorative(
          lineY(chartRows, {
            id: "pace-budget",
            x: "day",
            y: "budget",
            key: "date",
            stroke: "var(--text-secondary)",
            strokeWidth: 1.5,
            strokeDasharray: "6 4",
          }),
        ),
        decorative(
          lineY(chartRows, {
            id: "pace-spent",
            x: "day",
            y: "spent",
            key: "date",
            stroke: "var(--text-accent)",
            strokeWidth: 2,
          }),
        ),
        dot(spentRows, {
          id: "pace-points",
          x: "day",
          y: "spent",
          key: "date",
          r: 3,
          fill: "var(--text-accent)",
          // A single day draws no line, so its dot has to stay visible.
          fillOpacity: spentRows.length === 1 ? 1 : 0,
          states: [{ when: { focus: "group" }, style: { fillOpacity: 1, r: 5 } }],
        }),
        crosshair<number, number>({
          id: "pace-crosshair",
          x: { stroke: "var(--ruler-dim-line)", strokeWidth: 1, strokeDasharray: "3 3" },
          y: false,
        }),
      ],
      x: {
        scale: scaleLinear().domain([1, last]),
        axis: {
          line: false,
          ticks: {
            values: [1, Math.ceil(last / 2), last],
            size: 0,
            padding: 10,
            format: dayLabel,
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
      margin: { top: 10, right: 22, bottom: 28, left: 54 },
      focus: focusGroupX,
      focusRing: false,
      keyboard: true,
      maxFocusDistance: Number.POSITIVE_INFINITY,
    },
    {
      tooltip: {
        use: tooltip,
        anchor: "point",
        format: ({ datum }) =>
          [
            dayLabel(datum.day),
            `${formatCents(datum.spentCents ?? 0n)} spent`,
            `${formatCents(datum.budgetCents)} budget`,
            ...(datum.previousCents === null
              ? []
              : [`${previousShort} ${formatCents(datum.previousCents)}`]),
          ].join(" · "),
      },
    },
  );
});
</script>

<template>
  <ChartCard title="Spending pace" :meta="meta">
    <template #legend>
      <span class="chart-key">
        <i aria-hidden="true" data-mark="line" style="--key: var(--text-accent)"></i>Spent
      </span>
      <span class="chart-key">
        <i aria-hidden="true" data-mark="dash" style="--key: var(--text-secondary)"></i>Budget
      </span>
      <span v-if="hasPrevious" class="chart-key">
        <i aria-hidden="true" data-mark="line" style="--key: var(--border-inverse)"></i
        >{{ previousName }}
      </span>
    </template>

    <Chart
      :key="monthStart"
      :definition="definition"
      :height="200"
      :initial-width="340"
      aria-label="Running total spent this month against the running budget"
      aria-description="Use the left and right arrow keys to inspect each day."
    />

    <template #footer>
      <p v-if="summary" class="u-caption u-muted">{{ summary }}</p>
    </template>
  </ChartCard>
</template>
