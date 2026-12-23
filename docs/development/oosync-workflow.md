# oosync Dependency Workflow (TuneTrees)

This document defines the supported workflow for developing TuneTrees and `oosync` together while keeping CI stable.

## Goals

- Treat `oosync` as a real external dependency in TuneTrees.
- Use the locked commits for releases and allow coordinated PR testing.
- Preserve an efficient local multi-repo development loop.

## Current dependency model

TuneTrees depends on `oosync` using an immutable GitHub tarball in `package.json`:

- `oosync`: `https://codeload.github.com/sboagy/oosync/tar.gz/<commit-sha>`

Why this is used:

- Immutable and reproducible (`npm ci` installs exactly one commit).
- No npm publish required.
- No SSH/git transport assumptions in CI runners.

## CI behavior

On pushes to `main`, manual runs and pull requests from forks, browser tests
use the Rhizome and oosync commits in TuneTrees’ `package-lock.json`.

For a pull request from a branch in TuneTrees itself, CI also checks for work
in progress in the two shared repositories. For example, for `tt-search` it
looks for `tt-search` in each repository first, then `rz-search` in Rhizome
and `os-search` in oosync. Each repository without a match uses its locked
commit. A failed Git lookup stops the run.

The quality job selects the exact commits once. All browser jobs use the
same pair even if a branch moves during the run. Deployments always install
from the lockfile, so update the pins before merging coordinated changes.

## Updating TuneTrees to a new oosync ref

Use the update helper script from TuneTrees root:

```bash
npm run deps:oosync:update -- <tag-or-sha>
```

Examples:

```bash
npm run deps:oosync:update -- v0.2.1
npm run deps:oosync:update -- 12f1eacec9fca72122220a016d647c648a55411a
```

This updates:

- `package.json`
- `package-lock.json`

After bumping, run smoke checks:

```bash
npm run codegen:schema:check
npm run typecheck
npx vitest run tests/lib/sync/casing.test.ts tests/lib/sync/table-meta.test.ts tests/lib/sync/adapters.test.ts
```

Then commit both files (`package.json` and `package-lock.json`) with the bump.

## Developing oosync and TuneTrees in parallel

Use two repositories/worktrees:

- TuneTrees repo
- oosync repo

### Option A (default, CI-like)

- Keep TuneTrees using the pinned tarball dependency.
- Make changes in `oosync`, push commit, bump TuneTrees with `deps:oosync:update`.

### Option B (active local iteration)

When iterating rapidly across both repos:

```bash
# in oosync repo
npm link

# in tunetrees repo
npm link oosync
```

When done, return to pinned dependency state:

```bash
npm unlink oosync
npm install
```

## Release cadence recommendation

- Prefer tags for shared milestones (`v0.x.y`).
- Use commit SHAs for urgent or pre-tag integration.
- Keep TuneTrees pinned to immutable refs only.

## Troubleshooting

### TuneTrees still uses old oosync code

```bash
rm -rf node_modules package-lock.json
npm install
```

### Linked dependency confusion

```bash
npm unlink oosync
npm install
npm ls oosync
```

### Verify installed ref

Check resolved source in `package-lock.json` under `node_modules/oosync.resolved`.

## Incremental delivery rollout

The [sync reference](../reference/sync.md#incremental-delivery) describes the deployed protocol and local diagnostics. The app and Worker must resolve the same oosync revision. During development verify both resolved packages, restart Vite with `npm run dev:force` after switching the runtime, and rebuild preview assets. Before release pin the approved SHA with `npm run deps:oosync:update -- <sha>`, review the manifest and lockfile, reinstall cleanly and regenerate. The CI integration job can link coordinated checkouts. That does not update the release pin.

The checked-in migration is the initial installation. For a fresh environment apply the normal migration chain including `20261214183000_incremental_delivery.sql`. Only when creating the initial migration from the legacy schema, run `npm run codegen:schema -- --emit-incremental-migration=supabase/migrations/20261214183000_incremental_delivery.sql`. Existing installations must use forward migrations. After installation run `npm run codegen:schema` and `npm run codegen:schema:check` against the same database. Fixture reset does not install a migration. Never run both prototype and current capture.

Deploy the additive database migration first, then the compatible Worker and then the app. Older clients continue timestamp pulls. Older bundles writing either personal table must still supply a valid full key and pass ownership checks. Rolling the Worker back alone breaks all sync for clients expecting the new protocol. Keep a compatible Worker until those clients, including cached offline bundles, have been replaced. Stop new comparisons before reverting the Worker and keep the additive fields, timestamp triggers and capture running. After history rotation follow the [device recovery procedure](../reference/sync.md#recovering-a-stale-or-incompatible-replica).

Keep sync offline during a restore. The staging refresh excludes the log from the dump, truncates under the maintenance role, seeds both log entries with new UUIDs after all truncates and runs COPY with capture enabled. The trigger overwrites imported stamps. Cleanup, COPY and capture validation share a transaction. Validate sanitized data and application access before reopening. A restore that bypasses triggers or imports an old log requires explicit rebuilding and new history IDs. Test locally with `npm run test:db:incremental-restore` and `npm run test:perf:incremental`. Both use disposable loopback databases. The restore test requires compatible `pg_dump` and `psql` clients.
