#!/usr/bin/env node

/**
 * Refresh staging from production while protecting the source database.
 * Check the target and schema, prepare the data dumps, then restore, sanitize
 * and verify staging data and its replication history.
 */

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import {
  preRestoreSql,
  verifyRestoredSyncSql,
} from "./lib/incremental-restore.mjs";
import { databaseEnv, runPostgres } from "./lib/postgres-tools.mjs";
import {
  stagingAccountRows,
  stagingAccounts,
} from "./lib/staging-accounts.mjs";
import { orderStagingCopyBlocks } from "./lib/staging-restore-order.mjs";
import {
  getLocalMigrations,
  reviewedStagingHistory,
} from "./run-supabase-schema-push.mjs";

const STAGING_EMAIL_DOMAIN = "staging.invalid";
const EMAIL_REGEX = String.raw`[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}`;

// Only use fixed text or known field names in these diagnostics.
export class RefreshConfigError extends Error {}

function requireEnv(settings, name) {
  const value = settings[name]?.trim();
  if (!value) {
    throw new RefreshConfigError(
      `Missing required environment variable: ${name}`
    );
  }
  return value;
}

export function projectRef(connection, apiUrl, production) {
  const { PGHOST, PGPORT, PGUSER, PGSSLMODE, PGPASSWORD, PGOPTIONS } =
    databaseEnv(connection);
  const ref = /^https:\/\/([a-z0-9-]+)\.supabase\.co\/?$/.exec(apiUrl)?.[1];
  const pooled = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(PGHOST);
  const login = pooled ? PGUSER.split(".")[0] : PGUSER;
  if (
    !ref ||
    !login ||
    !PGPASSWORD ||
    (pooled && PGPORT !== "5432") ||
    PGOPTIONS ||
    !["require", "verify-ca", "verify-full"].includes(PGSSLMODE) ||
    (pooled ? PGUSER !== `${login}.${ref}` : PGHOST !== `db.${ref}.supabase.co`)
  ) {
    throw new Error(
      "Expected a TLS PostgreSQL connection matching the Supabase project. Use port 5432 for session pooling."
    );
  }
  if (production && login !== "tt_refresh_reader") {
    throw new Error("Production export requires tt_refresh_reader.");
  }
  return ref;
}

