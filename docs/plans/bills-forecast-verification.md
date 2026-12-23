# Bills forecast verification

## Phase 1 — Forecast foundation

Opus 5.6 approved the fixes after checking 2,196 horizon comparisons. The focused run passed 132 tests and the full run passed 354 tests. `vp check`, `vp run typecheck` and `vp run build` passed on the branch based on `31a05c0`. No UI or schema changes.

The seven original suites passed all 69 tests at `ab548ec`. Characterization covers month navigation, chart points, late deposits, unassigned bills and the household clock across daylight saving time and resume.

The first Opus 5.6 review blocked the change. Extending a mid-month horizon changed the last monthly summary, duplicate pending payments could reduce the balance twice, and real schedule and funding inputs needed a side-by-side comparison. The review also flagged formatting and a conflicting type export.

The comparison is opt-in. The existing page continues to use the legacy results. The comparison reserves older unresolved bills on today's timeline, excludes past unconfirmed income and starts from the recorded balance today. It cannot reconstruct historical balances. Treat ambiguous legacy commitments as provisional before activation. Legacy pending payments already included in recorded funds must never be deducted again.

## Phase 2 — Financial integrity

Opus 5.6 reproduced seven defects in the first protected writer. Editing all unresolved bills from a later occurrence could erase earlier debt. Moving the oldest occurrence could hide later overdue bills at a checkpoint. Recurring edits lost original dates. Future schedule changes displaced current Activity. A 201st exception could make the account unreadable. Clearing a future date used the wrong month. Reversing a correction left a stale checkpoint.

Opus 5.6 passed phase 2 at `3989c14` after all noted issues were fixed. The fixes cover unbounded scans, duplicate reservations for later pending matches, stale decisions after legacy edits, pending matching, stale source, pause bypass, rollback latch and the weekly to monthly anchor. The focused run passed 220 tests and the full run passed 442 tests. `vp check`, `vp run typecheck` and `vp run build` passed. The rehearsal used a synthetic local `convex-test` copy only. Interrupted migration, repeated rollback, household isolation and review retries passed. No actual backup, release or production data changed.

Cross-domain tests compare nonempty spending, allowance, savings and goal state before and after Bills writes, including a retried protected balance correction. They also check the Bills view after changes to those other domains. No remote data was used.

## Phase 3 — Protected Bills writes

Opus 5.6 passed phase 3 at `6939ab4` after fixing posted holds undo, duplicate restored IDs, split schedule edits and checkpoint choice. The focused run passed 292 tests and the full run passed 514 tests. `vp check`, `vp run typecheck` and `vp run build` passed. The rehearsal used a synthetic local `convex-test` copy only. No actual backup, release or production data changed.

## Phase 4 — Payday intelligence

An earlier Opus review found that an amount override or a skip froze the payday date. Slots whose date nobody chose now keep following the pay day settings. Opus 5.6 approved the final review with no blockers. Both worked examples pass: recommend $1,900 with a $400 funding gap, and show $200 available.

Three small defects were fixed around the final review. A confirmed payday comparison no longer reports the locked default as an override. An amount-only bill preview outside the forecast now throws instead of moving the bill to the cursor date. A new payday slot dated before the account opened is rejected.

All 563 tests passed. `vp check`, `vp run typecheck` and `vp run build` passed. `vp run test:e2e` did not run. No data was migrated and no household was activated.

Known limitations:

- `availability.pending` is zero in the active forecast because the recorded balance already includes holds. Phase 5 must not deduct `view.pending` again.
- A confirmed payday without a stored expectation compares against the current default. This covers confirmations made outside the protected writer.
- `updatePayday` still accepts slots dated before the account opened.

## Phase 5 follow-ups

- Refresh stale previews before writes.
- Undo should use the server applied amount.
