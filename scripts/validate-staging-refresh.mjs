/** Check the isolated refresh vault and both databases without exporting or restoring data. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import { PostgresClientError } from "./lib/postgres-tools.mjs";
import { toolEnv } from "./lib/tool-env.mjs";
import {
  checkRefreshReader,
  loadRefreshConfig,
  RefreshConfigError,
  runPsql,
  stagingHistoryPreflightSql,
} from "./refresh-staging-db.mjs";
import { resolveExecutable } from "./resolve-executable.mjs";

const fields = [
  "PRODUCTION_DATABASE_URL",
  "PRODUCTION_SUPABASE_URL",
  "STAGING_DATABASE_URL",
  "SUPABASE_URL",
  "ALICE_TEST_PASSWORD",
  "STAGING_INVITEES_JSON",
  "SUPABASE_SMTP_HOST",
];

function readField(reference) {
  return execFileSync(resolveExecutable("op"), ["read", reference], {
    env: toolEnv(["OP_SERVICE_ACCOUNT_TOKEN"]),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 20000,
  }).replace(/\r?\n$/, "");
}

export function resolveRefreshSettings(template, read) {
  const { SOURCE_ENV, TARGET_ENV, STAGING_SMTP_SAFE_HOST_PATTERN } = template;
  const settings = { SOURCE_ENV, TARGET_ENV, STAGING_SMTP_SAFE_HOST_PATTERN };
  const failed = [];
  for (const field of fields) {
    const reference = template[field];
    try {
      if (!reference?.startsWith("op://TuneTrees-Refresh/refresh/")) {
        failed.push(field);
        continue;
      }
      const value = read(reference);
      if (!value.trim() || value.trim().startsWith("op://")) failed.push(field);
      else settings[field] = value;
    } catch {
      failed.push(field);
    }
  }
  if (failed.length) {
    throw new RefreshConfigError(
      `Check these missing, empty or inaccessible refresh fields: ${failed.join(", ")}.`
    );
  }
  return settings;
}

// Compare only digests. Neither the input SQL nor the result contains invite
// addresses, UUIDs or passwords. Synthetic .test users need no production row.
export function invitationCheckSql(accounts) {
  const pairs = [];
  for (const [id, { address, kind }] of accounts) {
    if (kind === "test") continue;
    const digest = createHash("sha256")
      .update(`${id}:${address}`)
      .digest("hex");
    pairs.push(`('${digest}')`);
  }
  if (!pairs.length) return null;
  return `BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;
DO $check$
BEGIN
  IF EXISTS (
    VALUES ${pairs.join(", ")}
    EXCEPT
    SELECT encode(sha256(convert_to(id::text || ':' || lower(email), 'UTF8')), 'hex')
    FROM public.user_profile WHERE deleted IS NOT TRUE
  ) THEN
    RAISE EXCEPTION 'Unmatched invitation';
  END IF;
END;
$check$;
ROLLBACK;
`;
}

async function checkDatabase(label, failure, run) {
  try {
    await run();
  } catch (error) {
    if (error instanceof PostgresClientError) {
      throw new RefreshConfigError(`${failure} PostgreSQL: ${error.category}.`);
    }
    throw new RefreshConfigError(failure);
  }
  console.log(`Passed: ${label}.`);
}

export async function validateRefresh(settings) {
  const { accounts, sourceDatabaseUrl, targetDatabaseUrl } =
    await loadRefreshConfig(settings);
  console.log(
    "Passed: distinct projects and valid staging account configuration."
  );

  for (const [name, url] of [
    ["production", sourceDatabaseUrl],
    ["staging", targetDatabaseUrl],
  ]) {
    const label = `${name} connection with verified TLS`;
    await checkDatabase(
      label,
      `Cannot verify the ${name} connection. Check the database URL, login, host and certificate.`,
      () => runPsql(url, "-", label, "BEGIN READ ONLY; SELECT 1; ROLLBACK;\n")
    );
  }
  const historySql = await stagingHistoryPreflightSql();
  await checkDatabase(
    "staging migration history",
    "Cannot verify staging migration history. Run npm run db:staging:schema:preflight to inspect remote-only versions.",
    () =>
      runPsql(targetDatabaseUrl, "-", "staging migration history", historySql)
  );
  await checkDatabase(
    "production reader permissions",
    "Production reader check failed. Review tt_refresh_reader and sql_scripts/check_refresh_reader.sql.",
    () => checkRefreshReader(sourceDatabaseUrl)
  );
  const sql = invitationCheckSql(accounts);
  if (sql) {
    await checkDatabase(
      "invited UUID and email pairs match active production profiles",
      "Could not confirm all invitations. Check STAGING_INVITEES_JSON against active production profiles.",
      () => runPsql(sourceDatabaseUrl, "-", "invitation check", sql)
    );
  } else {
    console.log("No personal invitations configured.");
  }
}

if (import.meta.main) {
  try {
    if (!process.env.OP_SERVICE_ACCOUNT_TOKEN) {
      throw new RefreshConfigError(
        "Configure OP_SERVICE_ACCOUNT_TOKEN in staging-refresh."
      );
    }
    const template = parse(readFileSync(".env.refresh.template"));
    const settings = resolveRefreshSettings(template, readField);
    console.log("Passed: all seven refresh fields resolved.");
    await validateRefresh(settings);
    console.log("Validation passed. No data was exported or restored.");
  } catch (error) {
    console.error(
      error instanceof RefreshConfigError
        ? error.message
        : "Check STAGING_INVITEES_JSON and the staging test account list for invalid or duplicate entries and password rules."
    );
    process.exitCode = 1;
  }
}
