# Nuxt Minimal Starter

Look at the [Nuxt documentation](https://nuxt.com/docs/getting-started/introduction) to learn more.

## Setup

Make sure to install dependencies:

```bash
# npm
npm install

# pnpm
pnpm install

# yarn
yarn install

# bun
bun install
```

## Playwright browser tests

Run `vp run test:e2e` after installing dependencies. The suite uses mobile Chrome on macOS when installed. Otherwise install Chromium once with `pnpm exec playwright install chromium`.

Playwright starts Nuxt on `127.0.0.1:4109` and a disposable local Convex database. The first run may download the Convex backend. Each test creates its own accounts through Better Auth. No project credentials or running dev servers are required.

Failed tests save a screenshot and trace under `test-results/`. Use `pnpm exec playwright show-trace <path-to-trace.zip>` to inspect a failure.

## Development Server

Start Convex and the Nuxt development server together:

```bash
# npm
npm run dev

# pnpm
pnpm dev

# yarn
yarn dev

# bun
bun run dev
```

Convex syncs the development backend first, then starts Nuxt through Portless
using `.env.local`. Open the URL printed by Portless. Press `Ctrl+C` to stop both
processes.

To run only Nuxt, use `pnpm run dev:nuxt`. With Vite+, use `vp run dev` to run
the combined development script.

## Production

Build the application for production:

```bash
# npm
npm run build

# pnpm
pnpm build

# yarn
yarn build

# bun
bun run build
```

Locally preview production build:

```bash
# npm
npm run preview

# pnpm
pnpm preview

# yarn
yarn preview

# bun
bun run preview
```

Check out the [deployment documentation](https://nuxt.com/docs/getting-started/deployment) for more information.

## Design System (Figma)

- **Figma File:** [Daily Funds — Budget App Design System](https://www.figma.com/design/Tjp62BteCq7Xah1772ZnIR/Daily-Funds-%E2%80%94-Budget-App-Design-System)
- **Component & Token Map:** [designs/figma-design-system.json](designs/figma-design-system.json)
- **Live CSS Tokens:** [app/assets/css/main.css](app/assets/css/main.css)
