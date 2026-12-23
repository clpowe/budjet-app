<script setup lang="ts">
import type { Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { billsTone, outlook } from "../../shared/utils/bills";
import { formatCents } from "../../shared/utils/money-cents";
import { formatLocalDate, getNextMonthStart, addLocalDays } from "../../shared/utils/local-date";
import PostedEditor from "../components/posted-editor.vue";
import BillEditor from "../components/bill-editor.vue";
import PaydayEditor from "../components/payday-editor.vue";
import BillsBalanceChart from "../components/bills-balance-chart.vue";
import BillsSetup from "../components/bills-setup.vue";
import UiBlueprintFrame from "../components/ui/blueprint-frame.vue";
import UiAllowanceRuler from "../components/ui/allowance-ruler.vue";
import UiStatusBadge from "../components/ui/status-badge.vue";
import UiAlertBanner from "../components/ui/alert-banner.vue";
import UiSegmentedSwitcher from "../components/ui/segmented-switcher.vue";

useHead({ title: "Bills · the money talk" });

const { effectiveTimeZone } = useHousehold();
const today = useHouseholdToday(effectiveTimeZone);
const activity = ref(false);
const selected = ref("");
const limit = ref(50);
const attentionOpen = ref(false);

const current = computed(() => today.value.slice(0, 7) + "-01");
const start = computed(() => selected.value || current.value);
const future = computed(() => start.value > current.value);
const past = computed(() => start.value < current.value);
const end = computed(() => getNextMonthStart(start.value));
const monthTitle = computed(() => formatLocalDate(start.value, { month: "long", year: "numeric" }));
const shortMonthLabel = computed(() => formatLocalDate(start.value, { month: "long" }));

const viewTab = computed({
  get: () => (activity.value ? "activity" : "upcoming"),
  set: (value: string) => {
    activity.value = value === "activity";
  },
});

const viewOptions = computed(() => [
  { value: "upcoming", label: past.value ? "Outstanding" : "Upcoming" },
  { value: "activity", label: "Activity" },
]);

function selectMonth(date: string) {
  selected.value = date === current.value ? "" : date;
}

function moveMonth(forward: boolean) {
  selectMonth(forward ? end.value : addLocalDays(start.value, -1).slice(0, 7) + "-01");
}

const paydayEditor = ref<InstanceType<typeof PaydayEditor>>();
const postedEditor = ref<InstanceType<typeof PostedEditor>>();
const editor = ref<InstanceType<typeof BillEditor>>();

const { data, error } = useConvexQuery(
  api.bills.view,
  computed(() => ({ limit: limit.value })),
);

watch(
  data,
  (account, previous) => {
    if (account && previous === null) window.scrollTo({ top: 0, behavior: "instant" });
  },
  { flush: "post" },
);

const forecast = computed(() =>
  data.value
    ? outlook(data.value.plans, data.value.balance, today.value, start.value, data.value.funding)
    : null,
);

type PlanDoc = NonNullable<typeof data.value>["plans"][number];
type Forecast = ReturnType<typeof outlook<PlanDoc>>;
type BillTimelineRow = Extract<Forecast["timeline"][number], { kind: "bill" }>;

const visibleDeposits = computed(() =>
  future.value ? forecast.value?.deposits : forecast.value?.upcoming,
);
const nextDeposit = computed(() => visibleDeposits.value?.[0]);
const followingDeposit = computed(() => visibleDeposits.value?.[1]);

const balanceText = computed(() => (forecast.value ? formatCents(forecast.value.opening) : ""));

const rulerBills = computed(() => forecast.value?.due ?? 0n);
const rulerLimit = computed(() => {
  // Closing balance plus bills gives all funds available over the month.
  const pool = (forecast.value?.projected ?? 0n) + rulerBills.value;
  return pool > 0n ? pool : 0n;
});

const rulerTone = computed(() =>
  billsTone(forecast.value?.lowest ?? 0n, data.value?.funding.preferences.cushion ?? 0n),
);

const rulerRemainingLabel = computed(() => {
  const view = forecast.value;
  if (!view) return "";
  if (view.lowest < 0n) return `${formatCompactMoney(-view.lowest)} SHORT`;
  return `${formatCompactMoney(view.projected)} PROJECTED LEFT`;
});

const heroBadge = computed<{
  tone: "on-track" | "watch" | "over" | "payday" | "neutral";
  label: string;
}>(() => {
  const currentForecast = forecast.value;
  const account = data.value;
  if (!currentForecast || !account) return { tone: "neutral", label: "AVAILABLE" };
  if (past.value) return { tone: "neutral", label: "PAST MONTH" };
  if (rulerTone.value === "danger") return { tone: "over", label: "PROJECTED SHORTFALL" };
  if (rulerTone.value === "warning") return { tone: "watch", label: "LOW BALANCE" };
  if (future.value) return { tone: "neutral", label: "PROJECTED" };
  if (start.value === current.value && nextDeposit.value) {
    const days = daysBetween(today.value, nextDeposit.value.date);
    const dayLabel = days <= 0 ? "TODAY" : `${days}D`;
    return {
      tone: "payday",
      label: `${dayLabel} · ${dateLabel(nextDeposit.value.date).toUpperCase()}`,
    };
  }
  return { tone: "on-track", label: "AVAILABLE" };
});

const attentionBills = computed<BillTimelineRow[]>(() => {
  const currentForecast = forecast.value;
  if (!currentForecast || start.value !== current.value) return [];
  return currentForecast.timeline.filter(
    (row): row is BillTimelineRow =>
      row.kind === "bill" &&
      !row.event.preview &&
      row.event.plan.amount < 0n &&
      !!row.event.plan.date &&
      row.event.date <= today.value,
  );
});

const attentionTotal = computed(() =>
  attentionBills.value.reduce((sum, row) => sum - row.event.plan.amount, 0n),
);

const attentionSummary = computed(() => {
  const parts = attentionBills.value
    .slice(0, 3)
    .map((row) =>
      row.event.date < today.value
        ? `${row.event.plan.name} overdue`
        : `${row.event.plan.name} due today`,
    );
  const extra = attentionBills.value.length - parts.length;
  return extra > 0 ? `${parts.join(" · ")} · +${extra} more` : parts.join(" · ");
});

// Work backwards from the live balance, including when older activity isn't loaded.
const transactions = computed(() => {
  const account = data.value;
  if (!account) return [];
  let after = account.postedBalance;
  return account.activity
    .map((item) => {
      const balance = after;
      if (!item.included) after -= item.amount;
      return { ...item, balance };
    })
    .filter((item) => item.date >= start.value && item.date < end.value);
});

const pending = computed(
  () =>
    data.value?.pending.filter((item) => item.date >= start.value && item.date < end.value) ?? [],
);

const hasEarlier = computed(
  () =>
    data.value?.activity.length === limit.value &&
    (data.value.activity.at(-1)?.date ?? "") >= start.value,
);

watchEffect(() => {
  if (activity.value && hasEarlier.value && !transactions.value.length && limit.value < 1000)
    limit.value += 50;
});

const client = useConvexClient();
const connected = useState<boolean>("connected");
const settling = ref<Id<"billPending">>();
const pendingError = ref("");

function confirmPosting(id: Id<"billPending">, event: Event) {
  const form = new FormData(event.currentTarget as HTMLFormElement);
  return settle(id, String(form.get("postedOn")));
}

async function settle(id: Id<"billPending">, date: string | null) {
  if (settling.value || !connected.value) return;
  if (
    date === null &&
    !window.confirm(
      "Release this pending entry? Its amount will be removed from the available balance calculation.",
    )
  )
    return;
  pendingError.value = "";
  settling.value = id;
  try {
    await client.mutation(api.bills.settlePending, { id, postedOn: date });
  } catch {
    pendingError.value = "Couldn’t update this entry. Check the posting date and try again.";
  } finally {
    settling.value = undefined;
  }
}

function dateLabel(value: string) {
  return formatLocalDate(value, {
    month: "short",
    day: "numeric",
    year: value.slice(0, 4) !== today.value.slice(0, 4) ? "numeric" : undefined,
  });
}

function gutterParts(date: string) {
  const formatted = formatLocalDate(date, { month: "short", day: "numeric" }).toUpperCase();
  const [mon = "", day = ""] = formatted.split(" ");
  return { mon, day };
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(from + "T00:00:00Z");
  const b = Date.parse(to + "T00:00:00Z");
  return Math.round((b - a) / 86_400_000);
}

function billGutterStatus(date: string, hasDueDate: boolean): { text: string; state: string } {
  if (!hasDueDate) return { text: "PAYDAY", state: "neutral" };
  if (date < today.value) return { text: "OVERDUE", state: "overdue" };
  if (date === today.value) return { text: "TODAY", state: "today" };
  const diff = daysBetween(today.value, date);
  if (diff > 0 && diff <= 30) return { text: `IN ${diff}D`, state: "neutral" };
  return { text: "DUE", state: "neutral" };
}

function money(amount: bigint) {
  return (amount > 0n ? "+" : "") + formatCents(amount);
}

function formatCompactMoney(cents: bigint): string {
  const formatted = formatCents(cents);
  return formatted.endsWith(".00") ? formatted.slice(0, -3) : formatted;
}
</script>

<template>
  <div class="bills c-stack">
    <header v-if="error || data === undefined || data" class="bills__header c-split">
      <div class="bills__titles">
        <p class="u-overline u-muted">Cash runway · {{ monthTitle }}</p>
        <h1>Bills</h1>
      </div>
      <button
        v-if="data"
        type="button"
        class="btn bills__add"
        data-variant="primary"
        data-size="compact"
        @click="editor?.open('save')"
      >
        + Add entry
      </button>
    </header>

    <UiAlertBanner
      v-if="error"
      tone="shortfall"
      role="alert"
      title="Couldn’t load the bills account."
    />
    <p v-else-if="data === undefined" role="status" class="bills__loading u-overline u-muted">
      Loading bills…
    </p>
    <BillsSetup v-else-if="!data" />

    <template v-else-if="forecast">
      <div class="bills__controls c-stack">
        <UiSegmentedSwitcher v-model="viewTab" :options="viewOptions" aria-label="Bills view" />

        <div class="bills__toolbar">
          <div class="month-picker">
            <button
              type="button"
              class="btn month-picker__btn"
              data-variant="secondary"
              aria-label="Previous month"
              @click="moveMonth(false)"
            >
              ‹
            </button>
            <h2 aria-live="polite">{{ monthTitle }}</h2>
            <button
              type="button"
              class="btn month-picker__btn"
              data-variant="secondary"
              aria-label="Next month"
              @click="moveMonth(true)"
            >
              ›
            </button>
          </div>

          <div class="bills__toolbar-actions">
            <button
              v-if="selected"
              type="button"
              class="btn bills__util-btn"
              data-variant="ghost"
              data-size="compact"
              @click="selected = ''"
            >
              This month
            </button>
            <button
              type="button"
              class="btn bills__util-btn"
              data-variant="secondary"
              data-size="compact"
              @click="paydayEditor?.open('settings')"
            >
              Payday settings
            </button>
            <button
              type="button"
              class="btn bills__util-btn"
              data-variant="secondary"
              data-size="compact"
              @click="editor?.open('correct')"
            >
              Correct balance
            </button>
          </div>
        </div>
      </div>

      <div class="bills__grid c-ledger-grid">
        <div class="bills__rail c-stack">
          <UiBlueprintFrame as="section" strong guides class="account">
            <div class="account__inner c-stack">
              <div class="account__top c-split">
                <span class="u-overline u-muted">{{
                  future ? "Carryover from last month" : "Available balance"
                }}</span>
                <UiStatusBadge :tone="heroBadge.tone" :label="heroBadge.label" />
              </div>

              <div
                class="balance u-tabular"
                :style="{ '--characters': balanceText.length }"
                :class="{ negative: forecast.opening < 0n }"
              >
                {{ balanceText }}
              </div>

              <div v-if="start === current && forecast.payday" class="account__runway c-split">
                <div class="account__runway-copy">
                  <span class="u-overline u-secondary">
                    Before payday · {{ dateLabel(forecast.payday) }}
                  </span>
                  <small
                    >after {{ formatCents(forecast.billsBeforePayday) }} in upcoming bills</small
                  >
                </div>
                <strong
                  class="account__runway-amount u-tabular"
                  :class="{ negative: forecast.beforePayday < 0n }"
                >
                  {{ formatCents(forecast.beforePayday) }}
                </strong>
              </div>

              <div v-if="!future && data.pending.length" class="account__reconcile c-stack">
                <div class="account__metric c-split">
                  <span class="u-caption u-muted">Posted balance</span>
                  <strong class="u-tabular">{{ formatCents(data.postedBalance) }}</strong>
                </div>
                <div class="account__metric c-split">
                  <span class="u-caption u-muted">Pending ({{ data.pending.length }})</span>
                  <strong class="u-tabular">{{ money(data.balance - data.postedBalance) }}</strong>
                </div>
              </div>

              <UiAllowanceRuler
                v-if="!past"
                :spent-cents="rulerBills"
                :limit-cents="rulerLimit"
                :spent-label="`${formatCompactMoney(rulerBills)} DUE`"
                :remaining-label="rulerRemainingLabel"
                :right-scale-label="formatCompactMoney(rulerLimit)"
                :over="rulerTone === 'danger'"
                :tone="rulerTone"
                label="Bills compared to projected monthly funds"
              />

              <BillsBalanceChart
                v-if="!past"
                :forecast="forecast"
                :first-day="future ? start : today"
                :cushion="data.funding.preferences.cushion"
              />

              <template v-if="!past && nextDeposit">
                <details :key="nextDeposit.key" class="funding">
                  <summary class="funding__summary">
                    <span class="funding__title">
                      <span
                        >{{ future ? "Payday" : "Next payday" }} ·
                        {{ dateLabel(nextDeposit.date) }}</span
                      >
                      <small>Projected deposit</small>
                    </span>
                    <strong class="recommended u-tabular">
                      {{ formatCents(nextDeposit.projectedAmount) }}
                    </strong>
                    <span class="disclosure" aria-hidden="true" />
                  </summary>

                  <div class="funding__body c-stack">
                    <div class="account__metric c-split">
                      <span class="u-caption u-muted"
                        >Through {{ dateLabel(nextDeposit.until) }}</span
                      >
                      <button
                        type="button"
                        class="btn bills__inline-btn"
                        data-variant="secondary"
                        data-size="compact"
                        @click="paydayEditor?.open('move', nextDeposit)"
                      >
                        Change date
                      </button>
                    </div>
                    <div class="account__metric c-split">
                      <span class="u-caption u-muted">Bills to cover</span>
                      <strong class="u-tabular">{{ formatCents(nextDeposit.bills) }}</strong>
                    </div>
                    <div class="account__metric c-split">
                      <span class="u-caption u-muted">Balance before deposit</span>
                      <strong class="u-tabular" :class="{ negative: nextDeposit.funds < 0n }">
                        {{ formatCents(nextDeposit.funds) }}
                      </strong>
                    </div>
                    <div class="account__metric c-split">
                      <span class="u-caption u-muted">Minimum balance</span>
                      <strong class="u-tabular">{{
                        formatCents(data.funding.preferences.cushion)
                      }}</strong>
                    </div>
                    <div class="account__metric c-split">
                      <span class="u-caption u-muted">Projected low</span>
                      <strong class="u-tabular" :class="{ negative: nextDeposit.lowest < 0n }">
                        {{ formatCents(nextDeposit.lowest) }}
                      </strong>
                    </div>

                    <button
                      v-if="!future"
                      type="button"
                      class="btn"
                      data-variant="primary"
                      data-size="large"
                      @click="paydayEditor?.open('confirm', nextDeposit)"
                    >
                      Confirm deposit
                    </button>

                    <div v-if="followingDeposit" class="funding__following c-split">
                      <span class="u-caption u-muted">
                        {{ dateLabel(followingDeposit.date) }} · Projected deposit
                      </span>
                      <strong class="u-tabular">{{
                        formatCents(followingDeposit.projectedAmount)
                      }}</strong>
                    </div>
                  </div>
                </details>
              </template>

              <template v-if="!past">
                <details :key="start" class="projection">
                  <summary class="funding__summary">
                    <span>Projected month-end</span>
                    <strong class="u-tabular" :class="{ negative: forecast.projected < 0n }">
                      {{ formatCents(forecast.projected) }}
                    </strong>
                    <span class="disclosure" aria-hidden="true" />
                  </summary>
                  <div class="funding__body c-stack">
                    <div v-if="start > current" class="account__metric c-split">
                      <span class="u-caption u-muted">Projected opening</span>
                      <strong class="u-tabular">{{ formatCents(forecast.opening) }}</strong>
                    </div>
                    <div class="account__metric c-split">
                      <span class="u-caption u-muted">Scheduled bills</span>
                      <strong class="u-tabular">{{ formatCents(forecast.due) }}</strong>
                    </div>
                    <div class="account__metric c-split">
                      <span class="u-caption u-muted">Payday contributions</span>
                      <strong class="u-tabular">{{ formatCents(forecast.monthTotal) }}</strong>
                    </div>
                  </div>
                </details>

                <button
                  v-if="start === current && forecast.previousDue"
                  type="button"
                  class="btn bills__prev-due"
                  data-variant="secondary"
                  @click="selectMonth(forecast.previousDue + '-01')"
                >
                  Review outstanding entries from
                  {{
                    formatLocalDate(forecast.previousDue + "-01", {
                      month: "long",
                      year: "numeric",
                    })
                  }}
                </button>
              </template>
            </div>
          </UiBlueprintFrame>

          <UiAlertBanner
            v-if="start === current && nextDeposit && forecast.shortfall > 0n"
            tone="shortfall"
            role="alert"
            :title="`${formatCents(forecast.shortfall)} needed before ${dateLabel(nextDeposit.date)}`"
            :detail="`The projected ${formatCents(nextDeposit.projectedAmount)} deposit arrives after this gap.`"
          />

          <div
            v-for="missed in start === current ? forecast.awaiting : []"
            :key="missed.key"
            class="bills__missed c-split"
          >
            <div class="bills__missed-copy">
              <span class="u-overline u-warning">Awaiting confirmation</span>
              <strong>{{ dateLabel(missed.date) }}</strong>
            </div>
            <button
              type="button"
              class="btn"
              data-variant="secondary"
              data-size="compact"
              @click="paydayEditor?.open('confirm', missed)"
            >
              Review
            </button>
          </div>

          <UiBlueprintFrame
            v-if="attentionBills.length"
            as="section"
            compact
            class="bills-attention"
          >
            <div class="bills-attention__inner c-stack">
              <div class="bills-attention__head c-split">
                <div class="bills-attention__title-wrap">
                  <span class="bills-attention__icon" aria-hidden="true">!</span>
                  <span class="u-overline u-danger">
                    {{ attentionBills.length }}
                    {{ attentionBills.length === 1 ? "bill needs" : "bills need" }} you
                  </span>
                </div>
                <strong class="u-tabular u-danger">{{ formatCents(attentionTotal) }}</strong>
              </div>

              <p class="u-caption u-secondary">{{ attentionSummary }}</p>

              <button
                type="button"
                class="btn"
                data-variant="primary"
                data-size="large"
                :aria-expanded="attentionOpen"
                @click="attentionOpen = !attentionOpen"
              >
                {{ attentionOpen ? "Hide review list" : "Review and mark paid" }}
              </button>

              <div v-if="attentionOpen" class="bills-attention__list c-row-list">
                <div
                  v-for="row in attentionBills"
                  :key="row.event.plan._id + row.event.date"
                  class="bills-attention__item"
                >
                  <button
                    type="button"
                    class="bills-attention__edit"
                    @click="editor?.open('save', row.event.plan)"
                  >
                    <span class="bills-attention__name">{{ row.event.plan.name }}</span>
                    <UiStatusBadge
                      :tone="row.event.date < today ? 'over' : 'watch'"
                      :label="row.event.date < today ? 'OVERDUE' : 'DUE TODAY'"
                    />
                  </button>
                  <div class="bills-attention__actions">
                    <strong class="u-tabular">{{ formatCents(-row.event.plan.amount) }}</strong>
                    <button
                      type="button"
                      class="btn bills__inline-btn"
                      data-variant="secondary"
                      data-size="compact"
                      :aria-label="`Review and mark paid · ${row.event.plan.name}`"
                      @click="editor?.open('confirm', row.event.plan)"
                    >
                      Mark paid
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </UiBlueprintFrame>
        </div>

        <section v-if="!activity" class="bills__schedule c-stack" aria-label="Schedule">
          <div class="bills__section-head c-split">
            <h2>Schedule</h2>
            <p class="u-overline u-muted u-tabular">
              Left to pay in {{ shortMonthLabel }} · {{ formatCents(forecast.obligations) }}
            </p>
          </div>

          <section class="entries c-stack">
            <p v-if="!forecast.timeline.length" class="empty">No outstanding entries this month.</p>

            <template
              v-for="row in forecast.timeline"
              :key="row.kind === 'deposit' ? row.deposit.key : row.event.plan._id + row.event.date"
            >
              <article v-if="row.kind === 'deposit'" class="deposit">
                <div class="deposit__row">
                  <div class="date-gutter date-gutter--payday" aria-hidden="true">
                    <span class="date-gutter__mon">{{ gutterParts(row.deposit.date).mon }}</span>
                    <span class="date-gutter__day">{{ gutterParts(row.deposit.date).day }}</span>
                    <span class="date-gutter__tag">PAYDAY</span>
                  </div>
                  <div class="details deposit__details">
                    <span class="entry-label">
                      <strong class="entry-title"
                        >Payday · {{ dateLabel(row.deposit.date) }}</strong
                      >
                      <small class="u-mono"
                        >Pay period through {{ dateLabel(row.deposit.until) }}</small
                      >
                    </span>
                    <span class="entry-values">
                      <strong class="entry-amount positive u-tabular">{{
                        money(row.deposit.projectedAmount)
                      }}</strong>
                      <small class="u-tabular">
                        After
                        <span :class="{ negative: row.running < 0n }">{{
                          formatCents(row.running)
                        }}</span>
                      </small>
                    </span>
                  </div>
                </div>
                <div class="deposit-actions">
                  <button
                    type="button"
                    class="btn bills__inline-btn"
                    data-variant="secondary"
                    data-size="compact"
                    @click="paydayEditor?.open('move', row.deposit)"
                  >
                    Change date
                  </button>
                  <button
                    type="button"
                    class="btn bills__inline-btn"
                    data-variant="primary"
                    data-size="compact"
                    @click="paydayEditor?.open('confirm', row.deposit)"
                  >
                    Confirm deposit
                  </button>
                </div>
              </article>

              <article
                v-else
                class="entry"
                :data-state="
                  row.event.date < today && row.event.plan.date
                    ? 'overdue'
                    : row.event.date === today
                      ? 'today'
                      : undefined
                "
              >
                <div class="entry__row">
                  <div
                    class="date-gutter"
                    :class="`date-gutter--${billGutterStatus(row.event.date, !!row.event.plan.date).state}`"
                    aria-hidden="true"
                  >
                    <span class="date-gutter__mon">{{ gutterParts(row.event.date).mon }}</span>
                    <span class="date-gutter__day">{{ gutterParts(row.event.date).day }}</span>
                    <span class="date-gutter__tag">{{
                      billGutterStatus(row.event.date, !!row.event.plan.date).text
                    }}</span>
                  </div>

                  <button
                    type="button"
                    class="details"
                    :disabled="row.event.preview"
                    @click="editor?.open('save', row.event.plan)"
                  >
                    <span class="entry-label">
                      <strong class="entry-title">{{ row.event.plan.name }}</strong>
                      <small :class="{ negative: row.event.date < today && row.event.plan.date }">
                        {{
                          row.event.date < today && row.event.plan.date
                            ? "Overdue · "
                            : row.event.date === today
                              ? "Today · "
                              : ""
                        }}{{
                          row.event.plan.date
                            ? dateLabel(row.event.date)
                            : dateLabel(row.event.date) + " payday · No due date"
                        }}{{ row.event.preview ? " · Forecast" : "" }}
                      </small>
                      <small v-if="row.event.plan.frequency !== 'Never'" class="u-mono">
                        {{ row.event.plan.frequency }}
                      </small>
                      <small v-if="row.event.amount === 0n">Excluded until received</small>
                      <small v-if="row.event.plan.notes">{{ row.event.plan.notes }}</small>
                    </span>
                    <span class="entry-values">
                      <strong
                        class="entry-amount u-tabular"
                        :class="{ positive: row.event.plan.amount > 0n }"
                      >
                        {{ money(row.event.plan.amount) }}
                      </strong>
                      <small v-if="!past" class="u-tabular">
                        After
                        <span :class="{ negative: row.running < 0n }">{{
                          formatCents(row.running)
                        }}</span>
                      </small>
                    </span>
                  </button>
                </div>

                <div v-if="!row.event.preview" class="entry__footer">
                  <button
                    type="button"
                    class="btn bills__inline-btn confirm"
                    data-variant="secondary"
                    data-size="compact"
                    :aria-label="
                      (row.event.plan.amount > 0n ? 'Mark received' : 'Mark paid') +
                      ' · ' +
                      row.event.plan.name
                    "
                    @click="editor?.open('confirm', row.event.plan)"
                  >
                    {{ row.event.plan.amount > 0n ? "Mark received" : "Mark paid" }}
                  </button>
                </div>
              </article>
            </template>
          </section>
        </section>

        <div v-else class="bills__activity c-stack">
          <section v-if="pending.length" class="bills__section c-stack">
            <div class="bills__section-head c-split">
              <h2 class="list-title">Pending</h2>
              <UiStatusBadge tone="watch" :label="`${pending.length} PENDING`" />
            </div>
            <p class="u-caption u-muted">Already reflected in your available balance.</p>

            <section class="entries c-stack activity-list">
              <details v-for="item in pending" :key="item.id" class="pending-card">
                <summary class="details pending-card__summary">
                  <span class="entry-label">
                    <strong class="entry-title">{{ item.name }}</strong>
                    <small class="u-mono">{{ dateLabel(item.date) }}</small>
                  </span>
                  <strong class="entry-amount u-tabular" :class="{ positive: item.amount > 0n }">
                    {{ money(item.amount) }}
                  </strong>
                  <span class="disclosure" aria-hidden="true" />
                </summary>
                <form
                  class="pending-card__form c-stack"
                  @submit.prevent="confirmPosting(item.id, $event)"
                >
                  <label class="c-field">
                    <span>Posting date</span>
                    <input type="date" name="postedOn" :value="today" :max="today" required />
                  </label>
                  <div class="pending-card__actions c-split">
                    <button
                      type="button"
                      class="btn"
                      data-variant="secondary"
                      :disabled="!!settling || !connected"
                      @click="settle(item.id, null)"
                    >
                      Release
                    </button>
                    <button class="btn" data-variant="primary" :disabled="!!settling || !connected">
                      Mark posted
                    </button>
                  </div>
                  <p v-if="settling === item.id" role="status" class="u-caption u-muted">Saving…</p>
                </form>
              </details>
              <p v-if="pendingError" role="alert" class="bills__error">{{ pendingError }}</p>
            </section>
          </section>

          <section class="bills__section c-stack">
            <div class="bills__section-head c-split">
              <h2 class="list-title">Posted</h2>
              <span class="u-overline u-muted u-tabular">
                {{ transactions.length }}
                {{ transactions.length === 1 ? "entry" : "entries" }}
              </span>
            </div>

            <section class="entries c-stack activity-list">
              <p v-if="!transactions.length" class="empty">
                {{
                  hasEarlier
                    ? limit < 1000
                      ? "Loading activity…"
                      : "Older activity unavailable."
                    : "No posted entries this month."
                }}
              </p>

              <button
                v-for="item in transactions"
                :key="item._id"
                type="button"
                class="details posted"
                aria-haspopup="dialog"
                @click="postedEditor?.open(item)"
              >
                <span class="entry-label">
                  <strong class="entry-title">{{ item.name }}</strong>
                  <small class="u-mono">
                    {{ dateLabel(item.date) }}{{ item.included ? " · In opening balance" : "" }}
                  </small>
                  <small v-if="item.notes">{{ item.notes }}</small>
                </span>
                <span class="entry-values">
                  <strong class="entry-amount u-tabular" :class="{ positive: item.amount > 0n }">
                    {{ item.included ? formatCents(-item.amount) : money(item.amount) }}
                  </strong>
                  <small v-if="!item.included" class="u-tabular">
                    After
                    <span :class="{ negative: item.balance < 0n }">{{
                      formatCents(item.balance)
                    }}</span>
                  </small>
                </span>
                <span class="edit-label u-overline">Edit</span>
                <span class="date-gutter date-gutter--posted" aria-hidden="true">
                  <span class="date-gutter__mon">{{ gutterParts(item.date).mon }}</span>
                  <span class="date-gutter__day">{{ gutterParts(item.date).day }}</span>
                </span>
              </button>

              <button
                v-if="hasEarlier && limit < 1000 && transactions.length"
                type="button"
                class="btn show-earlier"
                data-variant="secondary"
                @click="limit += 50"
              >
                Show earlier activity
              </button>
            </section>
          </section>
        </div>
      </div>

      <PostedEditor
        ref="postedEditor"
        :today="today"
        @saved="selectMonth($event.slice(0, 7) + '-01')"
      />
      <PaydayEditor ref="paydayEditor" :settings="data.funding.preferences" :today="today" />
      <BillEditor
        ref="editor"
        :balance="data.balance"
        :today="today"
        :default-date="selected || today"
      />
    </template>
  </div>
</template>

<style scoped>
@layer blocks {
  .bills {
    --stack-space: var(--space-lg);
    container-type: inline-size;
    overflow-wrap: anywhere;
  }

  .bills__header {
    align-items: flex-end;
    flex-wrap: wrap;
    gap: var(--space-sm) var(--space-md);
  }

  .bills__titles {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .bills__add {
    min-height: 44px;
    padding-inline: var(--space-lg);
  }

  .bills__loading {
    padding: var(--space-xl) 0;
  }

  .bills__controls {
    --stack-space: var(--space-sm);
  }

  .bills__toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm) var(--space-md);
  }

  .month-picker {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    min-width: 0;
  }

  .month-picker h2 {
    min-width: 0;
    text-align: center;
    white-space: nowrap;
    font-size: var(--text-section-title);
    padding-inline: var(--space-xs);
  }

  .month-picker__btn {
    flex: 0 0 44px;
    width: 44px;
    min-height: 44px;
    padding: 0;
    font-size: 1.375rem;
    line-height: 1;
  }

  .bills__toolbar-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs);
  }

  .bills__util-btn,
  .bills__inline-btn {
    min-height: 44px;
  }

  .bills__grid {
    --grid-cols: minmax(0, 1fr) minmax(0, 1.15fr);
  }

  .bills__rail {
    --stack-space: var(--space-md);
  }

  .account {
    container-type: inline-size;
  }

  .account__inner {
    --stack-space: var(--space-md);
  }

  .account__top {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-sm);
  }

  .balance {
    font-family: var(--font-display);
    font-weight: 700;
    letter-spacing: -0.04em;
    line-height: 1.05;
    white-space: nowrap;
    font-size: clamp(16px, min(13cqi, calc(135cqi / max(var(--characters, 6), 6))), 3.5rem);
    color: var(--text-primary);
  }

  .account__runway {
    padding-block: var(--space-sm);
    border-top: 1px dashed var(--border-default);
    border-bottom: 1px dashed var(--border-default);
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .account__runway-copy {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .account__runway-amount {
    font-family: var(--font-mono);
    font-size: 1.125rem;
    font-weight: 700;
    white-space: nowrap;
  }

  .account__reconcile {
    --stack-space: var(--space-xs);
    padding-bottom: var(--space-xs);
  }

  .account__metric {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .account__metric strong {
    font-family: var(--font-mono);
    font-size: var(--text-body);
  }

  .funding,
  .projection {
    border-top: 1px solid var(--border-subtle);
  }

  .funding__summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-xs) var(--space-sm);
    min-height: 44px;
    padding-block: var(--space-sm);
    font-size: var(--text-body-strong);
    color: var(--text-primary);
  }

  .funding__summary::-webkit-details-marker {
    display: none;
  }

  .funding__title {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .funding__title small {
    font-family: var(--font-mono);
    font-size: var(--text-overline);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .recommended {
    margin-inline-start: auto;
    font-family: var(--font-mono);
    font-size: var(--text-card-title);
    color: var(--text-payday);
    white-space: nowrap;
  }

  .projection .funding__summary > strong {
    margin-inline-start: auto;
    font-family: var(--font-mono);
    white-space: nowrap;
  }

  .disclosure {
    flex-shrink: 0;
    width: 7px;
    height: 7px;
    border-top: 1.5px solid var(--text-muted);
    border-right: 1.5px solid var(--text-muted);
    transform: rotate(45deg);
    transition: transform 120ms ease;
  }

  details[open] > summary > .disclosure {
    transform: rotate(135deg);
  }

  .funding__body {
    --stack-space: var(--space-sm);
    padding: var(--space-sm) 0 var(--space-xs);
    border-top: 1px dashed var(--border-subtle);
  }

  .funding__following {
    padding-top: var(--space-sm);
    border-top: 1px solid var(--border-subtle);
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .bills__prev-due {
    width: 100%;
    white-space: normal;
    text-align: center;
    padding-block: var(--space-sm);
  }

  .bills__missed {
    padding: var(--space-md) var(--space-lg);
    border: 1px solid var(--border-warning);
    border-radius: var(--radius-md);
    background-color: var(--bg-warning-soft);
  }

  .bills__missed-copy {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .bills-attention__inner {
    --stack-space: var(--space-sm);
  }

  .bills-attention__head {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .bills-attention__title-wrap {
    display: inline-flex;
    align-items: center;
    gap: var(--space-sm);
  }

  .bills-attention__icon {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background-color: var(--bg-danger-soft);
    border: 1px solid var(--border-danger);
    color: var(--text-danger);
    font-family: var(--font-mono);
    font-size: var(--text-caption);
    font-weight: 700;
    line-height: 1;
    flex-shrink: 0;
  }

  .bills-attention__list {
    margin-top: var(--space-xs);
  }

  .bills-attention__item {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
    padding-block: var(--space-sm);
  }

  .bills-attention__edit {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-sm);
    min-height: 44px;
    padding: 0;
    background: transparent;
    border: 0;
    color: var(--text-primary);
    text-align: start;
  }

  .bills-attention__name {
    font-weight: 600;
    font-size: var(--text-body);
  }

  .bills-attention__actions {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    margin-inline-start: auto;
  }

  .bills__schedule,
  .bills__activity,
  .bills__section {
    --stack-space: var(--space-md);
    min-width: 0;
  }

  .bills__section-head {
    flex-wrap: wrap;
    gap: var(--space-xs) var(--space-md);
  }

  .entries {
    --stack-space: var(--space-sm);
    min-width: 0;
  }

  .empty {
    padding: var(--space-2xl) var(--space-lg);
    text-align: center;
    border: 1px dashed var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-surface);
    color: var(--text-muted);
    font-size: var(--text-body);
  }

  .entry,
  .deposit,
  .pending-card {
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-card);
    min-width: 0;
  }

  .entry[data-state="overdue"] {
    border-color: var(--border-danger);
  }

  .entry[data-state="today"] {
    border-color: var(--border-ink);
  }

  .deposit {
    border-color: var(--border-payday);
    background-color: var(--bg-payday-soft);
  }

  .entry__row,
  .deposit__row {
    display: grid;
    grid-template-columns: 64px minmax(0, 1fr);
    align-items: stretch;
  }

  .date-gutter {
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 1px;
    padding: var(--space-sm) var(--space-xs);
    border-right: 1px solid var(--border-subtle);
    font-family: var(--font-mono);
    line-height: 1.1;
    text-align: center;
    flex-shrink: 0;
  }

  .date-gutter--payday {
    border-right-color: var(--border-payday);
    color: var(--text-payday);
  }

  .date-gutter--overdue {
    background-color: var(--bg-danger-soft);
    border-right-color: var(--border-danger);
    color: var(--text-danger);
  }

  .date-gutter--today {
    background-color: var(--bg-accent-soft);
    color: var(--text-accent);
  }

  .date-gutter__mon {
    font-size: 0.625rem;
    font-weight: 500;
    letter-spacing: 0.08em;
  }

  .date-gutter__day {
    font-size: 1.0625rem;
    font-weight: 700;
    letter-spacing: -0.02em;
  }

  .date-gutter__tag {
    font-size: 0.5625rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    opacity: 0.9;
  }

  .details {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--space-sm) var(--space-md);
    width: 100%;
    padding: var(--space-md) var(--space-lg);
    background: transparent;
    border: 0;
    text-align: start;
    color: var(--text-primary);
    min-width: 0;
  }

  .details:disabled {
    opacity: 1;
    cursor: default;
  }

  @media (hover: hover) {
    button.details:not(:disabled):hover,
    summary.details:hover {
      background-color: var(--bg-subtle);
    }
  }

  .entry-label,
  .entry-values {
    display: grid;
    gap: 2px;
    min-width: 0;
  }

  .entry-values {
    text-align: end;
    white-space: nowrap;
  }

  .entry-title {
    font-size: var(--text-card-title);
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.25;
  }

  .entry-amount {
    font-family: var(--font-mono);
    font-size: var(--text-card-title);
    font-weight: 700;
    color: var(--text-primary);
  }

  .entry__footer,
  .deposit-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--space-sm);
    padding: var(--space-sm) var(--space-md);
    border-top: 1px solid var(--border-subtle);
  }

  .deposit-actions {
    justify-content: space-between;
    border-top-color: var(--border-payday);
  }

  .pending-card__summary {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: center;
    gap: var(--space-md);
    min-height: 52px;
    list-style: none;
  }

  .pending-card__summary::-webkit-details-marker {
    display: none;
  }

  .pending-card__form {
    --stack-space: var(--space-md);
    padding: var(--space-md) var(--space-lg) var(--space-lg);
    border-top: 1px dashed var(--border-default);
  }

  .pending-card__actions {
    flex-wrap: wrap;
    gap: var(--space-sm);
  }

  .pending-card__actions > .btn {
    flex: 1 1 120px;
  }

  .posted {
    display: grid;
    grid-template-columns: 56px minmax(0, 1fr) auto;
    grid-template-areas:
      "gutter label values"
      "gutter label edit";
    align-items: center;
    gap: 2px var(--space-md);
    padding: 0 var(--space-md) 0 0;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-card);
  }

  .posted .date-gutter--posted {
    grid-area: gutter;
    align-self: stretch;
    border-right: 1px solid var(--border-subtle);
    color: var(--text-secondary);
  }

  .posted .entry-label {
    grid-area: label;
    padding-block: var(--space-md);
  }

  .posted .entry-values {
    grid-area: values;
    padding-top: var(--space-md);
  }

  .posted .edit-label {
    grid-area: edit;
    justify-self: end;
    padding-bottom: var(--space-md);
    color: var(--text-accent);
    font-size: 0.625rem;
  }

  .show-earlier {
    width: 100%;
  }

  .negative {
    color: var(--text-danger);
  }

  .positive {
    color: var(--text-payday);
  }

  .bills__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-body);
  }

  @container (width < 22rem) {
    .bills__toolbar {
      flex-direction: column;
      align-items: stretch;
    }

    .month-picker {
      display: grid;
      grid-template-columns: 44px minmax(0, 1fr) 44px;
      width: 100%;
    }

    .month-picker h2 {
      overflow-wrap: normal;
      white-space: nowrap;
    }

    .bills__toolbar-actions {
      width: 100%;
    }

    .bills__util-btn {
      flex: 1 1 auto;
      white-space: normal;
      text-align: center;
      line-height: 1.2;
      padding-block: var(--space-xs);
    }

    .entry__row,
    .deposit__row {
      grid-template-columns: minmax(0, 1fr);
    }

    .date-gutter {
      display: flex;
      justify-content: flex-start;
      gap: var(--space-sm);
      padding: var(--space-xs) var(--space-md);
      border-right: 0;
      border-bottom: 1px solid var(--border-subtle);
    }

    .date-gutter--payday {
      border-bottom-color: var(--border-payday);
    }

    .date-gutter--overdue {
      border-bottom-color: var(--border-danger);
    }

    .details {
      grid-template-columns: minmax(0, 1fr);
      gap: var(--space-xs);
    }

    .entry-values {
      text-align: start;
    }

    .posted {
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas:
        "gutter"
        "label"
        "values"
        "edit";
      padding: 0;
    }

    .posted .date-gutter--posted {
      border-right: 0;
      border-bottom: 1px solid var(--border-subtle);
    }

    .posted .entry-label,
    .posted .entry-values,
    .posted .edit-label {
      padding-inline: var(--space-md);
    }

    .posted .entry-label {
      padding-block: var(--space-sm) 0;
    }

    .posted .entry-values {
      padding-top: var(--space-xs);
    }

    .posted .edit-label {
      justify-self: start;
      padding-bottom: var(--space-sm);
    }
  }

  @container (width < 15rem) {
    .month-picker {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: var(--space-xs);
    }

    .month-picker h2 {
      grid-column: 1 / -1;
      order: -1;
      font-size: clamp(16px, 8.5cqi, 1.25rem);
    }

    .month-picker__btn {
      width: 100%;
    }

    .funding__title {
      flex-basis: 100%;
    }

    .recommended,
    .projection .funding__summary > strong {
      margin-inline-start: 0;
    }

    .bills__add {
      white-space: normal;
      text-align: center;
    }
  }
}
</style>
