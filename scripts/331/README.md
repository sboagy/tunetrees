# Check staging before the #331 rollout

For Cloudflare checks, save a separate account token as a 1Password Password
item named `TuneTrees Hyperdrive Provisioning` in `TuneTrees-Private`,
a project vault for provisioning. Read access to this vault covers every item.
Keep personal credentials and any offline CI decryption key outside it.
The check needs Hyperdrive Read. Hyperdrive Edit also allows provisioning
across the account, so limit its lifetime. Keep it outside deployment vaults.
The staging deployment token still reads the staging Worker settings.

The scripts resolve `op` from trusted absolute PATH directories. For a custom
installation set `OP_EXECUTABLE` to the absolute path of the 1Password CLI.
Use a fresh terminal tab in the TuneTrees root. Enter separate service account
tokens with read-only item access to the indicated project vaults. The first
prompt sets `TT_STAGING_SERVICE_ACCOUNT_TOKEN` for TuneTrees-Staging. The
second replaces `OP_SERVICE_ACCOUNT_TOKEN` with the TuneTrees-Private token.
Database and deployment checks need only the first prompt. The combined check,
Cloudflare check and login setup need both.

```sh
source scripts/token-prompt staging
source scripts/token-prompt
node scripts/331/check-staging.mjs
```

Close the tab after use. Commands started from this shell can inherit both
tokens. The #331 scripts supply only the matching token to each lookup and
stop on error without trying desktop authorization. The check reads database
role metadata in a read-only transaction, checks
Hyperdrive settings and compares the deployed staging Worker binding with
the expected rollback configuration. It stops on the first failed check.

To retry only one part, append `database` or `cloudflare` to the command.
Run `node scripts/331/check-staging.mjs deployment` separately to record
the active staging deployment, version IDs and traffic shares for rollback.
This mode uses TuneTrees-Staging only and skips Hyperdrive and database queries.
Share only the lines starting with `[331]`. An absent login or candidate
configuration can be expected before provisioning. These checks neither
change staging nor test a connection as the new Worker login.

Before cutover, the Cloudflare check should report `reviewed_config_matches`
and `binding_matches_existing` as true. After cutover, expect
`binding_matches_restricted` instead of `binding_matches_existing`. A direct
URL override or enabled bypass stops the check.

After migration and grant, run
`node scripts/331/create-staging-login.mjs --verify-sync` with both tokens.
It opens a read-only transaction as the staging Worker login through the session
pooler, assumes the restricted role and checks practice RLS. A separate signed
Worker sync is still required to verify the live Hyperdrive path.

## Create the staging database login once

In a fresh terminal tab on the maintainer's Mac, use the Homebrew 1Password CLI
and libpq installation. Create a Password item named `TuneTrees Staging Worker`
in `TuneTrees-Private` with a unique random 40-character alphanumeric password.
Keep this item separate from the temporary Hyperdrive API token.

Use `node scripts/331/create-staging-login.mjs --check` to validate the
three 1Password fields without connecting to PostgreSQL. This checks their
format and consistency only. Share only the fixed `[331]` messages.

`node scripts/331/create-staging-login.mjs --create` reads the staging Supabase
URL and database connection from `TuneTrees-Staging` and the new password from
`TuneTrees-Private`. It uses a direct or session connection on port 5432
with verified TLS. For a matching Supabase shared pooler URL on port 6543,
the script selects session port 5432 in memory for both login creation and
verification. The stored URL and other tools are unchanged. Dedicated pooler
URLs on port 6543 are rejected. It creates `tunetrees_worker`, sets its password inside the
same transaction and checks attributes. An existing login stops creation.
The script then connects separately as that login. It makes no grants.

If creation reports a failure, run `node scripts/331/create-staging-login.mjs --status`
before retrying. This uses only TuneTrees-Staging and the bundled Supabase
CA with hostname verification on port 5432. It checks the role in a read-only
transaction and reports whether the role exists and has login enabled.
It does not test the Worker password.

If creation commits but verification fails, use
`node scripts/331/create-staging-login.mjs --verify` to retry the read-only
connection check. This check expects no memberships before the sync grant.
Close the terminal tab after use. Share only the `[331]` lines.

## Prepare the unbound staging Hyperdrive configuration

After verifying the login, run `node scripts/331/create-staging-hyperdrive.mjs --check`.
This reads staging metadata and the Hyperdrive API token. Review the planned TLS
mode and confirm caching will be disabled. Cloudflare's default `require`
encrypts traffic without verifying the server hostname. Review any stronger
certificate requirements before creation.

Run `node scripts/331/create-staging-hyperdrive.mjs --create` to supply the
Worker password to Cloudflare and create `tunetrees-staging-sync` on the direct
Supabase host. The script checks the saved settings. It never updates or deletes
configurations or changes the Worker binding. On an uncertain result, rerun
`--check`. Configuration read-back alone does not prove a Worker can sync.
