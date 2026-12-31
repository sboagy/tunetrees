/** Publish only file locations, statuses and timings. Never print test arguments or errors. */
import { appendFileSync } from "node:fs";
import { basename } from "node:path";

export default class SummaryReporter {
  attempts = 0;
  skipped = 0;
  failures = [];

  printsToStdio() {
    return true;
  }

  onTestEnd(test, result) {
    if (result.status === "skipped") {
      this.skipped++;
      return;
    }
    this.attempts++;
    if (result.status === "passed") return;
    const file = basename(test.location.file);
    const label = /^[a-zA-Z0-9_.-]+\.spec\.ts$/.test(file) ? file : "test";
    const status = ["failed", "timedOut", "interrupted"].includes(result.status)
      ? result.status
      : "error";
    this.failures.push(
      `- \`${label}:${Number(test.location.line)}\` ${status} (${Number(result.duration)} ms, retry ${Number(result.retry)})`
    );
  }

  onEnd(result) {
    const status = ["passed", "failed", "timedout", "interrupted"].includes(
      result.status
    )
      ? result.status
      : "unknown";
    const outcome =
      status === "passed" && this.attempts === 0 ? "no tests executed" : status;
    const lines = [
      `### Playwright ${outcome} in ${Math.round(result.duration / 1000)} s`,
      `${this.attempts} attempts, ${this.skipped} skipped, ${this.failures.length} unsuccessful attempts (including retries).`,
      ...this.failures.slice(0, 100),
    ];
    if (this.failures.length > 100) lines.push("Showing first 100 failures.");
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
    else console.log(lines.join("\n"));
  }
}
