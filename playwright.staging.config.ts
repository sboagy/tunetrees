/// <reference types="node" />
// Staging smoke tests use scoped credentials and summary-only CI output.

import { defineConfig, devices } from "@playwright/test";
import { playwrightOutput } from "./scripts/playwright-output";

// dotenv is intentionally omitted here — staging tests are run via
// `op run --env-file=".env.staging.template"` which injects env vars
// (including STAGING_BASE_URL) at runtime. The hardcoded fallback below
// only applies when running outside op run (e.g. quick local smoke tests).
const baseURL =
  process.env.STAGING_BASE_URL ?? "https://staging.tunetrees-pwa.pages.dev";

const output = playwrightOutput();

export default defineConfig({
  testDir: "./e2e/staging",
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
