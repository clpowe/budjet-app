# Bills forecast verification

## Phase 1 — Forecast foundation

Opus 5.6 approved the fixes after checking 2,196 horizon comparisons. The focused run passed 132 tests and the full run passed 354 tests. `vp check`, `vp run typecheck` and `vp run build` passed on the branch based on `31a05c0`. No UI or schema changes.

The seven original suites passed all 69 tests at `ab548ec`. Characterization covers month navigation, chart points, late deposits, unassigned bills and the household clock across daylight saving time and resume.

The first Opus 5.6 review blocked the change. Extending a mid-month horizon changed the last monthly summary, duplicate pending payments could reduce the balance twice, and real schedule and funding inputs needed a side-by-side comparison. The review also flagged formatting and a conflicting type export.

The comparison is opt-in. The existing page continues to use the legacy results. The comparison reserves older unresolved bills on today's timeline, excludes past unconfirmed income and starts from the recorded balance today. It cannot reconstruct historical balances. Treat ambiguous legacy commitments as provisional before activation. Legacy pending payments already included in recorded funds must never be deducted again.

## Phase 2 — Financial integrity

Opus 5.6 reproduced seven defects in the first protected writer. Editing all unresolved bills from a later occurrence could erase earlier debt. Moving the oldest occurrence could hide later overdue bills at a checkpoint. Recurring edits lost original dates. Future schedule changes displaced current Activity. A 201st exception could make the account unreadable. Clearing a future date used the wrong month. Reversing a correction left a stale checkpoint.

The initial local rehearsal used synthetic legacy rows in `convex-test`. Interrupted migration, repeated rollback, household isolation and review retries passed. The first baseline and verification scans were unbounded. The initial integration also exposed duplicate reservations for later pending matches and stale decisions after legacy edits. These require separate regression coverage before activation.

Cross-domain tests compare nonempty spending, allowance, savings and goal state before and after Bills writes, including a retried protected balance correction. They also check the Bills view after changes to those other domains. No remote data was used.
