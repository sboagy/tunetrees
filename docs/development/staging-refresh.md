# Staging data and accounts

Main validates the refresh setup before deploying staging. Separate jobs then
deploy, refresh data and run smoke tests. A failed or skipped refresh cannot
produce promotion proof.
Manual branch deployments reuse current staging data. Run those workflows
from main and deploy only reviewed revisions.

## Media after refresh

Copied notes and audio references can name production files. Refresh does not
copy private vault objects. Staging reads only its own vault, so missing files
return 404. Check the original recording in production. Do not restore the
production binding to fix missing staging media. Application rhythm samples
are copied separately. BYOS destinations can still be present in copied profiles.

## Configure the refresh

1. Create a dedicated PostgreSQL login named `tt_refresh_reader` for the
   production database after reviewing the source tables and permissions.
   It needs schema usage on `public`, SELECT on the exported application
   tables and sequences, and BYPASSRLS to read every owner's rows. Exclude
   `public.sync_change_log`. Use explicit grants and read-only transactions
   by default. Do not grant membership in `pg_read_all_data`, Auth access,
   ownership, write privileges or role administration.
2. Review the privileges granted to all roles through PUBLIC, especially
   functions that run with their owner's privileges. A read-only session
   default does not prevent a client from changing it. Run
   [the reader check](../../sql_scripts/check_refresh_reader.sql) as this
   login. It checks common privilege mistakes before each export. It cannot
   establish that every callable function is safe.
3. Use a dedicated `TuneTrees-Refresh` vault with only the seven fields in
   [the refresh template](../../.env.refresh.template). Its read-only 1Password
   service account must have no other vault access. The production URL must
   use the reader. The staging URL must allow the existing restore operations,
   including truncation and recreation of staging Auth records. Use distinct
   projects, matching Supabase API origins and TLS PostgreSQL URLs with
   `sslmode=verify-full`. Use the session pooler on port 5432 for an IPv4
   runner. Use `tt_refresh_reader.<project-ref>` as the production pooler
   username. Keep the database password URL-encoded inside the vault.
4. Keep Resend enabled in staging for signup and recovery tests. Set
   `Staging/SUPABASE_SMTP_HOST` in the refresh item to `smtp.resend.com`.
   The preflight compares the declared hostname with the template. It cannot
   verify the live Supabase settings or limit delivery. Confirm the staging
   sender under Authentication → Emails → SMTP Settings. The staging smoke
   test and refresh must use the same staging-only Alice password.
5. Restrict the GitHub environment `staging-refresh` to the branch `main`
   with no tags or bypass. Store only its dedicated service token under
   `OP_SERVICE_ACCOUNT_TOKEN`. Leave normal staging and CI tokens separate.
   Keep production manual, main-only and subject to reviewer approval.

## Check the setup without replacing staging data

CI also runs `node scripts/test-refresh-postgres.mjs` with synthetic data.
It starts a disposable PostgreSQL 17 Docker container with no network,
published ports or host mounts. It tests the reader, reconstructed accounts,
identities, bans and rollback on a mismatched invitation. It never connects
to your database. This fixture cannot verify the live project's privileges.

In GitHub Actions, select **Validate staging refresh** → **Run workflow** and
choose `main`. Use this after editing a vault field or an invitation. The
workflow takes no inputs and uses the same `staging-refresh` environment
as the automatic check. Keep the service token off developer machines.

The check names missing or unreadable fields and stops before opening a
database connection if the settings are invalid. It verifies both connections
over TLS, checks [staging migration history](schema-promotion.md#staging)
in a read-only transaction, runs the reader permission check and compares each personal
invitation with an active production profile. Only the matching result leaves
the database. An empty invitation list is allowed and reported explicitly.
Check a failed invitation against the UUID and email in the same profile.
Keep personal details and database URLs out of logs and issue reports.

Manual validation ends there. It never deploys, exports data, resets accounts,
sends mail or records promotion proof. A pass cannot confirm staging write
privileges, email delivery or a successful sign-in. The real refresh rechecks
permissions and compares invitations with the actual data being restored.

## Verify database certificates

Every refresh invocation of `psql` and `pg_dump` uses `verify-full` for both
projects. The script supplies the absolute path to the
[public Supabase root CA](../../config/supabase-prod-ca-2021.crt) in the
checkout. It overrides weaker TLS modes and any CA path from the URLs.
No machine-wide installation, download during CI or additional secret is needed.

Before April 26, 2031 or when Supabase rotates its CA, download the public
certificate from **Database → Settings → SSL Configuration** and review the
replacement against [Supabase's connection instructions](https://supabase.com/docs/guides/database/psql).
Verify the server hostname and certificate chain before testing credentials.
If verification fails, stop the refresh and check the host and CA.

## Test signup with a new account

Use an inbox you control. Staging sends real email. The invitation list
below controls access to copied profiles only. A new signup does not need
an invitation to test registration. The next refresh replaces staging-only
accounts, so finish the test before refreshing.

## Invite someone to reproduce a bug

The repository [fixture list](../../config/staging-whitelist.json) accepts only
synthetic accounts ending in `.test`. Real people belong in the private
`STAGING_INVITEES_JSON` field. Use an empty JSON array when nobody is invited.
Each entry needs a UUID, a verified email address and a method.

- For `password`, add a unique staging-only password of at least 16 characters
  and at most 72 bytes. Generate and share it privately. Never use the person's
  production password or the test password.
- For `google`, omit the password. Enable Google in the staging Supabase
  project, configure the provider callback and allow the staging app's
  `/auth/callback` redirect. Supabase can link a matching verified email to
  an existing account. Confirm the resulting UUID before relying on it.
  The method selects how the account is seeded. Provider availability and
  password recovery are still controlled by the staging Auth configuration.

Verify ownership of both UUID and email independently before issuing an
invitation. A profile field alone cannot establish who controls an address.
The refresh checks that the pair matches a live application profile. A mismatch
aborts the restore. Every other copied user gets a banned account with an
invalid email and no password. Rebuilding accounts resets staging sessions.
After a successful refresh the staging Worker checks each supplied session
with Supabase Auth for sync, Google token exchange, uploads and media reads
(including HEAD and range requests). Old tokens lose Worker access even
when the same UUID is re-created. Retained invitees sign in again. A removed
invitee cannot use a new signup to recover the old UUID. Fresh signups get
their own session. For immediate removal, revoke access and sessions separately.
This does not erase downloaded data or invalidate cached responses. Direct
Supabase endpoints that only check the JWT may accept it until expiry.

## Verify and recover

- Review the latest migrations and the staging database before a refresh.
  It replaces staging data, including staging-only edits and Auth sessions.
  Preserve anything needed for diagnosis first. The application dump still
  contains private data. Never upload the dump, resolved settings or generated
  SQL to logs, caches or artifacts. Notes and other free text can contain
  personal information even after profile cleanup.
- The refresh builds accounts from the same snapshot as the application
  restore. Restore, profile cleanup, identity creation and validation share
  one transaction. A failure there rolls back that transaction. The earlier
  deployment and migrations are separate. The goal seed runs after commit.
  A seed or smoke failure blocks promotion even if the restore committed.
- Check the Alice smoke test, then use a fresh browser profile to verify a
  personal staging password and a consenting Google tester. Confirm their
  expected repertoires, practice history and private rhythm patterns. Check
  that an uninvited account cannot sign in to copied data. Repeat after the
  next refresh. Never use a production password for a staging check.
- If verification fails, investigate on trusted main and rerun the complete
  staging path. Do not substitute an administrator connection or mark an
  incomplete refresh successful.
