/// <reference types="node" />
// Production smoke tests use scoped credentials and summary-only CI output.

import { defineConfig, devices } from "@playwright/test";
import { playwrightOutput } from "./scripts/playwright-output";

// Production smoke tests are run via `op run --env-file=".env.prod.template"`.
// The fallback URL is only for quick local checks outside GitHub Actions.
const baseURL =
  process.env.PRODUCTION_BASE_URL ?? "https://tunetrees-pwa.pages.dev";

const output = playwrightOutput();

export default defineConfig({
  testDir: "./e2e/production",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  forbidOnly: true,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: output.reporter,
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    ...output.capture,
  },
});
