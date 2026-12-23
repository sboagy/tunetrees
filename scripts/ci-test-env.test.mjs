/** Verify the CI template and local-stack bootstrap without a vault or running services. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { parse } from "dotenv";
import { ciTestSettings } from "./lib/ci-test-env.mjs";

const template = parse(readFileSync(".env.ci.template"));
const localWorker = "http://localhost:8787";

test("CI reads only the Worker URL and password and exports public defaults", () => {
  const reads = [];
  const result = ciTestSettings(
    { ...template, UNRELATED: "ignored" },
    (ref) => {
      reads.push(ref);
      return ref === template.VITE_WORKER_URL ? localWorker : "synthetic-test";
    }
  );
  assert.deepEqual(reads, [
    template.VITE_WORKER_URL,
    template.ALICE_TEST_PASSWORD,
  ]);
  assert.equal(result.password, "synthetic-test");
  assert.deepEqual(result.settings, {
    PYTHONPATH: template.PYTHONPATH,
    GITHUB_REPO: template.GITHUB_REPO,
    VITE_R2_AUDIO_BASE_URL: template.VITE_R2_AUDIO_BASE_URL,
    VITE_WORKER_URL: localWorker,
  });
});

test("CI rejects a different vault before resolving either field", () => {
  for (const key of ["VITE_WORKER_URL", "ALICE_TEST_PASSWORD"]) {
    const changed = {
      ...template,
      [key]: template[key].replace("TuneTrees-CI", "TuneTrees-Dev"),
    };
    assert.throws(
      () => ciTestSettings(changed, assert.fail),
      /Unexpected CI vault/
    );
  }
});

test("CI rejects a remote Worker before requesting a password", () => {
  assert.throws(
    () =>
      ciTestSettings(template, (ref) => {
        assert.equal(ref, template.VITE_WORKER_URL);
        return "https://worker.invalid";
      }),
    /local Worker/
  );
});

test("CI rejects missing, unresolved and multiline password values", () => {
  for (const value of ["", "op://unresolved", "bad\ninput"]) {
    assert.throws(
      () =>
        ciTestSettings(template, (ref) =>
          ref === template.VITE_WORKER_URL ? localWorker : value
        ),
      /single-line/
    );
  }
});

function bootstrap(t, ...args) {
  const dir = mkdtempSync(join(tmpdir(), "tt-ci-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "job-env");
  const result = spawnSync(
    process.execPath,
    ["scripts/bootstrap-ci-env.mjs", ...args],
    {
      encoding: "utf8",
      env: { CI: "true", GITHUB_ENV: file, PATH: dir },
    }
  );
  return { file, result };
}

test("trusted jobs cannot silently switch to a temporary login or a laptop template", (t) => {
  const { result } = bootstrap(t, ".env.ci.template");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /needs its 1Password service account/);
  const laptop = bootstrap(t, ".env.local.template");
  assert.equal(laptop.result.status, 1);
  assert.match(laptop.result.stderr, /Unsupported CI template/);
});

test("disposable logins work without op and keep both aliases and the local npm marker", (t) => {
  const { file, result } = bootstrap(t, ".env.ci.template", "--ephemeral");
  assert.equal(result.status, 0);
  const lines = readFileSync(file, "utf8").trimEnd().split("\n");
  const job = {};
  for (let i = 0; i < lines.length; i += 3) {
    const [key, delimiter] = lines[i].split("<<");
    assert.equal(lines[i + 2], delimiter);
    job[key] = lines[i + 1];
  }
  assert.ok(job.ALICE_TEST_PASSWORD);
  assert.ok(job.TEST_USER_PASSWORD === job.ALICE_TEST_PASSWORD);
  assert.ok(result.stdout.includes(`::add-mask::${job.ALICE_TEST_PASSWORD}`));
  assert.equal(job.VITE_WORKER_URL, localWorker);
  assert.equal(job.TUNETREES_LOADED_ENV, resolve(".env.local.template"));
  assert.ok(!Object.hasOwn(job, "OP_SERVICE_ACCOUNT_TOKEN"));
});
