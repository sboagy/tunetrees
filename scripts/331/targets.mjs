/** Select pinned Worker, project, rollback configuration and vault for provisioning. */
import { workerTargets } from "../lib/worker-target.mjs";

const environments = {
  staging: {
    ...workerTargets.staging,
    environment: "staging",
    vault: "TuneTrees-Staging",
    token: "TT_STAGING_SERVICE_ACCOUNT_TOKEN",
    workerItem: "TuneTrees Staging Worker",
    original: "9514b1eccf354ebcb33d7ca490d5cbde",
    originalName: "tunetrees-staging-db",
    candidateName: "tunetrees-staging-sync",
  },
  production: {
    ...workerTargets.production,
    environment: "production",
    vault: "TuneTrees-Production",
    token: "TT_PRODUCTION_SERVICE_ACCOUNT_TOKEN",
    workerItem: "TuneTrees Production Worker",
    original: "541252cc94ca43cf83aa01ec4936726f",
    originalName: "tunetrees-hyperdrive",
    candidateName: "tunetrees-production-sync",
  },
};

export function provisioningTarget(environment) {
  if (!Object.hasOwn(environments, environment))
    throw new Error("Expected staging or production");
  return environments[environment];
}

export function parseCommand(args, modes, defaultMode, usage) {
  const [environment, mode = defaultMode, ...extra] = args;
  if (
    !Object.hasOwn(environments, environment) ||
    extra.length ||
    !modes.includes(mode)
  ) {
    console.error(`Usage: node scripts/331/${usage}`);
    process.exitCode = 1;
    return null;
  }
  return { target: provisioningTarget(environment), mode };
}

export function checkedProject(value, target) {
  if (!target) return stagingProject(value);
  if (value !== `https://${target.project}.supabase.co`)
    throw new Error("Unexpected Supabase project");
  return target.project;
}

// Cloudflare lists the deployment currently serving traffic first.
export function activeDeployment(result) {
  const current = result?.deployments?.[0];
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  if (!uuid.test(current?.id) || !Array.isArray(current.versions))
    throw new Error("Missing or invalid active deployment");
  const versions = current.versions.map(({ version_id, percentage }) => {
    if (
      !uuid.test(version_id) ||
      !Number.isFinite(percentage) ||
      percentage < 0 ||
      percentage > 100
    )
      throw new Error("Invalid Worker version or traffic percentage");
    return { version_id, percentage };
  });
  if (!versions.length) throw new Error("Deployment has no active versions");
  return { deployment_id: current.id, versions };
}
export function stagingProject(value) {
  const url = new URL(value);
  const match = /^([a-z0-9]{20})\.supabase\.co$/.exec(url.hostname);
  if (
    !match ||
    match[1] === workerTargets.production.project ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Expected a hosted staging project URL");
  return match[1];
}

export function checkOrigin(host, user, project) {
  return (
    host === `db.${project}.supabase.co` ||
    (host?.endsWith(".pooler.supabase.com") && user?.endsWith(`.${project}`))
  );
}

// Keep the first request compatible with unpaginated responses. Never decide
// that a configuration is absent from a partial or inconsistent list.
export async function listHyperdrives(readPage) {
  const configs = [];
  let total;
  for (let page = 1; ; page++) {
    const { result, result_info: info } = await readPage(
      page === 1 ? "" : `?page=${page}`
    );
    if (!Array.isArray(result))
      throw new Error("Invalid Hyperdrive configuration list");
    if (page === 1 && !info) return result;
    total ??= info?.total_count;
    if (
      !Number.isSafeInteger(total) ||
      info?.total_count !== total ||
      info.page !== page ||
      configs.length + result.length > total ||
      (!result.length && configs.length < total)
    )
      throw new Error("Incomplete Hyperdrive pagination");
    configs.push(...result);
    if (configs.length === total) return configs;
  }
}

export function summarizeCloudflare(
  configs,
  project,
  target = environments.staging
) {
  const { original, originalName, candidateName, environment } = target;
  const current = configs.find((item) => item.id === original);
  const candidate = configs.find((item) => item.name === candidateName);
  const origin = current?.origin;
  return {
    existing_id: original,
    [`existing_matches_${environment}`]: Boolean(
      origin?.database === "postgres" &&
        checkOrigin(origin.host, origin.user, project)
    ),
    existing_name_matches: current?.name === originalName,
    existing_login_is_postgres: origin?.user?.split(".")[0] === "postgres",
    existing_cache_disabled: current?.caching?.disabled === true,
    candidate_exists: Boolean(candidate),
    candidate_matches: Boolean(
      candidate?.origin?.host === `db.${project}.supabase.co` &&
        candidate.origin.port === 5432 &&
        candidate.origin.database === "postgres" &&
        candidate.origin.user === "tunetrees_worker" &&
        candidate.caching?.disabled === true
    ),
  };
}

// Only fixed diagnostic labels and booleans can cross the inspector boundary.
export class WorkerBindingError extends Error {}

function databaseOverrideProblems(binding) {
  const problems = [];
  if (binding("DATABASE_URL")) problems.push("DATABASE_URL present");
  const bypass = binding("BYPASS_HYPERDRIVE");
  if (bypass && (bypass.type !== "plain_text" || bypass.text !== "false"))
    problems.push(
      bypass.type === "plain_text" && bypass.text === "true"
        ? "BYPASS_HYPERDRIVE enabled"
        : "BYPASS_HYPERDRIVE cannot be verified as false"
    );
  return problems;
}

// An unreviewed candidate can never identify a live restricted binding.
export function workerBinding(settings, configs, target) {
  const { project } = target;
  if (
    !Array.isArray(settings?.bindings) ||
    settings.bindings.some((item) => typeof item?.name !== "string")
  )
    throw new WorkerBindingError("Missing or malformed Worker bindings");
  const binding = (name) =>
    settings.bindings.find((item) => item.name === name);
  const live = binding("HYPERDRIVE");
  const matches = live?.type === "hyperdrive" && live.id === target.original;

  const candidates = configs.filter(
    (item) => item.name === target.candidateName
  );
  const [reviewed] = candidates;
  const ready =
    Boolean(target.id) &&
    candidates.length === 1 &&
    reviewed.id === target.id &&
    summarizeCloudflare([reviewed], project, target).candidate_matches &&
    ["postgres", "postgresql"].includes(reviewed.origin.scheme);
  const switched =
    Boolean(target.id) && live?.type === "hyperdrive" && live.id === target.id;
  const problems = [];
  if (!live) problems.push("HYPERDRIVE missing");
  else if (live.type !== "hyperdrive")
    problems.push("HYPERDRIVE has unexpected type");
  else if (!matches && !switched)
    problems.push("HYPERDRIVE ID does not match either reviewed binding");
  if ((switched || candidates.length > 0) && !ready)
    problems.push("Restricted Hyperdrive is unreviewed or mismatched");
  problems.push(...databaseOverrideProblems(binding));
  if (problems.length) throw new WorkerBindingError(problems.join(", "));
  return {
    binding_matches_existing: matches,
    binding_matches_restricted: switched,
    reviewed_config_matches: ready,
    direct_url_present: false,
    bypass: false,
  };
}
