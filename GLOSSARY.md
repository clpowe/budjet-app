# Glossary

Domain terms used in code, tests and plans. Keep names here in sync with the code.

## Household and access

- **Household**: the tenant. Owns the daily allowance (`allowanceCents`), its time zone, goals, expenses, income and debts.
- **Household member**: a signed-in user whose `householdId` points at an existing Household. Resolved only on the server by `requireHouseholdMember` / `findHouseholdMember` (`convex/lib/household_access.ts`); functions never accept a client-supplied household id.
- **Stored vs effective time zone**: `household.timeZone` is stored. A time-zone change is saved as `pendingTimeZone` with `pendingTimeZoneEffectiveAt` (the next local midnight in the current zone) and becomes the effective zone once that time has passed. It is resolved on read by `getEffectiveTimeZone`; nothing promotes it.
- **Local date**: a household-local `YYYY-MM-DD` string. The key for daily budget totals.

## Money

- **Cents**: all money is integer `bigint` cents (`shared/utils/money-cents.ts`). There are no float money fields.
- **Expense**: spending. Has a required **local date** (`expenses.localDate`): the day it counts against, fixed when written.
- **Goal purchase**: an expense linked to a goal (`expenses.goalId`). `fromSavingsCents` is the part paid from savings. Edited only from the Goals page.
- **Budget impact** ("From daily budget"): `amountCents − fromSavingsCents`; the part of an expense that counts against the daily budget (`spentFromAllowance` in `shared/utils/savings.ts`).
- **Daily budget totals**: per Household and local date, `totalSpentCents` and `spentFromSavingsCents` (`dailyBudgetTotals`). Budget impact is derived from them.
- **Income** ("One-off transactions"): one-off money in or out (`income`, signed `amountCents`). Shown on `/income`; does not affect savings or the daily budget.
- **Debt**: a recurring payment (`debts`, `paymentCents`). "Total debt payments" sums them.

## Daily budget

The daily budget carries over within a month (`shared/utils/daily-budget.ts`, read by `convex/lib/daily_budget.ts`).

- **Carried over**: `allowance × closed days this month − spent from allowance on those days − leftover moved to savings`. Negative after overspending, which shrinks the coming days. Back to zero on the 1st: unmoved leftover is lost and overspending is forgiven.
- **Today's budget**: `allowance + carried over`. **Left today**: today's budget minus today's spending from the allowance.
- **Leftover offer** ("Move to savings or carry over?"): yesterday's positive leftover, shown on Home until answered. In the same month it is `min(carried over, left today)`; on the 1st it is last month's final leftover ("Let it go" instead of "Carry over"). The answer is recorded in `households.leftoverDecidedThroughLocalDate`. Unanswered means carried over.

## Savings

Savings are a separate pool that only deliberate actions change. No balance is stored; it is read from the ledger.

- **Savings transfer** (`savingsTransfers`): a ledger row, positive `amountCents`, local date not in the future. `kind` is `deposit` ("Add to savings"), `withdrawal` ("Withdraw") or `budgetLeftover` (leftover moved in from the offer; can be removed, not edited). Managed on the Plan page (`convex/savingsTransfers.ts`).
- **Savings balance**: deposits + moved leftover − withdrawals − goal purchases paid from savings (`readSavingsBalance` in `convex/lib/savings_account.ts`). Never below zero: every write that can lower it re-reads it and throws "Savings can't go below $0".
- **Savings account**: the module that writes household money (`convex/lib/savings_account.ts`): expenses, goal purchases, savings transfers and daily budget totals.

## Goals

- **Goal**: something the Household might buy (`goals`). Status `idea` (Ideas), `saving` (Saving for), `on_hold` (On hold) or `purchased` (Purchase history).
- **Active goal queue**: the ordered `saving` goals (max 100). The savings balance funds them in order (`allocateSavings` in `shared/utils/goal-allocation.ts`); allocations are computed, never stored.
- **Record purchase**: buying a goal being saved for. Creates a linked expense paid from savings first, then from the daily budget. The Goals page previews the split locally (`previewGoalPurchase`); the server recalculates it when the purchase is recorded. A **purchase correction** re-funds it as if the original purchase never happened; **undo** removes the expense and puts the goal back at the bottom of Saving for.
