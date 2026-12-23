<script setup lang="ts">
import { defineChart, dot, lineY, ruleY } from "@tanstack/charts";
import { d3Curve } from "@tanstack/charts/d3/shape";
import { focusGroupX } from "@tanstack/charts/focus";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/charts/vue";
import { curveStepAfter } from "d3-shape";
import type { outlook } from "../../shared/utils/bills";
import { formatLocalDate } from "../../shared/utils/local-date";
import { formatCents } from "../../shared/utils/money-cents";
import { dailyBillBalances } from "../utils/bill-balances";
import { axisLabels } from "../utils/chart-options";

const props = withDefaults(
  defineProps<{
    forecast: Pick<ReturnType<typeof outlook>, "opening" | "timeline">;
    firstDay: string;
    cushion?: bigint;
  }>(),
  { cushion: () => 0n },
);

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 2,
});

const hasCushion = computed(() => props.cushion > 0n);

const days = computed(() =>
  dailyBillBalances(props.forecast, props.firstDay).map(({ date, cents }, index) => ({
    index,
    cents,
    label: formatLocalDate(date, { month: "short", day: "numeric" }),
    balance: Number(cents) / 100,
    amount: formatCents(cents),
  })),
);

// Strict "<" keeps the first day when several days tie for the lowest balance.
const lowest = computed(() => {
  let found: (typeof days.value)[number] | undefined;
  for (const row of days.value) {
    if (!found || row.cents < found.cents) found = row;
  }
  return found;
});

function toneFor(cents: bigint): "danger" | "warning" | "accent" {
  if (cents < 0n) return "danger";
  if (hasCushion.value && cents <= props.cushion) return "warning";
  return "accent";
}

const toneFill = {
  danger: "var(--text-danger)",
  warning: "var(--text-warning)",
  accent: "var(--text-accent)",
} as const;

const summary = computed(() => {
  const row = lowest.value;
  if (!row) return null;
  return {
    amount: formatCents(row.cents),
    label: row.label,
    tone: toneFor(row.cents),
  };
});

const minimumAmount = computed(() => formatCents(props.cushion));

const definition = computed(() => {
  const rows = days.value;
  const last = rows.length - 1;
  const cushion = props.cushion;
  const cushionDollars = Number(cushion) / 100;
  const withCushion = cushion > 0n;
  const balances = rows.map((row) => row.balance);
  const floors = withCushion ? [cushionDollars] : [];
  const low = Math.min(0, ...balances, ...floors);
  const high = Math.max(0, ...balances, ...floors);
  const pad = (high - low || 1) * 0.1;
  const lowRow = lowest.value;
  return defineChart(
    {
      marks: [
        decorative(
          ruleY([0], {
            stroke: low < 0 ? "var(--text-danger)" : "var(--border-default)",
            strokeWidth: 1,
          }),
        ),
        ...(withCushion
          ? [
              decorative(
                ruleY([cushionDollars], {
                  stroke: "var(--text-secondary)",
                  strokeOpacity: 1,
                  strokeWidth: 1.5,
                  strokeDasharray: "6 4",
                }),
              ),
            ]
          : []),
        decorative(
          lineY(rows, {
            x: "index",
            y: "balance",
            curve: d3Curve(curveStepAfter),
            stroke: "var(--text-accent)",
            strokeWidth: 2,
          }),
        ),
        dot(rows, {
          x: "index",
          y: "balance",
          r: 3,
          fill: "var(--text-accent)",
          fillOpacity: last === 0 ? 1 : 0,
          states: [{ when: { focus: "group" }, style: { fillOpacity: 1, r: 5 } }],
        }),
        ...(lowRow
          ? [
              decorative(
                dot([lowRow], {
                  x: "index",
                  y: "balance",
                  r: 4.5,
                  fill: toneFill[toneFor(lowRow.cents)],
                  stroke: "var(--bg-surface)",
                  strokeWidth: 2,
                }),
              ),
            ]
          : []),
      ],
      x: {
        scale: scaleLinear().domain(last ? [0, last] : [-1, 1]),
        axis: {
          line: false,
          ticks: {
            values: [...new Set([0, Math.floor(last / 2), last])],
            size: 0,
            padding: 10,
            format: (i) => rows[i]?.label ?? "",
          },
          tickLabels: axisLabels,
        },
      },
      y: {
        scale: scaleLinear().domain([low - pad, high + pad]),
        grid: true,
        axis: {
          line: false,
          ticks: { count: 4, size: 0, padding: 6, format: (value) => currency.format(value) },
          tickLabels: axisLabels,
        },
      },
      theme: {
        foreground: "var(--text-primary)",
        muted: "var(--text-muted)",
        grid: "var(--guide-line)",
      },
      margin: { top: 6, right: 22, bottom: 28, left: 54 },
      focus: focusGroupX,
      keyboard: true,
      maxFocusDistance: Number.POSITIVE_INFINITY,
    },
    {
      tooltip: {
        use: tooltip,
        anchor: "point",
        format: ({ datum }) =>
          `${datum.label} · ${datum.amount}${withCushion && datum.cents < cushion ? " · below minimum" : ""}`,
      },
    },
  );
});
</script>

<template>
  <figure class="bills-chart">
    <figcaption class="u-overline u-muted">Projected daily balance</figcaption>
    <Chart
      :key="firstDay"
      :definition="definition"
      :height="170"
      :initial-width="340"
      aria-label="Projected bills balance at the end of each day"
      aria-description="Use the left and right arrow keys to inspect daily balances."
    />
    <p v-if="summary" class="bills-chart__key u-caption u-tabular">
      <span class="bills-chart__item">
        <span
          aria-hidden="true"
          :class="['bills-chart__swatch', `bills-chart__swatch--${summary.tone}`]"
        />
        Lowest {{ summary.amount }} · {{ summary.label }}
      </span>
      <span v-if="hasCushion" class="bills-chart__item">
        <span aria-hidden="true" class="bills-chart__swatch bills-chart__swatch--minimum" />
        Minimum balance {{ minimumAmount }}
      </span>
    </p>
  </figure>
</template>

<style scoped>
@layer blocks {
  .bills-chart {
    min-width: 0;
    width: 100%;
    margin: 0;
    font-family: var(--font-mono);
  }
  .bills-chart :deep(svg) {
    stroke: none;
    stroke-width: 0;
  }
  .bills-chart :deep(text) {
    fill: var(--text-muted);
    font-family: var(--font-mono);
    stroke: none;
  }
  .bills-chart__key {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 14px;
    margin: 6px 0 0;
    color: var(--text-secondary);
  }
  .bills-chart__item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .bills-chart__swatch {
    display: inline-block;
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .bills-chart__swatch--danger {
    background: var(--text-danger);
  }
  .bills-chart__swatch--warning {
    background: var(--text-warning);
  }
  .bills-chart__swatch--accent {
    background: var(--text-accent);
  }
  .bills-chart__swatch--minimum {
    width: 14px;
    height: 0;
    border-radius: 0;
    border-top: 1.5px dashed var(--text-secondary);
  }
}
</style>
