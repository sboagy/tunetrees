# Worker database provisioning for #331

Run these commands from the TuneTrees root. Choose `staging` or `production`
explicitly. Only `--create` writes anything. The original `check-staging.mjs`,
`create-staging-login.mjs` and `create-staging-hyperdrive.mjs` commands remain
pinned to staging and accept their original arguments.

## Read-only checks

Start a fresh terminal for one environment. On the maintainer's Mac, use
`export OP_EXECUTABLE=/opt/homebrew/bin/op` because automatic discovery skips
group-writable PATH directories. Use a trusted absolute path on other systems.
The login script also needs the Homebrew libpq client.

For production, run each command separately. At the first hidden prompt paste
the 1Password service account token for `TuneTrees-Production`. At the second
prompt use the separate service account for the project vault `TuneTrees-Private`.

```sh
source scripts/token-prompt production
node scripts/331/check.mjs production database
node scripts/331/check.mjs production deployment
source scripts/token-prompt
node scripts/331/check.mjs production cloudflare
```

For staging, substitute `staging` for `production` and use the
`TuneTrees-Staging` service account. With both tokens loaded,
`node scripts/331/check.mjs staging` runs database and Cloudflare checks.
The same shorthand works for production. Record the separate deployment
result immediately before switching the Worker for rollback.

The first prompt sets `TT_PRODUCTION_SERVICE_ACCOUNT_TOKEN` or
`TT_STAGING_SERVICE_ACCOUNT_TOKEN`. The second sets `OP_SERVICE_ACCOUNT_TOKEN`.
Use read-only item access. Each CLI lookup receives only the matching token.
There is no desktop fallback. Other programs started in this shell can inherit
these tokens. Close the tab when finished. Share only the fixed `[331]` lines.

Database and deployment checks need only the first token. The Cloudflare check
also reads the `TuneTrees Hyperdrive Provisioning` Password item from
`TuneTrees-Private`. Hyperdrive Read suffices for inspection. Hyperdrive Edit
allows account-wide provisioning, so keep its lifetime short and keep it out of
deployment vaults. Keep personal credentials and offline CI decryption keys
outside the provisioning vault.

| Environment | Rollback configuration | Restricted configuration | Worker password item in TuneTrees-Private |
| --- | --- | --- | --- |
| staging | tunetrees-staging-db | tunetrees-staging-sync | TuneTrees Staging Worker |
| production | tunetrees-hyperdrive | tunetrees-production-sync | TuneTrees Production Worker |

Before provisioning, missing roles and a missing candidate can be expected.
Confirm the existing binding and project match, with no direct URL or bypass.
The database check inspects role metadata only.

## Create the database login once

Use the selected environment's password item with a distinct random
40-character alphanumeric password. Keep it separate from the Hyperdrive token.
Replace `ENV` below with the selected environment.

- `node scripts/331/create-login.mjs ENV --status` reads role status with the
  first token alone. Check this before retrying an uncertain creation.
- `node scripts/331/create-login.mjs ENV` defaults to `--check`. It validates
  connection settings and the Worker password without connecting to PostgreSQL.
- After approval, `node scripts/331/create-login.mjs ENV --create` creates
  `tunetrees_worker` with no memberships and verifies it in a separate session.
  It stops on an existing login and never rotates the password.
- If creation committed but verification failed, use
  `node scripts/331/create-login.mjs ENV --verify` before the sync grant.

Login setup uses verified TLS on port 5432. A matching Supabase shared pooler
URL on port 6543 is switched to session mode in memory only. Dedicated pooler
URLs on port 6543 are rejected. The stored URL stays unchanged.

## Prepare the unbound Hyperdrive configuration

After verifying the login, run `node scripts/331/create-hyperdrive.mjs ENV`.
This defaults to `--check`. Review the planned TLS mode and disabled query
caching. The default `require` encrypts traffic without hostname verification.

After approval, `node scripts/331/create-hyperdrive.mjs ENV --create` supplies
the Worker password to Cloudflare and reads back the new configuration. It
leaves existing configurations and Worker bindings unchanged. On an uncertain
result, rerun `--check` and review the ID before proceeding.

## Verify cutover

Follow the [rollout instructions](../../docs/development/schema-promotion.md#worker-role-rollout-for-331).
Review the new configuration ID before recording it in both
`scripts/lib/worker-target.mjs` and `worker/wrangler.toml`. The Cloudflare check
stops on an unreviewed candidate. Before switching, expect
`reviewed_config_matches` and `binding_matches_existing` to be true.
After switching, expect `binding_matches_restricted` to be true and
`binding_matches_existing` to be false. Retain the rollback configuration.

After migration and grant, run `node scripts/331/create-login.mjs ENV --verify-sync`
with both tokens. The read-only session assumes `tunetrees_sync` and checks
practice RLS. A signed Worker sync separately verifies the live Hyperdrive path.
