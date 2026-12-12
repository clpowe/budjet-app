<script setup lang="ts">
import { Button } from "@ui-sdk/vue/button";
import { Progress } from "@ui-sdk/vue/progress";
import { api } from "@generated/api";
import { formatCents } from "~~/shared/utils/money-cents";

const route = useRoute();
const { displayDate, currentMonth, currentDate, setDate } = useDate();
setDate(new Date());

const { data: summary, error } = useConvexQuery(
  api.budget.getHomeSummary,
  computed(() => ({ asOfTimestamp: currentDate.value.getTime() })),
);

const view = computed(() => route.path.split("/").filter(Boolean).at(-1));
const isPlan = computed(() => view.value === "plan");
const isMonth = computed(() => view.value === "month");
const budgetRoute = computed(() => (isMonth.value ? "/home/month" : "/home/today"));

const goal = computed(() => summary.value?.nextGoal);
const leftToday = computed(() => summary.value?.budget.leftToday ?? 0n);

const ringValue = computed(() => {
  if (!summary.value || isMonth.value) return null;
  if (isPlan.value) return goal.value ? goal.value.progressBasisPoints / 100 : null;

  const todayBudget = summary.value.budget.todayBudget;
  if (todayBudget <= 0n) return 0;
  return Math.max(0, Math.min(100, Number((leftToday.value * 10000n) / todayBudget) / 100));
});

const heading = computed(() => {
  if (isPlan.value) return goal.value?.name ?? "No active plan";
  return isMonth.value ? `Spent in ${currentMonth.value}` : "Available to spend";
});

const heroAmount = computed(() => {
  if (isPlan.value) return goal.value?.allocated;
  return isMonth.value ? summary.value?.spending.monthToDate.total : leftToday.value;
});

const heroCaption = computed(() => {
  if (isPlan.value) return goal.value ? `of ${formatCents(goal.value.estimatedCost)} funded` : "";
  if (isMonth.value) return "Month to date";
  return leftToday.value < 0n ? "Over today’s budget" : "Left in today’s budget";
});

const wide = useMediaQuery("(min-width: 75rem)");
const talkId = useId();
const talk = useTemplateRef<HTMLElement>("talk");
const householdChat = useTemplateRef<{
  scrollToBottom: () => void;
  latestMessage?: { senderName: string; body: string };
}>("householdChat");
const latestMessage = computed(() => householdChat.value?.latestMessage);

watch(wide, (desktop) => {
  if (desktop && talk.value?.matches(":popover-open")) {
    talk.value.hidePopover();
    talk.value.focus();
  }
});

useEventListener(talk, "toggle", (event: ToggleEvent) => {
  if (event.newState === "open") householdChat.value?.scrollToBottom();
});

definePageMeta({
  middleware: (to) => {
    if (to.path === "/home" || to.path === "/home/") {
      return navigateTo("/home/today", { replace: true });
    }
  },
});
</script>

