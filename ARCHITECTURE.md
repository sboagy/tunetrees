# TuneTrees Architecture Guide

This is the top-level architecture guide for AI agents working in the TuneTrees repo.

TuneTrees is organized around an offline-first runtime and a schema-driven build pipeline. Postgres is introspected by oosync, and that generated contract keeps the browser SQLite layer, shared metadata, and Cloudflare Worker aligned.

## Synchronization design philosophy and complexity constraints

We build good-enough offline sync without a separate arbitration service. Simplicity, comprehensibility and maintainability are architectural requirements. Keep the guarantees proportionate to the application.

**Required behavior**

- Ordinary offline edits survive restarts. Preserve unsent work during downloads, cleanup and upgrades.
- Once connectivity returns and conflicting writes settle, eligible devices must eventually receive the current authorized state, including physical deletions, for tables configured for complete replication.
- Enforce ownership and authorization. An incomplete download cannot establish that a local row should be deleted.
- Ordinary workflows must keep making progress. A blocked record must not indefinitely prevent unrelated work from syncing.

**Accepted limitations**

- Concurrent offline edits can overwrite each other. A delayed upload can recreate a deleted record.
- Devices may miss intermediate versions. We do not promise exactly-once delivery, a complete audit trail or distributed conflict resolution.
- Exceptional recovery may require an explicitly authorized local reset after preserving unsent work and verifying the server copy.

**Rule for implementers and reviewers**

Before adding state, bookkeeping, a protocol mode or a recovery mechanism, describe the concrete failure, its realistic likelihood and impact, and which required behavior it violates. Explain why existing mechanisms or a documented limitation are insufficient. Compare the simplest correction with the ongoing cost of the added code, interactions, tests and rollout steps.

A review finding can be valid and still warrant no code change. Document rare, low-consequence limitations and the recovery procedure where needed. Keep oosync generic through configuration and clear ownership boundaries. Avoid abstractions for hypothetical consumers. Obtain developer approval before expanding the architecture or its guarantees.

