<script setup lang="ts">
import { areaY, crosshair, defineChart, dot, lineY, ruleY } from "@tanstack/charts";
import { focusGroupX } from "@tanstack/charts/focus";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/charts/vue";
import { computed } from "vue";
import { formatLocalDate } from "../../../shared/utils/local-date";
import { formatCents } from "../../../shared/utils/money-cents";
import type { SavingsHistoryPoint } from "../../../shared/utils/savings";
import { axisLabels } from "../../utils/chart-options";

const props = withDefaults(
  defineProps<{
    points: readonly SavingsHistoryPoint[];
    availableCents: bigint;
    hasEntries?: boolean;
  }>(),
  {
    hasEntries: true,
  },
);

type Row = { index: number; localDate: string; label: string; balance: number };

const compactMoney = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const fullMoney = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatDay(localDate: string): string {
  return formatLocalDate(localDate, { month: "short", day: "numeric" });
}

const rows = computed<Row[]>(() =>
  props.points.map((point, index) => ({
    index,
    localDate: point.localDate,
    label: formatDay(point.localDate),
    balance: Number(point.balanceCents) / 100,
  })),
);

const showEmptyState = computed(() => {
  if (props.points.length === 0) return true;
  if (!props.hasEntries && props.points.every((point) => point.balanceCents === 0n)) return true;
  return false;
});

const latestPoint = computed(() => props.points.at(-1));

const rangeStats = computed(() => {
  if (props.points.length === 0) return null;
  let min = props.points[0]!.balanceCents;
  let max = props.points[0]!.balanceCents;
  for (const point of props.points) {
    if (point.balanceCents < min) min = point.balanceCents;
    if (point.balanceCents > max) max = point.balanceCents;
  }
  return { min, max };
});

const definition = computed(() => {
  const chartRows = rows.value;
  const balances = chartRows.map((row) => row.balance);
  const low = Math.min(0, ...balances);
  const high = Math.max(100, ...balances);
  const span = Math.max(high - low, 10);
  const paddingTop = span * 0.12;
  const lastIndex = Math.max(chartRows.length - 1, 1);
  const tickIndexes = [...new Set([0, Math.floor(lastIndex / 2), lastIndex])].filter(
    (index) => index < chartRows.length,
  );

  return defineChart(
    {
      marks: [
        decorative(
          ruleY([0], {
            id: "plan-savings-zero",
            stroke: "var(--border-default)",
            strokeWidth: 1,
          }),
        ),
        decorative(
          areaY(chartRows, {
            id: "plan-savings-area",
            x: "index",
            y1: 0,
            y2: "balance",
            key: "localDate",
            fill: "var(--bg-accent-soft)",
            fillOpacity: 0.72,
          }),
        ),
        decorative(
          lineY(chartRows, {
            id: "plan-savings-line",
            x: "index",
            y: "balance",
            key: "localDate",
            stroke: "var(--border-ink)",
            strokeWidth: 2,
          }),
        ),
        dot(chartRows, {
          id: "plan-savings-points",
          x: "index",
          y: "balance",
          key: "localDate",
          r: 3,
          fill: "var(--border-ink)",
          fillOpacity: 0,
          stroke: "var(--bg-surface)",
          strokeOpacity: 0,
          strokeWidth: 2,
          states: [{ when: { focus: "group" }, style: { fillOpacity: 1, strokeOpacity: 1, r: 5 } }],
        }),
        crosshair<number, number>({
          id: "plan-savings-crosshair",
          x: {
            stroke: "var(--ruler-dim-line)",
            strokeWidth: 1,
            strokeDasharray: "3 3",
          },
          y: false,
        }),
      ],
      x: {
        scale: scaleLinear().domain([0, lastIndex]),
        axis: {
          line: false,
          ticks: {
            values: tickIndexes,
            size: 0,
            padding: 10,
            format: (index) => chartRows[index]?.label.toUpperCase() ?? "",
          },
          tickLabels: axisLabels,
        },
      },
      y: {
        scale: scaleLinear().domain([low, high + paddingTop]),
        grid: true,
        axis: {
          line: false,
          ticks: {
            count: 4,
            size: 0,
            padding: 8,
            format: (value) => compactMoney.format(value),
          },
          tickLabels: axisLabels,
        },
      },
      theme: {
        foreground: "var(--text-primary)",
        muted: "var(--text-muted)",
        grid: "var(--guide-line)",
        palette: ["var(--border-ink)"],
      },
      focus: focusGroupX,
      focusRing: false,
      maxFocusDistance: Number.POSITIVE_INFINITY,
      keyboard: true,
      clip: true,
      margin: { top: 10, right: 16, bottom: 28, left: 56 },
    },
    {
      tooltip: {
        use: tooltip,
        anchor: "point",
        placement: ["top", "right", "left"],
        offset: 10,
        format: ({ datum }) => `${datum.label} · ${fullMoney.format(datum.balance)}`,
      },
    },
  );
});
</script>

