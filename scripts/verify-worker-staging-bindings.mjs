#!/usr/bin/env node
/** Check the staging Worker session policy, database and bucket bindings before deployment. */
import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import process from "node:process";

// Match the CLI resolved by the Worker deploy command, even on a Worker-only install.
const workerRequire = createRequire(
  new URL("../worker/package.json", import.meta.url)
);
const { unstable_readConfig: readConfig } = workerRequire("wrangler");

const ROOT_CONFIG_PATH = "worker/wrangler.toml";
const WORKER_CONFIG_PATH = "wrangler.toml";
const STAGING_BUCKET = "tunetrees-vault-staging";
const STAGING_WRITE_BINDING = "TUNETREES_VAULT";
const PRODUCTION_HYPERDRIVE_ID = "541252cc94ca43cf83aa01ec4936726f";
const PRODUCTION_SUPABASE_URL = "https://pjxuonglsvouttihjven.supabase.co";

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

async function main() {
  const stagingSupabaseUrl = requireEnv("SUPABASE_URL");
  if (stagingSupabaseUrl === PRODUCTION_SUPABASE_URL) {
    throw new Error("Staging SUPABASE_URL resolves to the production project.");
  }

  const configPath = await access(ROOT_CONFIG_PATH)
    .then(() => ROOT_CONFIG_PATH)
    .catch(() => WORKER_CONFIG_PATH);
  // Resolve the same environment as Wrangler, including inline tables and aliases.
  const staging = readConfig(
    { config: configPath, env: "staging" },
    { hideWarnings: true }
  );
  if (staging.name !== "tunetrees-sync-worker-staging") {
    throw new Error("Unexpected staging Worker name.");
  }
  if (staging.vars.REQUIRE_LIVE_SESSION !== "true") {
    throw new Error("Staging must check live Supabase sessions.");
  }
  if (staging.vars.MEDIA_ENVIRONMENT !== "staging") {
    throw new Error("Staging must identify missing media as staging-only.");
  }
  const [vault] = staging.r2_buckets;
  if (
    staging.r2_buckets.length !== 1 ||
    vault.binding !== STAGING_WRITE_BINDING ||
    vault.bucket_name !== STAGING_BUCKET ||
    (vault.preview_bucket_name !== undefined &&
      vault.preview_bucket_name !== STAGING_BUCKET)
  ) {
    throw new Error(
      "Staging must bind only TUNETREES_VAULT to tunetrees-vault-staging."
    );
  }
  const [database] = staging.hyperdrive;
  if (
    staging.hyperdrive.length !== 1 ||
    !database.id ||
    database.id === PRODUCTION_HYPERDRIVE_ID
  ) {
    throw new Error("Staging must have one non-production Hyperdrive binding.");
  }

  console.log("Staging Worker binding preflight passed.");
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