function sqlLiteral(value) {
  if (value == null) {
    return "NULL";
  }
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function seedAccountsSql(rows) {
  return String.raw`
CREATE TEMP TABLE staging_accounts (
  id uuid PRIMARY KEY, email text UNIQUE NOT NULL,
  kind text NOT NULL, password_hash text NOT NULL
) ON COMMIT DROP;
COPY pg_temp.staging_accounts (id, email, kind, password_hash) FROM stdin;
${rows}\.
INSERT INTO auth.users (
  instance_id,
  id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  confirmation_token,
  recovery_token,
  email_change_token_new,
  email_change_token_current,
  email_change,
  reauthentication_token,
  phone_change,
  phone_change_token,
  created_at,
  updated_at,
  is_sso_user,
  is_anonymous,
  banned_until
)
SELECT
  '00000000-0000-0000-0000-000000000000'::uuid,
  s.id,
  'authenticated',
  'authenticated',
  s.email,
  s.password_hash,
  now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb,
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  '',
  now(),
  now(),
  false,
  false,
  CASE WHEN s.kind = 'disabled' THEN '9999-01-01 00:00:00+00'::timestamptz END
FROM pg_temp.staging_accounts AS s;

`;
}

function runRefreshTool(command, databaseUrl, args, label, input) {
  return runPostgres(command, databaseUrl, args, {
    label,
    input,
    verifiedRootCert: resolve(
      import.meta.dirname,
      "../config/supabase-prod-ca-2021.crt"
    ),
  });
}

export function runPsql(databaseUrl, sqlPath, label, input) {
  return runRefreshTool(
    "psql",
    databaseUrl,
    ["--set=ON_ERROR_STOP=1", "--no-psqlrc", "--quiet", "--file", sqlPath],
    label,
    input
  );
}

function verifyDeclaredSmtpHost(settings) {
  const smtpHost = settings.SUPABASE_SMTP_HOST?.trim() ?? "";
  const safeHostPattern = settings.STAGING_SMTP_SAFE_HOST_PATTERN?.trim();

  if (!smtpHost) {
    throw new RefreshConfigError(
      "Missing required environment variable: SUPABASE_SMTP_HOST"
    );
  }

  if (!safeHostPattern) {
    throw new RefreshConfigError(
      "Missing required environment variable: STAGING_SMTP_SAFE_HOST_PATTERN"
    );
  }

  let pattern;
  try {
    pattern = new RegExp(safeHostPattern, "i");
  } catch {
    throw new RefreshConfigError(
      "STAGING_SMTP_SAFE_HOST_PATTERN contains invalid regex syntax."
    );
  }

  if (!pattern.test(smtpHost)) {
    throw new RefreshConfigError(
      "Refusing to run because SUPABASE_SMTP_HOST does not match STAGING_SMTP_SAFE_HOST_PATTERN."
    );
  }

  console.log(
    "Declared staging SMTP host matched. Staging can deliver real email."
  );
}

function schemaPreflightSql(tables) {
  const rows = tables
    .map(
      ({ schema, table }) =>
        `(${sqlLiteral(schema)}, ${sqlLiteral(table)}, ${sqlLiteral(
          `${schema}.${table}`
        )})`
    )
    .join(",\n    ");

  return `
DO $$
DECLARE
  missing_tables text;
BEGIN
  WITH expected(schema_name, table_name, regclass_name) AS (
    VALUES
    ${rows}
  )
  SELECT string_agg(format('%I.%I', schema_name, table_name), ', ')
  INTO missing_tables
  FROM expected
  WHERE to_regclass(regclass_name) IS NULL;

  IF missing_tables IS NOT NULL THEN
    RAISE EXCEPTION 'Staging schema is missing required table(s): %. Apply TuneTrees migrations to staging before running db:staging:refresh.', missing_tables;
  END IF;
END $$;
`;
}

export function sanitizeAndValidateSql() {
  const userWhitelistMatch =
    "EXISTS (SELECT 1 FROM pg_temp.staging_accounts s WHERE s.id = u.id AND s.kind <> 'disabled')";
  const profileWhitelistMatch =
    "EXISTS (SELECT 1 FROM pg_temp.staging_accounts s WHERE s.id = p.id AND s.kind <> 'disabled')";
  return `
INSERT INTO public.user_profile (
  id,
  name,
  email,
  sync_version,
  last_modified_at,
  deleted
)
SELECT
  s.id,
  initcap(split_part(s.email, '@', 1)),
  s.email,
  1,
  now(),
  false
FROM pg_temp.staging_accounts AS s
WHERE s.kind = 'test'
ON CONFLICT (id) DO NOTHING;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_temp.staging_accounts s
    LEFT JOIN public.user_profile p ON p.id = s.id
    WHERE s.kind <> 'disabled'
      AND (p.id IS NULL OR p.deleted OR lower(p.email) IS DISTINCT FROM s.email)
  ) THEN
    RAISE EXCEPTION 'Staging login does not match an active profile';
  END IF;
  IF EXISTS (
    SELECT 1 FROM auth.users u
    FULL JOIN pg_temp.staging_accounts s ON u.id = s.id
    WHERE u.id IS NULL OR s.id IS NULL OR u.email IS DISTINCT FROM s.email
      OR u.encrypted_password IS DISTINCT FROM s.password_hash
      OR (s.kind = 'disabled') IS DISTINCT FROM coalesce(u.banned_until > now(), false)
  ) THEN
    RAISE EXCEPTION 'Unexpected staging login state';
  END IF;
END $$;

UPDATE public.user_profile AS p
SET
  name = 'Staging User ' || left(p.id::text, 8),
  email = 'scrubbed-' || p.id::text || '@${STAGING_EMAIL_DOMAIN}',
  phone = NULL,
  phone_verified = NULL,
  avatar_url = NULL,
  last_modified_at = now()
WHERE NOT (${profileWhitelistMatch});

INSERT INTO auth.identities (
  provider_id,
  user_id,
  identity_data,
  provider,
  created_at,
  updated_at
)
SELECT
  u.id::text,
  u.id,
  jsonb_build_object(
    'sub', u.id::text,
    'email', u.email,
    'email_verified', true,
    'phone_verified', false
  ),
  'email',
  coalesce(u.created_at, now()),
  now()
FROM auth.users AS u
ON CONFLICT (provider_id, provider) DO UPDATE
SET
  user_id = excluded.user_id,
  identity_data = excluded.identity_data,
  updated_at = excluded.updated_at;

DO $$
DECLARE
  bad_count integer;
BEGIN
  SELECT count(*)
  INTO bad_count
  FROM auth.users AS u
  WHERE NOT (${userWhitelistMatch})
    AND u.email !~* ('^[^@]+@${STAGING_EMAIL_DOMAIN.replaceAll(".", String.raw`\.`)}$');
  IF bad_count > 0 THEN
    RAISE EXCEPTION 'Non-whitelisted auth.users rows retained unsafe emails: %', bad_count;
  END IF;

  SELECT count(*)
  INTO bad_count
  FROM auth.users AS u
  WHERE NOT (${userWhitelistMatch})
    AND (
      coalesce(u.raw_user_meta_data::text, '') ~* ${sqlLiteral(EMAIL_REGEX)}
      OR coalesce(u.raw_app_meta_data::text, '') ~* ${sqlLiteral(EMAIL_REGEX)}
    );
  IF bad_count > 0 THEN
    RAISE EXCEPTION 'Non-whitelisted auth.users metadata retained email-shaped strings: %', bad_count;
  END IF;

  SELECT count(*)
  INTO bad_count
  FROM auth.users AS u
  WHERE u.confirmation_token IS NULL
     OR u.recovery_token IS NULL
     OR u.email_change_token_new IS NULL
     OR u.email_change_token_current IS NULL
     OR u.email_change IS NULL
     OR u.reauthentication_token IS NULL
     OR u.phone_change IS NULL
     OR u.phone_change_token IS NULL;
  IF bad_count > 0 THEN
    RAISE EXCEPTION 'auth.users contains NULL GoTrue string token fields that break password login: %', bad_count;
  END IF;

  SELECT count(*)
  INTO bad_count
  FROM public.user_profile AS p
  WHERE NOT (${profileWhitelistMatch})
    AND (
      p.email IS NULL OR p.name IS NULL OR p.email !~* ('^[^@]+@${STAGING_EMAIL_DOMAIN.replaceAll(".", String.raw`\.`)}$')
      OR p.phone IS NOT NULL
      OR p.phone_verified IS NOT NULL
      OR p.avatar_url IS NOT NULL
      OR p.name !~ '^Staging User '
    );
  IF bad_count > 0 THEN
    RAISE EXCEPTION 'Non-whitelisted public.user_profile rows retained PII-looking values: %', bad_count;
  END IF;

  SELECT count(*)
  INTO bad_count
  FROM auth.identities AS i
  LEFT JOIN auth.users AS u ON u.id = i.user_id
  WHERE u.id IS NULL
    OR i.provider <> 'email'
    OR i.provider_id <> i.user_id::text
    OR i.identity_data->>'email' IS DISTINCT FROM u.email
    OR i.identity_data::text ~* ${sqlLiteral(EMAIL_REGEX)}
       AND i.identity_data->>'email' !~* ('^[^@]+@${STAGING_EMAIL_DOMAIN.replaceAll(".", String.raw`\.`)}$')
       AND NOT (${userWhitelistMatch});
  IF bad_count > 0 THEN
    RAISE EXCEPTION 'auth.identities contains unsafe or non-email staging rows: %', bad_count;
  END IF;

  SELECT count(*)
  INTO bad_count
  FROM auth.users AS u
  LEFT JOIN auth.identities AS i
    ON i.user_id = u.id
   AND i.provider = 'email'
   AND i.provider_id = u.id::text
  WHERE i.id IS NULL;
  IF bad_count > 0 THEN
    RAISE EXCEPTION 'auth.users rows missing synthesized email identities: %', bad_count;
  END IF;
END $$;
`;
}

function refreshProject(connection, origin, production) {
  try {
    return projectRef(connection, origin, production);
  } catch {
    throw new RefreshConfigError(
      "For pooled connections use the session pooler on port 5432. " +
        (production
          ? "Check PRODUCTION_DATABASE_URL and PRODUCTION_SUPABASE_URL. Use tt_refresh_reader with TLS on the same project."
          : "Check STAGING_DATABASE_URL and SUPABASE_URL. Use TLS on the same staging project.")
    );
  }
}

export async function loadRefreshConfig(settings) {
  const sourceEnv = requireEnv(settings, "SOURCE_ENV");
  const targetEnv = requireEnv(settings, "TARGET_ENV");
  const sourceDatabaseUrl = requireEnv(settings, "PRODUCTION_DATABASE_URL");
  const targetDatabaseUrl = requireEnv(settings, "STAGING_DATABASE_URL");
  const stagingSupabaseUrl = requireEnv(settings, "SUPABASE_URL");
  const productionSupabaseUrl = requireEnv(settings, "PRODUCTION_SUPABASE_URL");

  if (sourceEnv !== "production") {
    throw new RefreshConfigError(
      "Refusing to run unless SOURCE_ENV=production."
    );
  }

  if (targetEnv !== "staging") {
    throw new RefreshConfigError("Refusing to run unless TARGET_ENV=staging.");
  }

  const sourceRef = refreshProject(
    sourceDatabaseUrl,
    productionSupabaseUrl,
    true
  );
  const targetRef = refreshProject(
    targetDatabaseUrl,
    stagingSupabaseUrl,
    false
  );
  if (sourceRef === targetRef)
    throw new RefreshConfigError("Refusing to refresh a project from itself.");

  const whitelistPath = resolve(
    settings.STAGING_WHITELIST_PATH ?? "config/staging-whitelist.json"
  );
  const stagingTestUserPassword =
    settings.STAGING_TEST_USER_PASSWORD ?? settings.ALICE_TEST_PASSWORD;
  if (!stagingTestUserPassword) {
    throw new RefreshConfigError(
      "Missing STAGING_TEST_USER_PASSWORD or ALICE_TEST_PASSWORD for whitelisted staging test users."
    );
  }
  const accounts = stagingAccounts(
    await readFile(whitelistPath, "utf8"),
    requireEnv(settings, "STAGING_INVITEES_JSON"),
    stagingTestUserPassword
  );
  verifyDeclaredSmtpHost(settings);
  return { sourceDatabaseUrl, targetDatabaseUrl, accounts };
}

export function checkRefreshReader(sourceDatabaseUrl) {
  return runPsql(
    sourceDatabaseUrl,
    resolve("sql_scripts/check_refresh_reader.sql"),
    "production reader preflight"
  );
}

// The read-only preflight and the locked restore check the same rows.
async function stagingHistorySql() {
  const files = await getLocalMigrations(
    join(import.meta.dirname, "../supabase/migrations")
  );
  if (!files.length)
    throw new RefreshConfigError("No migration versions found.");
  const versions = files.map(({ version }) => `'${version}'`).join(", ");
  const reviewed = reviewedStagingHistory
    .map(([id, name]) => `(${sqlLiteral(id)}, ${sqlLiteral(name)})`)
    .join(", ");
  return `
DO $history$
BEGIN
  IF EXISTS (
    SELECT FROM supabase_migrations.schema_migrations AS history
    WHERE history.version NOT IN (${versions})
      AND NOT EXISTS (
        SELECT FROM (VALUES ${reviewed}) AS reviewed(version, name)
        WHERE reviewed.version = history.version AND reviewed.name = history.name
      )
  ) THEN
    RAISE EXCEPTION 'Unexpected staging migration history';
  END IF;
END;
$history$;`;
}

export async function stagingHistoryPreflightSql() {
  return `BEGIN READ ONLY;\n${await stagingHistorySql()}\nROLLBACK;\n`;
}

// Caller owns the restore transaction and holds this lock through commit.
export async function restoreHistoryGuardSql() {
  return `LOCK TABLE supabase_migrations.schema_migrations IN SHARE MODE;
${await stagingHistorySql()}`;
}

async function main() {
  const { sourceDatabaseUrl, targetDatabaseUrl, accounts } =
    await loadRefreshConfig(process.env);
  // Verify effective database permissions before any data leaves production.
  await checkRefreshReader(sourceDatabaseUrl);
  const workDir = await mkdtemp(join(tmpdir(), "tunetrees-staging-refresh-"));
  const publicDump = join(workDir, "public.sql");
  const combinedDump = join(workDir, "combined.sql");
  const schemaPreflightPath = join(workDir, "schema-preflight.sql");

  try {
    await runRefreshTool("pg_dump", sourceDatabaseUrl, [
      "--data-only",
      "--no-owner",
      "--no-acl",
      "-n",
      "public",
      "--exclude-table=public.sync_change_log",
      "--file",
      publicDump,
    ]);
    const publicSql = orderStagingCopyBlocks(
      await readFile(publicDump, "utf8")
    );
    const { rows, tables } = stagingAccountRows(publicSql, accounts);
    const authSql = seedAccountsSql(rows);
    const goalSeedPath = resolve("sql_scripts/seed_goal_configuration.sql");
    // Fail before truncation if the checked-in restore seed is unavailable.
    await readFile(goalSeedPath, "utf8");
    const expectedTables = [
      { schema: "auth", table: "users" },
      { schema: "auth", table: "identities" },
      ...Array.from(tables, (table) => ({ schema: "public", table })),
    ];
    await writeFile(schemaPreflightPath, schemaPreflightSql(expectedTables));
    // Recheck under a lock in the restore transaction, before any TRUNCATE.
    const historyGuard = await restoreHistoryGuardSql();
    // This trusted transaction restores shared definitions; ordinary Worker
    // connections never set this migration-only authorization flag.
    await writeFile(
      combinedDump,
      `${historyGuard}\nSET LOCAL tunetrees.goal_seed_write = 'on';\n${preRestoreSql()}\n${authSql}\n${publicSql}\n${sanitizeAndValidateSql()}\n${verifyRestoredSyncSql()}`
    );

    await runPsql(
      targetDatabaseUrl,
      schemaPreflightPath,
      "staging schema preflight"
    );
    await runRefreshTool("psql", targetDatabaseUrl, [
      "--set=ON_ERROR_STOP=1",
      "--no-psqlrc",
      "--single-transaction",
      "--file",
      combinedDump,
    ]);
    // Production may still have the old goal schema/defaults. Reapply this
    // release's definitions without touching restored personal overrides.
    await runPsql(
      targetDatabaseUrl,
      goalSeedPath,
      "restore built-in goal defaults"
    );
    console.log(
      "Staging database refresh, sanitization, and validation completed."
    );
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
