<script setup lang="ts">
import { FlexRender, createColumnHelper, tableFeatures, useTable } from "@tanstack/vue-table";
import type { Doc } from "../../../convex/_generated/dataModel";
import { formatCents } from "../../../shared/utils/money-cents";

type Expense = Doc<"expenses">;

const props = defineProps<{
  expenses: Expense[];
  remove: (id: Expense["_id"]) => unknown;
}>();

const features = tableFeatures({});
const columnHelper = createColumnHelper<typeof features, Expense>();
const columns = columnHelper.columns([
  columnHelper.accessor("name", {
    header: "Name",
    cell: (context) => context.getValue(),
  }),
  columnHelper.accessor("amountCents", {
    id: "amount",
    header: "Value",
    cell: (context) => formatCents(context.getValue()),
  }),
  columnHelper.display({
    id: "actions",
    header: "Actions",
  }),
]);

const expenseData = computed(() => props.expenses);
const table = useTable({
  features,
  columns,
  data: expenseData,
  getRowId: (row) => row._id,
});

function formatPurchaseFunding(expense: Expense) {
  const total = expense.amountCents;
  const savings = expense.fromSavingsCents ?? 0n;
  return `${formatCents(total)} total · ${formatCents(savings)} from savings · ${formatCents(total - savings)} from allowance`;
}

function onDelete(item: Expense) {
  const confirmed = window.confirm(`Delete "${item.name}"? This can't be undone.`);

  if (!confirmed) return;

  props.remove(item._id);
}

function onExpenseUpdated(id: string) {
  closeEditDialog(id);
}
</script>

<template>
  <section aria-labelledby="today-expenses-heading">
    <h2 id="today-expenses-heading" class="u-visually-hidden">Today&apos;s expenses</h2>
    <div class="u-scroll">
      <table>
        <caption class="u-visually-hidden">
          Today&apos;s expenses with amount and edit or delete actions.
        </caption>
        <thead>
          <tr v-for="headerGroup in table.getHeaderGroups()" :key="headerGroup.id">
            <th v-for="header in headerGroup.headers" :key="header.id">
              <FlexRender v-if="!header.isPlaceholder" :header="header" />
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in table.getRowModel().rows" :key="row.id">
            <td v-for="cell in row.getAllCells()" :key="cell.id">
              <template v-if="cell.column.id === 'amount' && row.original.goalId">
                {{ formatPurchaseFunding(row.original) }}
              </template>
              <template v-else-if="cell.column.id === 'actions' && row.original.goalId">
                Goal purchase
              </template>
              <template v-else-if="cell.column.id === 'actions'">
                <AppDialog :id="row.id" :title="`Edit ${row.original.name}`">
                  <template #trigger="{ open }">
                    <div class="l-actions">
                      <button type="button" :aria-label="`Edit ${row.original.name}`" @click="open">
                        Edit
                      </button>
                      <button
                        type="button"
                        :aria-label="`Delete ${row.original.name}`"
                        @click="onDelete(row.original)"
                      >
                        Delete
                      </button>
                    </div>
                  </template>
                  <template #default="{ close }">
                    <LazyExpensesEdit :expense="row.original" @updated="close" />
                  </template>
                </AppDialog>
              </template>
              <FlexRender v-else :cell="cell" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
