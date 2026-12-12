<script setup lang="ts">
import { createColumnHelper, FlexRender, tableFeatures, useTable } from "@tanstack/vue-table";
import { Button } from "@ui-sdk/vue/button";
import { formatLocalDate } from "~~/shared/utils/local-date";
import { formatCents } from "~~/shared/utils/money-cents";
import {
  fundingAmount,
  type LedgerTransaction,
  type SpendingFunding,
} from "../../utils/spending-ledger";

const props = defineProps<{
  transactions: LedgerTransaction[];
  entryLink: (transaction: LedgerTransaction) => {
    path: string;
    query: Record<string, string | undefined>;
  };
  deleting?: string | null;
  funding?: SpendingFunding;
}>();
const emit = defineEmits<{ remove: [transaction: LedgerTransaction] }>();
const caption = useId();

const features = tableFeatures({});
const column = createColumnHelper<typeof features, LedgerTransaction>();
const columns = column.columns([
  column.accessor("name", { header: "Item" }),
  column.accessor("localDate", {
    header: "Date",
    cell: ({ getValue }) =>
      formatLocalDate(getValue(), { weekday: "short", month: "short", day: "numeric" }),
  }),
  column.display({ id: "funding", header: "Funding" }),
  column.display({ id: "amount", header: "Amount" }),
  column.display({ id: "actions", header: "Actions" }),
]);
const table = useTable({
  features,
  columns,
  data: computed(() => props.transactions),
  getRowId: (transaction) => transaction._id,
});

const groups = computed(() => {
  const dates = new Map<string, ReturnType<typeof table.getRowModel>["rows"]>();
  for (const row of table.getRowModel().rows) {
    const date = row.original.localDate;
    const group = dates.get(date);
    if (group) group.push(row);
    else dates.set(date, [row]);
  }
  return dates;
});

function fundingText(tx: LedgerTransaction) {
  if (tx.type === "income") return "One-off";
  if (tx.fromSavingsCents === 0n) return "Daily allowance";
  if (tx.fromAllowance === 0n) return "Savings";
  return "Allowance + savings";
}
</script>

<template>
  <div class="ledger">
    <table v-if="transactions.length" :aria-labelledby="caption">
      <caption :id="caption" class="u-visually-hidden">
        Transactions by date
      </caption>
      <thead>
        <tr v-for="group in table.getHeaderGroups()" :key="group.id">
          <th
            v-for="header in group.headers"
            :key="header.id"
            scope="col"
            :data-column="header.column.id"
          >
            <FlexRender v-if="!header.isPlaceholder" :header="header" />
          </th>
        </tr>
      </thead>
      <tbody v-for="[date, rows] in groups" :key="date">
        <tr class="date-row">
          <th scope="rowgroup" :colspan="columns.length">
            <time :datetime="date">{{
              formatLocalDate(date, { weekday: "long", month: "short", day: "numeric" })
            }}</time>
          </th>
        </tr>
        <tr v-for="row in rows" :key="row.id" class="transaction-row">
          <template v-for="cell in row.getAllCells()" :key="cell.id">
            <th v-if="cell.column.id === 'name'" scope="row" data-column="name">
              <NuxtLink :to="entryLink(row.original)"
                >{{ row.original.name }} <span aria-hidden="true">›</span></NuxtLink
              >
              <small class="compact-funding">{{ fundingText(row.original) }}</small>
              <small v-if="row.original.notes">{{ row.original.notes }}</small>
            </th>
            <td v-else :data-column="cell.column.id">
              <template v-if="cell.column.id === 'funding'">{{
                fundingText(row.original)
              }}</template>
              <template v-else-if="cell.column.id === 'amount'">
                <strong
                  >{{ row.original.type === "income" && row.original.amountCents > 0n ? "+" : ""
                  }}{{ formatCents(fundingAmount(row.original, funding)) }}</strong
                >
                <small
                  v-if="
                    funding &&
                    row.original.type === 'expense' &&
                    fundingAmount(row.original, funding) !== row.original.amountCents
                  "
                >
                  {{ formatCents(row.original.amountCents) }} total
                </small>
              </template>
              <template v-else-if="cell.column.id === 'actions'">
                <NuxtLink
                  v-if="row.original.type === 'expense' && row.original.isGoalPurchase"
                  to="/plan"
                  >Manage in Plan</NuxtLink
                >
                <Button
                  v-else
                  type="button"
                  :aria-label="`Delete ${row.original.name}`"
                  :disabled="Boolean(deleting)"
                  @click="emit('remove', row.original)"
                  >{{ deleting === row.id ? "Deleting…" : "Delete" }}</Button
                >
              </template>
              <FlexRender v-else :cell="cell" />
            </td>
          </template>
        </tr>
      </tbody>
    </table>
    <p v-else>No matching transactions.</p>
  </div>
</template>

<style scoped>
.ledger {
  container: ledger / inline-size;
}
table {
  table-layout: fixed;
}
th,
td {
  padding: 0.55rem 0.6rem;
  overflow-wrap: anywhere;
}
thead th {
  color: var(--color-muted);
  font-size: 0.75rem;
  text-transform: uppercase;
}
thead [data-column="name"] {
  width: 34%;
}
thead [data-column="localDate"] {
  width: 16%;
}
thead [data-column="funding"],
thead [data-column="amount"] {
  width: 17%;
}
.date-row th {
  background: #eee;
  padding-block: 0.35rem;
  font-size: 0.85rem;
}
.transaction-row {
  border-block-end: 1px solid #e7e7e7;
}
.transaction-row:hover {
  background: #f7f7f7;
}
a {
  color: inherit;
  text-underline-offset: 0.15em;
}
small {
  display: block;
  color: var(--color-muted);
  white-space: pre-wrap;
  font-weight: 400;
}
[data-column="amount"] {
  text-align: end;
  font-variant-numeric: tabular-nums;
}
td[data-column="actions"] {
  text-align: end;
}
td[data-column="actions"] button {
  min-height: 2.5rem;
  padding: 0.35rem 0.55rem;
  border: 1px solid #999;
  border-radius: 0.6rem;
  background: white;
  color: inherit;
}
@container ledger (width < 42rem) {
  thead [data-column="localDate"],
  td[data-column="localDate"] {
    display: none;
  }
  thead [data-column="name"] {
    width: 39%;
  }
  thead [data-column="funding"] {
    width: 24%;
  }
  thead [data-column="amount"] {
    width: 20%;
  }
}
.compact-funding {
  display: none;
}
@container ledger (width < 30rem) {
  .compact-funding {
    display: block;
  }
  th,
  td {
    padding-inline: 0.35rem;
  }
  thead [data-column="funding"],
  td[data-column="funding"] {
    display: none;
  }
  thead [data-column="name"] {
    width: 45%;
  }
  thead [data-column="amount"] {
    width: 29%;
  }
}
</style>
