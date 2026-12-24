/** Exercise real refresh SQL in a disposable, networkless PostgreSQL 17 container.
 * No host database settings, mounts, ports or application credentials are used.
 */
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { preRestoreSql } from "./lib/incremental-restore.mjs";
import {
  stagingAccountRows,
  stagingAccounts,
} from "./lib/staging-accounts.mjs";
import {
  restoreHistoryGuardSql,
  sanitizeAndValidateSql,
  seedAccountsSql,
  stagingHistoryPreflightSql,
} from "./refresh-staging-db.mjs";
import { resolveExecutable } from "./resolve-executable.mjs";

const invited = randomUUID();
const removed = randomUUID();
const testId = randomUUID();
const accounts = stagingAccounts(
  JSON.stringify([{ id: testId, email: "login@example.test" }]),
  JSON.stringify([
    { id: invited, email: "owner@example.org", method: "google" },
  ]),
  randomUUID()
);
const dump = `COPY public.user_profile (id, email) FROM stdin;
${invited}\towner@example.org
${removed}\tformer@example.org
\\.
`;
const seed = seedAccountsSql(stagingAccountRows(dump, accounts).rows);
const guard = await restoreHistoryGuardSql();
const preflight = await stagingHistoryPreflightSql();
const setup = `
CREATE SCHEMA supabase_migrations;
CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY, name text);
INSERT INTO supabase_migrations.schema_migrations VALUES
  ('20260217000000', NULL),
  ('20260315000001', 'cubefsrs_schema'),
  ('20260323000002', 'enable_incremental_sync'),
  ('20260707120000', 'enable_anonymous_sign_ins');
${preflight}
CREATE TABLE public.sync_change_log (
  table_name text PRIMARY KEY, changed_at text, revision bigint,
  last_removal_revision bigint, history_id uuid
);
CREATE FUNCTION public.sync_now_iso() RETURNS text LANGUAGE sql AS 'SELECT now()::text';
CREATE SCHEMA auth;
CREATE TABLE auth.users (
  id uuid PRIMARY KEY, instance_id uuid, aud text, role text, email text,
  encrypted_password text, email_confirmed_at timestamptz,
  raw_app_meta_data jsonb, raw_user_meta_data jsonb, confirmation_token text,
  recovery_token text, email_change_token_new text, email_change_token_current text,
  email_change text, reauthentication_token text, phone_change text,
  phone_change_token text, created_at timestamptz, updated_at timestamptz,
  is_sso_user boolean, is_anonymous boolean, banned_until timestamptz
);
CREATE TABLE auth.identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider_id text, provider text,
  user_id uuid REFERENCES auth.users, identity_data jsonb, created_at timestamptz,
  updated_at timestamptz, UNIQUE(provider_id,provider)
);
CREATE TABLE public.user_profile (
  id uuid PRIMARY KEY REFERENCES auth.users, email text, name text, phone text,
  phone_verified boolean, avatar_url text, sync_version int,
  last_modified_at timestamptz, deleted boolean DEFAULT false
);
ALTER TABLE public.user_profile ENABLE ROW LEVEL SECURITY;
CREATE ROLE tt_refresh_reader LOGIN BYPASSRLS;
GRANT SELECT ON public.user_profile TO tt_refresh_reader;
SET SESSION AUTHORIZATION tt_refresh_reader;
${readFileSync("sql_scripts/check_refresh_reader.sql", "utf8")}
RESET SESSION AUTHORIZATION;
BEGIN;
${guard}
${preRestoreSql()}
${seed}
${dump}
${sanitizeAndValidateSql()}
COMMIT;
`;
const verify = `
DO $verify$
BEGIN
  IF (SELECT count(*) FROM auth.users) <> 3 OR
     (SELECT count(*) FROM auth.identities) <> 3 OR
     NOT EXISTS (SELECT FROM auth.users WHERE id='${removed}' AND banned_until>now()
       AND encrypted_password='' AND email LIKE '%@staging.invalid') OR
     NOT EXISTS (SELECT FROM public.user_profile WHERE id='${removed}' AND email LIKE '%@staging.invalid') OR
     NOT EXISTS (SELECT FROM auth.users WHERE id='${invited}' AND banned_until IS NULL
       AND email='owner@example.org' AND encrypted_password='') OR
     NOT EXISTS (SELECT FROM auth.users WHERE id='${testId}' AND encrypted_password<>''
       AND banned_until IS NULL) THEN
    RAISE EXCEPTION 'Expected rebuilt staging accounts and identities';
  END IF;
END $verify$;
`;
const mismatch = `
${guard}
${preRestoreSql()}
${seed}
${dump.replace("owner@example.org", "wrong@example.org")}
${sanitizeAndValidateSql()}
`;

// Exercise each rejection in a transaction that must roll back on error.
function expectHistoryRejection(change) {
  return `if psql -Xq -1 -v ON_ERROR_STOP=1 -f - 2>"$dir/error" <<'DRIFT'
${change}
${guard}
DRIFT
then
  exit 1
fi
grep -q 'Unexpected staging migration history' "$dir/error"`;
}

// A failed psql -1 invocation must leave the previously verified accounts intact.
const input = `set -euo pipefail
dir=$(mktemp -d)
initdb -D "$dir/data" -A trust --no-sync >/dev/null
pg_ctl -D "$dir/data" -o "-k $dir -c listen_addresses='' " -l "$dir/server.log" -w start
trap 'pg_ctl -D "$dir/data" -m fast -w stop' EXIT
export PGHOST="$dir"
psql -Xq -v ON_ERROR_STOP=1 -f - <<'SUCCESS'
${setup}
${verify}
SUCCESS
${expectHistoryRejection("INSERT INTO supabase_migrations.schema_migrations VALUES ('99991231235959', 'cubefsrs_schema');")}
${expectHistoryRejection("UPDATE supabase_migrations.schema_migrations SET name = 'wrong' WHERE version = '20260323000002';")}
${expectHistoryRejection("UPDATE supabase_migrations.schema_migrations SET name = NULL WHERE version = '20260707120000';")}
if psql -Xq -1 -v ON_ERROR_STOP=1 -f - 2>"$dir/error" <<'MISMATCH'
${mismatch}
MISMATCH
then
  exit 1
fi
grep -q 'Staging login does not match an active profile' "$dir/error"
psql -Xq -v ON_ERROR_STOP=1 -f - <<'ROLLBACK_CHECK'
${verify}
ROLLBACK_CHECK
`;
// Keep repository binaries and the invoking shell's PATH out of the Docker lookup.
const dockerPath =
  process.platform === "darwin"
    ? "/Applications/Docker.app/Contents/Resources/bin:/usr/bin:/bin"
    : "/usr/bin:/bin";
const result = spawnSync(
  resolveExecutable("docker", undefined, dockerPath),
  [
    "run",
    "--rm",
    "--network",
    "none",
    "--user",
    "postgres",
    "-i",
    "--entrypoint",
    "bash",
    "postgres:17",
    "-s",
  ],
  {
    input,
    env: { PATH: dockerPath, HOME: process.env.HOME },
    stdio: ["pipe", "inherit", "inherit"],
  }
);
if (result.status !== 0)
  throw new Error("Isolated PostgreSQL refresh regression failed.");