<template>
  <div class="home">
    <div class="home-content">
      <header class="home-header">
        <p>{{ displayDate }}</p>
        <h1>Home</h1>
      </header>

      <nav class="view-switch" aria-label="Home view">
        <NuxtLink :to="budgetRoute" :aria-current="isPlan ? undefined : 'page'">Budget</NuxtLink>
        <Button class="compact-talk" :popovertarget="talkId" popovertargetaction="show"
          >Talk</Button
        >
        <NuxtLink to="/home/plan">Plan</NuxtLink>
      </nav>

      <section class="hero" aria-labelledby="home-summary-heading">
        <nav v-if="!isPlan" class="period-switch" aria-label="Budget period">
          <NuxtLink to="/home/today">Today</NuxtLink>
          <NuxtLink to="/home/month">{{ currentMonth }}</NuxtLink>
        </nav>
        <p v-else class="period-switch eyebrow">Next in your savings queue</p>

        <div v-if="summary && heroAmount !== undefined" class="hero-figure">
          <Progress
            v-if="isPlan && ringValue !== null"
            class="hero-ring"
            :value="ringValue"
            :aria-label="`${goal?.name} funding progress`"
            :get-value-label="() => `${formatCents(heroAmount!)} ${heroCaption}`"
          />
          <span
            v-else-if="ringValue !== null"
            class="hero-ring"
            :style="{ '--progress-value': `${ringValue}%` }"
            aria-hidden="true"
          />
          <div class="hero-amount" :aria-hidden="isPlan || undefined">
            <strong>{{ formatCents(heroAmount) }}</strong>
            <span>{{ heroCaption }}</span>
          </div>
        </div>

        <div class="hero-detail">
          <h2 id="home-summary-heading">{{ heading }}</h2>
          <p v-if="error" role="alert">Couldn’t load the budget summary.</p>
          <p v-else-if="!summary" role="status">Loading {{ isPlan ? "plans" : "budget" }}…</p>
          <dl v-else-if="isPlan" class="hero-stats">
            <div v-if="goal">
              <dt>Still to fund</dt>
              <dd>{{ formatCents(goal.remaining) }}</dd>
            </div>
            <div>
              <dt>Savings</dt>
              <dd>{{ formatCents(summary.savings.balance) }}</dd>
            </div>
            <div>
              <dt>Moved to savings this month</dt>
              <dd>{{ formatCents(summary.budget.movedToSavingsThisMonth) }}</dd>
            </div>
          </dl>
          <dl v-else-if="isMonth" class="hero-stats">
            <div>
              <dt>Daily average from budget</dt>
              <dd>{{ formatCents(summary.spending.monthToDate.averageDailyFromAllowance) }}</dd>
            </div>
            <div>
              <dt>Carried into today</dt>
              <dd>{{ formatCents(summary.budget.carriedOver) }}</dd>
            </div>
            <div>
              <dt>Moved to savings</dt>
              <dd>{{ formatCents(summary.budget.movedToSavingsThisMonth) }}</dd>
            </div>
          </dl>
          <dl v-else class="hero-stats">
            <div>
              <dt>Spent today</dt>
              <dd>{{ formatCents(summary.spending.today.fromAllowance) }}</dd>
            </div>
            <div>
              <dt>Today’s budget</dt>
              <dd>{{ formatCents(summary.budget.todayBudget) }}</dd>
            </div>
            <div>
              <dt>{{ summary.budget.carriedOver < 0n ? "Overspent earlier" : "Carried over" }}</dt>
              <dd>{{ formatCents(summary.budget.carriedOver) }}</dd>
            </div>
            <div>
              <dt>Savings</dt>
              <dd>{{ formatCents(summary.savings.balance) }}</dd>
            </div>
          </dl>
        </div>
      </section>

      <div class="talk-card">
        <div class="talk-preview">
          <span class="talk-avatar" aria-hidden="true">{{
            latestMessage?.senderName[0]?.toUpperCase() ?? "❞"
          }}</span>
          <p>
            <strong>{{ latestMessage?.senderName ?? "Household chat" }}</strong>
            <span v-if="latestMessage">{{ latestMessage.body }}</span>
          </p>
        </div>
        <Button class="compact-talk" :popovertarget="talkId" popovertargetaction="show">
          Open in Talk <span aria-hidden="true">›</span>
        </Button>
        <a class="wide-talk" :href="`#${talkId}`">Open in Talk <span aria-hidden="true">›</span></a>
      </div>

      <div class="home-body">
        <SavingsLeftoverPrompt
          v-if="summary?.leftoverOffer"
          :key="summary.leftoverOffer.localDate"
          class="leftover-prompt"
          :offer="summary.leftoverOffer"
        />
        <NuxtPage v-bind="isPlan || isMonth ? { summary, summaryError: Boolean(error) } : {}" />
      </div>
    </div>

    <aside :id="talkId" ref="talk" class="talk-panel" aria-label="Talk" tabindex="-1" popover>
      <HouseholdChat ref="householdChat" title="Talk">
        <template #header>
          <Button class="compact-talk" :popovertarget="talkId" popovertargetaction="hide">
            Close Talk
          </Button>
        </template>
      </HouseholdChat>
    </aside>
  </div>
</template>

