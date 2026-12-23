<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  buildResolveObligationsArgs,
  createObligationSelection,
  isObligationConflictError,
  markObligationWriteConflict,
  previewObligationResolution,
  reconcileObligationSelection,
  reconfirmObligationSelection,
  setObligationAction,
  type ObligationAction,
  type ObligationConflict,
  type ObligationKey,
  type ObligationSelectionState,
  type ObligationsSnapshot,
} from "../../../shared/utils/bill-obligations";
import { formatCents } from "../../../shared/utils/money-cents";
import { dateLabel } from "../../utils/bill-format";
import UiAppSheet from "../ui/app-sheet.vue";

const props = defineProps<{
  snapshot: ObligationsSnapshot<Id<"billPlans">> | null;
  balance: bigint;
  today: string;
  readOnly?: boolean;
  /** Names who last resolved an occurrence, when that is known. */
  resolvedBy: (seriesId: string, slot: number) => string;
}>();

const emit = defineEmits<{ resolved: []; edit: [seriesId: string, slot: number] }>();

const client = useConvexClient();
const connected = useConnected();
const protect = useBillWrites();
const sheet = ref<InstanceType<typeof UiAppSheet>>();
const selection = shallowRef<ObligationSelectionState<Id<"billPlans">>>();
const editable = ref(false);
const { pending, busy, error, run } = useGuardedAction<ObligationAction>();

function open(keys: ObligationKey[], options: { editable?: boolean } = {}) {
  if (!props.snapshot) return;
  const known = new Set(props.snapshot.items.map((item) => `${item.seriesId}:${item.slot}`));
  selection.value = createObligationSelection(props.snapshot, {
    balance: props.balance,
    initialKeys: keys.filter((key) => known.has(key)),
  });
  editable.value = options.editable ?? false;
  error.value = "";
  sheet.value?.open();
}
defineExpose({ open });

function refresh(afterWriteConflict = false) {
  if (!selection.value || !props.snapshot) return;
  selection.value = reconcileObligationSelection(selection.value, props.snapshot, {
    nextBalance: props.balance,
    afterWriteConflict,
  });
}

// Skipped while saving: this write's own result must not read as someone else's.
// Query results land before the mutation returns, so finishing re-checks them.
watch(
  () => [props.snapshot, props.balance, busy.value],
  () => {
    if (!busy.value) refresh();
  },
);

const preview = computed(() =>
  selection.value ? previewObligationResolution(selection.value) : null,
);
const single = computed(() =>
  preview.value?.selectedCount === 1 ? preview.value.items[0] : undefined,
);
const title = computed(() => {
  const count = preview.value?.selectedCount ?? 0;
  return single.value?.name ?? (count ? `${count} bills` : "Nothing left to resolve");
});

function outcome(action: ObligationAction) {
  const state = selection.value!;
  return previewObligationResolution(setObligationAction(state, action)).resultingBalance;
}

const actions = [
  { action: "paid", label: "Mark paid", variant: "primary", hint: "Deducts it now." },
  {
    action: "reflected",
    label: "Already reflected",
    variant: "secondary",
    hint: "The balance already includes it.",
  },
  { action: "skip", label: "Skip", variant: "secondary", hint: "Waives this occurrence only." },
] as const;

const disabled = computed(
  () =>
    busy.value ||
    !connected.value ||
    !props.snapshot ||
    props.readOnly ||
    !preview.value?.canCommit,
);

function describe(conflict: ObligationConflict<Id<"billPlans">>) {
  const { seriesId, slot, date } = conflict.previous;
  // One series can conflict on several dates, so each line says which.
  const name = `${conflict.previous.name} (due ${dateLabel(date, props.today)})`;
  if (conflict.kind === "resolved") {
    const who = props.resolvedBy(seriesId, slot);
    return who ? `${name} was already resolved by ${who}.` : `${name} was already resolved.`;
  }
  if (conflict.kind === "changed") return `${name} changed since you selected it.`;
  if (conflict.kind === "covered_by_pending") return `${name} is covered by a pending payment.`;
  if (conflict.kind === "missing_in_incomplete") return `${name} is no longer in this list.`;
  return `${name} changed while saving.`;
}

