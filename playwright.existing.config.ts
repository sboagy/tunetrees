/** Run focused Playwright checks against an externally managed local stack. */
import base from "./playwright.config";

export default {
  ...base,
  webServer: [],
  outputDir: "./test-results/existing",
};
