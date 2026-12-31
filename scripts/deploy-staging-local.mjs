#!/usr/bin/env node
/** Run the staging build, migration and Cloudflare deploy steps from the repo root. */

import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function run(command, args) {
  console.log(`Running ${command === "npm" ? args[1] : args[0]}`);
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    stdio: "inherit",
    shell: false,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

run(process.execPath, [
  "worker/scripts/prepare-role.mjs",
  "staging",
  "--target-only",
]);
run("npm", ["run", "build:staging"]);
run("npm", ["run", "db:staging:schema:push"]);
run("npm", ["run", "worker:deploy:staging"]);
run(process.execPath, [
  "scripts/run-with-env.mjs",
  ".env.staging.template",
  "--scope=pages",
  "--",
  "npx",
  "wrangler",
  "pages",
  "deploy",
  "dist",
  "--project-name=tunetrees-pwa",
  "--branch=staging",
]);
