/** Resolve CI template or local Supabase settings and register secret masks before job export. */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { ciTestSettings } from "./lib/ci-test-env.mjs";
import { stagingSmoke, toolEnv } from "./lib/tool-env.mjs";
import { resolveExecutable } from "./resolve-executable.mjs";

const [template, mode] = process.argv.slice(2);
if (!process.env.GITHUB_ENV || !template) {
  throw new Error("Usage in GitHub Actions: bootstrap-ci-env.mjs <template>");
}
const environment = resolve(template);

function exportValue(key, value, secret = false) {
  if (value === undefined || value === "" || value.startsWith("op://")) {
    throw new Error(`Missing resolved CI value: ${key}`);
  }
  if (secret) {
    const escaped = value
      .replaceAll("%", "%25")
      .replaceAll("\r", "%0D")
      .replaceAll("\n", "%0A");
    console.log(`::add-mask::${escaped}`);
  }
  const delimiter = randomUUID();
  appendFileSync(
    process.env.GITHUB_ENV,
    `${key}<<${delimiter}\n${value}\n${delimiter}\n`
  );
}

if (mode === "--local-status") {
  // Called from the Rhizome directory after CI starts the local stack.
  let status;
  try {
    const supabase = resolveExecutable(
      "supabase",
      process.env.SUPABASE_EXECUTABLE
    );
    status = JSON.parse(
      execFileSync(supabase, ["status", "--output", "json"], {
        env: toolEnv(["DOCKER_HOST"]),
        stdio: ["ignore", "pipe", "ignore"],
        encoding: "utf8",
      })
    );
  } catch {
    throw new Error("Could not read local Supabase status.");
  }
  exportValue("SUPABASE_JWT_SECRET", status.JWT_SECRET, true);
  exportValue("SUPABASE_SERVICE_ROLE_KEY", status.SERVICE_ROLE_KEY, true);
  exportValue("SUPABASE_URL", status.API_URL);
  exportValue("VITE_SUPABASE_URL", status.API_URL);
  exportValue("SUPABASE_ANON_KEY", status.ANON_KEY);
  exportValue("VITE_SUPABASE_ANON_KEY", status.ANON_KEY);
  process.exit(0);
}

function readCiField(reference) {
  if (!process.env.OP_SERVICE_ACCOUNT_TOKEN) {
    throw new Error("The CI environment needs its 1Password service account.");
  }
  try {
    return execFileSync(
      resolveExecutable("op", process.env.OP_EXECUTABLE),
      ["read", reference],
      {
        env: toolEnv(["OP_SERVICE_ACCOUNT_TOKEN"]),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }
    ).replace(/\r?\n$/, "");
  } catch {
    throw new Error("Unable to resolve a CI test setting from 1Password.");
  }
}

function exportStagingSmoke(values) {
  if (environment !== resolve(".env.staging.template")) {
    throw new Error("Staging smoke checks require the staging template.");
  }
  // The two Supabase URL aliases share a vault field. Resolve it only once.
  const resolved = new Map();
  for (const key of stagingSmoke) {
    const ref = values[key];
    if (key === "STAGING_BASE_URL") {
      if (ref !== "https://staging.tunetrees.com") {
        throw new Error("Unexpected staging smoke origin.");
      }
      exportValue(key, ref);
      continue;
    }
    if (!ref?.startsWith("op://TuneTrees-Staging/shared-staging/")) {
      throw new Error(`Unexpected staging vault reference for ${key}`);
    }
    if (!resolved.has(ref)) resolved.set(ref, readCiField(ref));
    exportValue(key, resolved.get(ref), true);
  }
}

const isTest = environment === resolve(".env.ci.template");
if (
  !isTest &&
  ![resolve(".env.staging.template"), resolve(".env.prod.template")].includes(
    environment
  )
) {
  throw new Error("Unsupported CI template.");
}
const values = parse(readFileSync(environment));
if (mode === "--staging-smoke") {
  exportStagingSmoke(values);
} else if (isTest) {
  if (mode && mode !== "--ephemeral") throw new Error("Invalid CI test mode.");
  const { settings, password } = ciTestSettings(
    values,
    readCiField,
    mode === "--ephemeral"
  );
  exportValue("ALICE_TEST_PASSWORD", password, true);
  exportValue("TEST_USER_PASSWORD", password);
  for (const [key, value] of Object.entries(settings)) exportValue(key, value);
} else if (mode === "--export") {
  // Export only template keys, never the service account token. op run handles
  // resolution once; later job steps and all descendants inherit these values.
  for (const [key, value] of Object.entries(values)) {
    exportValue(key, process.env[key], value.startsWith("op://"));
  }
} else {
  // GitHub must receive the actual add-mask commands from the exporter.
  // CLI output masking would replace their values before GitHub registers them.
  execFileSync(
    resolveExecutable("op", process.env.OP_EXECUTABLE),
    [
      "run",
      "--no-masking",
      `--env-file=${environment}`,
      "--",
      process.execPath,
      fileURLToPath(import.meta.url),
      environment,
      "--export",
    ],
    { stdio: ["ignore", "inherit", "ignore"] }
  );
  process.exit(0);
}
// The npm scripts for Vite, Worker and Playwright all request the local stack.
// Mark that stack ready without opening the laptop template in Actions.
exportValue(
  "TUNETREES_LOADED_ENV",
  isTest ? resolve(".env.local.template") : environment
);

// Prevent a future test helper or subprocess from silently restoring API calls.
// GitHub adds this directory to PATH for subsequent steps in this job only.
if (process.env.GITHUB_PATH) {
  const guardDir = mkdtempSync(
    join(process.env.RUNNER_TEMP || tmpdir(), "tunetrees-no-op-")
  );
  writeFileSync(
    join(guardDir, "op"),
    "#!/bin/sh\necho '1Password access is forbidden after CI bootstrap; use the inherited environment.' >&2\nexit 1\n",
    { mode: 0o700 }
  );
  appendFileSync(process.env.GITHUB_PATH, `${guardDir}\n`);
}
console.log(
  `CI environment ready: ${environment}; subsequent commands reuse it.`
);
