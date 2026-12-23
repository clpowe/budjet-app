# Projected payday deposit setting

`shared/utils/paydays.ts` hard-codes `projectedDepositCents = 270_000n` ($2,700). Every unconfirmed payday in the bills projection assumes that amount, so a pay change silently skews the projected balance and the "lowest" figures.

## Decisions

- **The amount is a payday preference, not a household field.** `paydaySettings` (`first`, `second`, `cushion`) already lives on `billAccounts.preferences` and has a validated mutation, `bills.preferences`. The deposit amount belongs beside `cushion`. This replaces the earlier idea of a `households` column.
- **`projectPaydays` takes the amount as a required argument and the constant is deleted.** No default inside `shared/`.
- **Existing accounts keep behaving the same.** The new field is optional in storage. Readers fall back to `270_000n` through one exported constant used only where preferences are defaulted (`defaultPaydays` in `convex/bills.ts`), never inside `projectPaydays`.
- **Money stays `bigint` cents.** Validation matches `cushion`: reject negatives. Also reject zero, since a zero projection is what `late` already means.

## Tasks

### A. Schema and mutation

- Add `deposit: v.int64()` to `paydaySettings` as optional, and to `defaultPaydays` with value `270_000n`.
- `bills.preferences` rejects `deposit <= 0n`.
- Tests in `convex/bills.test.ts`: an account saved without `deposit` still views with the default, and a saved value round-trips. Invalid values throw `Invalid payday settings`.

### B. Projection

- `projectPaydays(slots, events, balance, today, depositCents)`; remove the module constant.
- `shared/utils/bills.ts:107` passes `funding.preferences.deposit ?? default`.
- Update `tests/unit` projection tests to pass the amount explicitly, and add one that proves a different amount changes `projectedAmount` and `lowest`. A late payday still projects `0n`.

### C. Settings UI

- Add a deposit field to the existing payday preferences form on the bills page, next to cushion. Reuse the cushion field's dollar input and parsing helpers.
- Copy says "Expected deposit per payday".

## Open questions

- Should a household with two earners enter one combined amount, or one per payday slot? Decided 2026-12-23: one amount for both paydays.

## Progress

- [x] A. Schema and mutation
- [x] B. Projection
- [x] C. Settings UI

### Log

- 2026-12-23: Tests written for A, B and C (red until the source lands). `bills.view` will merge stored preferences over `defaultPaydays`, so readers always receive a `deposit` and `outlook` needs no fallback of its own. Only the stored validator has `deposit` optional.
- 2026-12-23: Source applied for A, B and C. One amount for both paydays confirmed.
