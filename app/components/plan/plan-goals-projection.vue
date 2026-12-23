<script setup lang="ts">
import { defineChart, dot, lineY, text, type ChartPoint } from "@tanstack/charts";
import { focusGroupX } from "@tanstack/charts/focus";
import { decorative } from "@tanstack/charts/mark/decorative";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { tooltip } from "@tanstack/charts/tooltip";
import { Chart } from "@tanstack/charts/vue";
import { computed } from "vue";
import { addLocalDays, formatLocalDate } from "../../../shared/utils/local-date";
import { formatCents } from "../../../shared/utils/money-cents";
import {
  formatCompactMoney,
  formatRankTag,
  timestampToLocalDate,
  type ActiveGoal,
  type SavingsEntry,
} from "../../composables/use-plan";
import { axisLabels, chartTheme, formatAxisDollars, toDollars } from "../../utils/chart-options";
import { projectGoals, savingsPace } from "../../utils/goal-projection";
import UiChartCard from "../ui/chart-card.vue";

const MAX_ROWS = 6;

const props = defineProps<{
  /** Active goals in queue order. */
  goals: readonly ActiveGoal[];
  availableCents: bigint;
  entries: readonly SavingsEntry[];
  /** True when older savings entries exist that were not loaded. */
  truncated?: boolean;
  today: string;
  timeZone: string;
}>();

function shortDate(localDate: string): string {
  const sameYear = localDate.slice(0, 4) === props.today.slice(0, 4);
  return formatLocalDate(localDate, {
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  });
}

const pace = computed(() =>
  savingsPace({ entries: props.entries, today: props.today, truncated: props.truncated }),
);

const projected = computed(() =>
  projectGoals({
    goals: props.goals,
    availableCents: props.availableCents,
    pace: pace.value,
    today: props.today,
  }),
);

const stalled = computed(() => pace.value.netCents <= 0n);
const hiddenCount = computed(() => Math.max(0, projected.value.length - MAX_ROWS));

const rows = computed(() =>
  projected.value.slice(0, MAX_ROWS).map((row) => {
    const target =
      row.goal.targetDate === undefined
        ? null
        : timestampToLocalDate(row.goal.targetDate, props.timeZone);
    return {
      ...row,
      rank: formatRankTag(row.goal.queuePosition),
      readyLabel: row.readyDate === null ? null : shortDate(row.readyDate),
      targetLabel: target === null ? null : shortDate(target).toUpperCase(),
      afterTarget: target !== null && (row.readyDate === null || row.readyDate > target),
    };
  }),
);

const monthlyLabel = computed(() => {
  const monthly = (pace.value.netCents * 30n) / BigInt(pace.value.days);
  return formatCompactMoney(((monthly + 50n) / 100n) * 100n);
});

const definition = computed(() => {
  const points = rows.value.flatMap((row) =>
    row.days === null
      ? []
      : [
          {
            id: row.goal._id,
            days: row.days,
            dollars: toDollars(row.totalCents),
            rank: row.rank,
            summary: `${row.rank} ${row.goal.name} · about ${row.readyLabel} · ${formatCents(row.totalCents)} saved in total`,
          },
        ],
  );
  const last = points.at(-1);
  if (stalled.value || !last) return null;

  const maxDays = Math.max(1, last.days);
  // The list carries every value, so crowded labels can be dropped.
  let labelledDays = Number.NEGATIVE_INFINITY;
  const labels = points.filter((point) => {
    if (point.days - labelledDays < maxDays * 0.06) return false;
    labelledDays = point.days;
    return true;
  });
  const line = [{ days: 0, dollars: toDollars(props.availableCents) }, last];
  const today = props.today;
  // The tooltip's datum type spans every mark, including the decorative line's start.
  const summarize = (
    focused: readonly ChartPoint<(typeof points)[number] | (typeof line)[number]>[],
  ) => focused.flatMap(({ datum }) => ("summary" in datum ? [datum.summary] : [])).join("\n");

  return defineChart(
    {
      marks: [
        decorative(
          lineY(line, {
            x: "days",
            y: "dollars",
            stroke: "var(--text-accent)",
            strokeWidth: 2,
            strokeDasharray: "6 4",
          }),
        ),
        dot(points, {
          x: "days",
          y: "dollars",
          key: "id",
          r: 4.5,
          fill: "var(--text-accent)",
          stroke: "var(--bg-surface)",
          strokeWidth: 2,
          states: [{ when: { focus: "group" }, style: { r: 6.5 } }],
        }),
        decorative(
          text(labels, {
            id: "ranks",
            x: "days",
            y: "dollars",
            text: "rank",
            key: "id",
            dy: -12,
            fill: "var(--text-secondary)",
            fontSize: 10,
          }),
        ),
      ],
      x: {
        scale: scaleLinear().domain([0, maxDays]),
        axis: {
          line: false,
          ticks: {
            values: [...new Set([0, Math.floor(maxDays / 2), maxDays])],
            size: 0,
            padding: 10,
            format: (day: number) => (day === 0 ? "Today" : shortDate(addLocalDays(today, day))),
          },
          tickLabels: axisLabels,
        },
      },
      y: {
        scale: scaleLinear().domain([0, last.dollars * 1.1]),
        grid: true,
        axis: {
          line: false,
          ticks: { count: 4, size: 0, padding: 6, format: formatAxisDollars },
          tickLabels: axisLabels,
        },
      },
      theme: chartTheme,
      margin: { top: 14, right: 36, bottom: 28, left: 48 },
      focus: focusGroupX,
      keyboard: true,
      maxFocusDistance: Number.POSITIVE_INFINITY,
    },
    {
      tooltip: {
        use: tooltip,
        anchor: "point",
        format: (point) => summarize([point]),
        formatGroup: summarize,
      },
    },
  );
});
</script>

