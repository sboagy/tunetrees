/** Staging-only read checks. Never log provider responses, secrets or exception text. */
import postgres from "postgres";
import { failureCategory } from "../lib/safe-diagnostics.mjs";
import { workerTargets } from "../lib/worker-target.mjs";
import {
  activeDeployment,
  checkOrigin,
  stagingProject,
  summarizeCloudflare,
} from "./targets.mjs";

const report = (label, value) =>
  console.log("[331]", label, JSON.stringify(value));
let step = "validate staging project";
async function database(project) {
  step = "match database to staging project";
  const url = new URL(process.env.DATABASE_URL);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !checkOrigin(url.hostname, url.username, project) ||
    url.pathname !== "/postgres" ||
    url.searchParams.has("host") ||
    url.searchParams.has("hostaddr")
  )
    throw new Error("Unexpected staging database destination");
  step = "read PostgreSQL role metadata";
  const db = postgres(process.env.DATABASE_URL, {
    max: 1,
    prepare: false,
    connect_timeout: 10,
    onnotice: () => {},
  });
  try {
    const [state] = await db.begin(
      "read only",
      async (tx) => tx`
      SELECT current_setting('server_version_num')::int / 10000 AS major_version,
        current_database()='postgres' AS expected_database,
        rolcreaterole AS admin_can_create_roles,
        to_regrole('tunetrees_worker') IS NOT NULL AS login_exists,
        to_regrole('tunetrees_sync') IS NOT NULL AS sync_role_exists,
        EXISTS (SELECT FROM pg_roles WHERE rolname='tunetrees_worker' AND
          rolcanlogin AND NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication OR rolinherit))
          AS login_attributes_match,
        EXISTS (SELECT FROM pg_auth_members WHERE member=to_regrole('tunetrees_worker')
          AND roleid=to_regrole('tunetrees_sync')) AS membership_exists
      FROM pg_roles WHERE rolname=current_user`
    );
    if (!state?.expected_database)
      throw new Error("Unexpected connected database");
    report("Database", state);
  } finally {
    await db.end();
  }
}

async function cloudflare(project) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: deployToken } =
    process.env;
  step = "validate Cloudflare settings";
  if (!/^[a-f0-9]{32}$/i.test(account ?? "") || !deployToken)
    throw new Error("Invalid staging account or missing deployment token");
  async function get(path, token) {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${account}/${path}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!response.ok) {
      step += ` (HTTP ${response.status})`;
      throw new Error("Cloudflare request failed");
    }
    const data = await response.json();
    if (data.success !== true)
      throw new Error("Cloudflare returned an unsuccessful result");
    return data.result;
  }
  if (process.argv[2] === "deployment") {
    step = "read active staging Worker deployment";
    const result = await get(
      "workers/scripts/tunetrees-sync-worker-staging/deployments",
      deployToken
    );
    report("Deployment", activeDeployment(result));
    return;
  }
  step = "validate Hyperdrive credential";
  const hyperdriveToken = process.env.HYPERDRIVE_TOKEN;
  if (!hyperdriveToken || hyperdriveToken === deployToken)
    throw new Error("Separate Hyperdrive credential required");
  step = "list Hyperdrive configurations";
  const configs = await get("hyperdrive/configs", hyperdriveToken);
  step = "check staging Hyperdrive origin";
  const summary = summarizeCloudflare(configs, project);
  report("Hyperdrive", summary);
  if (!summary.existing_matches_staging)
    throw new Error("Rollback configuration does not match staging");
  step = "read staging Worker bindings";
  const settings = await get(
    "workers/scripts/tunetrees-sync-worker-staging/settings",
    deployToken
  );
  const binding = (name) =>
    settings.bindings.find((item) => item.name === name);
  const live = binding("HYPERDRIVE");
  const bypass = binding("BYPASS_HYPERDRIVE");
  const matches =
    live?.type === "hyperdrive" && live.id === summary.existing_id;
  const target = workerTargets.staging;
  const reviewed = configs.find((item) => item.id === target.id);
  const ready =
    project === target.project &&
    reviewed?.name === "tunetrees-staging-sync" &&
    summarizeCloudflare([reviewed], project).candidate_matches &&
    ["postgres", "postgresql"].includes(reviewed.origin.scheme);
  const switched = live?.type === "hyperdrive" && live.id === target.id;
  report("Worker", {
    binding_matches_existing: matches,
    binding_matches_restricted: switched,
    reviewed_config_matches: ready,
    direct_url_present: Boolean(binding("DATABASE_URL")),
    bypass:
      bypass && bypass.type !== "plain_text"
        ? "unknown"
        : bypass?.text === "true",
  });
  if (
    (!matches && !switched) ||
    ((switched || summary.candidate_exists) && !ready) ||
    binding("DATABASE_URL") ||
    (bypass && (bypass.type !== "plain_text" || bypass.text !== "false"))
  )
    throw new Error("Unexpected staging Worker binding or database override");
}
try {
  const project = stagingProject(process.env.SUPABASE_URL);
  if (process.argv[2] === "database") await database(project);
  else if (["cloudflare", "deployment"].includes(process.argv[2]))
    await cloudflare(project);
  else throw new Error("Unknown staging inspection mode");
} catch (error) {
  report("Stopped", {
    step,
    reason: failureCategory(error.message) ?? "check failed",
  });
  process.exitCode = 1;
}
