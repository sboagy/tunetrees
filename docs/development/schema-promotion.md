# Supabase Schema Promotion Runbook

For the one-time #426 data conversion and device update, follow
[Goals cutover](goals-cutover.md). It is a separate admin operation, not an automatic
part of schema promotion.

This document is the standing reference for TuneTrees schema changes moving from local development to staging and production.

Use it when:

- writing or reviewing Supabase migrations;
- changing synced tables, views, RLS, triggers, or generated oosync contracts;
- deciding whether a release can be deployed in one step;
- running or debugging the staging-to-production deployment workflow.

## Core Rule

Every schema change promoted by the normal workflow must be compatible with the currently deployed production app and Worker until the new Worker and Pages deployment has completed.

This is a human and agent review gate. CI can prove that migrations apply and generated artifacts match; it cannot prove that old browser bundles, service workers, Workers, or sync code remain semantically safe.

When in doubt, use expand/contract.

## Promotion Flow

The intended flow for schema-changing releases is:

1. Local development
   - Add the Supabase migration.
   - Apply it to local Postgres.
   - Run schema codegen.
   - Commit generator-produced artifacts.
   - Run local tests.

2. Pull request CI
   - Validate the migration against local Supabase.
   - Verify generated artifacts and TypeScript.

3. Merge to `main`
   - Staging CI applies committed migrations to staging.
   - Staging Worker and Pages are deployed.
   - Staging data is refreshed from production and sanitized.
   - Generated-contract validation and staging smoke tests pass.
   - CI creates a successful GitHub Deployment record for environment `staging`, tied to the exact merge SHA.

4. Manual production promotion
   - Operator triggers `Deploy Production` with the exact SHA.
   - Verify the matching successful `staging` Deployment proof.
   - Run a production migration preflight.
   - Apply production migrations.
   - Deploy production Worker and Pages.
   - Run production-safe smoke tests.

Staging and production deployment jobs must use the root and Worker lockfiles
from the same TuneTrees SHA via `npm ci --ignore-scripts`. Do not overlay oosync
or Rhizome from a branch checkout in either staging deployment workflow. Update
and commit the dependency lockfile first when testing a shared-library change.
Shared-branch integration tests do not replace this pinned staging validation.
Staging proofs made before deployment dependency parity was enforced should be
regenerated with the corrected workflow before promotion.

All releases require the `verify-staging-refresh` deployment task linked to a
successful main CI run for the same SHA. Manual pre-merge deployments reuse
existing staging data and cannot create this proof.

## Required Commands

TuneTrees owns the app-level commands.

For a read-only check, use the command for the selected environment.

```sh
npm run db:staging:schema:preflight
npm run db:production:schema:preflight
```

For manual staging, trusted main resolves the staging template before checking
out the requested revision. The selected revision receives staging settings
and must support scoped deployment commands before migrations run. Production
checks the selected main revision's dispatcher before loading deployment secrets.

The deploy jobs apply migrations with `npm run db:staging:schema:push` or `npm run db:production:schema:push`. Use the separate `:preflight` commands above when inspecting the database.

`DATABASE_URL` must come from:

- production: `op://TuneTrees-Production/shared-production/Supabase/DATABASE_URL`
- staging: `op://TuneTrees-Staging/shared-staging/Supabase/DATABASE_URL`

The staging template supplies only the staging connection. The isolated
[refresh job](staging-refresh.md) reads its own template with separate source
and target connections. Keep production access out of the staging service
account. Review grants for each new public table or sequence before promotion.

`scripts/run-supabase-schema-push.mjs` verifies the project and compares local migration versions to the remote history in process. It reports pending and remote-only versions and returns before creating any objects in read-only mode. Apply uses the same connection with prepared statements disabled for the Supabase pooler. CI registers the database URL for masking during bootstrap. Keep it out of command arguments and job summaries.

## Worker role rollout for #331

The migration creates a non-login role. The new Worker always assumes
`tunetrees_sync` before sync. **Provision and verify the database connection
before deploying that Worker.** A missing grant stops all sync. Coordinate the
first migration and binding switch ahead of automatic deployment. Test staging
first and obtain separate approval for production.

1. Record the current Worker release and Hyperdrive binding. Apply the migration
   while the old Worker is still running. Verify the existing login can still
   pull its own profile and shared setlists. The profile RPC retains its signature
   and the legacy postgres path. Old directory searches no longer return email.
2. Use a separate password-managed login in each database. Keep its password
   in the provisioning vault and Hyperdrive, outside routine deployment jobs.
   Give it no ownership, administrative
   privileges, role inheritance, RLS bypass or membership in other application
   roles. On PostgreSQL 17 grant only
   `GRANT tunetrees_sync TO tunetrees_worker WITH INHERIT FALSE, SET TRUE`.
   Keep the migration and refresh connections separate.
