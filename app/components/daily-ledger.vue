<script setup lang="ts">
import type { ComponentPublicInstance } from "vue";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";
import MonthlyOverview from "./monthly-overview.vue";
import BlueprintFrame from "./ui/blueprint-frame.vue";
import AllowanceRuler from "./ui/allowance-ruler.vue";
import StatusBadge from "./ui/status-badge.vue";
import AlertBanner from "./ui/alert-banner.vue";
import HouseholdAvatars from "./ui/household-avatars.vue";
import AppSheet from "./ui/app-sheet.vue";
import PaceChart from "./spending/pace-chart.vue";
import WeekChart from "./spending/week-chart.vue";
import MonthsChart from "./spending/months-chart.vue";
import { dailyBudgetOn } from "../utils/spending-charts";
import {
  formatLocalDate,
  getNextMonthStart,
  addLocalDays,
  LOCAL_DATE_PATTERN,
} from "../../shared/utils/local-date";
import { formatCents } from "../../shared/utils/money-cents";

const props = defineProps<{ history?: boolean }>();

const { household, members, effectiveTimeZone } = useHousehold();
const client = useConvexClient();
const connected = useState<boolean>("connected");
const today = useHouseholdToday(effectiveTimeZone);
const selected = ref("");

if (props.history) {
  const route = useRoute();
  watch(
    () => route.query.date,
    (value) => {
      selected.value = "";
      if (typeof value !== "string" || !LOCAL_DATE_PATTERN.test(value) || value > today.value)
        return;
      try {
        selected.value = addLocalDays(value, 0);
      } catch {
        // Invalid calendar dates in a shared link fall back to today.
      }
    },
    { immediate: true },
  );
}

const day = computed(() => selected.value || today.value);
const first = computed(() => `${day.value.slice(0, 7)}-01`);
const next = computed(() => getNextMonthStart(first.value));

function moveMonth(forward: boolean) {
  selected.value = forward ? next.value : addLocalDays(first.value, -1);
}

const days = computed(() =>
  Array.from({ length: Number(addLocalDays(next.value, -1).slice(-2)) }, (_, i) =>
    addLocalDays(first.value, i),
  ),
);

const { data, error } = useConvexQuery(
  api.expenses.spendingMonth,
  computed(() => ({ start: first.value })),
);

const loaded = computed(() => household.value && data.value?.start === first.value);

const entries = computed(
  () => data.value?.entries.filter((row) => row.localDate === day.value) ?? [],
);

const totals = computed(() => {
  const sums: Record<string, bigint> = {};
  let month = 0n;
  for (const row of data.value?.entries ?? []) {
    sums[row.localDate] = (sums[row.localDate] ?? 0n) + row.amountCents;
    month += row.amountCents;
  }
  return { month, sums };
});

function limit(targetDate: string) {
  return household.value ? dailyBudgetOn(household.value, targetDate) : 0n;
}

const currentLimit = computed(() => limit(day.value));
const spent = computed(() => totals.value.sums[day.value] ?? 0n);

function formatCompactMoney(cents: bigint): string {
  const formatted = formatCents(cents);
  return formatted.endsWith(".00") ? formatted.slice(0, -3) : formatted;
}

const compactDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumSignificantDigits: 3,
});

const calendarDays = computed(() =>
  days.value.map((cellDate) => {
    const cents = totals.value.sums[cellDate] ?? 0n;
    const over = loaded.value && cents > limit(cellDate);
    const showTotal = loaded.value && cellDate <= today.value;
    const fullDate = formatLocalDate(cellDate, { dateStyle: "long" });
    const amountText = formatCents(cents);
    const shortAmount =
      cents >= 100_000n
        ? compactDollars.format(Number(cents) / 100)
        : amountText.replace(/\.00$/, "");
    return {
      date: cellDate,
      over,
      label: showTotal
        ? `${fullDate}, ${amountText} spent${over ? ", over budget" : ""}`
        : fullDate,
      total: showTotal ? shortAmount : "",
    };
  }),
);

const balance = computed(() => currentLimit.value - spent.value);
const isOver = computed(() => balance.value < 0n);
const balanceText = computed(() => formatCents(isOver.value ? -balance.value : balance.value));

const percentUsed = computed(() => {
  if (currentLimit.value <= 0n) return spent.value > 0n ? 100 : 0;
  return Math.round((Number(spent.value) / Number(currentLimit.value)) * 100);
});

const spentLabel = computed(() => `${formatCompactMoney(spent.value)} SPENT`);
const remainingLabel = computed(() =>
  isOver.value
    ? `+${formatCompactMoney(-balance.value)} OVER`
    : `${formatCompactMoney(balance.value)} LEFT`,
);
const rightScaleLabel = computed(() => formatCompactMoney(currentLimit.value));

