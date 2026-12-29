/** Environment-specific read checks. Never log provider responses, secrets or exception text. */
import postgres from "postgres";
import { connection } from "../../worker/scripts/prepare-role.mjs";
import { failureCategory } from "../lib/safe-diagnostics.mjs";
import {
  activeDeployment,
  checkedProject,
  listHyperdrives,
  provisioningTarget,
  summarizeCloudflare,
  WorkerBindingError,
  workerBinding,
} from "./targets.mjs";

const report = (label, value) =>
  console.log("[331]", label, JSON.stringify(value));
const [, , mode, environment = "staging"] = process.argv;
let step = "validate project";
async function database() {
  step = `match database to ${environment} project`;
  const options = connection(environment, process.env);
  step = "read PostgreSQL role metadata";
  const db = postgres(options);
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

async function cloudflare(project, target) {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: deployToken } =
    process.env;
  step = "validate Cloudflare settings";
  if (!/^[a-f0-9]{32}$/i.test(account ?? "") || !deployToken)
    throw new Error(
      `Invalid ${environment} account or missing deployment token`
    );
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
    return data;
  }
  if (mode === "deployment") {
    step = `read active ${environment} Worker deployment`;
    const { result } = await get(
      `workers/scripts/${target.name}/deployments`,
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
  const configs = await listHyperdrives((query) =>
    get(`hyperdrive/configs${query}`, hyperdriveToken)
  );
  step = `check ${environment} Hyperdrive origin`;
  const summary = summarizeCloudflare(configs, project, target);
  report("Hyperdrive", summary);
  if (
    !summary[`existing_matches_${environment}`] ||
    !summary.existing_name_matches ||
    !summary.existing_login_is_postgres
  )
    throw new Error(`Rollback configuration does not match ${environment}`);
  step = `read ${environment} Worker bindings`;
  const { result: settings } = await get(
    `workers/scripts/${target.name}/settings`,
    deployToken
  );
  step = `validate ${environment} Worker bindings`;
  report("Worker", workerBinding(settings, configs, target));
}
try {
  const target = provisioningTarget(environment);
  step =
    mode === "database"
      ? `match database to ${environment} project`
      : `validate ${environment} project`;
  const project = checkedProject(process.env.SUPABASE_URL, target);
  if (mode === "database") await database();
  else if (["cloudflare", "deployment"].includes(mode))
    await cloudflare(project, target);
  else throw new Error(`Unknown ${environment} inspection mode`);
} catch (error) {
  report("Stopped", {
    step,
    reason:
      error instanceof WorkerBindingError
        ? error.message
        : (failureCategory(error.message) ?? "check failed"),
  });
  process.exitCode = 1;
}
