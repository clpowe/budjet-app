<script setup lang="ts">
import { computed, ref } from "vue";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { formatCents } from "../../../shared/utils/money-cents";
import type { BillsAccount } from "../../composables/use-bills-month";
import { dateLabel, money } from "../../utils/bill-format";

/** One-time review of legacy entries whose meaning cannot be inferred. */
const props = defineProps<{ account: BillsAccount; today: string }>();

const PAGE = 50;
const client = useConvexClient();
const connected = useConnected();
const limit = ref(PAGE);
const { data: status, error: statusError } = useConvexQuery(
  api.billMigration.getMigrationStatus,
  computed(() => ({})),
);
const { data: items, error: itemsError } = useConvexQuery(
  api.billMigration.listProvisionalItems,
  computed(() => ({
    paginationOpts: { numItems: limit.value, cursor: null },
    reviewStatus: "pending" as const,
  })),
);
const { pending, busy, error, run } = useGuardedAction<string>();

const dates = ref<Record<string, string>>({});
const reimbursements = ref<Record<string, string>>({});
const matches = ref<Record<string, string>>({});
const requestIds = new Map<string, string>();

type Item = NonNullable<typeof items.value>["page"][number];
type Decision = {
  decision:
    | "confirm_start_slot"
    | "exclude_from_forecast"
    | "keep_pending_unmatched"
    | "match_pending_to_series"
    | "confirm_payday_link"
    | "keep_standalone_activity";
  verifiedStartSlot?: string;
  reimbursement?: boolean;
  matchedSeriesId?: Id<"billPlans">;
  matchedPaydayKey?: string;
};

const reasons: Record<string, string> = {
  undated_plan: "No due date",
  past_due_plan: "Its date has passed",
  implicit_reimbursement: "Looks like a reimbursement",
  invalid_second_day: "Second day of the month is invalid",
  unlinked_pending: "Pending payment not linked to a bill",
  unmatched_payday_activity: "Deposit not linked to a payday",
  overdue_unconfirmed_payday: "Payday passed without confirmation",
  stale_decision_source_changed: "Changed since it was last reviewed",
};

const paydayKeys = computed(() =>
  props.account.funding.records.map((record) => ({ key: record.key, date: record.date })),
);
const bills = computed(() => props.account.plans.filter((plan) => plan.amount < 0n));
const dateFor = (item: Item) =>
  dates.value[item._id] ??
  (item.sourceDate >= props.today ? item.sourceDate : item.sourceDate || props.today);
const needsReimbursement = (item: Item) => item.ambiguityReasons.includes("implicit_reimbursement");

async function decide(item: Item, decision: Decision) {
  if (busy.value || !connected.value) return;
  const args = { sourceKind: item.sourceKind, sourceId: item.sourceId, ...decision };
  const key = JSON.stringify(args);
  let requestId = requestIds.get(key);
  if (!requestId) requestIds.set(key, (requestId = crypto.randomUUID()));
  await run(
    item._id,
    async () => {
      await client.mutation(api.billMigration.submitProvisionalReview, { ...args, requestId });
    },
    `Couldn’t save the decision for ${item.sourceName}. Check the date and try again.`,
  );
}

function confirmStart(item: Item) {
  const reimbursement = reimbursements.value[item._id];
  if (needsReimbursement(item) && !reimbursement) {
    error.value = "Say whether this is a reimbursement first.";
    return;
  }
  return decide(item, {
    decision: "confirm_start_slot",
    verifiedStartSlot: dateFor(item),
    ...(needsReimbursement(item) && { reimbursement: reimbursement === "yes" }),
  });
}

function matchPending(item: Item) {
  const planId = matches.value[item._id];
  if (!planId) {
    error.value = "Choose the bill this payment covers.";
    return;
  }
  return decide(item, {
    decision: "match_pending_to_series",
    matchedSeriesId: planId as Id<"billPlans">,
    verifiedStartSlot: dateFor(item),
  });
}

function linkPayday(item: Item) {
  const key = matches.value[item._id];
  if (!key) {
    error.value = "Choose the payday for this deposit.";
    return;
  }
  return decide(item, { decision: "confirm_payday_link", matchedPaydayKey: key });
}
</script>

