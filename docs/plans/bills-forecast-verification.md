# Bills forecast verification

## Phase 1 — Forecast foundation

Opus 5.6 approved the fixes after checking 2,196 horizon comparisons. The focused run passed 132 tests and the full run passed 354 tests. `vp check`, `vp run typecheck` and `vp run build` passed on the branch based on `31a05c0`. No UI or schema changes.

The seven original suites passed all 69 tests at `ab548ec`. Characterization covers month navigation, chart points, late deposits, unassigned bills and the household clock across daylight saving time and resume.

The first Opus 5.6 review blocked the change. Extending a mid-month horizon changed the last monthly summary, duplicate pending payments could reduce the balance twice, and real schedule and funding inputs needed a side-by-side comparison. The review also flagged formatting and a conflicting type export.

The comparison is opt-in. The existing page continues to use the legacy results. The comparison reserves older unresolved bills on today's timeline, excludes past unconfirmed income and starts from the recorded balance today. It cannot reconstruct historical balances. Treat ambiguous legacy commitments as provisional before activation. Legacy pending payments already included in recorded funds must never be deducted again.
