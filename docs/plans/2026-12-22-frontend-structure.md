# Frontend structure refactor

Behavior-preserving refactor of review items 11–17. The only intended UI change is that releasing a pending bill uses an inline confirmation instead of `window.confirm`.

## Rules for every task

- Preserve markup, class names, ids, copy, ARIA attributes, focus behavior and visuals. Playwright and Nuxt tests select on them.
- Edit only the files your task owns. Other agents work in the same checkout at the same time. Never run `git stash`, `git checkout`, `git restore`, `git reset`, `git commit` or a repo-wide formatter. Format only your own files: `vp fmt <files>`.
- Money stays `bigint` cents. Components import explicitly with relative paths, as the existing ones do. No new dependencies.
- Scoped CSS moves with the markup it styles, inside `@layer blocks`. A parent's scoped styles reach only a child's root element, so a class used in several new components needs its rule in each one that uses it, or a shared component. Move media and container queries too.
- No dead code, compatibility re-exports or comments that narrate the refactor.
- Do not change anything in "Flagged, not changed".

## Decisions

- **One sheet API: imperative `open(payload)`.** The payload is a snapshot, so a live query update cannot reset a draft, and parents need no open/target/mode refs. `AppSheet` drops `modelValue`. Sheets close themselves and emit only domain events (`saved`, `deleted`).
- **Theme uses `useStorage`, not `useColorMode`.** `useColorMode` writes the resolved theme to the attribute in system mode. The e2e test requires the attribute to be absent there, and a stale value would survive leaving Settings. `useStorage` plus one watcher does the job.
- **Plan formatters live in `app/utils/plan-format.ts`.** `use-plan.ts` keeps types, actions and context.

## Tasks

### A. Charts (15)

Owns `app/utils/chart-options.ts`, `app/components/bills-balance-chart.vue`, `app/components/spending/*.vue`, `app/components/plan/plan-savings-chart.vue`, `app/components/plan/plan-goals-projection.vue`, `tests/unit/chart-options.test.ts` (new).

- Add `dollarYAxis({ count, padding = 6, format = formatAxisDollars })` returning the shared `axis` object (`line: false`, ticks with `size: 0`, `tickLabels: axisLabels`).
- Add `chartBase` with `theme: chartTheme`, `focus: focusGroupX`, `keyboard: true`, `maxFocusDistance: Number.POSITIVE_INFINITY`, and `chartMargin(overrides)` over a default of `{ top: 10, right: 22, bottom: 28, left: 54 }`.
- Use them in all six charts. Keep every rendered value: tick counts, paddings, margins, `focusRing`, `clip`, the savings palette.
- Build compact dollar formatters in one place in `chart-options.ts`. Bills keeps 2 fraction digits and savings keeps its non-compact whole dollars. Use `toDollars` for plot coordinates.
- `daily-ledger.vue`'s calendar formatter (3 significant digits) moves here as `formatCalendarDollars(cents)`. Task D consumes it.
- In `plan-goals-projection.vue`, import `formatRankTag` and `timestampToLocalDate` from `../../utils/plan-format` (created by task C).

### B1. Monthly pace (16)

Owns `shared/utils/monthly-pace.ts`, `app/components/monthly-overview.vue`, `tests/unit/monthly-pace.test.ts`.

- Return `status: MonthlyPaceStatus`, a union of `"on-track" | "watch" | "off-track" | "used" | "over"`.
- In `monthly-overview.vue`, one `Record<MonthlyPaceStatus, { label, badge, tone }>` replaces both computeds. Labels and rendered `data-tone` are unchanged. `data-status` has no consumer, so remove it.

### B2. Households and theme (17)

Owns `app/composables/use-households.ts`, `app/composables/use-theme.ts`, `shared/utils/theme.ts` (new), `nuxt.config.ts`, `tests/unit/use-households.test.ts`, `tests/nuxt/use-theme.test.ts` (new).

- One `attempt()` helper replaces the four try/catch blocks. Public return shapes and types stay the same.
- Clear the time-zone timer through the watcher's cleanup callback, so it is cleared on change and on scope disposal. Add a test for both.
- `shared/utils/theme.ts` exports `THEME_STORAGE_KEY`, used by the composable and by the inline script in `nuxt.config.ts`. The generated script must be byte-identical.
- `useTheme()` returns `themePreference` and `setTheme`. Drop the unused `resolvedTheme` and the module singletons. Unknown stored values fall back to `"system"`. The `data-mode-theme` attribute is absent for system.

### C. Plan module and sheet API (13 plan side, 14)

