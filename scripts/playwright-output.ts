/** Local sessions keep rich output. CI only records attachments for disposable diagnostic runs. */
import type { PlaywrightTestConfig } from "@playwright/test";

export function playwrightOutput(diagnostics = false) {
  const ci = Boolean(process.env.CI);
  const capture = !ci || diagnostics;
  const reporter: PlaywrightTestConfig["reporter"] = ci
    ? [["./scripts/ci-playwright-reporter.mjs"]]
    : [["list"]];
  if (ci && diagnostics) reporter.push(["blob"]);
  return {
    reporter,
    capture: {
      trace: capture ? "retain-on-failure" : "off",
      video: capture ? "retain-on-failure" : "off",
      screenshot: capture ? "only-on-failure" : "off",
    } as const,
  };
}