3. Through the proposed connection, verify `session_user` is the dedicated
   login and `SET LOCAL ROLE tunetrees_sync` succeeds in a transaction. Confirm
   RLS is active on `public.practice_record`, no public tables allow TRUNCATE,
   and the role cannot use CubeFSRS or practice cleanup functions. Roll back.
4. Switch the binding and Worker together. Staging uses `tunetrees-staging-sync`.
   Retain `tunetrees-staging-db` for rollback. Check two accounts over pooled
   connections, anonymous catalog, personal practice, shared lists and removal.
   Verify old browser uploads use tokens with an explicit false anonymous claim.
5. On failure restore the previous Worker and connection pairing. Preserve
   pending device data. No device reset or schema rollback is needed.

The automated and manual staging workflows and production promotion check the
resolved Wrangler binding before migrations. The production binding must match
`tunetrees-production-sync` in both `scripts/lib/worker-target.mjs` and
`worker/wrangler.toml`. Keep `tunetrees-hyperdrive` for rollback with the
previous Worker. See the [preflight and cutover checks](../../scripts/331/README.md).

After migrations, the real Worker npm deploy commands run
`worker/scripts/prepare-role.mjs` under the schema scope before uploading
secrets. The [transactional check](../../scripts/lib/worker-grant.sql) verifies
the role attributes, grants, RLS flags, sync functions and triggers. It creates
the membership if missing and rejects unsafe existing grants. Dry runs skip
database changes. Use the npm commands rather than invoking Wrangler directly.
The administrative check cannot establish the live Hyperdrive session identity.

## Workflow Requirements

### Staging

The staging deploy job must run `npm run db:staging:schema:push` before:

- staging data refresh;
- generated-contract validation;
- staging smoke tests;
- successful `staging` Deployment proof creation.

The `staging` Deployment proof means this exact SHA passed against the migrated staging database.

Automatic main deployments check the staging migration history during read-only
validation, before applying migrations and again under a lock before clearing
data. Active TuneTrees migrations match by version, including the checked-in
`20260217000000` baseline. Staging also recognizes three historical records
by exact version and name in `scripts/run-supabase-schema-push.mjs`.

| Version | Name | Reason |
| --- | --- | --- |
| `20260315000001` | `cubefsrs_schema` | CubeFSRS shares the staging database. |
| `20260323000002` | `enable_incremental_sync` | CubeFSRS introduced shared sync objects. |
| `20260707120000` | `enable_anonymous_sign_ins` | TuneTrees retired this migration in `3e5b099d`. Supabase Auth settings control anonymous sign-in. |

These entries are optional. The check neither applies their SQL nor edits the
ledger. A missing or different name on one of these versions blocks automatic
deployment, as does any other unknown version. Run
`npm run db:staging:schema:preflight` to distinguish reviewed history from
unexpected remote-only versions. For an unexpected version, compare the branch SQL
and the actual staging objects with main. Land the reviewed migration or have
the database owner reconcile its effects and history before retrying all jobs.
Never erase staging or blindly delete history to clear this check. Unrecorded
changes to triggers and functions still require review.

Validate the migrated staging database with the staging template. The scope passes its database URL to codegen as `OOSYNC_DATABASE_URL` and fails if the URL is missing.
Run the check through npm so the generator can find the project's Biome executable.
The `--ignore-scripts` flag skips pre- and post-check hooks in this environment.

```sh
PGMAX_PIPELINE=1 node scripts/run-with-env.mjs ".env.staging.template" --scope=stagingCodegen -- \
  npm --ignore-scripts run codegen:schema:check
npm run typecheck
```

### Production

The production workflow must run migration steps after exact-SHA checkout and staging proof verification, but before Worker and Pages deploy.

Production migration steps must:

- mask `DATABASE_URL` before any command can log it;
- assert the target environment by parsing the resolved host/dbname;
- write only redacted or hashed target details to the job summary;
- check remote migration history in process before applying pending migrations;
- apply migrations with `db:production:schema:push`;
- record whether migrations were applied, skipped, or failed;
- use `timeout-minutes: 30`;
- run inside the `production-promotion` concurrency group with `cancel-in-progress: false`.

The workflow must stop before Worker/Pages deploy if migration preflight or apply fails.

## Secret Handling

Do not put production Supabase database secrets directly in GitHub Actions unless a later constraint forces it.

Use:

- GitHub Environment `production`
- secret `OP_SERVICE_ACCOUNT_TOKEN`
- `.env.prod.template`
- 1Password paths under `op://TuneTrees-Production/shared-production/...`

The 1Password service account token exposed to GitHub should be scoped to the minimum vault/items needed for production deployment.

Before remote schema commands, mask the resolved URL:

```sh
echo "::add-mask::$DATABASE_URL"
```

Never print the connection string. Job summaries may include a redacted host/dbname or a hash.

## Compatibility Review Checklist

For every schema-related PR, reviewers and agents must answer:

