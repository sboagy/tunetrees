/** Verify CI vault reads, masking and child environments using synthetic credentials. */
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const runner = resolve("scripts/run-with-env.mjs");
const bootstrap = resolve("scripts/bootstrap-ci-env.mjs");
let directory: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  directory = realpathSync(mkdtempSync(join(tmpdir(), "tunetrees-ci-env-")));
  env = {
    PATH: `${directory}:${process.env.PATH}`,
    CI: "true",
    GITHUB_ENV: join(directory, "github-env"),
    OP_TEST_CALLS: join(directory, "calls"),
    OP_EXECUTABLE: join(directory, "op"),
  };
  // Any unexpected 1Password call fails without reaching the real CLI/API.
  writeFileSync(
    join(directory, "op"),
    '#!/bin/sh\necho unexpected-op >> "$OP_TEST_CALLS"\nexit 99\n',
    { mode: 0o755 }
  );
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

function run(script: string, args: string[], cwd = directory) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd,
    env,
    encoding: "utf8",
  });
}
function fakeOp() {
  writeFileSync(
    join(directory, "op"),
    `#!${process.execPath}
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
// The CI reader deliberately filters out OP_TEST_CALLS.
const calls = require('node:path').join(__dirname, 'calls');
fs.appendFileSync(calls, (args[0] === 'read' ? args.join(' ') : args[0]) + '\\n');
if (args[0] === 'read') {
  if (process.env.OP_SERVICE_ACCOUNT_TOKEN !== 'fixture-token') process.exit(99);
  process.stdout.write(args[1] === '${workerRef}' ? 'http://localhost:8787\\n' : 'fixture-password\\n');
}
else {
  const separator = args.indexOf('--');
  const child = spawnSync(args[separator + 1], args.slice(separator + 2), {
    stdio: 'inherit', env: { ...process.env, SECRET: 'fixture-secret', PUBLIC: 'literal' }
  });
  process.exit(child.status ?? 1);
}
`,
    { mode: 0o755 }
  );
}
const workerRef =
  "op://TuneTrees-CI/shared-local/Vite/VITE_WORKER_URL_TUNETREES";
const passwordRef = "op://TuneTrees-CI/shared-local/Test/ALICE_TEST_PASSWORD";
const expectedReads = `read ${workerRef}\nread ${passwordRef}\n`;

function bootstrapCi(extra = "", pythonPath = ".") {
  fakeOp();
  env.OP_SERVICE_ACCOUNT_TOKEN = "fixture-token";
  writeFileSync(
    join(directory, ".env.ci.template"),
    [
      `ALICE_TEST_PASSWORD="${passwordRef}"`,
      `VITE_WORKER_URL="${workerRef}"`,
      `PYTHONPATH=${pythonPath}`,
      "GITHUB_REPO=fixture/repo",
      "VITE_R2_AUDIO_BASE_URL=https://audio.invalid",
      extra,
    ].join("\n")
  );
  return run(bootstrap, [".env.ci.template"]);
}

function exportedEnv(): Record<string, string> {
  const output = readFileSync(env.GITHUB_ENV as string, "utf8");
  return Object.fromEntries(
    [...output.matchAll(/(\w+)<<([^\n]+)\n([\s\S]*?)\n\2\n/g)].map((match) => [
      match[1],
      match[3],
    ])
  );
}

