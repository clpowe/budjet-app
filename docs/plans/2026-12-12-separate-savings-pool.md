# Separate savings pool and monthly carry-over budget

Supersedes `2026-12-12-savings-deposits.md`.

## Premise

Savings were derived: every closed day added `allowance − spending`, so overspending pulled savings below zero (a "shortfall") and a deposit first paid that back. The user wants savings to be an **independent pool** that never goes below zero and changes only by deliberate actions. Unspent budget carries over within the month; at the end of a day with leftover, the household chooses to move it to savings or carry it over.

There are no users yet (MVP), so no data migration beyond dev cleanup.

## Settled decisions (2026-12-12)

1. **Savings is a ledger.** `savingsTransfers` rows, `kind`: `deposit` (money from outside), `withdrawal` (money taken out), `budgetLeftover` (a closed day's leftover moved in by choice). Balance = deposits + leftover − withdrawals − goal purchases paid from savings (`dailyBudgetTotals.spentFromSavingsCents`).
2. **Never below $0.** Every write that can lower savings re-reads the balance and throws `"Savings can't go below $0"`if it would. Goal purchases take`min(amount, balance)` from savings; the rest is charged to the purchase day's budget. The old "only after savings start" rule is gone.
3. **Carry-over resets each month.** Closed days this month add `allowance − spent from allowance − leftover moved to savings`. Positive or negative, it carries into today. On the 1st it is back to 0: unmoved leftover is lost, overspending is forgiven.
4. **Overspending reduces the coming days** of the same month. It never touches savings.
5. **Leftover offer.** When the last closed day ended with a positive pool and nobody has answered for that day, Home asks "Move to savings or carry over?". Moving takes any amount up to the offer. Answering either way records `households.leftoverDecidedThroughLocalDate`, so the prompt does not come back for that day. Unanswered means carried over.
   - Same month: offer = `min(carried over, left today)`, so moving never pushes today below zero.
   - On the 1st: offer = last month's final pool; buttons read "Move to savings" / "Let it go".
6. **Removed:** `savingsStartLocalDate` (deprecated optional until the prod unset runs), `activateSavings`, shortfall, today's overage, projected contribution, "safe to spend", recovery guidance.

## Math

```
pool(start, endExclusive) = Σ days in [start, endExclusive) (allowance − fromAllowance(d) − moved(d))
carriedOver   = pool(monthStart(today), today)
todayBudget   = allowance + carriedOver
leftToday     = todayBudget − fromAllowance(today)
offer         = same month as today: max(0, min(carriedOver, leftToday))
                yesterday in last month: max(0, pool(monthStart(yesterday), today))
```

`shared/utils/daily-budget.ts` holds this; `shared/utils/savings.ts` keeps the ledger balance and day-end history.

## Steps

1. **Math** — `daily-budget.ts` + slimmed `savings.ts`. Tests: `tests/unit/daily-budget.test.ts`, `tests/unit/savings.test.ts`, `tests/unit/goal-guidance.test.ts`.
2. **Schema + dev cleanup** — `savingsTransfers` replaces `savingsDeposits`; `leftoverDecidedThroughLocalDate`; `migrations.unsetSavingsStart` (internal). Dev: copy the one deposit, unset the start date.
3. **Writes** — `convex/lib/savings_account.ts` (ledger reads, floor check, purchases), `convex/lib/daily_budget.ts` (load budget + offer), `convex/savingsTransfers.ts` (`list`, `add`, `update`, `remove`, `moveLeftover`, `keepLeftover`). Tests: `convex/savingsTransfers.test.ts`, updated `savings`, `purchases`, `goals`, `expenses` tests.
4. **Home summary** — `budget.getHomeSummary` returns `budget { carriedOver, todayBudget, leftToday, movedToSavingsThisMonth }`, `savings { balance }`, `leftoverOffer`. Test: `convex/budget.test.ts`.
5. **UI** — Home: hero shows left today, carried over, leftover prompt. Plan: balance card, Add / Withdraw, transfer list, ledger chart. Remove shortfall pieces and guidance kinds.
6. **Docs + checks** — GLOSSARY, `vp check`, `vp test`, browser check.

## Prod deploy note

Before narrowing `households.savingsStartLocalDate` out of the schema on a deployment, run `npx convex run migrations:unsetSavingsStart` there. Then delete the field and the migration in a follow-up.

## Progress

- [x] 1 Math
- [x] 2 Schema + dev cleanup
- [x] 3 Writes
- [x] 4 Home summary
- [x] 5 UI
- [x] 6 Docs + checks

_2026-12-12: design approved in chat (carry-over resets monthly, overspend reduces coming days, unanswered = carry over, no users so no migration). User asked Claude to implement all steps._

_2026-12-12: steps 1–4 done. Dev: deposit copied into `savingsTransfers`, `savingsStartLocalDate` unset, `savingsDeposits` table and copy migration removed. Unit 31 + Convex 50 tests green._

_2026-12-12: steps 5–6 done. Home: left today, today's budget, carried over, leftover prompt (`app/components/savings/leftover-prompt.vue`). Plan: savings balance, Add / Withdraw (`transfer-form.vue`), Savings activity (`transfer-list.vue`). Guidance kinds `recovery` / `negative_today` removed. GLOSSARY rewritten. `vp check` clean; `vp test` 117/117. `.vue` files not type-checked (no vue-tsc in project)._

_2026-12-12: browser check on dev: Home shows left today −$985.05 (Dec 1–11 overspent $1,040.05 carried in), savings $228.35, no offer; Plan shows balance, Add / Withdraw, activity; over-limit withdrawal refused with "Savings can't go below $0" (added `app/utils/user-error.ts` to strip Convex's wrapper). `vp test` 120/120._