- Is this additive or potentially breaking?
- What old production app, Worker, browser bundle, or service worker behavior must still work during the deploy?
- Are generated artifacts regenerated from the migration source?
- Do synced-table changes require adapter, metadata, view, Worker, or E2E updates?
- Does PWA/service-worker overlap make old browser bundles a risk?
- Is expand/contract required?

If no backward-compatible solution is obvious, stop and call it out. Do not quietly generate a destructive migration.

## Compatibility Patterns

### Usually Safe In One Release

- New table unused by old code.
- Nullable column.
- Column with a safe default.
- Non-breaking index.
- View or function that old code ignores.
- Non-breaking triggers that preserve old behavior.

### Requires Care

Adding a `NOT NULL` column is safe only if the migration gives existing rows a safe value and old code can continue writing.

Prefer:

1. Add nullable column.
2. Backfill.
3. Deploy code that writes it.
4. Later enforce `NOT NULL`.

Adding constraints, unique indexes, foreign keys, or stricter checks requires production data validation or backfill first. For large tables, prefer `NOT VALID` plus later `VALIDATE CONSTRAINT` when available.

### Potentially Breaking

Treat these as breaking unless explicitly proven compatible:

- changing a column type;
- renaming a column;
- changing column meaning;
- tightening nullability;
- changing primary keys;
- changing RLS;
- changing trigger behavior;
- changing generated sync metadata;
- changing pull/push ownership rules;
- removing enum values.

### Never One Release

Do not drop these in the same release that removes their final code use:

- columns;
- tables;
- views;
- functions;
- compatibility triggers;
- generated metadata relied on by old clients;
- sync protocol fields.

Use expand/contract.

## Expand/Contract

Use this sequence for destructive or behavioral schema changes.

### Release A: Expand

Add the new schema while the old schema still works.

Examples:

- add `content` while keeping `body`;
- add `size_int` while keeping `size`;
- add compatibility view or trigger;
- backfill new fields from old fields.

Old code must keep working after this release.

### Release B: Switch

Deploy app, Worker, and generated-contract changes that use the new shape.

Keep old columns, views, triggers, and compatibility paths in place for rollback and old browser bundles/service workers.

### Release C: Contract

Only after old clients/workers are no longer expected to use the old shape, remove old schema and compatibility code.

## Concrete Examples

Adding a nullable column:

```sql
alter table public.note add column summary text;
```

Safe if old code ignores it.

Adding a required column:

```sql
alter table public.note add column summary text;
update public.note set summary = '' where summary is null;
alter table public.note alter column summary set not null;
```

This can be acceptable if old code can still insert rows. If old code cannot provide the value and no default exists, split it.

Renaming a column:

1. Add new column.
2. Backfill.
3. Dual-read or dual-write where needed.
4. Deploy code using new column.
5. Later drop old column.

Changing a type:

1. Add new typed column.
2. Backfill with validated casts.
3. Deploy code using new typed column.
4. Later remove old column.

Deleting a column:

1. Remove code reads/writes.
2. Deploy and wait for old clients/service workers to age out.
3. Drop column in a later deploy.

Tightening RLS:

1. Add tests proving browser and Worker paths still work.
2. Validate against staging data refreshed from production.
3. Avoid combining unproven RLS tightening with unrelated schema changes.

## PWA And Service Worker Overlap

TuneTrees is a PWA. Old browser bundles and service workers can survive briefly after production deploy.

A cache/service-worker invalidation plan is required for migrations that:

- remove or rename browser-query columns/tables/views;
- change generated sync metadata in a way old clients cannot tolerate;
- change the sync protocol;
- remove compatibility triggers/views/functions.

Minimum acceptable strategies:

- prove old clients remain compatible until the contract phase;
- bump an explicit app/service-worker version used by the update flow;
- force a Workbox update/activation path with `skipWaiting()` and coordinated `clients.claim()`;
- show a user-visible reload prompt before relying on new-only schema.

## Failure And Recovery

If production migration fails or times out:

1. Stop before Worker/Pages deploy.
2. Inspect applied state:

```sh
npm run db:production:schema:preflight
```

3. Inspect affected database objects directly if needed.
4. Decide whether to roll forward with a corrective migration or manually reverse. Prefer roll-forward fixes unless reversal is clearly safer and tested.
5. Record the decision and action in the deployment-audit issue or workflow summary.
6. Do not blindly retry the workflow.

`db:production:schema:push` is expected to be idempotent only when previous migrations were fully applied and recorded. After partial failure, inspect first.

## Agent Guidance

Agents must:

- avoid generating destructive migrations by default;
- flag non-compatible schema changes during review;
- suggest expand/contract alternatives;
- alert the developer when no compatible solution is apparent;
- keep generated files generator-produced only.

This runbook is the durable reference for the root `AGENTS.md` Schema Compatibility Gate.
