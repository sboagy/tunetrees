/** Read only named #331 fields using separate project service accounts. */
import { spawnSync } from "node:child_process";
import { toolEnv } from "../lib/tool-env.mjs";
import { workerTargets } from "../lib/worker-target.mjs";
import { resolveExecutable } from "../resolve-executable.mjs";

export class CredentialError extends Error {}

const staging = "op://TuneTrees-Staging/shared-staging";
const fields = new Map([
  ["SUPABASE_URL", `${staging}/Supabase/SUPABASE_URL`],
  ["DATABASE_URL", `${staging}/Supabase/DATABASE_URL`],
  ["CLOUDFLARE_ACCOUNT_ID", `${staging}/Cloudflare/CLOUDFLARE_ACCOUNT_ID`],
  ["CLOUDFLARE_API_TOKEN", `${staging}/Cloudflare/CLOUDFLARE_API_TOKEN`],
  [
    "HYPERDRIVE_TOKEN",
    "op://TuneTrees-Private/TuneTrees Hyperdrive Provisioning/password",
  ],
  [
    "WORKER_PASSWORD",
    "op://TuneTrees-Private/TuneTrees Staging Worker/password",
  ],
]);

const checks = new Map([
  ["database", ["SUPABASE_URL", "DATABASE_URL"]],
  [
    "deployment",
    ["SUPABASE_URL", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"],
  ],
  [
    "cloudflare",
    [
      "SUPABASE_URL",
      "CLOUDFLARE_ACCOUNT_ID",
      "CLOUDFLARE_API_TOKEN",
      "HYPERDRIVE_TOKEN",
    ],
  ],
  ["login", ["SUPABASE_URL", "DATABASE_URL", "WORKER_PASSWORD"]],
  [
    "hyperdriveCheck",
    ["SUPABASE_URL", "CLOUDFLARE_ACCOUNT_ID", "HYPERDRIVE_TOKEN"],
  ],
  [
    "hyperdrive",
    [
      "SUPABASE_URL",
      "CLOUDFLARE_ACCOUNT_ID",
      "HYPERDRIVE_TOKEN",
      "WORKER_PASSWORD",
    ],
  ],
]);

// Check the first vault field before requesting passwords or API tokens.
export function stagingCredentials(
  check,
  source = process.env,
  run = spawnSync
) {
  return credentials(check, source, run, workerTargets.staging.project);
}

export function credentials(check, source, run, expectedProject) {
  const names = checks.get(check);
  if (!names) throw new CredentialError("Unknown staging check");
  const usesProvisioning =
    names.includes("HYPERDRIVE_TOKEN") || names.includes("WORKER_PASSWORD");
  const stagingToken = source.TT_STAGING_SERVICE_ACCOUNT_TOKEN;
  const provisioningToken = source.OP_SERVICE_ACCOUNT_TOKEN;
  const valid = (token) => /^ops_\S+$/.test(token);
  if (!valid(stagingToken))
    throw new CredentialError(
      "Run source scripts/token-prompt staging for TuneTrees-Staging."
    );
  if (
    usesProvisioning &&
    (!valid(provisioningToken) || stagingToken === provisioningToken)
  )
    throw new CredentialError(
      "Run source scripts/token-prompt with a separate TuneTrees-Private token."
    );
  let executable;
  try {
    executable = resolveExecutable("op", source.OP_EXECUTABLE, source.PATH);
  } catch {
    throw new CredentialError(
      "Cannot locate a trusted 1Password CLI. Set OP_EXECUTABLE to its absolute path."
    );
  }
  const values = {};
  for (const name of names) {
    const ref = fields.get(name);
    const token = ref.startsWith(`${staging}/`)
      ? stagingToken
      : provisioningToken;
    const result = run(executable, ["read", ref], {
      env: { ...toolEnv([], source), OP_SERVICE_ACCOUNT_TOKEN: token },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 30000,
    });
    const value = result.stdout?.replace(/\r?\n$/, "");
    if (result.status !== 0 || !value || /[\r\n\0]/.test(value))
      throw new CredentialError(
        `Unable to read ${name} from ${ref.split("/")[2]}. Check the service account and item.`
      );
    if (
      name === "SUPABASE_URL" &&
      expectedProject &&
      value !== `https://${expectedProject}.supabase.co`
    )
      throw new CredentialError(
        "SUPABASE_URL does not match the reviewed staging project."
      );
    values[name] = value;
  }
  return values;
}