describe("CI secret boundary", () => {
  it("runs nested commands with the inherited environment without op", () => {
    env.TUNETREES_LOADED_ENV = join(directory, ".env.local.template");
    env.SECRET = "inherited";
    const result = run(runner, [
      ".env.local.template",
      "--",
      process.execPath,
      runner,
      "./.env.local.template",
      "--",
      process.execPath,
      "-e",
      "console.log(process.env.SECRET)",
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("inherited");
  });
  it("refuses an unbootstrapped CI environment without calling op", () => {
    const result = run(runner, [
      ".env.local.template",
      "--",
      process.execPath,
      "-e",
      "process.exit(0)",
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("CI environment was not bootstrapped");
  });
  it("refuses to reuse staging secrets for production in CI", () => {
    env.TUNETREES_LOADED_ENV = join(directory, ".env.staging.template");
    const result = run(runner, [
      ".env.prod.template",
      "--",
      process.execPath,
      "-e",
      "process.exit(0)",
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("CI environment was not bootstrapped");
  });
  it("loads secrets once for nested local commands", () => {
    writeFileSync(join(directory, ".env.local.template"), "");
    fakeOp();
    delete env.CI;
    const result = run(runner, [
      ".env.local.template",
      "--",
      process.execPath,
      runner,
      "./.env.local.template",
      "--",
      process.execPath,
      "-e",
      "console.log(process.env.SECRET)",
    ]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("fixture-secret");
    expect(readFileSync(env.OP_TEST_CALLS as string, "utf8")).toBe("run\n");
  });
  it("preserves the child exit code", () => {
    env.TUNETREES_LOADED_ENV = join(directory, ".env.local.template");
    expect(
      run(runner, [
        ".env.local.template",
        "--",
        process.execPath,
        "-e",
        "process.exit(7)",
      ]).status
    ).toBe(7);
  });
  it("reads only the CI Worker URL and password, preserving runtime Supabase credentials", () => {
    env.SUPABASE_URL = "http://127.0.0.1:54321";
    const result = bootstrapCi('SUPABASE_URL="op://fixture/db/url"');
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(env.OP_TEST_CALLS as string, "utf8")).toBe(
      expectedReads
    );
    expect(exportedEnv()).toEqual({
      ALICE_TEST_PASSWORD: "fixture-password",
      TEST_USER_PASSWORD: "fixture-password",
      PYTHONPATH: ".",
      GITHUB_REPO: "fixture/repo",
      VITE_R2_AUDIO_BASE_URL: "https://audio.invalid",
      VITE_WORKER_URL: "http://localhost:8787",
      TUNETREES_LOADED_ENV: join(directory, ".env.local.template"),
    });
    expect(result.stdout).toContain("::add-mask::fixture-password");
  });
  it.each([".env.staging.template", ".env.prod.template"])(
    "resolves %s once and exports only its keys",
    (template) => {
      fakeOp();
      env.OP_SERVICE_ACCOUNT_TOKEN = "fixture-token";
      writeFileSync(
        join(directory, template),
        'SECRET="op://fixture/item/secret"\nPUBLIC=literal\n'
      );
      const result = run(bootstrap, [template]);
      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(env.OP_TEST_CALLS as string, "utf8")).toBe("run\n");
      expect(exportedEnv()).toEqual({
        SECRET: "fixture-secret",
        PUBLIC: "literal",
        TUNETREES_LOADED_ENV: join(directory, template),
      });
      expect(result.stdout).toContain("::add-mask::fixture-secret");
    }
  );
  it("exports quoted multiline CI settings and excludes unrelated overrides", () => {
    env.PUBLIC = "inherited";
    const result = bootstrapCi(
      'PUBLIC=file\nQUOTED="literal # value"\nMULTILINE="first\\nsecond"\nEMPTY=\nMISSING\n',
      '"literal # value\\nsecond"'
    );
    expect(result.status, result.stderr).toBe(0);
    expect(exportedEnv()).toEqual({
      ALICE_TEST_PASSWORD: "fixture-password",
      TEST_USER_PASSWORD: "fixture-password",
      PYTHONPATH: "literal # value\nsecond",
      GITHUB_REPO: "fixture/repo",
      VITE_R2_AUDIO_BASE_URL: "https://audio.invalid",
      VITE_WORKER_URL: "http://localhost:8787",
      TUNETREES_LOADED_ENV: join(directory, ".env.local.template"),
    });
    expect(readFileSync(env.OP_TEST_CALLS as string, "utf8")).toBe(
      expectedReads
    );
  });
  it.each([undefined, "", "op://fixture/item/secret"])(
    "rejects unresolved deployment values (%s) without fetching secrets again",
    (value) => {
      writeFileSync(
        join(directory, ".env.prod.template"),
        'SECRET="op://fixture/item/secret"\n'
      );
      env.SECRET = value;
      const result = run(bootstrap, [".env.prod.template", "--export"]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Missing resolved CI value: SECRET");
      expect(result.stdout).toBe("");
    }
  );
  it("reuses the same template from a Worker subdirectory", () => {
    mkdirSync(join(directory, "worker"));
    env.TUNETREES_LOADED_ENV = join(directory, ".env.local.template");
    const result = run(
      runner,
      [
        "../.env.local.template",
        "--",
        process.execPath,
        "-e",
        "process.exit(0)",
      ],
      join(directory, "worker")
    );
    expect(result.status, result.stderr).toBe(0);
  });
  it("blocks direct op calls in later CI steps", () => {
    env.GITHUB_PATH = join(directory, "github-path");
    env.RUNNER_TEMP = directory;
    const setup = bootstrapCi();
    expect(setup.status, setup.stderr).toBe(0);
    const guardDirectory = readFileSync(env.GITHUB_PATH, "utf8").trim();
    const result = spawnSync("op", ["read", "op://fixture/test/password"], {
      env: { ...env, PATH: `${guardDirectory}:${env.PATH}` },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("forbidden after CI bootstrap");
    expect(readFileSync(env.OP_TEST_CALLS as string, "utf8")).toBe(
      expectedReads
    );
  });
});