async function commit(action: ObligationAction) {
  if (!selection.value || disabled.value) return;
  const state = setObligationAction(selection.value, action);
  const items = state.selectedKeys.map((key) => {
    const { planId, slot, revision } = state.currentSnapshots[key]!;
    return { planId, slot, revision };
  });
  const protection = protect(state.accountVersion, "resolve", { action, items }).protect!;
  const built = buildResolveObligationsArgs(state, { requestId: protection.requestId });
  if (!built.ok) return;
  selection.value = state;
  let conflicted: { planId: Id<"billPlans">; slot: number }[] | undefined;
  const ok = await run(action, async () => {
    try {
      const result = await client.mutation(api.bills.resolveObligations, built.args);
      if (result.status === "conflict") conflicted = result.conflicts;
    } catch (cause) {
      if (!isObligationConflictError(cause)) {
        error.value = "Couldn’t save. Nothing was changed — try again.";
        return { success: false, error: error.value };
      }
      conflicted = [];
    }
  });
  if (!ok) return;
  if (conflicted) {
    selection.value = markObligationWriteConflict(state, conflicted);
    refresh(true);
    return;
  }
  sheet.value?.close();
  emit("resolved");
}
</script>

<template>
  <UiAppSheet
    ref="sheet"
    eyebrow="Resolve"
    :title="title"
    cancel-label="Close"
    @cancel="busy && $event.preventDefault()"
  >
    <div v-if="selection && preview" class="resolve c-stack">
      <ul v-if="preview.selectedCount" class="resolve__items" aria-label="Selected bills">
        <li v-for="item in preview.items" :key="`${item.seriesId}:${item.slot}`">
          <span>
            {{ item.name }}
            <small class="u-mono u-muted">due {{ dateLabel(item.date, today) }}</small>
          </span>
          <strong class="u-tabular">{{ formatCents(item.amount) }}</strong>
        </li>
      </ul>

      <p v-if="preview.selectedCount" class="resolve__total c-split">
        <span>{{ preview.selectedCount }} selected · total</span>
        <strong class="u-tabular">{{ formatCents(preview.selectedTotal) }}</strong>
      </p>

      <div v-if="preview.requiresReconfirm" class="resolve__conflict c-stack" role="alert">
        <strong>Something changed. Nothing was saved.</strong>
        <ul v-if="preview.conflicts.length">
          <li v-for="conflict in preview.conflicts" :key="conflict.key">
            {{ describe(conflict) }}
          </li>
        </ul>
        <p>Review the updated amounts, then confirm.</p>
        <button
          type="button"
          class="btn"
          data-variant="secondary"
          :disabled="!snapshot"
          @click="selection = reconfirmObligationSelection(selection)"
        >
          I’ve reviewed this
        </button>
      </div>

      <p v-if="readOnly" class="u-caption u-muted">Changes are paused for this household.</p>

      <template v-if="preview.selectedCount">
        <div class="resolve__actions c-stack">
          <button
            v-for="option in actions"
            :key="option.action"
            type="button"
            class="btn resolve__action"
            :data-variant="option.variant"
            data-size="large"
            :data-action="option.action"
            :disabled="disabled"
            @click="commit(option.action)"
          >
            <span>{{ pending === option.action ? "Saving…" : option.label }}</span>
            <small>
              {{ option.hint }} Balance {{ formatCents(balance) }} →
              {{ formatCents(outcome(option.action)!) }}
            </small>
          </button>
        </div>
      </template>

      <p v-if="error" role="alert" class="resolve__conflict">{{ error }}</p>

      <button
        v-if="editable && single"
        type="button"
        class="btn"
        data-variant="ghost"
        :disabled="busy || readOnly"
        @click="
          sheet?.close();
          emit('edit', single.seriesId, single.slot);
        "
      >
        Edit schedule
      </button>
    </div>
  </UiAppSheet>
</template>

<style scoped>
@layer blocks {
  .resolve {
    --stack-space: var(--space-md);
  }

  .resolve__items {
    display: grid;
    gap: var(--space-sm);
    max-height: 30dvh;
    margin: 0;
    padding: 0;
    overflow: auto;
    list-style: none;
  }

  .resolve__items li,
  .resolve__total {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: var(--space-xs) var(--space-md);
  }

  .resolve__items li > span {
    display: grid;
    min-width: 0;
  }

  .resolve__conflict {
    --stack-space: var(--space-xs);
    padding: var(--space-md);
    border: 1px solid var(--border-warning);
    border-radius: var(--radius-md);
    background-color: var(--bg-warning-soft);
    font-size: var(--text-body);
  }

  .resolve__actions {
    --stack-space: var(--space-sm);
  }

  .resolve__action {
    display: grid;
    gap: 2px;
    justify-items: center;
    min-height: 56px;
    white-space: normal;
    text-align: center;
  }

  .resolve__action small {
    font-size: var(--text-caption);
    font-weight: 400;
    letter-spacing: 0;
    text-transform: none;
  }
}
</style>
