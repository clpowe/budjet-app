# Frontend inventory

The app has **33 reusable components, 14 route views, two layouts, and one root component**. Styles are loaded from **one authored global stylesheet** and **19 scoped component, route, and layout style blocks**. The global stylesheet also imports the installed UI SDK cascade layer.

## Components

Paths in this table are relative to `app/components`.

| File                           | Responsibility                                            | Used by                                                                        |
| ------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `app-dialog.vue`               | Named native modal, with trigger and close slots          | Navigation, Home Today, Today, Spending, Income, and the three editable tables |
| `app-header.vue`               | Primary navigation, account actions, global expense entry | Default layout                                                                 |
| `app-main-card.vue`            | Amount summary with optional metrics and actions          | Today, Income, Snowball                                                        |
| `auth-credentials-form.vue`    | Shared sign-in and sign-up fields and feedback            | Landing and auth pages                                                         |
| `chat/panel.vue`               | Message list, scroll handling, and composer               | Household chat                                                                 |
| `household-chat.vue`           | Household chat reads, sends, and error state              | Home                                                                           |
| `debts/add.vue`                | Create a debt                                             | Snowball                                                                       |
| `debts/edit.vue`               | Edit a debt                                               | Debt table                                                                     |
| `debts/list.vue`               | Debt table, priority changes, and reorder controls        | Snowball                                                                       |
| `expenses/add.vue`             | Record a household expense                                | Navigation, Today, Home Today, Spending                                        |
| `expenses/edit.vue`            | Edit an ordinary expense                                  | Today expense table, Spending detail                                           |
| `expenses/list.vue`            | Daily expense table and goal-purchase safeguards          | Today                                                                          |
| `goals/form.vue`               | Create and edit plans                                     | Plan                                                                           |
| `goals/item.vue`               | Plan row with funding and move controls                   | Plan lists                                                                     |
| `goals/list.vue`               | Queue ordering, drag interaction, and order feedback      | Plan                                                                           |
| `goals/purchase-dialog.vue`    | Record or correct a purchase, with funding preview        | Plan                                                                           |
| `goals/purchase-history.vue`   | Past purchases and undo confirmation                      | Plan                                                                           |
| `goals/savings-chart.vue`      | Historical shared savings chart                           | Plan                                                                           |
| `goals/savings-summary.vue`    | Current available savings, estimate, and shortfall        | Plan                                                                           |
| `goals/status-badge.vue`       | Status label from the goal status model                   | Purchase history                                                               |
| `income/add.vue`               | Record a one-off transaction                              | Income                                                                         |
| `income/edit.vue`              | Edit a one-off transaction                                | Income table                                                                   |
| `income/list.vue`              | One-off transaction tables and row actions                | Income                                                                         |
| `mini-card.vue`                | Individual budget amount and label                        | Today summary                                                                  |
| `plan/detail.vue`              | Selected plan details, funding, and available actions     | Plan                                                                           |
| `plan/funding-progress.vue`    | Accessible UI SDK progress bar for plan allocations       | Plan detail, queue, featured plan, and Home Plan                               |
| `plan/upcoming.vue`            | Selectable timeline of target dates                       | Plan                                                                           |
| `spending/daily-bars.vue`      | TanStack spending chart and exact daily amounts           | Spending overview and transaction detail                                       |
| `spending/entry-detail.vue`    | Transaction metadata, funding split, and actions          | Spending                                                                       |
| `spending/ledger-table.vue`    | Date-grouped TanStack ledger                              | Spending                                                                       |
| `spending/linked-purchase.vue` | Resolves a purchase-history link to its ledger date       | Spending                                                                       |
| `spending/period-summary.vue`  | Day, week, and month spending totals                      | Spending                                                                       |
| `transactions/form.vue`        | Shared transaction fields, validation, and submission     | Debt, expense, and income forms                                                |

## Route views and layouts

