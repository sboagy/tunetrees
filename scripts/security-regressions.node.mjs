/** Regression checks for CI policy and safe output using only synthetic inputs. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import SummaryReporter from "./ci-playwright-reporter.mjs";
import {
  failureCategory,
  seedSummary,
  sqlSummary,
  summarizeLines,
  workerSummary,
} from "./lib/safe-diagnostics.mjs";
import { playwrightOutput } from "./playwright-output.ts";
import { projectRef } from "./refresh-staging-db.mjs";
import { requireKnownHistory } from "./run-supabase-schema-push.mjs";

const ci = readFileSync(".github/workflows/ci.yml", "utf8");
const manual = readFileSync(
  ".github/workflows/deploy-branch-staging.yml",
  "utf8"
);
function runCheck(text, marker, env) {
  const block = text.split(marker)[1].split("\n").slice(1);
  const end = block.findIndex((line) => !line.startsWith("          "));
  assert.ok(end > 0);
  return spawnSync("/bin/bash", ["-ec", block.slice(0, end).join("\n")], {
    env,
  }).status;
}

test("staging retries require the deployed and refreshed revision in this run attempt", () => {
  const env = {
    GITHUB_RUN_ID: "7",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_SHA: "abc",
    DEPLOYED: "7:2:abc",
  };
  const check = (extra) =>
    runCheck(ci, "run: &check-attempt |", { ...env, ...extra });
  assert.equal(check({ DEPLOYED: "7:1:abc" }), 1);
  assert.equal(check({ DEPLOYED: "8:2:def" }), 1);
  assert.equal(check({ REFRESHED: "7:1:abc" }), 1);
  assert.equal(check({ REFRESHED: "7:2:def" }), 1);
  assert.equal(check({ REFRESHED: "" }), 1);
  assert.equal(check({}), 0);
  assert.equal(check({ REFRESHED: "7:2:abc" }), 0);
  assert.match(
    ci,
    /needs: \[deploy-staging, refresh-staging\][\s\S]*run: \*check-attempt[\s\S]*Create successful staging/
  );
});
test("only a full reviewed SHA can enter the manual staging job", () => {
  const check = (DEPLOY_REF) =>
    runCheck(manual, "Require a full commit SHA\n        run: |", {
      DEPLOY_REF,
    });
  for (const invalid of [
    "main",
    "1234567",
    "a".repeat(41),
    "z".repeat(40),
    `${"a".repeat(40)}\n`,
  ])
    assert.equal(check(invalid), 1);
  assert.equal(check("a".repeat(40)), 0);
  assert.match(
    manual,
    /needs: verify-ref[\s\S]*Resolve staging secrets using main/
  );
});

test("main rejects branch-only migration history", () => {
  assert.doesNotThrow(() => requireKnownHistory([]));
  assert.throws(
    () => requireKnownHistory(["20261223112345"]),
    /Unknown migration/
  );
  assert.match(ci, /db:staging:schema:push -- --require-known-history/);
});

for (const login of ["postgres", "tt_refresh_reader"])
  test(`${login} must use session pooling`, () => {
    const url = new URL(
      "postgres://pool.pooler.supabase.com:5432/postgres?sslmode=require"
    );
    url.username = `${login}.fixture`;
    url.password = "synthetic";
    const check = () =>
      projectRef(
        url.href,
        "https://fixture.supabase.co",
        login === "tt_refresh_reader"
      );
    assert.equal(check(), "fixture");
    url.port = "6543";
    assert.throws(check, /5432/);
  });

test("Worker and tool output is reconstructed from complete lines on both streams", async () => {
  const output = [];
  for (const classify of [workerSummary, failureCategory]) {
    const stream = new PassThrough();
    summarizeLines(stream, classify, (message) => output.push(message));
    stream.write(
      "Authorization: Bearer synthetic\n[wrangler:info] GET /api/media/view?token=synth"
    );
    stream.write(
      "etic 200 OK (18ms)\r\n[PUSH] Processing 2 changes from client\n"
    );
    stream.end(
      "[PERF] http.sync.request.total durationMs=21\nsynthetic connection refused\n"
    );
    await once(stream, "end");
  }
  assert.deepEqual(output, [
    "[HTTP] GET /api/media/view 200 18ms",
    "[PUSH] Processing 2 changes",
    "[PERF] http.sync.request.total 21ms",
    "[worker] connection refused",
    "connection refused",
  ]);
  assert.equal(sqlSummary("DELETE 12"), "DELETE 12");
  assert.equal(sqlSummary("DELETE 2 synthetic"), undefined);
  assert.equal(
    seedSummary(" seed rhythm_patterns | 7"),
    "[seed] seed rhythm_patterns = 7"
  );
  assert.equal(seedSummary("ROLLBACK"), "[seed] ROLLBACK");
  assert.equal(seedSummary("synthetic | 1"), undefined);
});
test("ordinary CI emits only safe failure locations and timing", (t) => {
  const messages = [];
  t.mock.method(console, "log", (message) => messages.push(message));
  const old = process.env.GITHUB_STEP_SUMMARY;
  delete process.env.GITHUB_STEP_SUMMARY;
  t.after(() => {
    if (old !== undefined) process.env.GITHUB_STEP_SUMMARY = old;
  });
  const reporter = new SummaryReporter();
  reporter.onTestEnd(
    {
      title: "synthetic",
      location: { file: "/synthetic/login.spec.ts", line: 42 },
    },
    {
      duration: 30,
      retry: 1,
      status: "failed",
      error: { message: "?token=synthetic" },
    }
  );
  reporter.onEnd({ duration: 1000, status: "failed" });
  assert.match(messages[0], /login.spec.ts:42.*30 ms/);
  assert.doesNotMatch(messages[0], /synthetic/);
});
test("diagnostic blobs are opt-in and all upload steps require successful encryption", (t) => {
  const old = process.env.CI;
  t.after(() => {
    if (old === undefined) delete process.env.CI;
    else process.env.CI = old;
  });
  process.env.CI = "true";
  assert.deepEqual(Object.values(playwrightOutput().capture), [
    "off",
    "off",
    "off",
  ]);
  assert.equal(playwrightOutput(true).reporter[1][0], "blob");
  assert.equal(ci.match(/uses: actions\/upload-artifact/g)?.length, 2);
  assert.equal(
    ci.match(
      /steps\.encrypt\.outcome == 'success'\n +uses: actions\/upload-artifact[^\n]*\n +with:\n +name: diagnostics-[^\n]+\n +path: .*diagnostics\.tar\.gz\.age\n +if-no-files-found: error\n +retention-days: 1/g
    )?.length,
    2
  );
  assert.equal(
    ci.match(/inputs.diagnostics != true && github.ref/g)?.length,
    4
  );
  delete process.env.CI;
  assert.equal(playwrightOutput().capture.trace, "retain-on-failure");
});
