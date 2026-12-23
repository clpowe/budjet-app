# Bound savings reads

`readHouseholdSavingsSummary` (`convex/savings.ts`) and `savings.getHistory` both `.collect()` every `savingsEntries` row for a household. Convex limits how many documents one query may read, and a household adds entries for as long as it exists. Neither query fails today. Both will, with no warning, once entries pass that limit.

`households.ts` `.collect()` over `users` is bounded by household size. Leave it.

## Findings

- **Windowing `getHistory` by `localDate` is not safe on its own.** `buildSavingsHistory` (`shared/utils/savings.ts`) sums every entry before the window into the opening balance. A query bounded to `localDate >= today - days` would start the chart from zero.
- **The summary needs all-time totals**, so the same problem applies. Bounding the read alone cannot work.
- Both queries therefore need a stored aggregate of "balance before date X", not a smaller read.

## Decision

Choose one approach, and do it before entry counts matter. Until then, document the ceiling.

- **Option 1: prefix-sum table.** Keep one document per household per local month with the net amount for that month. Maintain it inside every mutation that writes `savingsEntries`. `getHistory` reads at most `days` of entries plus the month rows before the window. The summary reads month rows only.
- **Option 2: Convex aggregate component.** Same idea, with the library keeping the sums. Adds a dependency, so only if option 1's write paths prove error-prone.
- **Option 3: running balance on the household.** Cheapest, but cannot answer "balance before date X" for `getHistory`. Only fixes the summary.

Recommendation: option 1, with a backfill migration and a test that old entries still produce the same history as before.

## Tasks

### A. Measure

- Count `savingsEntries` per household in production to see how close the limit is. If it is more than a year away, schedule the rest and stop.

### B. Aggregate

- Add the table to `convex/schema.ts`, with index `by_household_and_month`.
- Update every writer of `savingsEntries` to adjust the month row in the same mutation.
- Backfill with a migration, rehearsed with the `convex-migrate-rehearse` skill.

### C. Readers

- `readHouseholdSavingsSummary` sums month rows.
- `getHistory` takes the opening balance from month rows before the window's month, then reads only entries inside the window.
- Keep `buildSavingsHistory`'s signature. Add an `openingBalanceCents` input, so the pure function stays testable.

### D. Tests

- A history built from month rows plus a windowed read equals the history built from every entry, across month boundaries.
- Entry edits and deletes keep month rows correct.

## Progress

- [ ] A. Measure
- [ ] B. Aggregate
- [ ] C. Readers
- [ ] D. Tests

### Log
