# Drop the `Cents` suffix from money names

## Premise

All money is integer `bigint` cents with the `Cents` type (`shared/utils/money-cents.ts`). The type already carries the unit: a `bigint` cannot be mixed with a dollar `number` without a type error. The `Cents` suffix on every name repeats that and makes long names longer (`projectedEndOfDayContributionCents`). Drop it everywhere, including stored schema fields and public Convex return shapes.

Scope today: about 58 distinct names, 50 files, 816 lines in `convex/`, `shared/`, `app/` and `tests/`, plus 8 stored schema fields.

## Naming rules

1. **Money values drop the suffix.** `amountCents` → `amount`, `availableCents` → `available`.
2. **Dollar values are the exception and say so.** Form state that holds what the user typed (a dollar `number` or a string) gets an `Input` suffix: `amount` → `amountInput`, `estimatedCost` → `estimatedCostInput`, `actualAmount` → `actualAmountInput`. This keeps the money name free for the cents value in the same component.
3. **Keep names that describe the type or a conversion:** the `Cents` type, `formatCents`, `parseMoneyToCents`, `legacyDollarsToCents`, `assertPositiveCents`, `assertNonNegativeCents`. Inside the conversion modules (`money-cents.ts`, `format-money.ts`), keep locals that contrast cents with dollars (`fractionalCents`, `roundedCents`, `absoluteCents`, `fractionCents`).
4. **Functions that return a money value drop the suffix:** `calculateSafeToSpendCents` → `calculateSafeToSpend`, `sumSpentCents` → `sumSpent`, `fundableSavingsCents` → `fundableSavings`.
5. **Resolve collisions explicitly; don't shadow.** Where the bare name is already taken, rename the other thing (see table).

## Renames that need a decision (collisions and unclear names)

| Today                                                                                                          | New                       | Why                                                                                                                                                                     |
| -------------------------------------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `budgetImpact()` in `shared/utils/savings.ts`                                                                  | `calculateBudgetImpact()` | Frees `budgetImpact` for the value (14 existing uses).                                                                                                                  |
| `expenseCents` (Home summary month/today)                                                                      | `spent`                   | `expense` is an expense document in 185 places.                                                                                                                         |
| `todayExpenseCents`                                                                                            | `todaySpent`              | Same.                                                                                                                                                                   |
| `budgetImpactExpenseCents` (savings snapshot)                                                                  | `todayBudgetImpact`       | It is today's budget impact only.                                                                                                                                       |
| `shortfallCents` (snapshot) / `recoveryCents` (Home)                                                           | `shortfall` / `recovery`  | Keep both names for now; unifying them is a separate wording change.                                                                                                    |
| `allowanceCents` (household)                                                                                   | `allowance`               | The old float-dollar `allowance` was dropped by the prod reset (2026-11-20), so the name is free in stored data. Check `legacyDollarsToCents` callers still make sense. |
| Form `amount` (dollars) in `expenses/{add,edit}`, `income/{add,edit}`, `debts/{add,edit}`, `transactions/form` | `amountInput`             | Rule 2. Update `name=` attributes and test selectors.                                                                                                                   |
| `estimatedCost` (string) in `goals/form.vue`, `pages/goals.vue`                                                | `estimatedCostInput`      | Rule 2.                                                                                                                                                                 |
| `actualAmount` (string) in `goals/purchase-dialog.vue`                                                         | `actualAmountInput`       | Rule 2.                                                                                                                                                                 |

Every other name drops the suffix (rule 1).

## Stored fields

| Table               | Field                         | New                      |
| ------------------- | ----------------------------- | ------------------------ |
| `households`        | `allowanceCents`              | `allowance`              |
| `expenses`          | `amountCents`                 | `amount`                 |
| `expenses`          | `fromSavingsCents` (optional) | `fromSavings` (optional) |
| `income`            | `amountCents`                 | `amount`                 |
| `debts`             | `paymentCents`                | `payment`                |
| `goals`             | `estimatedCostCents`          | `estimatedCost`          |
| `dailyBudgetTotals` | `totalSpentCents`             | `totalSpent`             |
| `dailyBudgetTotals` | `spentFromSavingsCents`       | `spentFromSavings`       |

Data is disposable, but households (allowance, time zone) and anything recorded since the 2026-11-20 reset should survive. Use widen → copy → cut over → narrow so every deploy type-checks and schema validation passes at each step.

## Phases

**M0 Snapshot prod.** `npx convex export --prod --path backups/prod-before-drop-cents-<date>.zip` (`backups/` is git-excluded).

**M1 Widen + copy (release branch `release/drop-cents-widen`, from `main`).**

- Schema: add each new field as `v.optional(...)` next to the old required one. Indexes unchanged (no index uses these fields; confirm).
- `convex/migrations/dropCentsSuffix.ts`: internal `copy` (per table, batches of 200, self-rescheduling, rerunnable: sets the new field from the old one and preserves absent vs `0n` for `fromSavings`) and `status` (per table, count of docs missing the new field).
- Tests (convex-test): each table copied, `fromSavings` absent stays absent, rerun is a no-op, more than one batch.
- Deploy to dev, run `copy`, check `status`. Then prod.

**M2 Cut over (`main`).** One commit; all of these land together because the schema types drive the rest.

- Schema: new fields required; old fields `v.optional` and unread.
- `shared/utils`: `savings.ts`, `goal-allocation.ts` and their unit tests.
- `convex/lib` and `convex/*.ts` (queries, mutations, validators, `homeSummaryValidator`), `convex/test_utils/seed.ts`, convex tests.
- `app/`: composables, pages, components, `app/utils/goal-{allocations,guidance}.ts`, nuxt and unit tests.
- `GLOSSARY.md` field references.
- Before pushing to a deployment, rerun M1 `copy` there: docs written by the old code after the first copy lack the new field, and the push fails safely until they have it.
- Add `unsetOld` to the migration (removes old fields in batches, rerunnable). Run it after the push; `status` reports old fields remaining.

**M3 Narrow.** Remove the old optional fields from the schema and delete `convex/migrations/dropCentsSuffix.ts` and its test. Deploy to dev, then prod.

## Acceptance checks

- `vp check`, `vp test` green after M2.
- `rg '\b[a-z][A-Za-z]*Cents\b' convex shared app tests -g '!_generated'` returns only rule-3 names.
- Home summary for one household and timestamp is equal before and after M2 apart from key names (spot-check in the dashboard).
- Add an expense, a goal purchase (partly from savings), edit and undo it; savings and Home numbers match the pre-change behaviour.
- After M3, prod and dev documents contain no `…Cents` fields.

## Progress

- [ ] M0 prod snapshot
- [ ] M1 widen + copy (dev, prod)
- [ ] M2 cut over (shared, convex, app, glossary; copy rerun; unset old)
- [ ] M3 narrow (dev, prod)

_2026-11-20: plan written; awaiting review of naming rules and the collision table._