const heroOverline = computed(() => {
  if (props.history) {
    return `${formatLocalDate(day.value, { weekday: "long" })} · ${formatLocalDate(day.value, { month: "short", day: "numeric" })}`;
  }
  return isOver.value ? "Over daily allowance" : "Left today";
});

const headerOverline = computed(() => {
  if (props.history) {
    return `Ledger archive · ${formatLocalDate(first.value, { month: "long", year: "numeric" })}`;
  }
  return `${formatLocalDate(day.value, { weekday: "long" })} · ${formatLocalDate(day.value, { month: "short", day: "numeric" })}`;
});

const heroCaption = computed(() => {
  const formattedLimit = formatCents(currentLimit.value);
  if (isOver.value) {
    return day.value === today.value
      ? `over today’s ${formattedLimit} budget`
      : `over that day’s ${formattedLimit} budget`;
  }
  return day.value === today.value
    ? `left of ${formattedLimit} today`
    : `left of ${formattedLimit} that day`;
});

const listSummary = computed(() => {
  const count = entries.value.length;
  if (count === 0) return "0 ENTRIES";
  const noun = count === 1 ? "ENTRY" : "ENTRIES";
  return `${count} ${noun} · ${formatCents(spent.value)}`;
});

function timeParts(entry: Doc<"expenses">) {
  const formatted = new Date(entry._creationTime).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: effectiveTimeZone.value,
  });
  const [clock = formatted, period = ""] = formatted.split(/\s+/);
  return { clock, period: period.toUpperCase() };
}

function memberLabel(entry: Doc<"expenses">) {
  const person = members.value?.find((m) => m._id === entry.enteredBy);
  if (!person) return "";
  const fullName = person.name?.trim();
  if (fullName) return fullName.split(/\s+/)[0] || fullName;
  return person.email || "";
}

const sheet = ref<InstanceType<typeof AppSheet>>();
const current = shallowRef<Doc<"expenses">>();
const amount = ref("");
const name = ref("");
const date = ref("");
const busy = ref(false);
const failure = ref("");
const savedDate = ref("");

const removed = computed(
  () => data.value?.removed?.filter((row) => row.localDate === day.value) ?? [],
);

const headerAddButton = ref<HTMLButtonElement>();
const heroAddButton = ref<HTMLButtonElement>();
const undoBanners = new Map<string, InstanceType<typeof AlertBanner>>();

function setUndoBannerRef(id: string, el: Element | ComponentPublicInstance | null) {
  if (el && "focusAction" in el) {
    undoBanners.set(id, el as InstanceType<typeof AlertBanner>);
  } else {
    undoBanners.delete(id);
  }
}

function focusAddButton() {
  if (headerAddButton.value && headerAddButton.value.offsetParent !== null) {
    headerAddButton.value.focus();
    return;
  }
  if (heroAddButton.value && heroAddButton.value.offsetParent !== null) {
    heroAddButton.value.focus();
    return;
  }
  (heroAddButton.value ?? headerAddButton.value)?.focus();
}

const savedDateShort = computed(() => {
  if (!savedDate.value) return "";
  return formatLocalDate(savedDate.value, {
    month: "short",
    day: "numeric",
    year: savedDate.value.slice(0, 4) === today.value.slice(0, 4) ? undefined : "numeric",
  });
});

const draftPreview = computed(() => {
  if (!loaded.value || !LOCAL_DATE_PATTERN.test(date.value)) return null;
  if (date.value.slice(0, 7) !== first.value.slice(0, 7)) return null;
  const parsed = readAmount(amount.value);
  if (!parsed) return null;
  const existingOnDate = totals.value.sums[date.value] ?? 0n;
  const currentCredit =
    current.value && current.value.localDate === date.value ? current.value.amountCents : 0n;
  const after = limit(date.value) - existingOnDate + currentCredit - parsed;
  if (after < 0n) {
    return { over: true, text: `OVER BY ${formatCents(-after)}` };
  }
  const suffix =
    date.value === today.value
      ? "TODAY"
      : formatLocalDate(date.value, { month: "short", day: "numeric" }).toUpperCase();
  return { over: false, text: `LEAVES ${formatCents(after)} FOR ${suffix}` };
});

function open(entry?: Doc<"expenses">) {
  savedDate.value = "";
  current.value = entry;
  amount.value = entry ? formatCents(entry.amountCents).replace(/[$,]/g, "") : "";
  name.value = entry?.name ?? "";
  date.value = entry?.localDate ?? day.value;
  failure.value = "";
  sheet.value?.open();
}