<template>
  <UiChartCard v-if="rows.length > 0" title="When you can buy" meta="ESTIMATE">
    <p v-if="stalled" class="projection__note u-caption u-muted">
      Add to your savings regularly and estimated dates will appear here.
    </p>

    <div v-else class="projection">
      <div v-if="definition" class="projection__plot">
        <Chart
          :definition="definition"
          :height="200"
          :initial-width="340"
          aria-label="Projected savings and the estimated date each queued goal becomes affordable"
          aria-description="Dashed estimate from today. Use the left and right arrow keys to inspect each goal; the list below has the same dates."
        />
      </div>

      <ol class="projection__list">
        <li v-for="row in rows" :key="row.goal._id" class="projection__row">
          <span class="projection__rank u-overline u-muted u-tabular">{{ row.rank }}</span>
          <NuxtLink :to="`/plan/${row.goal._id}`" class="projection__name u-truncate">
            {{ row.goal.name }}
          </NuxtLink>
          <span class="projection__date u-tabular">
            {{ row.readyLabel ? `~ ${row.readyLabel}` : "Over 2 years" }}
          </span>
          <span v-if="row.targetLabel" class="projection__target u-overline u-muted u-tabular">
            TARGET {{ row.targetLabel }}
            <span v-if="row.afterTarget" class="projection__late">· AFTER TARGET</span>
          </span>
        </li>
      </ol>

      <p v-if="hiddenCount > 0" class="projection__more u-caption u-muted">
        +{{ hiddenCount }} more in your queue
      </p>
    </div>

    <template v-if="!stalled && definition" #legend>
      <span class="chart-key">
        <i aria-hidden="true" data-mark="dash" :style="{ '--key': 'var(--text-accent)' }" />
        Projected savings
      </span>
    </template>

    <template v-if="!stalled" #footer>
      <p class="projection__note u-caption u-muted">
        Based on about {{ monthlyLabel }} a month added over the last {{ pace.days }} days. Assumes
        you buy in queue order.
      </p>
    </template>
  </UiChartCard>
</template>

<style scoped>
@layer blocks {
  .projection {
    display: grid;
    gap: var(--space-sm);
    min-width: 0;
  }

  .projection__plot {
    min-width: 0;
  }

  /* The card mutes all plot text; rank labels stay one step stronger. */
  .projection__plot :deep([data-ts-key="ranks"] text) {
    fill: var(--text-secondary);
  }

  .projection__list {
    list-style: none;
    display: grid;
    padding: 0;
    font-family: var(--font-body);
  }

  .projection__row {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    column-gap: var(--space-sm);
    padding-block: 2px;
  }

  .projection__row + .projection__row {
    border-top: 1px solid var(--border-subtle);
  }

  .projection__rank {
    font-size: 0.625rem;
  }

  .projection__name {
    min-width: 0;
    min-height: 44px;
    line-height: 44px;
    font-size: var(--text-caption);
    font-weight: 600;
    color: var(--text-primary);
  }

  .projection__date {
    justify-self: end;
    font-size: var(--text-caption);
    color: var(--text-primary);
  }

  .projection__target {
    grid-column: 2 / -1;
    padding-bottom: var(--space-xs);
    font-size: 0.625rem;
  }

  .projection__late {
    color: var(--text-warning);
    white-space: nowrap;
  }

  .projection__note,
  .projection__more {
    margin: 0;
    font-family: var(--font-body);
  }
}
</style>
