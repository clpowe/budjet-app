# Inactive goals paging

`convex/goals.ts` returns at most `INACTIVE_GOALS_PAGE_SIZE = 25` goals each for `idea`, `on_hold` and `purchased` (`.take(...)`, newest first). The plan UI has no way to see more, so a household with 26 ideas silently loses one from view. `convex/goals.test.ts` pins the 25.

## Decisions

- **Keep 25.** The number is not the problem. The missing signal is.
- **Return a count with each list**, so the UI can say "Showing 25 of 31" and offer more.
- **Load more, not numbered pages.** The lists are ordered newest first, and an append-only "Show more" is enough.

## Tasks

### A. Server

- `convex/goals.ts`: for each inactive status return `{ items, total }`, or `items` plus `hasMore`. Pick whichever the existing return validator can carry with the smallest change.
- Add an argument for how many to return per status, defaulting to `INACTIVE_GOALS_PAGE_SIZE`, capped at a hard maximum so the read stays bounded.
- Tests: with 26 goals in one status, `hasMore`/`total` is correct and the first page is still 25 newest.

### B. Client

- `app/composables/use-plan.ts` exposes the counts and a `showMore(status)` action that raises that status's limit.
- `app/components/plan/plan-goals-view.vue` renders the "Showing N of M" line and a "Show more" button only when `hasMore`.
- Keep existing markup, class names and copy for the lists themselves. Add the new line and button inside the existing section layout.

### C. Verify

- Playwright: seed 26 ideas, confirm 25 render, press "Show more", confirm 26.

## Progress

- [ ] A. Server
- [ ] B. Client
- [ ] C. Verify

### Log