async function write(action: "save" | "remove" | "undo" | "discard", entry = current.value) {
  if (!connected.value || busy.value) return;
  busy.value = true;
  failure.value = "";
  try {
    if (action === "discard" && entry?.removedAt !== undefined) {
      await client.mutation(api.expenses.discardRemoved, {
        expenseId: entry._id,
        removedAt: entry.removedAt,
      });
    } else if ((action === "remove" || action === "undo") && entry) {
      await client.mutation(api.expenses.toggleRemoval, {
        expenseId: entry._id,
        undo: action === "undo",
      });
    } else if (action === "save") {
      const amountCents = readAmount(amount.value);
      if (!amountCents) {
        failure.value = "Enter an amount greater than zero with up to two decimal places.";
        return;
      }
      const fields = {
        amountCents,
        name: name.value.trim(),
        localDate: date.value,
        notes: entry?.notes ?? "",
      };
      if (entry)
        await client.mutation(api.expenses.updateExpense, { ...fields, expenseId: entry._id });
      else await client.mutation(api.expenses.createExpense, fields);
      if (props.history) selected.value = fields.localDate;
      else if (fields.localDate < today.value) savedDate.value = fields.localDate;
    }
    sheet.value?.close();
    if (action !== "save" && entry) {
      busy.value = false;
      await nextTick();
      if (action === "remove") {
        const banner = undoBanners.get(entry._id);
        if (banner) {
          banner.focusAction();
        } else {
          focusAddButton();
        }
      } else {
        const target = document.getElementById(`expense-${entry._id}`);
        if (target) target.focus();
        else focusAddButton();
      }
    }
  } catch {
    failure.value =
      action === "undo"
        ? "Couldn’t restore this expense."
        : action === "discard"
          ? "Couldn’t delete permanently. Check the expense and try again."
          : "Couldn’t save changes. Check the date and try again.";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="ledger">
    <header class="ledger__header">
      <div class="ledger__titles">
        <p class="ledger__overline u-overline u-muted">{{ headerOverline }}</p>
        <h1 class="ledger__title">{{ history ? "History" : "Today" }}</h1>
      </div>

      <div class="ledger__header-actions">
        <NuxtLink to="/household" class="ledger__avatars-link" aria-label="Household settings">
          <HouseholdAvatars :members="members ?? []" />
        </NuxtLink>
        <button
          v-if="!history"
          ref="headerAddButton"
          type="button"
          class="btn ledger__header-add"
          data-variant="primary"
          data-size="compact"
          :disabled="!connected || busy"
          @click="open()"
        >
          <span aria-hidden="true">+</span> Add expense
        </button>
      </div>
    </header>

    <p v-if="error && !history" role="alert" class="ledger__notice">
      Couldn’t load purchases. Please reload.
    </p>
    <p v-else-if="!loaded && !history" role="status" class="ledger__notice u-muted">
      Loading spending…
    </p>

    <div
      class="c-ledger-grid ledger__grid"
      :class="history ? 'ledger__grid--history' : 'ledger__grid--today'"
    >
      <!-- History Month Calendar (Left column on >= 768px) -->
      <BlueprintFrame v-if="history" as="section" class="calendar">
        <div class="calendar__nav">
          <button
            type="button"
            class="calendar__nav-btn"
            aria-label="Previous month"
            @click="moveMonth(false)"
          >
            <span aria-hidden="true">‹</span>
          </button>
          <div class="calendar__heading">
            <h2 class="calendar__month-title">
              {{ formatLocalDate(first, { month: "long", year: "numeric" }) }}
            </h2>
            <p v-if="loaded" class="calendar__month-total u-overline u-tabular">
              <strong>{{ formatCents(totals.month) }}</strong> spent this month
            </p>
          </div>
          <button
            type="button"
            class="calendar__nav-btn"
            aria-label="Next month"
            :disabled="next > today"
            @click="moveMonth(true)"
          >
            <span aria-hidden="true">›</span>
          </button>
        </div>

        <div class="grid">
          <span
            v-for="weekday in ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']"
            :key="weekday"
            class="calendar__weekday u-overline"
          >
            {{ weekday }}
          </span>
          <button
            v-for="(cell, i) in calendarDays"
            :key="cell.date"
            type="button"
            class="calendar__day"
            :class="{
              over: cell.over,
              'is-today': cell.date === today,
              'is-selected': cell.date === day,
            }"
            :style="{
              gridColumnStart: i === 0 ? new Date(cell.date).getUTCDay() + 1 : undefined,
            }"
            :aria-label="cell.label"
            :aria-pressed="cell.date === day"
            :disabled="cell.date > today"
            @click="selected = cell.date"
          >
            <span class="calendar__day-num u-tabular">{{ i + 1 }}</span>
            <small v-if="cell.total" class="calendar__day-total u-mono u-tabular">{{
              cell.total
            }}</small>
          </button>
        </div>
      </BlueprintFrame>

      <!-- History Right Column / Today Grid Items -->
      <template v-if="history">
        <div class="ledger__history-detail">
          <p v-if="error" role="alert" class="ledger__notice">
            Couldn’t load purchases. Please reload.
          </p>
          <p v-else-if="!loaded" role="status" class="ledger__notice u-muted">Loading spending…</p>
          <template v-else>
            <BlueprintFrame
              as="section"
              strong
              guides
              class="summary compact"
              :class="{ over: isOver }"
            >
              <div class="summary__top">
                <p class="summary__overline u-overline u-muted">{{ heroOverline }}</p>
                <StatusBadge
                  :tone="isOver ? 'over' : 'payday'"
                  :label="isOver ? `Over budget · ${percentUsed}%` : `On track · ${percentUsed}%`"
                />
              </div>

              <div class="summary__figure">
                <div class="summary__balance-wrap">
                  <div
                    class="balance u-tabular"
                    :class="{ 'is-over': isOver }"
                    :style="{ '--characters': balanceText.length }"
                  >
                    {{ balanceText }}
                  </div>
                </div>
                <p class="summary__caption">{{ heroCaption }}</p>
              </div>

              <AllowanceRuler
                :spent-cents="spent"
                :limit-cents="currentLimit"
                :over="isOver"
                :spent-label="spentLabel"
                :remaining-label="remainingLabel"
                left-scale-label="$0"
                :right-scale-label="rightScaleLabel"
                label="Daily spending progress"
              />

              <button
                ref="heroAddButton"
                type="button"
                class="btn summary__add"
                data-variant="primary"
                data-size="large"
                :disabled="!connected || busy"
                @click="open()"
              >
                <span aria-hidden="true">+</span> Add expense
              </button>
            </BlueprintFrame>

            <section class="ledger__spending" aria-labelledby="ledger-list-title">
              <div class="ledger__list-head">
                <h2 id="ledger-list-title" class="ledger__list-title">Purchases</h2>
                <span class="ledger__list-summary u-overline u-tabular">{{ listSummary }}</span>
              </div>

              <div class="rows">
                <div v-if="!entries.length" class="rows__empty">
                  <p>No expenses on this day.</p>
                </div>
                <button
                  v-for="row in entries"
                  :id="`expense-${row._id}`"
                  :key="row._id"
                  type="button"
                  class="c-card row-card"
                  @click="open(row)"
                >
                  <span class="row-card__time u-mono u-tabular">
                    <span class="row-card__clock">{{ timeParts(row).clock }}</span>
                    <span v-if="timeParts(row).period" class="row-card__period u-overline">
                      {{ timeParts(row).period }}
                    </span>
                  </span>
                  <span class="row-card__body">
                    <span class="row-card__name u-truncate">{{ row.name || "Expense" }}</span>
                    <span v-if="memberLabel(row)" class="row-card__member u-overline u-muted">
                      {{ memberLabel(row) }}
                    </span>
                  </span>
                  <span class="row-card__amount-wrap">
                    <b class="row-card__amount u-mono u-tabular">{{
                      formatCents(row.amountCents)
                    }}</b>
                    <span class="row-card__chevron" aria-hidden="true">›</span>
                  </span>
                </button>
                <div v-if="entries.length" class="rows__footer u-overline u-tabular">
                  <span>Total</span>
                  <strong>{{ formatCents(spent) }}</strong>
                </div>
              </div>

              <div v-for="row in removed" :key="row._id" class="removed-wrap">
                <AlertBanner
                  :ref="(el) => setUndoBannerRef(row._id, el)"
                  tone="deleted"
                  title="Expense deleted"
                  :detail="`${row.name || 'expense'} · ${formatCents(row.amountCents)} removed`"
                  action-label="Undo"
                  @action="write('undo', row)"
                />
                <button
                  type="button"
                  class="btn removed-wrap__discard"
                  data-variant="ghost"
                  data-size="compact"
                  :disabled="!connected || busy"
                  @click="write('discard', row)"
                >
                  Delete forever
                </button>
              </div>

              <p v-if="failure && !sheet?.el?.open" role="alert">{{ failure }}</p>
            </section>
          </template>
        </div>

        <template v-if="household">
          <PaceChart
            v-if="loaded"
            class="ledger__pace"
            :month-start="first"
            :today="today"
            :budget="household"
            :sums="totals.sums"
          />
          <!-- Always the 12 months up to today, so it stays put while a month loads. -->
          <MonthsChart class="ledger__months" :today="today" :budget="household" />
        </template>
      </template>

      <!-- Today Layout -->
      <template v-else-if="loaded">
        <BlueprintFrame
          as="section"
          strong
          guides
          class="summary ledger__hero"
          :class="{ over: isOver }"
        >
          <div class="summary__top">
            <p class="summary__overline u-overline u-muted">{{ heroOverline }}</p>
            <StatusBadge
              :tone="isOver ? 'over' : 'payday'"
              :label="isOver ? `Over budget · ${percentUsed}%` : `On track · ${percentUsed}%`"
            />
          </div>

          <div class="summary__figure">
            <div class="summary__balance-wrap">
              <div
                class="balance u-tabular"
                :class="{ 'is-over': isOver }"
                :style="{ '--characters': balanceText.length }"
              >
                {{ balanceText }}
              </div>
            </div>
            <p class="summary__caption">{{ heroCaption }}</p>
          </div>

          <AllowanceRuler
            :spent-cents="spent"
            :limit-cents="currentLimit"
            :over="isOver"
            :spent-label="spentLabel"
            :remaining-label="remainingLabel"
            left-scale-label="$0"
            :right-scale-label="rightScaleLabel"
            label="Daily spending progress"
          />

          <button
            ref="heroAddButton"
            type="button"
            class="btn summary__add summary__add--today"
            data-variant="primary"
            data-size="large"
            :disabled="!connected || busy"
            @click="open()"
          >
            <span aria-hidden="true">+</span> Add expense
          </button>
        </BlueprintFrame>

        <div v-if="savedDate" class="ledger__saved">
          <AlertBanner
            tone="saved"
            :title="`Saved to ${savedDateShort}`"
            detail="Expense logged on a past date."
            action-label="View in History"
            :action-to="`/history?date=${savedDate}`"
          />
        </div>

        <section class="ledger__spending" aria-labelledby="ledger-list-title">
          <div class="ledger__list-head">
            <h2 id="ledger-list-title" class="ledger__list-title">Today’s spending</h2>
            <span class="ledger__list-summary u-overline u-tabular">{{ listSummary }}</span>
          </div>

          <div class="rows">
            <div v-if="!entries.length" class="rows__empty">
              <p>No expenses yet today.</p>
            </div>
            <button
              v-for="row in entries"
              :id="`expense-${row._id}`"
              :key="row._id"
              type="button"
              class="c-card row-card"
              @click="open(row)"
            >
              <span class="row-card__time u-mono u-tabular">
                <span class="row-card__clock">{{ timeParts(row).clock }}</span>
                <span v-if="timeParts(row).period" class="row-card__period u-overline">
                  {{ timeParts(row).period }}
                </span>
              </span>
              <span class="row-card__body">
                <span class="row-card__name u-truncate">{{ row.name || "Expense" }}</span>
                <span v-if="memberLabel(row)" class="row-card__member u-overline u-muted">
                  {{ memberLabel(row) }}
                </span>
              </span>
              <span class="row-card__amount-wrap">
                <b class="row-card__amount u-mono u-tabular">{{ formatCents(row.amountCents) }}</b>
                <span class="row-card__chevron" aria-hidden="true">›</span>
              </span>
            </button>
            <div v-if="entries.length" class="rows__footer u-overline u-tabular">
              <span>Total today</span>
              <strong>{{ formatCents(spent) }}</strong>
            </div>
          </div>

          <div v-for="row in removed" :key="row._id" class="removed-wrap">
            <AlertBanner
              :ref="(el) => setUndoBannerRef(row._id, el)"
              tone="deleted"
              title="Expense deleted"
              :detail="`${row.name || 'expense'} · ${formatCents(row.amountCents)} removed`"
              action-label="Undo"
              @action="write('undo', row)"
            />
            <button
              type="button"
              class="btn removed-wrap__discard"
              data-variant="ghost"
              data-size="compact"
              :disabled="!connected || busy"
              @click="write('discard', row)"
            >
              Delete forever
            </button>
          </div>

          <p v-if="failure && !sheet?.el?.open" role="alert">{{ failure }}</p>
        </section>

        <div class="ledger__monthly c-ledger-span-full">
          <MonthlyOverview :today="today" :limits="days.map(limit)" :spent="totals.month" />
        </div>

        <WeekChart v-if="household" class="ledger__week" :today="today" :budget="household" />
      </template>
    </div>

    <!-- Add / Edit Expense Sheet -->
    <AppSheet
      ref="sheet"
      :eyebrow="current ? 'EDIT ENTRY' : 'NEW ENTRY'"
      :title="current ? 'Edit expense' : 'Add expense'"
      cancel-label="Cancel"
      @cancel="busy && $event.preventDefault()"
    >
      <form class="sheet-form" @submit.prevent="write('save')">
        <BlueprintFrame compact class="sheet-amount">
          <label for="expense-amount" class="sheet-amount__label u-overline">Amount</label>
          <div class="sheet-amount__control">
            <span class="sheet-amount__prefix u-mono" aria-hidden="true">$</span>
            <input
              id="expense-amount"
              v-model="amount"
              aria-label="Amount in dollars"
              class="amount u-mono u-tabular"
              autofocus
              required
              inputmode="decimal"
              placeholder="0.00"
            />
          </div>
          <p
            v-if="draftPreview"
            class="sheet-amount__preview u-overline u-tabular"
            :class="draftPreview.over ? 'is-over' : 'is-under'"
          >
            {{ draftPreview.text }}
          </p>
        </BlueprintFrame>

        <div class="c-field">
          <div class="sheet-field__head">
            <label for="expense-description">Description</label>
            <span class="u-overline u-muted">Optional</span>
          </div>
          <input
            id="expense-description"
            v-model="name"
            aria-label="Description"
            placeholder="Sweetgreen harvest bowl"
          />
        </div>

        <div class="c-field">
          <div class="sheet-field__head">
            <label for="expense-date">Date</label>
            <StatusBadge v-if="date === today" tone="payday" label="TODAY" />
          </div>
          <input id="expense-date" v-model="date" type="date" required :max="today" />
        </div>

        <p v-if="failure || !connected" role="alert" class="sheet-form__alert">
          {{ connected ? failure : "Reconnect to save changes." }}
        </p>

        <div class="sheet-form__actions">
          <button
            type="submit"
            class="btn"
            data-variant="primary"
            data-size="large"
            :disabled="!connected || busy"
          >
            {{ busy ? "Saving…" : current ? "Save changes" : "Save expense" }}
          </button>
          <button
            v-if="current"
            type="button"
            class="btn"
            data-variant="danger"
            data-size="large"
            :disabled="!connected || busy"
            @click="write('remove')"
          >
            Delete expense
          </button>
        </div>
      </form>
    </AppSheet>
  </div>
