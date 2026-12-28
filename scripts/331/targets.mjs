/** Match the staging project and existing rollback binding without exposing connection strings. */
const original = "9514b1eccf354ebcb33d7ca490d5cbde";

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
    match[1] === "pjxuonglsvouttihjven" ||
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

export function summarizeCloudflare(configs, project) {
  const current = configs.find((item) => item.id === original);
  const candidate = configs.find(
    (item) => item.name === "tunetrees-staging-sync"
  );
  const origin = current?.origin;
  return {
    existing_id: original,
    existing_matches_staging: Boolean(
      origin?.database === "postgres" &&
        checkOrigin(origin.host, origin.user, project)
    ),
    existing_name_matches: current?.name === "tunetrees-staging-db",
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