<style scoped>
.home {
  --home-gutter: clamp(1rem, 4vw, 2.5rem);
  min-height: 100%;
  background: var(--color-canvas);
  color: var(--color-text);
}
.home-content {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-areas: "header" "hero" "talk-link" "switch" "body";
  align-content: start;
  container: home-content / inline-size;
}
.home-header {
  grid-area: header;
  display: grid;
  padding: 1.25rem calc(var(--home-gutter) + 3.5rem) 0 var(--home-gutter);
  background: var(--color-text);
  color: white;
}
.home-header p {
  color: #d0d0d0;
}
.home-header h1 {
  font-size: clamp(1.5rem, 3vw, 2.5rem);
  line-height: 1.1;
}
.view-switch {
  grid-area: switch;
  display: flex;
  justify-self: start;
  flex-wrap: wrap;
  gap: 0.25rem;
  margin: 1.25rem var(--home-gutter) 0;
  padding: 0.25rem;
  border-radius: 0.9rem;
  background: #e9e9e9;
}
.view-switch :is(a, button) {
  display: grid;
  place-items: center;
  min-height: 2.75rem;
  padding: 0.4rem clamp(0.6rem, 2.5vw, 1.4rem);
  border: 0;
  border-radius: 0.65rem;
  background: transparent;
  color: inherit;
  text-decoration: none;
}
.view-switch [aria-current="page"] {
  background: white;
  box-shadow: 0 1px 3px #0002;
}
.hero {
  grid-area: hero;
  display: grid;
  grid-template-areas: "period" "figure" "detail";
  justify-items: center;
  align-items: center;
  gap: 1rem;
  padding: 1.4rem var(--home-gutter) 3.25rem;
  background: var(--color-text);
  color: white;
  text-align: center;
}
.period-switch {
  grid-area: period;
  display: flex;
  gap: 1.15rem;
  align-items: center;
}
.period-switch a {
  padding: 0.4rem 0;
  border-bottom: 2px solid transparent;
  color: #d0d0d0;
  text-decoration: none;
}
.period-switch a[aria-current="page"] {
  border-color: currentColor;
  color: white;
}
.eyebrow {
  color: #d0d0d0;
  font-size: 0.85rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.07em;
}
.hero-figure {
  grid-area: figure;
  display: grid;
  place-items: center;
  width: clamp(11.5rem, 25cqi, 16rem);
  aspect-ratio: 1;
}
.hero-figure > * {
  grid-area: 1 / 1;
}
.hero-ring {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  background: conic-gradient(white var(--progress-value, 0%), #626262 0);
  mask-image: radial-gradient(transparent calc(70.7% - 0.73rem), #000 calc(70.7% - 0.68rem));
}
.hero-amount {
  display: grid;
  gap: 0.3rem;
  max-width: 82%;
  text-align: center;
}
.hero-amount strong {
  font-size: clamp(1.6rem, 8cqi, 3.2rem);
  font-variant-numeric: tabular-nums;
  line-height: 1;
  overflow-wrap: anywhere;
}
.hero-amount span {
  font-size: 0.82rem;
  color: #d0d0d0;
}
.hero-detail {
  grid-area: detail;
  min-width: 0;
  width: 100%;
}
.hero-detail h2 {
  font-size: clamp(1.5rem, 4cqi, 2.5rem);
  line-height: 1.15;
  overflow-wrap: anywhere;
}
.hero-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 7.5rem), 1fr));
  gap: 0.55rem;
  margin: 1rem 0 0;
}
.hero-stats > div {
  display: flex;
  flex-direction: column-reverse;
  min-width: 0;
  padding: 0.65rem;
  border: 1px solid #696969;
  border-radius: 0.85rem;
  overflow-wrap: anywhere;
}
.hero-stats dt {
  color: #d0d0d0;
  font-size: 0.8rem;
}
.hero-stats dd {
  margin: 0;
  font-size: 1.2rem;
  font-weight: 750;
  font-variant-numeric: tabular-nums;
}