</template>

<style scoped>
@layer blocks {
  .ledger {
    display: grid;
    gap: var(--space-lg);
    min-width: 0;
  }

  @media (min-width: 768px) {
    .ledger {
      gap: var(--space-xl);
    }
  }

  .ledger__header {
    display: flex;
    align-items: flex-end;
    justify-content: space-between;
    gap: var(--space-md);
    min-width: 0;
  }

  .ledger__titles {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .ledger__overline {
    color: var(--text-muted);
  }

  .ledger__title {
    font-size: var(--text-screen-title);
    line-height: 1.08;
  }

  .ledger__header-actions {
    display: flex;
    align-items: center;
    gap: var(--space-sm);
    flex-shrink: 0;
  }

  .ledger__avatars-link {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 44px;
    min-height: 44px;
    border-radius: var(--radius-md);
    text-decoration: none;
  }

  .ledger__avatars-link:hover {
    text-decoration: none;
  }

  .ledger__header-add {
    display: none;
    min-height: 44px;
    padding-inline: var(--space-lg);
  }

  .ledger__notice {
    margin: 0;
  }

  /* Responsive Grids */
  .ledger__grid--today {
    display: grid;
    gap: var(--space-lg);
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:
      "hero"
      "spending"
      "monthly"
      "week";
  }

  .ledger__grid--today:has(.ledger__saved) {
    grid-template-areas:
      "hero"
      "saved"
      "spending"
      "monthly"
      "week";
  }

  .ledger__hero {
    grid-area: hero;
  }

  .ledger__saved {
    grid-area: saved;
  }

  .ledger__grid--today > .ledger__spending {
    grid-area: spending;
  }

  .ledger__monthly {
    grid-area: monthly;
    min-width: 0;
  }

  .ledger__week {
    grid-area: week;
  }

  .ledger__history-detail {
    display: grid;
    gap: var(--space-lg);
    min-width: 0;
    align-content: start;
  }

  @media (min-width: 768px) {
    .ledger__grid--today {
      gap: var(--space-xl);
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr);
      grid-template-areas:
        "hero spending"
        "monthly spending"
        "week spending";
      /* The last row absorbs the tall spending column. */
      grid-template-rows: auto auto 1fr;
      align-items: start;
    }

    .ledger__grid--today:has(.ledger__saved) {
      grid-template-areas:
        "hero spending"
        "saved spending"
        "monthly spending"
        "week spending";
      grid-template-rows: auto auto auto 1fr;
    }

    .ledger__grid--history {
      grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
      grid-template-areas:
        "calendar detail"
        "pace detail"
        "months months";
      grid-template-rows: auto 1fr auto;
    }

    .ledger__grid--history > .calendar {
      grid-area: calendar;
    }

    .ledger__history-detail {
      grid-area: detail;
    }

    .ledger__pace {
      grid-area: pace;
    }

    .ledger__months {
      grid-area: months;
    }
  }

  @media (min-width: 1200px) {
    .ledger__avatars-link {
      display: none;
    }

    .ledger__header-add {
      display: inline-flex;
    }

    .ledger__grid--today {
      grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr);
      grid-template-areas:
        "hero spending"
        "week spending"
        "monthly monthly";
      grid-template-rows: auto 1fr auto;
    }

    .ledger__grid--today:has(.ledger__saved) {
      grid-template-areas:
        "hero spending"
        "saved spending"
        "week spending"
        "monthly monthly";
      grid-template-rows: auto auto 1fr auto;
    }

    .summary__add--today {
      display: none;
    }
  }

  /* Hero Summary Card */
  .summary {
    display: grid;
    gap: var(--space-lg);
    min-width: 0;
  }

  .summary.compact {
    gap: var(--space-md);
  }

  .summary__top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .summary__overline {
    font-size: 0.6875rem;
    color: var(--text-muted);
  }

  .summary__figure {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  .summary__balance-wrap {
    container-type: inline-size;
    width: 100%;
    min-width: 0;
  }

  .balance {
    font-family: var(--font-display);
    font-size: min(var(--text-display-balance), max(0.75rem, 150cqi / var(--characters, 6)));
    font-weight: 700;
    letter-spacing: -0.04em;
    line-height: 1.05;
    white-space: nowrap;
    color: var(--text-primary);
  }

  .balance.is-over {
    color: var(--text-danger);
  }

  .summary__caption {
    margin: 0;
    font-size: var(--text-body);
    color: var(--text-muted);
  }

  /* Spending List */
  .ledger__spending {
    display: grid;
    gap: var(--space-md);
    min-width: 0;
    align-content: start;
  }

  .ledger__list-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-md);
  }

  .ledger__list-title {
    font-size: var(--text-section-title);
    font-weight: 700;
    color: var(--text-primary);
  }

  .ledger__list-summary {
    color: var(--text-muted);
    font-size: 0.6875rem;
  }

  .rows {
    display: grid;
    gap: var(--space-sm);
    min-width: 0;
  }

  .rows__empty {
    padding: var(--space-xl) var(--space-lg);
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-md);
    background-color: var(--bg-subtle);
    text-align: center;
  }

  .rows__empty p {
    margin: 0;
    font-size: var(--text-body);
    color: var(--text-muted);
  }

  .row-card {
    display: flex;
    align-items: stretch;
    gap: 0;
    width: 100%;
    min-height: 56px;
    padding: 0;
    text-align: start;
    overflow: hidden;
    color: var(--text-primary);
    transition:
      border-color 120ms ease,
      background-color 120ms ease;
  }

  .row-card:hover {
    border-color: var(--border-ink);
  }

  .row-card__time {
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 2px;
    width: 64px;
    flex-shrink: 0;
    padding: var(--space-xs) var(--space-sm);
    background-color: var(--bg-subtle);
    border-inline-end: 1px solid var(--border-subtle);
    color: var(--text-secondary);
  }

  .row-card__clock {
    font-size: var(--text-caption);
    font-weight: 600;
    line-height: 1.1;
  }

  .row-card__period {
    font-size: 0.625rem;
    color: var(--text-muted);
    line-height: 1;
  }

  .row-card__body {
    flex: 1 1 auto;
    display: grid;
    align-content: center;
    gap: 2px;
    min-width: 0;
    padding: var(--space-sm) var(--space-md);
  }

  .row-card__name {
    font-size: var(--text-body-strong);
    font-weight: 600;
    color: var(--text-primary);
    line-height: 1.25;
  }

  .row-card__member {
    font-size: 0.625rem;
    color: var(--text-muted);
  }

  .row-card__amount-wrap {
    display: flex;
    align-items: center;
    gap: var(--space-xs);
    flex-shrink: 0;
    padding: var(--space-sm) var(--space-md) var(--space-sm) var(--space-xs);
  }

  .row-card__amount {
    font-size: var(--text-body);
    font-weight: 600;
    color: var(--text-primary);
    white-space: nowrap;
  }

  .row-card__chevron {
    font-size: 1rem;
    line-height: 1;
    color: var(--text-muted);
  }

  .rows__footer {
    display: none;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-sm) var(--space-md);
    border: 1px dashed var(--border-default);
    border-radius: var(--radius-md);
    color: var(--text-muted);
    font-size: 0.6875rem;
  }

  .rows__footer strong {
    color: var(--text-primary);
    font-family: var(--font-mono);
    font-size: var(--text-caption);
  }

  @media (min-width: 768px) {
    .rows__footer {
      display: flex;
    }
  }

  .removed-wrap {
    display: grid;
    gap: 4px;
    justify-items: stretch;
  }

  .removed-wrap__discard {
    justify-self: end;
    min-height: 44px;
    color: var(--text-danger);
  }

  /* History Calendar */
  .calendar {
    container-type: inline-size;
    display: grid;
    gap: var(--space-md);
    min-width: 0;
  }

  .calendar__nav {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .calendar__nav-btn {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    flex-shrink: 0;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    font-size: 1.25rem;
    line-height: 1;
  }

  .calendar__nav-btn:hover:not(:disabled) {
    border-color: var(--border-ink);
    background-color: var(--bg-subtle);
  }

  .calendar__heading {
    display: grid;
    justify-items: center;
    gap: 2px;
    min-width: 0;
    text-align: center;
  }

  .calendar__month-title {
    font-size: var(--text-section-title);
    color: var(--text-primary);
  }

  .calendar__month-total {
    margin: 0;
    font-size: 0.625rem;
    color: var(--text-muted);
  }

  .calendar__month-total strong {
    color: var(--text-primary);
    font-weight: 600;
  }

  .grid {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 2px;
    min-width: 0;
  }

  @media (min-width: 768px) {
    .grid {
      gap: 4px;
    }
  }

  .calendar__weekday {
    text-align: center;
    padding-block: 4px;
    font-size: 0.625rem;
    color: var(--text-muted);
  }

  .calendar__day {
    display: grid;
    align-content: center;
    justify-items: center;
    gap: 2px;
    min-height: 48px;
    min-width: 0;
    padding: 4px 1px;
    background-color: var(--bg-surface);
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-md);
    color: var(--text-primary);
    transition:
      border-color 120ms ease,
      background-color 120ms ease;
  }

  .calendar__day:hover:not(:disabled):not(.is-selected) {
    border-color: var(--border-ink);
    background-color: var(--bg-subtle);
  }

  .calendar__day:disabled {
    background-color: var(--bg-subtle);
    border-color: transparent;
    color: var(--text-muted);
    opacity: 0.45;
  }

  .calendar__day-num {
    font-size: var(--text-caption);
    font-weight: 600;
    line-height: 1.1;
  }

  .calendar__day-total {
    font-size: clamp(0.5625rem, 2.75cqi, 0.6875rem);
    letter-spacing: -0.03em;
    line-height: 1.1;
    color: var(--text-muted);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .calendar__day.over .calendar__day-total {
    color: var(--text-danger);
    font-weight: 600;
  }

  .calendar__day.is-today {
    background-color: var(--bg-accent-soft);
    border-color: var(--text-accent);
  }

  .calendar__day.is-today .calendar__day-num {
    color: var(--text-accent);
  }

  .calendar__day.is-selected {
    background-color: var(--bg-accent);
    border-color: var(--bg-accent);
    color: var(--text-on-accent);
  }

  .calendar__day.is-selected .calendar__day-num,
  .calendar__day.is-selected .calendar__day-total {
    color: var(--text-on-accent);
  }

  .calendar__day.is-selected.over .calendar__day-total {
    text-decoration: underline;
    text-decoration-thickness: 1.5px;
    text-underline-offset: 2px;
  }

  @container (width < 19rem) {
    .calendar__day-total {
      display: none;
    }

    .calendar__day {
      min-height: 44px;
    }
  }

  /* Add / Edit Expense Sheet Form */
  .sheet-form {
    display: grid;
    gap: var(--space-lg);
    min-width: 0;
  }

  .sheet-amount {
    display: grid;
    justify-items: center;
    gap: var(--space-sm);
    text-align: center;
  }

  .sheet-amount__label {
    color: var(--text-muted);
  }

  .sheet-amount__control {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-xs);
    width: 100%;
  }

  .sheet-amount__prefix {
    font-size: 1.75rem;
    font-weight: 600;
    color: var(--text-muted);
    line-height: 1;
  }

  .amount {
    width: min(100%, 10ch);
    min-height: 52px;
    padding: 4px 8px;
    border: 0;
    border-bottom: 1px solid var(--border-default);
    border-radius: 0;
    background-color: transparent;
    font-size: var(--text-display-compact);
    font-weight: 700;
    letter-spacing: -0.03em;
    text-align: center;
    color: var(--text-primary);
  }

  .amount:hover {
    border-color: var(--border-ink);
  }

  .amount:focus-visible {
    outline: 2px solid var(--text-accent);
    outline-offset: 2px;
    border-color: var(--border-ink);
  }

  .sheet-amount__preview {
    margin: 0;
    padding: 4px 10px;
    border-radius: var(--radius-md);
    border: 1px solid var(--border-default);
    font-size: 0.625rem;
    letter-spacing: 0.08em;
  }

  .sheet-amount__preview.is-under {
    background-color: var(--bg-accent-soft);
    border-color: var(--text-accent);
    color: var(--text-accent);
  }

  .sheet-amount__preview.is-over {
    background-color: var(--bg-danger-soft);
    border-color: var(--border-danger);
    color: var(--text-danger);
  }

  .sheet-field__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-sm);
  }

  .sheet-form__alert {
    margin: 0;
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-body);
  }

  .sheet-form__actions {
    display: grid;
    gap: var(--space-sm);
  }
}
</style>
