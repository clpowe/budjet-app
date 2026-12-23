<script setup lang="ts">
import { computed, ref } from "vue";
import { formatCents } from "../../../shared/utils/money-cents";
import type { BillTimelineRow, PlanDoc } from "../../composables/use-bills-month";
import UiBlueprintFrame from "../ui/blueprint-frame.vue";
import UiStatusBadge from "../ui/status-badge.vue";

const props = defineProps<{
  bills: BillTimelineRow[];
  today: string;
}>();

const emit = defineEmits<{
  edit: [plan: PlanDoc];
  confirm: [plan: PlanDoc];
}>();

const open = ref(false);

const total = computed(() => props.bills.reduce((sum, row) => sum - row.event.plan.amount, 0n));

const summary = computed(() => {
  const parts = props.bills
    .slice(0, 3)
    .map((row) =>
      row.event.date < props.today
        ? `${row.event.plan.name} overdue`
        : `${row.event.plan.name} due today`,
    );
  const extra = props.bills.length - parts.length;
  return extra > 0 ? `${parts.join(" · ")} · +${extra} more` : parts.join(" · ");
});
</script>

<template>
  <UiBlueprintFrame v-if="bills.length" as="section" compact class="bills-attention">
    <div class="bills-attention__inner c-stack">
      <div class="bills-attention__head c-split">
        <div class="bills-attention__title-wrap">
          <span class="bills-attention__icon" aria-hidden="true">!</span>
          <span class="u-overline u-danger">
            {{ bills.length }}
            {{ bills.length === 1 ? "bill needs" : "bills need" }} you
          </span>
        </div>
        <strong class="u-tabular u-danger">{{ formatCents(total) }}</strong>
      </div>

      <p class="u-caption u-secondary">{{ summary }}</p>

      <button
        type="button"
        class="btn"
        data-variant="primary"
        data-size="large"
        :aria-expanded="open"
        @click="open = !open"
      >
        {{ open ? "Hide review list" : "Review and mark paid" }}
      </button>

      <div v-if="open" class="bills-attention__list c-row-list">
        <div
          v-for="row in bills"
          :key="row.event.plan._id + row.event.date"
          class="bills-attention__item"
        >
          <button type="button" class="bills-attention__edit" @click="emit('edit', row.event.plan)">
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
              @click="emit('confirm', row.event.plan)"
            >
              Mark paid
            </button>
          </div>
        </div>
      </div>
    </div>
  </UiBlueprintFrame>
</template>

<style scoped>
@layer blocks {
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

  .bills__inline-btn {
    min-height: 44px;
  }
}
</style>