<template>
  <section class="review c-stack" aria-labelledby="review-title">
    <h2 id="review-title">Review before switching</h2>
    <p v-if="account.rollout === 'migrating'" role="status">
      Your Bills records are being prepared. Estimates are incomplete and changes are paused.
    </p>
    <template v-else>
      <p class="u-caption u-secondary">
        Estimates are incomplete and changes are paused until these are reviewed. Your balance and
        Activity are unaffected.
      </p>

      <p v-if="statusError || itemsError" role="alert" class="review__error">
        Couldn’t load the review. Reload to try again.
      </p>
      <p v-else-if="items === undefined" role="status" class="u-muted">Loading review…</p>
      <template v-else>
        <dl v-if="status" class="review__totals">
          <div>
            <dt>Verified commitments</dt>
            <dd>{{ formatCents(status.verifiedCommitmentCents) }}</dd>
          </div>
          <div>
            <dt>Provisional, not counted as verified</dt>
            <dd>{{ formatCents(status.provisionalTotalCents) }}</dd>
          </div>
          <div>
            <dt>Left to review</dt>
            <dd>{{ status.unresolvedProvisionalCount }}</dd>
          </div>
        </dl>

        <p v-if="!items.page.length" role="status">
          Everything is reviewed. The new view will appear once your household is switched over.
        </p>

        <p v-if="error" role="alert" class="review__error">{{ error }}</p>

        <ul class="review__list">
          <li v-for="item in items.page" :key="item._id" class="review__item c-stack">
            <div class="c-split">
              <strong>{{ item.sourceName }}</strong>
              <strong class="u-tabular">{{ money(item.sourceAmountCents) }}</strong>
            </div>
            <p class="u-caption u-muted">
              {{ item.ambiguityReasons.map((reason) => reasons[reason] ?? reason).join(" · ") }}
              <template v-if="item.sourceDate">
                · {{ dateLabel(item.sourceDate, today) }}
              </template>
            </p>

            <template v-if="item.sourceKind === 'plan' || item.sourceKind === 'payday'">
              <label class="c-field">
                <span>{{ item.sourceKind === "plan" ? "Still owed from" : "Expected on" }}</span>
                <input
                  type="date"
                  :value="dateFor(item)"
                  @input="dates[item._id] = ($event.target as HTMLInputElement).value"
                />
              </label>
              <label v-if="needsReimbursement(item)" class="c-field">
                <span>Is this a reimbursement?</span>
                <select v-model="reimbursements[item._id]">
                  <option value="yes">Yes, count it only when received</option>
                  <option value="no">No, expect it on its date</option>
                </select>
              </label>
              <div class="review__actions">
                <button
                  type="button"
                  class="btn"
                  data-variant="primary"
                  :disabled="busy || !connected"
                  @click="confirmStart(item)"
                >
                  {{ pending === item._id ? "Saving…" : "Confirm" }}
                </button>
                <button
                  type="button"
                  class="btn"
                  data-variant="secondary"
                  :disabled="busy || !connected"
                  @click="decide(item, { decision: 'exclude_from_forecast' })"
                >
                  Leave out
                </button>
              </div>
            </template>

            <template v-else-if="item.sourceKind === 'pending'">
              <label class="c-field">
                <span>Covers this bill</span>
                <select v-model="matches[item._id]">
                  <option v-for="plan in bills" :key="plan._id" :value="plan._id">
                    {{ plan.name }}
                  </option>
                </select>
              </label>
              <label v-if="matches[item._id]" class="c-field">
                <span>Due date it covers</span>
                <input
                  type="date"
                  :value="dateFor(item)"
                  @input="dates[item._id] = ($event.target as HTMLInputElement).value"
                />
              </label>
              <div class="review__actions">
                <button
                  type="button"
                  class="btn"
                  data-variant="primary"
                  :disabled="busy || !connected"
                  @click="matchPending(item)"
                >
                  Match to bill
                </button>
                <button
                  type="button"
                  class="btn"
                  data-variant="secondary"
                  :disabled="busy || !connected"
                  @click="decide(item, { decision: 'keep_pending_unmatched' })"
                >
                  Not a listed bill
                </button>
              </div>
            </template>

            <template v-else>
              <label class="c-field">
                <span>Payday</span>
                <select v-model="matches[item._id]">
                  <option v-for="slot in paydayKeys" :key="slot.key" :value="slot.key">
                    {{ dateLabel(slot.date, today) }}
                  </option>
                </select>
              </label>
              <div class="review__actions">
                <button
                  type="button"
                  class="btn"
                  data-variant="primary"
                  :disabled="busy || !connected"
                  @click="linkPayday(item)"
                >
                  Link to payday
                </button>
                <button
                  type="button"
                  class="btn"
                  data-variant="secondary"
                  :disabled="busy || !connected"
                  @click="decide(item, { decision: 'keep_standalone_activity' })"
                >
                  Keep separate
                </button>
              </div>
            </template>
          </li>
        </ul>

        <button
          v-if="!items.isDone"
          type="button"
          class="btn"
          data-variant="secondary"
          @click="limit += PAGE"
        >
          Show more
        </button>
      </template>
    </template>
  </section>
</template>

<style scoped>
@layer blocks {
  .review {
    --stack-space: var(--space-md);
    padding: var(--space-lg);
    border: 1px solid var(--border-warning);
    border-radius: var(--radius-md);
    background-color: var(--bg-warning-soft);
    min-width: 0;
  }

  .review__totals {
    display: grid;
    gap: var(--space-xs);
    margin: 0;
  }

  .review__totals div {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-md);
  }

  .review__totals dd {
    margin: 0;
    font-family: var(--font-mono);
    font-weight: 700;
  }

  .review__list {
    display: grid;
    gap: var(--space-sm);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .review__item {
    --stack-space: var(--space-sm);
    padding: var(--space-md);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-md);
    background-color: var(--bg-surface);
  }

  .review__item .c-split {
    flex-wrap: wrap;
  }

  .review__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-sm);
  }

  .review__actions .btn {
    flex: 1 1 130px;
    min-height: 44px;
  }

  .review__error {
    padding: var(--space-sm) var(--space-md);
    border: 1px solid var(--border-danger);
    border-radius: var(--radius-md);
    background-color: var(--bg-danger-soft);
    color: var(--text-danger);
    font-size: var(--text-body);
  }
}
</style>
