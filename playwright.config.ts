/// <reference types="node" />
import { defineConfig, devices } from "@playwright/test";
import { existsSync } from "node:fs";
const baseURL = "http://127.0.0.1:4109";
export default defineConfig({
  testDir: "./tests/playwright",
  workers: 1,
  timeout: 60000,
  expect: { timeout: 12000 },
  use: {
    ...devices["Pixel 7"],
    timezoneId: "America/Los_Angeles",
    baseURL,
    channel: existsSync("/Applications/Google Chrome.app") ? "chrome" : undefined,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node tests/playwright/server.mjs",
    url: baseURL,
    env: { E2E_ORIGIN: baseURL },
    reuseExistingServer: false,
    timeout: 180000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 8000 },
  },
});