.talk-card {
  grid-area: talk-link;
  z-index: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  margin: -1.8rem var(--home-gutter) 0;
  padding: 0.65rem 0.9rem;
  border: 1px solid var(--color-border);
  border-radius: 1rem;
  background: white;
  box-shadow: 0 0.45rem 1rem #0001;
}
.talk-preview {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 0.75rem;
}
.talk-avatar {
  display: grid;
  place-items: center;
  flex: none;
  width: 2.5rem;
  height: 2.5rem;
  border-radius: 50%;
  background: #e7e7e7;
  font-weight: 700;
}
.talk-card p {
  display: grid;
  min-width: 0;
  overflow-wrap: anywhere;
}
.talk-card p span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.85rem;
  color: var(--color-muted);
}
.talk-card :is(a, button),
.talk-panel .compact-talk {
  padding: 0.5rem;
  border: 0;
  border-radius: 0.4rem;
  background: transparent;
  color: inherit;
  font-weight: 700;
  text-decoration: none;
}
.wide-talk {
  display: none;
}
.home-body {
  grid-area: body;
  display: grid;
  gap: 1.25rem;
  align-content: start;
  min-width: 0;
  padding: 1.25rem var(--home-gutter) 2.5rem;
}
.talk-panel {
  inset: 0 0 0 auto;
  width: min(100%, 28rem);
  height: 100dvh;
  max-height: none;
  margin: 0;
  padding: 1rem;
  border: 0;
  border-inline-start: 1px solid var(--color-border);
  background: white;
  color: var(--color-text);
}
.talk-panel::backdrop {
  background: #0006;
}
.talk-panel :deep(.chat-panel) {
  gap: 0.85rem;
}
.talk-panel :deep(.chat-panel-window) {
  color: var(--color-muted);
}
.talk-panel :deep(.chat-panel-messages) {
  min-height: 0;
  padding: 0.85rem;
  border: 1px solid #ddd;
  border-radius: 1rem;
  background: #f7f7f7;
}
.talk-panel :deep(.chat-message) {
  border-color: var(--color-border);
  background: white;
}
.talk-panel :deep(.chat-message.is-own) {
  border-color: var(--color-text);
  background: var(--color-text);
  color: white;
}
.talk-panel :deep(.chat-panel-composer :is(textarea, button)) {
  padding: 0.55rem 0.75rem;
  border: 1px solid #767676;
  border-radius: 0.75rem;
}
.talk-panel :deep(.chat-panel-composer button:not(:disabled)) {
  background: var(--color-text);
  color: white;
}

@supports not selector(:popover-open) {
  .home .compact-talk {
    display: none;
  }
  .home .talk-panel[popover] {
    display: block;
    position: static;
    width: 100%;
    height: 32rem;
  }
}

@container home-content (min-width: 38rem) {
  .hero {
    grid-template-areas: "figure period" "figure detail";
    grid-template-columns: auto minmax(0, 1fr);
    justify-items: start;
    column-gap: clamp(1.25rem, 4cqi, 3rem);
    text-align: start;
  }
  .hero:has(.hero-figure) .period-switch {
    align-self: end;
  }
  .hero:has(.hero-figure) .hero-detail {
    align-self: start;
  }
  .hero:not(:has(.hero-figure)) {
    grid-template-areas: "period" "detail";
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (min-width: 75rem) {
  .home {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(18rem, 24%);
  }
  .home-content {
    grid-template-areas: "header switch" "hero hero" "talk-link talk-link" "body body";
    grid-template-columns: minmax(0, 1fr) auto;
  }
  .home-header {
    padding: 1.65rem 0 1.25rem var(--home-gutter);
    background: transparent;
    color: inherit;
  }
  .home-header p {
    color: var(--color-muted);
  }
  .view-switch {
    align-self: center;
    margin: 0 var(--home-gutter) 0 0;
  }
  .hero {
    margin-inline: var(--home-gutter);
    padding: 2rem var(--home-gutter) 3.25rem;
    border-radius: 1.5rem;
  }
  .talk-card {
    margin-inline: calc(var(--home-gutter) + 1rem);
  }
  .home .compact-talk {
    display: none;
  }
  .wide-talk {
    display: inline-block;
  }
  .home .talk-panel[popover] {
    display: block;
    position: sticky;
    inset: 0 auto auto;
    align-self: start;
    width: 100%;
  }
}
@media (forced-colors: active) {
  .hero-ring {
    forced-color-adjust: none;
    background: conic-gradient(CanvasText var(--progress-value, 0%), Canvas 0);
  }
}
</style>