| File under `app`         | Responsibility                                                  |
| ------------------------ | --------------------------------------------------------------- |
| `app.vue`                | Nuxt layout and page outlet                                     |
| `layouts/default.vue`    | Signed-in navigation and main content shell                     |
| `layouts/auth.vue`       | Centered authentication shell                                   |
| `pages/index.vue`        | Landing and sign-in entry                                       |
| `pages/auth/sign-in.vue` | Sign-in route                                                   |
| `pages/auth/sign-up.vue` | Account creation route                                          |
| `pages/onboarding.vue`   | Create or join a household                                      |
| `pages/household.vue`    | Account and household membership settings                       |
| `pages/home.vue`         | Home summary, period navigation, and Talk panel                 |
| `pages/home/today.vue`   | Recent expenses and quick entry                                 |
| `pages/home/month.vue`   | Month-to-date spending split                                    |
| `pages/home/plan.vue`    | Savings queue preview                                           |
| `pages/spending.vue`     | Spending periods, funding breakdown, and transaction navigation |
| `pages/plan.vue`         | Shared savings, timeline, queue, and purchase workflows         |
| `pages/today.vue`        | Daily budget metrics and expense management                     |
| `pages/income.vue`       | One-off income and outflows                                     |
| `pages/mydebts.vue`      | Recurring debt payments and Snowball order                      |

## CSS ownership

`app/assets/css/main.css` defines named cascade layers in CUBE order. Use a composition class for layout, a utility for a single reusable treatment, a block for appearance, and an attribute or state class for a variant.

| Layer           | Shared styles                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Tokens and base | Color, radius, and spacing values, type and element defaults, native dialogs and popovers                                               |
| Composition     | `l-page`, `l-stack`, `l-cluster`, `l-split`, `l-grid`, `l-center`, `l-actions`, `l-dashboard`, `l-card`, and dashboard section headings |
| Utilities       | `u-visually-hidden`, `u-scroll`, and `u-muted`                                                                                          |
| Blocks          | Cards, legacy panels, controls, dashboard titles, form fields, dialog surfaces, metrics, and chart overflow                             |
| Exceptions      | Primary button variant, current link, and invalid field treatment                                                                       |

The remaining scoped styles are attached to the view or component that owns the behavior.

| File under `app`                         | Scoped styles                                                |
| ---------------------------------------- | ------------------------------------------------------------ |
| `layouts/default.vue`                    | Main region, rail, and bottom navigation grid                |
| `components/app-header.vue`              | Navigation variants, account popover, and navigation actions |
| `components/chat/panel.vue`              | Message flow, bubbles, and composer                          |
| `components/goals/item.vue`              | Queue row, selection, progress placement, and arrow actions  |
| `components/goals/list.vue`              | Queue rows and drag-handle placement                         |
| `components/goals/savings-summary.vue`   | Balance grid, amount hierarchy, and shortfall state          |
| `components/plan/detail.vue`             | Funding summary, detail fields, and action layout            |
| `components/plan/funding-progress.vue`   | Track, fill, and forced-colors treatment                     |
| `components/plan/upcoming.vue`           | Scrollable timeline and milestones                           |
| `components/spending/daily-bars.vue`     | Exact-value day controls                                     |
| `components/spending/entry-detail.vue`   | Transaction heading, field rows, and responsive details      |
| `components/spending/ledger-table.vue`   | Table columns and compact ledger layout                      |
| `components/spending/period-summary.vue` | Summary metrics and responsive hero                          |
| `pages/home.vue`                         | Home layout, budget ring, and Talk placement                 |
| `pages/home/month.vue`                   | Funding split presentation and chart bar                     |
| `pages/home/plan.vue`                    | Queue preview and plan link layout                           |
| `pages/home/today.vue`                   | Recent expense rows and quick-entry placement                |
| `pages/spending.vue`                     | Period navigation, date strip, funding links, and toolbar    |
| `pages/plan.vue`                         | Responsive overview, plan selection, and detail placement    |

The budget ring and Home’s month split bind CSS custom properties for their live values.

## Consolidation decisions

- Renamed the old `AppDrawer` to `AppDialog` and reused it for add and edit modals. Row editors now open and close their own dialogs through slots. Income reports a successful save through an event.
- Consolidated dashboard card, button, field, and dialog styling in the shared stylesheet. Plan and Spending keep their own grid placement and responsive behavior.
- Removed four unreferenced components. The footer stub, older next-goal card, older spending list, and older spending chart had no callers. The active replacements are the app shell, Home and Plan summaries, Spending ledger, and Spending daily chart. Also removed the unused month and popover composables and the old chart’s private data helper and tests.
- Kept the Today, Income, Snowball, and Spending tables because their row models and actions differ. The three edit-enabled tables use the same modal. Purchase and confirmation dialogs retain their own submission, cancellation, and focus rules.
