/** Create an unused Hyperdrive config. Never edit a Worker or an existing config. */
import { pathToFileURL } from "node:url";
import { CredentialError, targetCredentials } from "./credentials.mjs";
import {
  checkedProject,
  listHyperdrives,
  parseCommand,
  summarizeCloudflare,
} from "./targets.mjs";

const certificateId =
  /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;
class SetupError extends Error {}

export async function configure(mode, values, request, target) {
  const environment = target?.environment ?? "staging";
  const name = target?.candidateName ?? "tunetrees-staging-sync";
  if (!["--create", "--check"].includes(mode))
    throw new SetupError("Invalid mode.");
  const project = checkedProject(values.SUPABASE_URL, target);
  const {
    CLOUDFLARE_ACCOUNT_ID: account,
    HYPERDRIVE_TOKEN: token,
    WORKER_PASSWORD: password,
  } = values;
  if (
    !/^[a-f0-9]{32}$/i.test(account ?? "") ||
    !token ||
    (mode === "--create" && !/^[!-~]{32,100}$/.test(password ?? ""))
  )
    throw new SetupError(
      "Invalid account, API token or Worker password format."
    );

  async function api(step, body, query = "") {
    try {
      const response = await request(
        `https://api.cloudflare.com/client/v4/accounts/${account}/hyperdrive/configs${query}`,
        {
          method: body ? "POST" : "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: body ? JSON.stringify(body) : undefined,
          redirect: "error",
          signal: AbortSignal.timeout(30000),
        }
      );
      const data = await response.json().catch(() => null);
      if (!response.ok || data?.success !== true) {
        const code = data?.errors?.[0]?.code;
        const detail = Number.isSafeInteger(code)
          ? `, Cloudflare code ${code}`
          : "";
        throw new SetupError(
          `${step} failed (HTTP ${response.status}${detail}).`
        );
      }
      return data;
    } catch (error) {
      if (error instanceof SetupError) throw error;
      throw new SetupError(
        `${step} failed. Check connectivity and run --check.`
      );
    }
  }

  async function inspect(step) {
    const configs = await listHyperdrives((query) =>
      api(step, undefined, query)
    );
    const summary = summarizeCloudflare(configs, project, target);
    if (
      !summary[`existing_matches_${environment}`] ||
      !summary.existing_name_matches ||
      !summary.existing_login_is_postgres
    )
      throw new SetupError(
        `Existing ${environment} configuration differs from the rollback snapshot.`
      );
    const original = configs.find((c) => c.id === summary.existing_id);
    const matches = configs.filter((c) => c.name === name);
    const candidate = matches[0];
    if (
      matches.length > 1 ||
      (candidate &&
        (!summary.candidate_matches ||
          !/^[a-f0-9]{32}$/i.test(candidate.id) ||
          candidate.id === original.id ||
          !["postgres", "postgresql"].includes(candidate.origin.scheme)))
    )
      throw new SetupError(
        `Conflicting ${environment} configuration. No overwrite attempted.`
      );
    return { original, candidate };
  }

  const { original, candidate } = await inspect("Configuration lookup");
  if (original.mtls?.mtls_certificate_id)
    throw new SetupError(
      `Existing ${environment} uses a client certificate. Review before provisioning.`
    );
  const tls = original.mtls?.sslmode ?? "require";
  const ca = original.mtls?.ca_certificate_id;
  if (
    !["require", "verify-ca", "verify-full"].includes(tls) ||
    (tls !== "require" && (typeof ca !== "string" || !certificateId.test(ca)))
  )
    throw new SetupError("Review existing TLS settings before provisioning.");
  if (candidate) {
    const actual = candidate.mtls?.sslmode ?? "require";
    if (actual !== tls && actual !== "verify-full")
      throw new SetupError("Review candidate TLS settings before proceeding.");
    return {
      state: "existing",
      id: candidate.id,
      cache_disabled: true,
      tls: actual,
    };
  }
  if (mode === "--check")
    return { state: "absent", planned_tls: tls, planned_cache_disabled: true };
  const { result: created } = await api("Creation", {
    name,
    caching: { disabled: true },
    ...(tls === "require"
      ? {}
      : {
          mtls: { sslmode: tls, ca_certificate_id: ca },
        }),
    origin: {
      scheme: "postgres",
      host: `db.${project}.supabase.co`,
      port: 5432,
      database: "postgres",
      user: "tunetrees_worker",
      password,
    },
  });
  const { candidate: saved } = await inspect("Read-back");
  if (
    !saved ||
    saved.id !== created?.id ||
    (saved.mtls?.sslmode ?? "require") !== tls
  )
    throw new SetupError(
      "Could not confirm the new configuration. Run --check before retrying."
    );
  return { state: "created", id: saved.id, cache_disabled: true, tls };
}

export async function main(args) {
  const command = parseCommand(
    args,
    ["--check", "--create"],
    "--check",
    "create-hyperdrive.mjs staging|production [--check|--create]"
  );
  if (!command) return;
  const { target, mode } = command;
  const { environment, vault } = target;
  console.log(
    `Reading project and account from ${vault} and Hyperdrive token from TuneTrees-Private.`
  );
  if (mode === "--create")
    console.log(
      `Reading ${target.workerItem} password from TuneTrees-Private for creation.`
    );
  try {
    const summary = await configure(
      mode,
      targetCredentials(
        target,
        mode === "--create" ? "hyperdrive" : "hyperdriveCheck"
      ),
      fetch,
      target
    );
    console.log("[331] Hyperdrive", JSON.stringify(summary));
  } catch (error) {
    console.error(
      "[331]",
      error instanceof CredentialError || error instanceof SetupError
        ? error.message
        : `${environment} validation failed.`
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main(process.argv.slice(2));
