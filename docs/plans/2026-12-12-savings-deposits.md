# Savings deposits

> **Superseded 2026-12-12** by `2026-12-12-separate-savings-pool.md`. Deposits shipped to dev only; the derived savings model this plan extended is being replaced.

## Premise

Savings are derived on read from the allowance, the days since savings started and spending. Nothing can add money to savings, so a household that moves money in by hand (a gift, a bonus, a transfer from another account) cannot record it. Add a **savings deposit**: a dated, named amount that raises savings immediately, entered like a transaction.

## Decisions

- **Own table** `savingsDeposits`, not a flag on `income`. Income stays "does not affect savings"; the Income total is unchanged.
- **Positive only.** No withdrawals; spending from savings stays goal purchases. A withdrawal can be a later negative amount.
- **Counts immediately.** A deposit dated today raises the balance today, like savings-funded spending lowers it today. No waiting for the day to close.
- **Counts regardless of savings start.** A deposit before the first goal is planned (or before `savingsStartLocalDate`) still counts. Money put in never disappears.
- **Not in the future.** Same rule and wording as expenses.
- **Still derived.** No stored balance. Reads sum deposits dated on or before today through the `by_household_and_local_date` index.
- **Names keep the `Cents` suffix** until `2026-11-20-drop-cents-suffix.md` runs.

## Math

`shared/utils/savings.ts`:

```
balance   = closedBalance + depositedCents − today.spentFromSavingsCents
available = max(0, balance − todayOverage)
```

- `calculateSavings` takes `depositedCents`: all deposits dated on or before today.
- `calculateSavingsHistory` takes `depositedBeforeStartCents` (deposits dated before the first reported day) and `dailyDepositedCents` (per reported day). Each point's balance includes deposits dated on or before that day. Today is not reported, so a deposit today shows in the summary only.

## Steps

1. **Math** — `shared/utils/savings.ts` gains deposits. Tests: `tests/unit/savings.test.ts`.
2. **Schema + reads** — `savingsDeposits` table; `getSavingsSnapshot` and `listSavingsHistory` sum deposits. Existing `convex/savings.test.ts` keeps passing.
3. **Writes** — `addDeposit`, `editDeposit`, `removeDeposit` in `convex/lib/savings_account.ts`; public `list`, `add`, `update`, `remove` in `convex/savingsDeposits.ts`. Tests: `convex/savingsDeposits.test.ts`.
4. **UI** — "Add to savings" dialog on the Plan page using `transactions-form`; deposit list with edit and delete.
5. **Docs** — GLOSSARY entry; `vp check`, `vp test`.

## Open questions

- **Deposits before savings start can't fund a same-day purchase.** `fundableSavingsCents` only lets savings pay for purchases dated on or after `savingsStartLocalDate`. A deposit made before the first goal starts saving shows in Available, but a purchase dated before the start day takes nothing from savings. Decide whether deposits should be fundable from their own date.

## Progress

- [x] 1 Math
- [x] 2 Schema + reads
- [x] 3 Writes
- [x] 4 UI
- [x] 5 Docs + checks

_2026-12-12: plan written; design approved in chat. Tests for steps 1–3 written red._

_2026-12-12: step 1 typed by user; unit tests green. User asked Claude to implement steps 2–5._

_2026-12-12: steps 2–3 done; all Convex tests green (45)._

_2026-12-12: steps 4–5 done. Plan page: "+ Add to savings" dialog and "Added to savings" list (`app/components/savings/`). Component test `tests/nuxt/savings-deposit-form.test.ts`; Plan page test stubs the list. GLOSSARY updated._