See [practice replication](#practice-replication) for the current implementation.

## Repo Topology

TuneTrees is developed alongside a related repo:

- `tunetrees`: the main app repo. This is where the SolidJS UI, local SQLite wrapper, generated artifacts, worker entrypoint, tests, and app-specific sync overrides live.
- `oosync`: the schema-agnostic sync tooling repo. This repo owns the generic code generator, shared sync contracts, sync runtime, and generic worker implementation.

Important consequence:

- TuneTrees consumes oosync as a dependency via `node_modules/oosync`, even when the adjacent `oosync` repo is open for reference or development.
- App-specific behavior belongs in TuneTrees config, generated artifacts, SQL comments, or app wiring. It should not be hard-coded into oosync unless the behavior becomes truly reusable and schema-agnostic.

## Mental Model

Use this model when reasoning about changes:

1. Postgres is the authoritative remote schema.
2. `oosync/src/codegen-schema.ts` introspects that schema and generates the artifacts TuneTrees consumes.
3. The browser app runs entirely against local SQLite WASM through Drizzle.
4. SQLite triggers populate the outbox (`sync_push_queue`) when local rows change.
5. oosync's runtime pushes local changes to the worker and pulls remote changes back down.
6. The worker applies generated sync policy against Postgres and returns normalized changes.

The UI should feel local-first and immediate. Sync is a background transport and reconciliation system, not the source of truth for the live screen.

## High-Level Architecture

TuneTrees operates as one node within a larger multi-repo workspace. It relies on a shared core library (`rhizome`) and a generated sync runtime (`oosync`).

**🔴 AI AGENT DIRECTIVE: REQUIRED READING 🔴**
Before suggesting architectural changes, writing database migrations, or altering sync rules, you MUST read the macro-architecture rules defined in our Shared PWA Architecture document.

**How to fetch this context:**
1. **Local Workspace:** Try to read the local file at `../rhizome/design/shared_pwa_architecture.md`.
2. **Cloud/Fallback:** If the local path is unavailable or you are in an isolated environment, fetch the document directly from: https://github.com/sboagy/rhizome/blob/main/design/shared_pwa_architecture.md

Do not proceed with cross-repo or database-level changes without reviewing that file for strict namespacing, sibling-app isolation invariants, and the current transition status.

*(Local Flow Diagram)*

```text
           Supabase (Postgres + Auth + Realtime)
                               |
           Postgres schema + constraints + table comments
                               +
                   oosync.codegen.config.json
                               |
                               v
                 oosync codegen (Postgres introspection)
                               |
        +----------------------+-----------------------+
        |                      |                       |
        v                      v                       v
drizzle/schema-sqlite   shared/generated/sync   worker/src/generated
.generated.ts           /table-meta.generated.ts /schema-postgres.generated.ts
        |                      |                       |
        |                      v                       v
        |               shared/table-meta.ts     worker-config.generated.ts
        |                      |                       |
        +-----------+----------+-----------+-----------+
                    |                      |
                    v                      v
           Browser SolidJS app       Cloudflare Worker
           (sql.js + Drizzle)        (generic oosync worker
           local-first runtime)      with TuneTrees artifacts)
                    |                      |
                    +---------- sync ------+
```

## What Is Generated vs Hand-Written

Generated artifacts are a core part of the architecture, not build noise.

Generated by `npm run codegen:schema`:

- `drizzle/schema-sqlite.generated.ts`: generated SQLite Drizzle schema derived from Postgres.
- `drizzle/schema-sqlite.ts`: generated SQLite schema wrapper used by the browser runtime.
- `shared/generated/sync/table-meta.generated.ts`: generated sync contract and table facts shared by app and worker.
- `shared/table-meta.ts`: generated app-facing table metadata projection layered on top of the shared generated contract.
- `src/lib/db/client-sqlite.ts`: generated thin wrapper around oosync's generic browser SQLite runtime.
- `src/lib/sync/runtime-config.ts`: generated thin wrapper that injects the browser SQLite runtime into `@oosync/sync`.
- `worker/src/generated/schema-postgres.generated.ts`: generated Postgres Drizzle schema for the worker.
- `worker/src/generated/worker-config.generated.ts`: generated worker config after defaults and TuneTrees overrides are merged.
- `worker/src/index.ts`: generated sync worker entrypoint that injects TuneTrees artifacts into the generic oosync worker.

Hand-written glue that stays stable around those artifacts:

- `oosync.codegen.config.json`: the main TuneTrees-owned customization point for generation and sync policy overrides.
- `src/lib/db/oosync-browser-sqlite-hooks.ts`: TuneTrees-specific browser DB hooks for views, compatibility objects, and migration-time cleanup.
- `src/lib/db/init-view-column-meta.ts`, `src/lib/db/init-views.ts`, `src/lib/db/migration-version.ts`: app-specific helpers consumed by the browser DB hook layer.
- `worker/src/handler.ts`, `worker/src/media.ts`, `worker/src/google-oauth.ts`: app-owned worker wrapper/routes that extend the generated sync worker with authenticated media handling and a stateless Google OAuth token-exchange proxy. The proxy holds only the Google client secret; browser-local code owns user tokens and direct provider binary transfers.

Rule: do not hand-edit generated files. If generated output is wrong, fix the Postgres schema, Postgres comments, `oosync.codegen.config.json`, or the generator.

## Data Flow

This architecture has two important flows: artifact flow and runtime flow.

### 1. Artifact Flow: Postgres -> Generated Contract -> App + Worker

1. TuneTrees defines remote schema in Postgres and Supabase SQL.
2. `npm run codegen:schema` runs `node_modules/oosync/src/codegen-schema.ts` from the TuneTrees repo.
3. oosync introspects Postgres catalogs, constraints, types, and table comments.
4. oosync merges those inferred facts with TuneTrees overrides from `oosync.codegen.config.json`.
5. oosync writes the generated SQLite schema wrapper, shared table metadata, app-facing table metadata, browser client/runtime wrappers, worker Postgres schema, worker config, and worker entrypoint into TuneTrees-owned paths.
6. The browser app imports the generated SQLite schema wrapper, generated browser client wrapper, and generated runtime-config wrapper. The worker wrapper imports the generated Postgres schema, worker config, and generated sync worker entrypoint.

In TuneTrees, schema agreement is produced by codegen rather than maintained manually in parallel.

`scripts/vite-sqlite-migrations.ts` serves the checked-in SQLite migration SQL
files at `/drizzle/migrations/sqlite/*.sql` during development and emits them
at the same paths in the production build, matching the client migration URLs
in `oosync.codegen.config.json`. It reads only direct `.sql` children
of `drizzle/migrations/sqlite`; it does not generate or modify migrations.

### 2. Runtime Flow: User Action -> Local SQLite -> Worker -> Postgres -> Local SQLite

1. Auth/bootstrap code initializes a per-user sql.js database in the browser through the generated `src/lib/db/client-sqlite.ts` wrapper, which delegates to oosync's generic browser runtime and restores persisted state from IndexedDB.
2. The SolidJS UI reads and writes local SQLite through Drizzle.
3. SQLite triggers write row changes into the local outbox table `sync_push_queue`.
4. `src/lib/db/oosync-browser-sqlite-hooks.ts` supplies TuneTrees-specific browser DB hooks such as view initialization, compatibility objects, and migration-time local cleanup.
5. `src/lib/sync/runtime-config.ts` injects TuneTrees runtime dependencies into oosync via the generated browser runtime wrapper: local schema, syncable tables, table ordering, SQLite instance access, trigger control, outbox backup helpers, persistence, and logging.
6. Offline media uses external browser storage rather than SQLite blobs: `src/lib/media/media-vault.ts` stores pinned audio and queued note-upload drafts in IndexedDB, while a local-only SQLite table (`media_draft_outbox`) tracks pending note-media uploads that still need an authenticated worker round-trip.
   BYOS audio uses `src/lib/byos/draft-store.ts` in the separate `tunetrees-byos-drafts` IndexedDB database. Unsaved OAuth snapshots are distinct from submitted upload drafts. `ByosUploadMaintenance` replays submitted drafts while online and authorized, with per-user Web Locks, stable upload/reference IDs, pinned destinations, and atomic local reference/asset creation. Refresh tokens remain in the separate secret store; neither draft files nor tokens enter sync.
   Completed storage setup is versioned, non-secret `user_profile.byos_storage_config` metadata (provider and folder ID/name), paired with `byos_provider`. Setup lives in the existing User Settings overlay's Storage provider tab. Opening that dialog preserves the underlying reference form; OAuth redirects persist/restore the form and selected file. Google uploads specify the folder parent; Dropbox uses a configurable subfolder inside its app sandbox. Destination changes affect future uploads only, preserving existing BYOS and R2 locators.
   Legacy scheduled-audio lookahead neither fetches `byos:` locators nor evicts their cached blobs. Private provider caches are populated by the BYOS playback resolver, independently of the legacy pin window.
   For an uploaded reference recording, the audio player keeps the chosen start and playhead with marks and tempo in `media_asset.regions_json`. Player saves read the listener’s current recording row and merge local edits in one SQLite transaction. The usual media-asset sync triggers carry the result across devices. URL-only playback has no owned row to update.

7. `AuthContext` starts the oosync sync service with the local DB, auth session, and any request overrides, and also runs offline-media maintenance (draft upload replay plus pinned-audio lookahead prefetch) when the app is online.
8. The browser sends pending changes and pull state to the Cloudflare Worker via `/api/sync`, while legacy authenticated media uploads/downloads go through `/api/media/*`. Google Drive OAuth code/refresh exchanges use the stateless `/api/byos/google/token` proxy; BYOS binary transfers never traverse the Worker.
9. The worker evaluates generated sync rules, applies push policy against Postgres, pulls matching remote rows, and returns remote changes.
10. oosync applies those remote changes back into local SQLite, suppressing triggers while applying remote data and restoring them afterward.
11. SolidJS reacts to local DB changes. The UI continues to read local state; it does not switch to remote reads after sync.

At runtime, the browser always renders from the local database. Sync only changes what is in that local database.

## Sync Layer

The sync layer is oosync plus TuneTrees-owned artifacts and overrides.

Defining characteristics:

- Schema knowledge is generated from Postgres introspection rather than hand-maintained in app code.
- Worker behavior is defined by generated schema plus declarative config, not by scattering table-specific assumptions across app code.
- The browser sync runtime is generic; TuneTrees-specific behavior is supplied through generated artifacts, runtime wiring, and config.

For legacy incremental pulls, the Worker reads `sync_change_log` to find tables changed since the client’s watermark. The Postgres trigger records each write transaction’s UTC timestamp using `public.sync_now_iso()`. That function is `STABLE` so a cached trigger plan evaluates the time for each transaction on a reused connection.

Tag uploads explicitly allow `tagText` changes through the Worker upsert configuration.
The tag identity stays fixed; `userRef` and `tuneRef` remain protected natural-key
components. Renames that collide with another tag are rejected rather than merging
identities. This uses the existing schema and requires the updated Worker; older
Workers retain their previous behavior until deployed.

How TuneTrees uses oosync:

- `@oosync/sync` provides the generic sync runtime used by the browser.
- `src/lib/sync/runtime-config.ts` supplies TuneTrees-specific runtime dependencies.
- `worker/src/index.ts` calls the generic worker factory with TuneTrees-generated artifacts, while `worker/src/handler.ts` is the deployed wrapper entrypoint for app-specific routes.
- Generated table metadata provides syncable tables, primary keys, unique keys, timestamp columns, deleted-flag knowledge, and related core facts.
- Generated worker config provides pull/push rules, ownership collections, sanitization, auth binding, and retry behavior.

The worker is still app-specific at the artifact layer, but not at the implementation layer.

## How `oosync.codegen.config.json` Is Used In TuneTrees

TuneTrees treats `oosync.codegen.config.json` as the consumer-owned overlay on top of Postgres introspection defaults.

### Output Paths

The file pins all generated artifacts to TuneTrees-owned paths:

- `drizzle/schema-sqlite.generated.ts`
- `drizzle/schema-sqlite.ts`
- `shared/generated/sync/table-meta.generated.ts`
- `shared/table-meta.ts`
- `src/lib/db/client-sqlite.ts`
- `src/lib/sync/runtime-config.ts`
- `worker/src/generated/schema-postgres.generated.ts`
- `worker/src/generated/worker-config.generated.ts`
- `worker/src/index.ts`

That layout matters because TuneTrees owns the artifacts even though oosync generates them.

### Browser Runtime Config

TuneTrees also uses the `browserSqlite` config block to drive the generated browser wrappers:

- storage key prefixes and IndexedDB naming
- local schema/database versioning
- SQLite migration file list and ordering
- forced-reset query parameter behavior
- test-only browser hook names
- the hand-written hook module path (`src/lib/db/oosync-browser-sqlite-hooks.ts`)

This keeps the generic browser runtime in oosync while preserving TuneTrees-specific behavior in a small, explicit hook surface.

### Browser upgrade preservation

The browser runtime refuses destructive rebuilds with outstanding outbox rows,
unreplayed backups, or unapproved populated tables. TuneTrees implements its
consumer policy in `src/lib/db/upgrade-policy.ts`, injected through the existing
browser hooks. The approved table list is an audited pre-goals contract, not a
projection of new generated metadata: adding a syncable table requires a new
preservation review. Approval requires an authenticated initialization, a prior
successful sync watermark, no pending full-pull recovery marker, and the old
table's insert/update/delete tracking triggers. It relies on the normal outbox invariant and coordinated synchronization
before cutover; it is not a remote row-by-row verification. Missing evidence
blocks. Anonymous data, unknown/removed tables, `table_transient_data`, and `media_draft_outbox` are never
automatically discarded. `view_column_meta` and `sync_change_log` are regenerable.

The local-table inventory is recorded in `docs/development/database-upgrades.md`.
Separate media/BYOS IndexedDB stores, cached blobs, OAuth secrets and localStorage
preferences are not cleared by this rebuild. A blocked initialization replaces
the application screen with recovery guidance and a reload-only retry action.
An explicit Discard Local Data confirmation also permits account-scoped recovery:
the normal reset teardown drains sync and stops persistence, then
`db/discard-blocked-database.ts` atomically deletes that account's saved SQLite
blob, version and outbox backup using the codegen storage configuration. This
special case is needed because blocked initialization has no active runtime DB
identity for `clearDb`. It records full-download intent before deletion and
reloads without signing out. Other accounts and separate media/auth stores survive.
Automatic upgrades and Retry never invoke this destructive path. Users must close
other TuneTrees tabs before confirming; cross-tab reset coordination is not provided.

A per-user `TT_UPGRADE_FULL_PULL_<userId>` marker is set on creation or migration
clearing. Existing databases with that marker discard the sync watermark before
starting a new sync engine. The marker survives failed/interrupted downloads and
is cleared only after a successful sync has a download watermark, `result.errors`
is empty, catalog setup is complete, and SQLite persistence resolves. This closes the window between the
engine storing its watermark and the browser persisting downloaded rows. The
completion carries the marker generation captured at pull start and checks the
active user, database and service identities before persisting. Stop/reset invalidates
completion ownership and pending startup lifetimes before asynchronous teardown;
unmount permanently invalidates the provider lifetime. New services are published
synchronously with creation. Callback continuations, deferred reconciliation, and
post-sync persistence recheck ownership after awaiting work. Ownership and marker generation
are rechecked after persistence before recovery is cleared. This guards completion
side effects; it does not cancel an in-flight oosync request or an export already
started while its owner was active. Persistence performed internally by oosync
before invoking the callback is outside this consumer-side guard.

On sign-out or account switch, the auth provider invalidates sync callback ownership,
hides the retiring DB from the UI and closes admission to new **player** saves.
During explicit sign-out, a request the service already admitted can finish under
the same account while SQLite remains open. Request ownership is checked before
and after resolving sync filters. An account change or a finished service drain
rejects further requests from that worker.
Each owned recording registers its final save with the provider. The player freezes
and captures its last playhead before its layout disappears. Its registration
retains the recording, listener, DB and pending save across unmount. The provider
calls `SyncService.destroy()` at handoff to close admission from timers and
Realtime immediately. It waits for both the player writes and already-admitted
sync work to settle before closing SQLite. The audio
overlay drops the outgoing track and its in-memory URL positions on account change. Explicit sign-out still attempts credential revocation after a cleanup failure. Reset shares
the player and service drains with sign-out. A failed reset checkpoint restores
access for the same owner and retains the failed save for retry. If sync teardown
fails, the intact DB is available to its owner and the retired service must drain
before another worker starts. The incoming account waits for cleanup. A password
sign-in during cleanup can retry one failure. A persistent failure offers Retry
to the signed-in musician and keeps the previous database private.

If only the final audio position was lost because the asset disappeared or its
update rolled back cleanly, sign-out first persists the remaining DB, then reports
the loss through the app-level toast and continues. Mixed annotation or settings
failures, uncertain transaction outcomes and failed durability checks block teardown
for retry. Background and page-exit checkpoints are best effort. An ordinary player
close waits for local persistence.

A service operation may perform an upload/download followed by another download.
Full-pull completion metadata retains the first full pull's generation across both
engine requests and resets at the service callback, including failed operations.
Genre-filter lookup failures propagate from the request-override provider to the
sync service. They must not become a null override and a successful cursor advance;
startup uses the service's existing bounded retries to obtain the intended catalog.
Anonymous onboarding includes `goal` and `goal_user_settings` in both its initial
restricted pull and its genre-filtered catalog pull, so starter queue allocation
uses downloaded definitions and personal settings without authoring shared goals locally.
The catalog pull also includes `user_profile`, because public notes and references
require their authors as foreign-key parents after genre selection. Anonymous
sessions download only: `forceSyncUp` skips uploads for device-only actions without
publishing a sync completion. For registered users, it propagates unsuccessful
upload results as errors, including after an in-progress-operation retry. Catalog
reconciliation retains its pending refresh across failed attempts, including when
the local selection has already been saved. Reconciliation is serialized per user
and retried after successful sync callbacks rather than immediately looping on errors.
A separate `data-sync-result-version` is published with status at transport callback
entry, before asynchronous reconciliation. The existing UI refresh version remains
separate, so delayed UI callbacks cannot report recovery from newer sync failures.

The explicit injected-user test path can initialize local anonymous storage without
an auth session. Its lifetime expires on unmount, reset or real sign-in; it starts
no sync service without an authenticated identity. Real sign-in waits for pending
injected initialization to settle before requesting another user's database, because
the runtime shares an in-flight initialization promise. Explicit reset rechecks its
session/lifetime after service teardown before clearing storage, and after clearing
before starting a replacement. For a confirmed reset, outstanding uploads may
finish during teardown. Any new outbox ID requires another review. Clearing the
database removes its sync timestamp, so the replacement worker starts a full
download. Reset waits for that exchange and checks readiness before reporting success.

On first sign-in and after reset, `sync/profile-bootstrap.ts` creates a local
`user_profile` for foreign keys with capture suppressed and an epoch timestamp.
That lets even an old server profile restore the saved storage destination.
Before gathering uploads, the first authenticated sync checks the Worker for
the owner when it sees this placeholder or pending dependent edits without a
profile edit. Only a completed lookup with no owner queues a profile for
creation. Failed lookups retry with sync. Ordinary profile edits still use the
outbox. As with other concurrent edits, the lookup and upload are separate
requests, so two devices creating the same new account profile can race.

When a group owner adds a directory match, SQLite needs the member's profile
before it can insert the membership. In one transaction, cache only a missing
ID and display name at the epoch with capture suppressed, then restore the
previous capture state before writing the membership. Never overwrite an
existing profile from a directory result. Setlist edits only update the parent
group's metadata for its owner and only update a linked tune set when the
editor can manage that set.

The browser database ready hook upgrades old group-only setlists in place
before sync triggers are installed. This also covers fresh databases replaying
migration 0018. It preserves list IDs and pending work and stops on ambiguous
ownership. The database version stays unchanged to avoid a cache rebuild.

### Table Metadata Overrides

TuneTrees uses `tableMeta` overrides to keep app-specific semantics out of oosync core:

- `excludeTables`: excludes sync-internal tables such as `sync_change_log`.
- `changeCategoryByTable`: labels tables with TuneTrees concepts like `catalog`, `repertoire`, `practice`, and `user` for app-facing semantics.
- `normalizeDatetimeByTable`: normalizes timestamp-shaped strings for tables like `practice_record` and `daily_practice_queue`.
- `tableToSchemaKeyOverrides`: preserves naming where default snake_case -> camelCase mapping is not enough.

### Worker Policy Overrides

For `POST /api/sync`, the TuneTrees handler requires an explicit
`is_anonymous: false` bearer claim for uploads. Anonymous and older tokens
without that claim can request downloads with an empty changes array.
This check can reject requests early. The generated Worker still authenticates
forwarded requests. The handler fixes `OOSYNC_RLS_ROLE` to `tunetrees_sync`.
oosync sets the role and verified claims inside each transaction before any
sync queries. Failure to assume the role aborts the request. Direct Supabase
clients continue to use their own policies.

Hosted sync uses a dedicated Hyperdrive login, `tunetrees_worker`. The
deployment workflows check the reviewed binding before migration. After
migration, the Worker npm deployment command verifies the effective role and
grants the login permission to assume it without inheriting its privileges.
The schema connection is scoped to this preparation step. The Wrangler upload
receives no database credentials. See the [rollout guide](docs/development/schema-promotion.md#worker-role-rollout-for-331).

Only the owner receives a full profile. Shared profile rows keep the same
shape, with private fields set to null. Public attribution uses ID and name.
Active group members also receive avatar, phone and email under the controlled
membership assumption pending #1079. Directory search excludes email.

Before collecting uploads, registered clients with cached groups or contact
data request `current_group_access()`. This returns a single caller-bound JSON
snapshot. SQLite hides departed memberships, clears unauthorized contact fields
and marks pending edits to departed groups as failed for manual recovery.
An incomplete or failed response leaves local membership unchanged. Every
server operation still checks access independently.

TuneTrees uses `worker.config` to express pull/push behavior declaratively:

- `collections`: defines ownership collections such as `userProfileIds` and `selectedGenres`.
- `pull.tableRules`: declares how tables are filtered for a user. Some tables use simple ownership rules, while others use compound filters or RPC-backed pull rules.
- `push.tableRules`: customizes delete behavior, auth-bound properties, sanitization, and retry payload rules.

Examples in TuneTrees:

- `plugin`, `goal`, and `tune` use declarative pull rules with ownership/public logic.
- `note` and `reference` use RPC pull rules with explicit `paramMap` bindings.
- `practice_record` push behavior is customized with `denyDelete`, stable event IDs, and timestamp sanitization. Its pull policy and `repertoire_tune` remain explicitly scoped to repertoire ownership, independent of goal foreign keys.
- `user_profile` and related user-owned tables bind auth user IDs through worker rules instead of ad hoc client logic.

This file is the first place to look when sync behavior is correct in principle but wrong for TuneTrees-specific policy.

## Hard Boundaries & Invariants

These boundaries are strict. AI agents should treat them as design rules, not suggestions.

### 1. SolidJS UI Boundary

- The UI reads and writes the local SQLite database, not Postgres.
- UI code belongs in `src/**` and should use local queries, services, and Drizzle-backed access patterns.
- Do not make the UI depend on worker internals, remote schema types, or app-specific sync rule evaluation.
- Sync is asynchronous infrastructure. The live screen should remain understandable from local DB state alone.

### 2. Generated SQLite Boundary

- `drizzle/schema-sqlite.generated.ts` is generated from Postgres introspection and is the schema foundation for the browser database.
- `drizzle/schema-sqlite.ts`, `src/lib/db/client-sqlite.ts`, and `src/lib/sync/runtime-config.ts` are generated wrapper files.
- TuneTrees-specific browser behavior belongs in `src/lib/db/oosync-browser-sqlite-hooks.ts`, not in generated wrappers.
- Generated schema and metadata files are write-only outputs. Manual edits will be wiped on the next codegen run.
- If schema-derived output is wrong, fix the remote schema, config, or generator. Do not patch generated output by hand.

### 3. Shared Metadata Boundary

- `shared/generated/sync/*` is the pure generated contract shared by app and worker.
- `shared/table-meta.ts` is TuneTrees-owned output for app-facing metadata, but it is still generated.
- oosync core must not import TuneTrees app code. The contract must stay data-only and portable.

### 4. Worker Boundary

- The Cloudflare Worker owns remote Postgres access and sync policy enforcement.
- `worker/src/index.ts` should remain a thin artifact-injection layer around the generic oosync worker.
- Browser code must not bypass the worker for normal sync responsibilities.
- Worker behavior should be expressed through Postgres schema, Postgres comments, generated metadata, and `oosync.codegen.config.json`, not hidden in UI code.

### 5. Multi-Repo Boundary

- TuneTrees-specific table names, ownership rules, and domain semantics belong in TuneTrees inputs and config.
- oosync must stay schema-agnostic. If a change requires hard-coded TuneTrees table logic inside `oosync_arch`, stop and redesign it around codegen or configuration.
- Only move logic into oosync when the abstraction is truly generic and reusable.

### 6. Generated-Artifact Workflow Invariant

- Schema change workflow is: change Postgres schema or comments -> update `oosync.codegen.config.json` if needed -> run `npm run codegen:schema` -> commit regenerated artifacts.
- Drift checking is done with `npm run codegen:schema:check`.
- In TuneTrees, codegen expects a local Postgres/Supabase instance reachable at `127.0.0.1:54322` unless an explicit safe override is provided.

## Key Runtime Components

### Browser / App

- `src/lib/db/client-sqlite.ts`: generated thin wrapper around oosync's generic browser SQLite runtime.
- `src/lib/db/oosync-browser-sqlite-hooks.ts`: TuneTrees-specific hook layer for views, compatibility tables/columns, and migration cleanup.
- `src/lib/db/index.ts`: intentionally exports the browser SQLite boundary only; Postgres access happens in the worker.
- `src/lib/auth/AuthContext.tsx`: initializes the per-user local DB and starts the oosync sync service.
- `src/lib/sync/runtime-config.ts`: generated runtime wiring for `@oosync/sync`.

### Worker

- `worker/src/index.ts`: passes generated schema tables, syncable tables, table registry core, and worker config into the generic worker factory.
- `worker/src/generated/*`: generated worker-facing schema and config derived from Postgres + TuneTrees overrides.

Postgres.js 4 requires the Worker to enable `nodejs_compat` with a compatibility
date of at least `2024-09-23`. Validate the Wrangler bundle as well as TypeScript:
the root and Worker manifests alone do not determine the driver used by oosync;
its own dependency must also be upgraded. Keep the package's `workerd` export
condition intact so deployed connections use Cloudflare sockets. Driver upgrades
do not require a schema migration or change the browser sync protocol.

### oosync Repo

- `oosync/src/codegen-schema.ts`: generator entrypoint.
- `oosync/src/runtime/browser-sqlite.ts`: generic browser sql.js runtime and sync runtime factory used by generated TuneTrees wrappers.
- `oosync/src/sync/*`: generic sync runtime used by TuneTrees.
- `oosync/worker/src/*`: generic worker runtime that TuneTrees configures via generated artifacts.

## Offline-First Principles

These principles define the product behavior and should be preserved.

1. Local-first writes: All database writes go to SQLite immediately.
2. Async sync: Changes queue for background upload.
3. Sync-before-download: Upload pending changes before pulling remote.
4. Clean queue and draft replicas follow accepted server state. Legacy updates retain timestamp comparisons.
5. Graceful degradation: App fully functional when offline.

## Browser route loading

`src/App.tsx` loads secondary history, tune-editor/detail, group and debug routes
on demand with Solid's `lazy`, as it does Settings. Route guards and providers
stay in the existing shell. `src/routes/Home.tsx` also loads its five tab pages
on demand after authentication. `src/routes/TabPage.tsx` shows a loading
placeholder only while importing the selected module. It deliberately does not
wrap the tab in Suspense: descendant data refreshes must not detach the grid
and reset its native scroll position or keyboard focus.
A per-tab error boundary offers Reload Page on failure and resets when the
selected tab changes, keeping other tabs usable.
Vite/Workbox precaches the emitted route chunks so
deferring their initial execution does not exclude them from offline installation.

## Spaced Repetition (FSRS)

TuneTrees uses the FSRS algorithm (`ts-fsrs`):

The app pins ts-fsrs 6.0.0 and explicitly selects the FSRS-6 model through
the supported `DefaultScheduler` API. `goals/fsrs.ts` derives the persisted elapsed-day field from
actual review timestamps; the library no longer returns that field. Existing
weights and immutable history remain compatible with older clients. See
[`ts-fsrs6-migration.md`](docs/development/ts-fsrs6-migration.md) for reviewed
scheduling differences and the separate scope of a future FSRS-7 migration.

A goal chooses FSRS-6, an interval ladder, or an explicit scheduler plugin.
Evaluation choices map to that scheduler's actions; their effects are not fixed
multipliers. See [Goals and Scheduling](docs/reference/scheduling.md) for the
current allocation, continuation and evaluation contracts.

Key tables:

- `practice_record`: submitted historical events; normal Submit appends. History
  correction/deletion scheduling and sync repair is separately tracked in #958.
- `repertoire_tune`: current scheduling state per tune within a repertoire.
- `daily_practice_queue`: frozen daily queue snapshot used to present the day's work.

Goal-selected FSRS calculations apply the per-goal `allowSameDayReviews` due-date
policy before staging. Missing/false preserves the shared next-day minimum;
true retains short FSRS intervals. Model state is unchanged by this policy, and
`interval_days` measures the final due timestamp minus practice time. Ladder and
plugin calculations retain fractional intervals independently. Same-day repeats
remain explicit Practice again actions on the frozen daily queue.

Scheduling plugins run during evaluation, before the staged schedule is written.
`src/lib/plugins/quickjs-host.ts` owns worker deadlines and reply routing;
`quickjs-worker.ts` owns message validation and runtime initialization;
`quickjs-core.ts` owns a separate VM context per invocation, promise-based host
bridges, guest job draining, and handle cleanup. These use the shared protocol
in `quickjs-protocol.ts`. A timed-out worker is replaced; replies from its old
invocations cannot reach its replacement. Active practice plugin failures remain
unsubmitted with a retryable row error; they never substitute a built-in scheduler. Staging checks request ownership immediately
before SQLite writes so older evaluations cannot overwrite newer selections.

The sandbox protocol supports `parseImport`, `describeGoalSchedulerV1` and
`scheduleGoalV1`. The legacy scheduler factory and host FSRS bridge have been
removed; the developer Test Runner uses the same supported API. `plugins/goal-scheduler.ts` validates the compatibility declaration,
restricts continuation to the supplied latest event with matching goal/plugin,
and validates due dates and bounded JSON state. Script errors propagate without
fallback. The state envelope records plugin identity, code version, script hash
and state version; only plugin-declared compatible state versions can continue.
Both calls use a captured script and the existing VM lifecycle and deadlines.
Goal configuration supports explicit plugin IDs/options and named action mappings.
The owner-scoped context resolves only that enabled, visible scheduling plugin
from local SQLite. Preview fingerprints include its exact script and metadata;
the existing staging/Submit checks reject intervening edits. The executor now
feeds these service boundaries. Goals settings offer explicit plugin selection
and named-action mappings through `goals/plugin-settings.ts`. The editor retains
a reviewed script/declaration snapshot; Save revalidates the declaration and
rechecks access, code, goal revision and caller lifetime before a local write.
Reloading actions preserves existing evaluation identities, labels and options;
missing actions require an explicit replacement. The active practice picker uses
these effective choices and the goal-aware staging/Submit boundaries.
For plugins, the staged calculation hash binds the current input fingerprints
and checked event content. Submit verifies that receipt and commits the reviewed
result without executing the script again, allowing nondeterministic plugins.
Built-in schedulers retain their calculation replay check. A stale batch commits
nothing; recovery recalculates only the drafts whose calculation inputs changed,
so other reviewed results are kept. The shared
`practice-event-content.ts` canonicalization also governs exact event retries.

The #426 domain foundation lives in `src/lib/goals`: `builtins.ts` holds the
editable built-in definitions, `config.ts` validates JSON and resolves overrides,
and `calculate.ts` dispatches previews to `fsrs.ts`, `ladder.ts`, or the selected
plugin executor without DB writes. `state.ts` validates built-in JSON state;
`practice-state.ts` also decodes plugin envelopes through the shared plugin-state
validator, or unambiguous legacy Recall state. New JSON
is authoritative; typed FSRS columns are historical decoder inputs or compatibility
projections, never a fallback for malformed new JSON. Common timestamps and
fractional durations stay outside scheduler state. Legacy learning progress that
was not stored is initialized to zero with an explicit decoder limitation.
The calculators feed the active guarded staging and Submit boundaries below.
The superseded practice-recording, practice-staging and implicit plugin scheduling
modules have been removed, together with unused test-API entrypoints. The shared
QuickJS runtime remains. The older FSRS service has been removed; rating constants
live in `goals/ratings.ts`, and unchanged numerical compatibility snapshots exercise
the active goal calculator.

`goals/settings.ts` owns local configuration edits using the same default decoder
and validation as practice. Built-in and private-goal edits write personal overrides;
unchanged fields inherit defaults. Goals Settings opens an independent dialog draft
for each goal; its Cancel / Save changes footer commits that goal after plugin
preparation. Evaluation choices have a separate dialog/save boundary that reuses
`saveGoalSettingsBatch`: for existing goals it persists the scheduler and choices,
retaining unrelated parent drafts; for new goals it creates the validated goal too.
The editor updates its baseline after that save, so parent Cancel cannot undo it.
Reset to defaults changes the draft until saved. There is no outer
Goals category save footer; dirty/pending exit handling is registered with
`UserSettingsDialogContext`. The overlay remains outside
Router to preserve the underlying page, while `SettingsNavigationBoundary` inside Router
forwards navigation to the same exit guard. Editor snapshots reject stale saves. Custom goals
use stable `custom:<UUID>` keys independent of display names. Deletion requires a
visible replacement, moves owned assignments atomically, and preserves due dates,
history and frozen queue attribution; pending drafts block deletion. SQLite writes
complete before persistence, so a failed disk save can be retried without repeating
the mutation. The Goals editor exposes these definitions and grid pickers show
personal labels/descriptions. All queue mutations use `goals/queue.ts`;
`services/practice-queue.ts` only reads queue windows for navigation. The global
Spaced Repetition panel has been retired in favor of per-goal Advanced settings.

Administrative data-conversion code lives under `scripts/`, outside browser entry
points. Shared defaults, validation and owner-scoped goal identity resolution stay
in `src/lib/goals/` for reuse by runtime and administrative code. Migration-only
TypeScript is covered by `tsconfig.node.json` and the standard lint/format commands.
See the [goals migration README](scripts/lib/goal-cutover/README.md) for the
one-time conversion tools, their invariants and the operator runbook.

`resolve.ts` reads one synchronous, owner-scoped local snapshot of the repertoire,
active tune assignments, visible goal definitions, personal overrides and history.
It reconciles active legacy keys while preserving attributed history IDs, and exposes
Recall fallback notices. Unknown custom/plugin definitions require explicit conversion;
corrupt definitions never silently become built-in defaults. `utils/practice-history.ts` implements
canonical timestamp/modified/ID order with UTC microsecond normalization. The goal
resolver and existing latest/per-tune history queries share `readPracticeRecordsForTune`;
the enriched per-tune query and history charts use the same generic ordering helper.
Display callers explicitly tolerate invalid timestamps as missing; scheduling rejects
them. Canonical JSON hashing lives once in `goals/config.ts` and serves ladders and
preview fingerprints with unchanged digest bytes.
`goals/practice-history.ts` presents immutable event labels and decoded scheduler
state, assigning continuity groups before goal filtering. The tune history selector
controls columns, metrics and graphs; All goals shows common event information.
`goals/manual-practice.ts` records explicit manual entries using the shared goal
resolver and calculator with the predecessor at the entered date. Future dates and
timestamp collisions are rejected. A synchronous transaction rechecks captured
inputs and inserts the event; older insertions preserve later events and the current
due date. Latest insertions update the due date without changing the assigned goal,
manual schedule override, queue completion or staged work. Retained receipts make
device-save retries idempotent. This is not a history replay or correction service.

`queue-allocation.ts` owns shared goal-based date classification and allocation:
due/recent/old backlog up to each maximum, then unscheduled/future top-ups only to
the minimum. The combined grid applies its distinct tune limit after this step. `queue.ts` reads the
same owner-scoped goal snapshot as practice previews, selects canonical latest
due dates and applies queue mutations in one synchronous SQLite transaction.
Frozen allocation goals account for retained completed/staged rows; evaluation
continues to use the current goal. Single-queue Refresh deactivates unselected rows and reuses
natural-key rows rather than deleting them. Add More and manual additions can exceed
the goal budget. Only explicit tune selections record `manual`. Automatic picks,
including pins and Add More, record their scheduling reason and keep their existing
display buckets. Add More uses the device's local day to rank candidates and exclude
practiced tunes. The resolved destination
supplies row identity, metadata, completion, removal and sibling checks. Other actions
use the destination window for both. Disk-save failures retain a result
receipt for persistence-only retry without repeating selection. Runtime queue load,
Refresh, Add more, Add to review and starter-repertoire setup use this allocator
through `queue-commands.ts`. Commands serialize within each database session,
coalesce consecutive overlapping identical requests, and retain failed-save receipts across
component navigation. A different command cannot consume an unsaved receipt;
retry the original action or use the save-only recovery action, which works after
a date change or navigation. Callers supply selection/session ownership guards.
Explicitly refreshed empty days retain a user/repertoire-scoped device-local date
marker because no queue rows exist to discover on reload. This is navigation
intent, not a cached assertion that the window still has no rows: synced rows remain
visible through the normal database query. Queue notices expose unavailable-goal fallback
and minimum shortfalls. Add to
review creates queue rows directly, without placeholder practice-history events.
Legacy queue functions remain for test/compatibility callers; they are no longer
the interactive queue allocation path. Evaluation, staging and Submit now use
the goal-aware services.

`preview.ts` calculates from that snapshot and fingerprints its relevant inputs without
writing. These fingerprints are preparation for, not a substitute for, atomic Submit
validation. `db/practice-history-sql.ts` supplies canonical SQLite ordering for
repertoire-wide limited history, queue candidate selection and local practice views.
It converts whole seconds to UTC separately from the six-digit fraction to avoid
SQLite millisecond rounding. Analysis selects the latest event before filtering
stability or due dates, so older eligible events cannot stand in for newer events.
Analysis scopes history to the requested repertoire before ranking. Retention reads
valid FSRS state through the shared History decoder (JSON is authoritative),
excluding newer ladder/plugin or malformed state rather than reviving old FSRS
columns. Its current curve remains an explicitly labeled approximation; model-specific
retention and elapsed-time handling are tracked in #953. Queue candidate
generation rejects malformed non-null timestamps; display queries rank them as
missing. Shared fixtures compare JavaScript, SQLite WASM and Postgres ordering. The main
Postgres practice view already uses the corresponding timestamp/modified/ID order;
its schema and the sync contract remain unchanged.

`goals/assignment.ts` is the shared Practice/Repertoire assignment boundary. It
validates all selected members and the target goal, writes its ID and key, and
clears incompatible performance drafts in one synchronous transaction. Notes,
submitted history, due dates and queue membership survive. An unchanged effective
goal keeps its draft. SQLite persistence follows the transaction and can be retried.

Each transient evaluation belongs to a daily practice queue entry. The composite
foreign key also checks its user, repertoire and tune. The Practice grid joins the
entry before applying scheduling and evaluation overrides. Repertoire shows the
saved values and no Staged indicator. Submit, clear and note recovery address a
single entry. A goal change can invalidate incompatible evaluations across entries,
preserving their notes. Refresh protects completed entries and drafts. New allocations
exclude tunes already active, completed or drafted in another locally known window for the same date.

An explicit Start resolves the device’s calendar date in its current IANA timezone.
Each queue stores its calendar label, nullable creation zone and exact UTC bounds.
The Worker treats these fields, the offset snapshot and generation time as insert-only.
Practice navigation reads windows by owner, repertoire and stored start. Latest ranks
by calendar label, then earliest row generation time descending, then start descending.
Reload restores the scoped exact selection. The same-date default receives additions
and Refresh, while Submit operates on the displayed entry. Empty queues have device-local
markers carrying the same metadata. Historical null-zone windows retain their original bounds.

The combined Practice grid previews each selected repertoire's default window
before writing. `goals/combined-queue.ts` chooses distinct tunes in rounds across
repertoires, reserving pending ratings, completed tunes and pins ahead of due
candidates and then top-ups. Pending ratings can exceed the requested count.
A saved entry takes precedence over creating a duplicate. Current Repertoire
breaks scheduling ties. Add More also skips a tune that any participating repertoire
has practiced today, completed or removed. Pending ratings stay, as do entries still
saved on another instrument after a removal and manual entries written after the
practice, so Add to Review overrides the exclusion. Older clients also marked pins
and Add More picks as `manual`. Those rows remain indistinguishable from explicit
choices. If a combined Add More save fails, the plan includes only entries already
in SQLite. Retry Saving persists that work without selecting again or starting
the remaining instruments. The last tune limit, repertoire short names and up to 20
recent combined lists are device preferences scoped to the user. `utils/combined-queue-storage.ts`
stores the ordered plan, active instrument choices and window references.
The picker can reopen these lists and Practice restores the active one on reload
after checking window identities. A switch to a single queue clears the active
marker. Reopening reads the existing queues without allocating entries. Combined
Refresh changes the view without retiring unselected single-queue entries.

`PracticeWorkspace` keeps the toolbar and queue picker mounted across queue
changes. Combined practice supplies its preview and commands to the shared
toolbar. The grid and flashcards use the same active instrument per tune.

Each new tune initially has one queue entry. Switching to an unqueued member
reads the repertoire view and its goal definition. Adding missing membership
requires confirmation. A first rating on another instrument uses manual addition
before staging. Submit checks the captured drafts and commits one repertoire at
a time. A later failure leaves prior commits intact. Combined progress counts a
tune once if any displayed repertoire has a completed entry. It never advances
an unplayed instrument's schedule or marks its original queue entry complete.

Removing selected entries retires the reviewed IDs in the displayed window. It
preserves completion links and clears only reviewed evaluation drafts. Add More
respects inactive skips. Manual addition can restore a completed entry without
creating a second practice event. Practice pins are browser preferences scoped by
user and repertoire. New allocation and Refresh reserve eligible pinned tunes
before automatic allocation. Other devices receive queue entries through normal
replication, while the pin preference stays on the originating device.

Queue entries keep UUIDv7 IDs and sync on the logical user/repertoire/window/tune
key. Independent creation on two devices can therefore produce a rejected draft
upload on the losing device. Retry and recovery are tracked in sboagy/oosync#93.

Practice-list reads never clear transient evaluations or notes. Selecting a queue
window, including an empty or future window, is read-only; draft timestamps are
not an expiry rule. Explicit staging, clear and Submit own draft mutations.

`goals/staging.ts` supplies the active practice staging boundary. It calculates asynchronously, then rechecks the caller lifetime,
owner-scoped context and original draft in one synchronous SQLite transaction before
upserting. The synchronous comparison and durable fingerprints share the same input
projection in `preview.ts`. A changed context returns `stale`; a superseded request
or changed draft returns `superseded`, without writes. Successful staging preserves
notes and the pending event UUID, writes complete JSON/compatibility projections and
persists SQLite. Persistence failures remain visible to the caller with the draft
retained in memory. Submit performs its own atomic recheck. The UI captures only
selected-queue receipts, blocks overlapping Submit actions, and retains exact
receipts for a failed persistence retry. A stale input refresh requires another
Submit; a changed or cleared draft is not overwritten by that refresh. Conflicts
retain drafts and link to Practice History. Legacy notes blocking submission are
shown for explicit copy/save-elsewhere-and-clear recovery; clearing rechecks the
shown text and never submits automatically. Ladder menu estimates invoke the same
preview calculator on demand without staging or running plugins during render.

`goals/practice-session.ts` provides one local queue snapshot for evaluation controls.
Completed labels use the queue's linked event, while choices use the tune's current
goal. The shared `PracticeEvaluationCell` serves grid, stacked list and flashcards.
Its completed-label menu offers Practice again, restoring the existing picker;
clearing cancels the draft without deleting history or changing the prior completion.
The active hooks retain per-tune request ownership across asynchronous calculations.

Goal storage now adds nullable display/description/default-config fields and a
composite `(user_id, goal_id)` settings table. Configurations/overrides use bounded
JSON TEXT. Generated Worker rules bind camelCase ownership properties; Postgres
triggers protect goal ownership and settings visibility even for privileged Worker
writes. Built-in definitions are seeded from the typed source; trusted migration
and staging-restore transactions explicitly enable shared-goal writes. Staging
refresh reapplies generated defaults after importing production rows. Local/CI
baseline restores likewise apply the generated goal seed afterward, via both
Supabase seed configuration and Rhizome’s seed-directory discovery. The goal
seed check keeps these restore inputs aligned with the typed defaults. SQLite v28
uses the guarded rebuild/full-pull path. Active evaluation and daily allocation
read per-goal settings. Goals owns Advanced FSRS options, daily settings and a
shared calendar editor using the existing scheduling-preferences fields. Old Scheduling
Options and Spaced Repetition links resolve to Goals. Calendar values persist locally
and sync, but scheduler consumption remains #959; the editor discloses this limitation. See
[`goals-implementation.md`](docs/development/goals-implementation.md) for the
checkpoint boundary and remaining integration work.

Practice-event storage (SQLite v29) adds nullable goal/evaluation/scheduler identity,
bounded JSON TEXT snapshots/state, and fractional `interval_days`. Staging adds
predecessor/config fingerprints and a stable prospective event UUID; queue rows gain
allocation and displayed-event references. Queue allocation metadata is now written
by the queue UI; the active evaluation/Submit path writes event identity/state
and displayed-event commit links. Legacy integer interval projections remain intact. Postgres
serializes inserts sharing a practice natural key, rejects different event UUIDs at
that key when either event uses the new format, and permits only transport metadata
updates to submitted new-format events. Legacy-only upserts remain compatible.
The same event UUID/content can be retried. `src/lib/goals/commit.ts` implements the
new-format batch Submit boundary used by the active practice UI. The shared
manual-schedule consumption policy lives in `services/scheduled-override.ts`, so
this boundary does not import legacy recording/plugin orchestration. It validates
reviewed draft receipts against current predecessor/configuration, then synchronously
rechecks ownership, queue and draft snapshots before atomically writing events,
current due dates, queue completion/display links and draft removal. Stale previews
require review; event identity/time conflicts fail explicitly. Identical completed
retries flush persistence without reapplying schedules or queue counters.
Production cutover execution remains pending.

This domain logic is independent of oosync. oosync moves the rows; TuneTrees services decide what those rows mean.

## Guidance For AI Agents

For local E2E infrastructure, `worker/scripts/run-wrangler-dev.mjs` owns the
Wrangler process lifecycle. In CI with `--local`, it allows at most two restarts
after nonzero exits, logs each attempt, and cleans up the previous process group.
Playwright sends SIGTERM during teardown so the launcher can stop its children.
This mitigates local dev-server crashes; it does not alter deployed Worker behavior.

When working in this repo, start by deciding which layer owns the change:

- UI/workflow change: stay in `src/**` and keep the UI local-first.
- Local schema/import stability change: use the stable wrappers around generated artifacts.
- Sync policy or ownership change: inspect `oosync.codegen.config.json` first.
- Remote schema shape change: update Postgres-side schema/comments, then regenerate.
- Generic sync/runtime limitation: verify whether it belongs in `oosync_arch` as a schema-agnostic improvement.
- Browser SQLite lifecycle issue: prefer extending oosync's generic browser runtime or the TuneTrees hook module instead of hand-expanding generated wrappers.
- Do not bypass the generated Drizzle schema to write raw SQL queries in the UI layer. All local data access must flow through `src/lib/db/client-sqlite.ts`.

Do not treat generated files as the place where business logic lives. In TuneTrees, the durable architecture is: remote schema and config as inputs, generated artifacts as contract, local SQLite as runtime source of truth, and oosync as the transport and reconciliation layer.

## CI Secret Loading

`scripts/bootstrap-ci-env.mjs` loads test and deployment settings. Browser
jobs use `.env.ci.template`. Main and owner-triggered, owner-authored PRs in
this repository read the local Worker URL and test password from the CI vault.
Other PRs use a disposable password with the same local Worker. Both paths
export both password aliases and mark the local stack ready for npm scripts
without resolving the laptop template. Supabase startup supplies the local API
keys. Unit tests require no 1Password access. Each deployment job resolves its
environment template once. The separate staging verification job installs
Chromium first, then resolves only the six settings in the staging smoke
scope. It skips database connections and deployment credentials. The bootstrap
registers secret values for GitHub log masking before exporting them to the
job environment. Jobs keep these values out of caches and artifacts.
Browser jobs publish only an allowlisted summary by default. Manual
[diagnostics](docs/development/ci-diagnostics.md) use disposable logins,
skip deployment, and encrypt each shard before upload for one day.

Before staging deployment, CI on main runs the same read-only script as
the manual **Validate staging refresh** workflow. It reads seven fields from the refresh vault, verifies
both TLS connections, checks staging migration history and reader privileges,
and matches invitations against active production profiles. A manual run ends after validation.
Both the validation and restore jobs use the main-only `staging-refresh`
environment. The restore uses `op run` directly for a
single command. Neither the restricted production database login nor the
invitation list is written to the job environment. For both projects the
refresh passes the bundled public Supabase CA and `verify-full` directly
to each PostgreSQL client so it checks the server certificate and hostname.
The refresh exports
application data only. It reconstructs staging users from profile and rhythm
pattern owner UUIDs, cleans up profile data, synthesizes email identities and
validates the result in the restore transaction. A separate staging job must
pass smoke tests for the same revision and run attempt as deployment and
refresh before it can issue promotion proof. Main rejects unrecognized
staging history before applying migrations and checks again under a lock
before restoring data. The [reviewed staging records](docs/development/schema-promotion.md#staging)
match by version and name and are never replayed.
The staging Worker requires live Supabase sessions for sync, Google token
exchange and media, so a rebuilt user ID cannot revive an earlier login.

Npm commands use `scripts/run-with-env.mjs`. It reuses an inherited environment
identified by the absolute template path, including nested commands in `worker/`.
Outside CI it loads a different environment through `op run` when needed. In CI
it fails if bootstrap has not run for the requested environment. Auth setup also
fails on missing CI configuration instead of falling back to 1Password. The
bootstrap also puts a failing `op` stub on PATH for subsequent steps. The
service account token is available only during bootstrap, not during tests,
server recovery, builds, or deployment commands.

Scoped commands re-enter the dispatcher after template loading. The dispatcher
selects environment variables for each tool from `scripts/lib/tool-env.mjs`.
The bootstrap job and unscoped orchestrators still have broader access. Nested
database and deployment clients get a separate environment for each operation.
Staging codegen receives `OOSYNC_DATABASE_URL`. Migration preflight reads history
using the same in-process client that applies migrations. Worker development
declares supplied bindings by name and deployment sends secret values to
Wrangler on stdin. The launcher filters raw output before it reaches CI logs.

## Deployment Dependency Parity

Both staging deployment workflows and production install root and Worker
packages with `npm ci --ignore-scripts` from the checked-out TuneTrees commit.
They use the lockfile-pinned Rhizome and oosync packages without checking out or
overlaying shared-repo branches.
Deploy jobs log the locked shared dependency references and use the installed
Playwright CLI for their browser setup.

Browser CI needs full sibling checkouts for the Supabase configuration and
scripts. The quality job selects both commits once for all shards and the offline
PWA job. Pushes, manual runs and fork PRs use the root lockfile commits. Only
same-repository PRs can test matching branches, as described in the
[oosync workflow](docs/development/oosync-workflow.md#ci-behavior).

To promote a shared-library change, publish/push it upstream, update TuneTrees'
lockfile, and deploy that TuneTrees SHA to staging before promoting the same SHA
to production. Staging and production still have environment-specific builds,
URLs, credentials, and data; dependency parity does not imply identical assets.

## Practice replication

Under the [design constraints](#synchronization-design-philosophy-and-complexity-constraints), a stale upload can recreate a deleted evaluation. A routine Submit still needs to remove the clean draft on other devices.

Imagine rating a tune on Android without a connection. The laptop checks for changes before Android reconnects. The later upload advances the server counter even though the rating time is older than the laptop's last sync. The laptop receives the current drafts on its next check. When the laptop submits Thursday's practice, Postgres updates the queue and physically removes Thursday's draft. Android compares the next complete draft snapshot, removes its clean Thursday copy and keeps Monday's separate draft.

| Location | Example | Meaning |
| --- | --- | --- |
| Postgres `public.sync_change_log` | `daily_practice_queue`, `changed_at` UTC, `revision=45`, `last_removal_revision=43`, `history_id=8cfb19ba-b65d-4d90-a178-3a1463be921d` | One row across users. A device at 42 needs changed rows and a complete list of its own IDs. |
| Postgres `daily_practice_queue` | `oosync_revision=44` | Latest write to a live entry. An ordinary Submit downloads the changed rows without a complete queue. |
| Postgres `table_transient_data` | No new columns | When the counter changes, read the small set of current drafts. Identity includes tune, user, repertoire and queue entry. |
| Browser SQLite `oosync_checkpoints` | User, table, contract, history UUID, `revision='45'` | Progress committed with local rows. The existing `sync_push_queue` still protects edits. |

A new history identifies a reset of the counter. A history mismatch blocks the affected replicas. TuneTrees remembers an explicit practice `reconcile_required` in a per-account local storage flag so a later offline start can still show saved queues with edits paused. Only a complete, unscoped sync with tracked results clears the interruption. The flag carries no rows and never changes a checkpoint. A manual full download retains that history. See the [device recovery procedure](docs/reference/sync.md#recovering-a-stale-or-incompatible-replica) before any destructive local reset. No per-deletion records accumulate. The new protocol is limited to these two complete signed-in replicas. Existing timestamp pulls and RPCs continue for other tables. A held draft does not force repeated downloads of the catalog. A pending edit on a legacy row takes precedence over a suppressed remote update or delete. Anonymous practice remains local. Genre selection refreshes the authorized catalog without resetting personal replicas. A tune referenced by a retained queue row or draft survives the purge. A server draft can bring in a public tune from an unselected genre. Other users' private tunes stay private.

See [delivery, recovery and diagnostics](docs/reference/sync.md#incremental-delivery) and the [two-stage generator workflow](docs/development/oosync-workflow.md#incremental-delivery-rollout).
