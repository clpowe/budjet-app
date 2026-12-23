<!-- intent-skills:start -->

## Skill Loading

Before editing files for a substantial task:

- Run `pnpm dlx @tanstack/intent@latest list` from the workspace root to see available local skills.
- If a listed skill matches the task, run `pnpm dlx @tanstack/intent@latest load <package>#<skill>` before changing files.
- Use the loaded `SKILL.md` guidance while making the change.
- Monorepos: when working across packages, run the skill check from the workspace root and prefer the local skill for the package being changed.
- Multiple matches: prefer the most specific local skill for the package or concern you are changing; load additional skills only when the task spans multiple packages or concerns.

<!-- intent-skills:end -->

<!-- convex-ai-start -->

This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read
`convex/_generated/ai/guidelines.md` first** for important guidelines on
how to correctly use Convex APIs and patterns. The file contains rules that
override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running
`npx convex ai-files install`.

<!-- convex-ai-end -->

<!--VITE PLUS START-->

# Using Vite+, the Unified Toolchain for the Web

This project is using Vite+, a unified toolchain built on top of Vite, Rolldown, Vitest, tsdown, Oxlint, Oxfmt, and Vite Task. Vite+ wraps runtime management, package management, and frontend tooling in a single global CLI called `vp`. Vite+ is distinct from Vite, and it invokes Vite through `vp dev` and `vp build`. Run `vp help` to print a list of commands and `vp <command> --help` for information about a specific command.

Docs are local at `node_modules/vite-plus/docs` or online at https://viteplus.dev/guide/.

## Built-in Commands vs Scripts

`vp <name>` runs a built-in command. `vp run <name>` runs a `package.json` script or a `vite.config.ts` task. Scripts cannot overwrite built-ins, so `vp dev` and `vp run dev` may do different things. Check `package.json` and `vite.config.ts` first, and run `vp run <name>` when the project defines a script or task with that name.

## Review Checklist

- [ ] Run `vp install` after pulling remote changes and before getting started.
- [ ] Run `vp check` and `vp test` to format, lint, type check and test changes.
- [ ] Check if there are `vite.config.ts` tasks or `package.json` scripts necessary for validation, run via `vp run <script>`.
- [ ] If setup, runtime, or package-manager behavior looks wrong, run `vp env doctor` and include its output when asking for help.

<!--VITE PLUS END-->

## Design System (Figma)

The **Daily Funds** Figma Design System is linked to this repository via `designs/figma-design-system.json`:

- **Figma File:** https://www.figma.com/design/Tjp62BteCq7Xah1772ZnIR/Daily-Funds-%E2%80%94-Budget-App-Design-System
- **File Key:** `Tjp62BteCq7Xah1772ZnIR`
- **Token Source of Truth:** `app/assets/css/main.css` (and scoped status/bills tokens in `app/components/monthly-overview.vue` and `app/pages/bills.vue`)
- **Component & Node ID Map:** `designs/figma-design-system.json`

When changing tokens or UI components in `app/`, consult `designs/figma-design-system.json` to keep the Figma file and codebase in sync via the Figma MCP server.

<!-- gortex:communities:start -->

## Community Skills

| Area                                     | Description | Explore                                               |
| ---------------------------------------- | ----------- | ----------------------------------------------------- |
| Utils 3 Dirs                             | 133 symbols | `analyze(operation:"communities", id:"community-80")` |
| Convex 4 Dirs                            | 123 symbols | `analyze(operation:"communities", id:"community-74")` |
| Components Ui 8 Dirs                     | 105 symbols | `analyze(operation:"communities", id:"community-85")` |
| 3 Dirs Accountfor                        | 68 symbols  | `analyze(operation:"communities", id:"community-54")` |
| Convex 1 Dirs Requirehouseholddoc        | 51 symbols  | `analyze(operation:"communities", id:"community-67")` |
| Components Plan 2 Dirs Plan Savings View | 48 symbols  | `analyze(operation:"communities", id:"community-25")` |
| Utils 1 Dirs                             | 35 symbols  | `analyze(operation:"communities", id:"community-84")` |
| 3 Dirs Getgoalguidance                   | 34 symbols  | `analyze(operation:"communities", id:"community-44")` |
| Utils 2 Dirs                             | 33 symbols  | `analyze(operation:"communities", id:"community-82")` |
| Composables 2 Dirs Usebudgetauth         | 30 symbols  | `analyze(operation:"communities", id:"community-19")` |
| 1 Dirs Getauthorizedexpense              | 29 symbols  | `analyze(operation:"communities", id:"community-56")` |
| 2 Dirs Readexpensesbylocaldate           | 27 symbols  | `analyze(operation:"communities", id:"community-71")` |
| Convex Change Handler                    | 27 symbols  | `analyze(operation:"communities", id:"community-53")` |
| Composables 2 Dirs Signout               | 27 symbols  | `analyze(operation:"communities", id:"community-20")` |
| 3 Dirs Createhousehold Handler           | 26 symbols  | `analyze(operation:"communities", id:"community-70")` |
| 1 Dirs List Handler                      | 25 symbols  | `analyze(operation:"communities", id:"community-59")` |
| Convex 3 Dirs                            | 22 symbols  | `analyze(operation:"communities", id:"community-76")` |
| Convex Getbyid Handler                   | 22 symbols  | `analyze(operation:"communities", id:"community-60")` |
| Playwright 1 Dirs                        | 21 symbols  | `analyze(operation:"communities", id:"community-92")` |
| Components Plan 2 Dirs Commitorder       | 21 symbols  | `analyze(operation:"communities", id:"community-9")`  |

<!-- gortex:communities:end -->