<template>
  <section class="savings-chart c-card c-stack" aria-labelledby="plan-savings-chart-heading">
    <header class="savings-chart__header c-split">
      <h2 id="plan-savings-chart-heading" class="savings-chart__title">Savings history</h2>
      <span class="u-overline u-muted">90 DAYS · DAY END</span>
    </header>

    <div v-if="showEmptyState" class="savings-chart__empty" data-test="savings-chart-empty">
      <p class="u-caption u-muted">
        Add a deposit to start plotting your 90-day day-end savings balance.
      </p>
    </div>

    <template v-else>
      <div class="savings-chart__plot">
        <Chart
          :definition="definition"
          :height="208"
          :initial-width="460"
          aria-label="Savings pool balance at day end over the last 90 days"
          aria-description="Use the left and right arrow keys to inspect daily closing balances."
        />
      </div>

      <dl class="savings-chart__summary u-overline u-tabular">
        <div class="savings-chart__stat">
          <dt class="u-muted">LOW</dt>
          <dd>{{ rangeStats ? formatCents(rangeStats.min) : "$0.00" }}</dd>
        </div>
        <div class="savings-chart__stat">
          <dt class="u-muted">HIGH</dt>
          <dd>{{ rangeStats ? formatCents(rangeStats.max) : "$0.00" }}</dd>
        </div>
        <div class="savings-chart__stat savings-chart__stat--end">
          <dt class="u-muted">
            {{ latestPoint ? formatDay(latestPoint.localDate).toUpperCase() : "NOW" }}
          </dt>
          <dd data-test="savings-chart-latest">
            {{ formatCents(latestPoint ? latestPoint.balanceCents : availableCents) }}
          </dd>
        </div>
      </dl>
    </template>
  </section>
</template>

<style scoped>
@layer blocks {
  .savings-chart {
    --stack-space: var(--space-md);
  }

  .savings-chart__header {
    align-items: baseline;
  }

  .savings-chart__title {
    font-size: var(--text-section-title);
  }

  .savings-chart__empty {
    padding: var(--space-2xl) var(--space-lg);
    border: 1px dashed var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
    text-align: center;
  }

  .savings-chart__plot {
    width: 100%;
    min-width: 0;
    color: var(--text-primary);
    font-family: var(--font-mono);
  }

  .savings-chart__plot :deep(svg) {
    stroke: none;
    stroke-width: 0;
  }

  .savings-chart__plot :deep(text) {
    font-family: var(--font-mono);
    fill: var(--text-muted);
    stroke: none;
    stroke-width: 0;
  }

  .savings-chart__summary {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--space-sm);
    padding-top: var(--space-md);
    border-top: 1px solid var(--border-subtle);
  }

  .savings-chart__stat {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .savings-chart__stat dd {
    font-size: var(--text-caption);
    font-weight: 600;
    color: var(--text-primary);
  }

  .savings-chart__stat--end {
    text-align: right;
  }
}
</style>