Owns `app/composables/use-plan.ts`, `app/utils/plan-format.ts` (new), `app/components/plan/` except the two chart components, `app/pages/plan/*`, `tests/unit/plan-dates.test.ts`, `tests/nuxt/plan-actions.test.ts`, and, last, `app/components/ui/app-sheet.vue`.

- Move the pure formatters and date helpers to `plan-format.ts`. Update every importer and keep no re-exports.
- Add `goalReadiness(goal): "ready" | "partial" | "unfunded"` to `plan-format.ts`, from `remainingCents` and `allocatedCents`. Replace every `remainingCents === 0n` check in the views. Unit test it.
- `PlanGoalSheet.open(goal?)`, `PlanPurchaseSheet.open(goal, mode = "purchase")`, `PlanSavingsEntrySheet.open({ entry } | { kind })`. `availableSavingsCents` stays a live prop. Reset the form in `open`, not in a watcher.
- Remove `modelValue` and `update:modelValue` from `AppSheet`; keep `open`, `close`, `el` and the `close` event.
- Update tests to call `page.vm.open(...)` and assert on `dialog.open` where they asserted `update:modelValue`.

### D. Daily ledger (11)

Owns `app/components/daily-ledger.vue`, `app/components/ledger/*` (new), `app/composables/use-ledger-month.ts` (new), `app/pages/home.vue`, `app/pages/history.vue`, `tests/nuxt/daily-ledger.test.ts`.

- `useLedgerMonth(day)` owns the month query, `loaded`, entries, removed rows, totals, day limits and calendar cells.
- `LedgerSummary` (hero), `ExpenseList` (list, footer, undo banners, inline failure) and `ExpenseSheet` (`open(entry?, date)`, save and remove). Also extract `LedgerCalendar`, which only History uses.
- History and Today share one instance of each block's markup. Labels that differ arrive as props from the page (`home.vue`, `history.vue`): title, list title, empty text, total label.
- Keep the focus rules: after remove, focus that row's Undo; after undo or discard, focus the row or else an Add button. Keep one shared busy lock across save, remove, undo and discard, and show a failure inline only while the sheet is closed.

### E. Bills page and editors (12, 13 bills side)

Owns `app/pages/bills.vue`, `app/components/bills/*` (new), `app/composables/use-bills-month.ts` (new), `app/utils/bill-format.ts` (new), `app/components/bill-editor.vue`, `app/components/posted-editor.vue`, `app/components/money-direction-switcher.vue` (new), `tests/nuxt/bill-editors.test.ts`, `tests/nuxt/bills-page.test.ts` (new), `tests/unit/bill-format.test.ts` (new).

- `useBillsMonth()` owns month selection, the account query and its paging, forecast, attention list, pending rows and transactions.
- `BillsAccountCard`, `BillsAttention`, `BillsSchedule`, `BillsActivity` receive data through props and emit intents. The page owns the three editors and calls their `open()`.
- Move `gutterParts`, `dateLabel(value, today)`, signed `money` and `daysBetween` to `bill-format.ts`.
- `MoneyDirectionSwitcher` (`v-model:incoming`) replaces the options and computed copied in both editors.
- Release: the first click on Release shows the existing warning text inline with "Keep pending" and "Release entry". Only the second calls the mutation. Move focus to "Keep pending" when it opens and back to Release when dismissed. Test that one click does not mutate.

## Flagged, not changed

- `shared/utils/paydays.ts` hard-codes `projectedDepositCents = 270_000n`.
- `bills.view` uses `household.timeZone` instead of `getEffectiveTimeZone`.
- `readHouseholdSavingsSummary` and `getHistory` use unbounded `.collect()`.
- `INACTIVE_GOALS_PAGE_SIZE` is also a server-side requirement.
- Untracked generated tool directories; tracked sample `.jsonl` files.

## Verification

`vp check` on touched files, `vp test run`, `vp run typecheck`, Playwright, then an independent review of the full diff.

## Progress

- [x] A. Charts
- [x] B1. Monthly pace
- [x] B2. Households and theme
- [x] C. Plan module and sheet API
- [x] D. Daily ledger
- [x] E. Bills page and editors
- [x] Integration checks
- [x] Judge review and fixes

### Log

- 2026-12-22: Baseline is 248 passing tests and a clean typecheck. Plan written.
- 2026-12-22: Tasks A–E done. Independent review said accept after fixes. Fixed: the settlement lock and error now survive switching Bills tabs, the release warning is linked to the focused button for screen readers, Enter in the date field no longer posts while the release confirmation is open, and the purchase sheet test checks live data properly.
- 2026-12-22: Final checks pass: 285 unit, component and Convex tests, typecheck, and 16 Playwright tests. Screenshots of six screens at three widths match the old version, apart from an invisible rounding difference in one. Focus after delete, undo and deposit is unchanged.
