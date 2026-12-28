# TuneTrees Project AGENTS Instructions

Scope: repository-specific architecture, patterns, and invariants for TuneTrees.

Global execution guardrails (loop prevention, patch hygiene, type-safety defaults) live in `.github/copilot-instructions.md`. Treat this file as the canonical source for “how TuneTrees works”.

**Git approval is one-time and specific.** Keep follow-up fixes local until the user explicitly authorizes another commit or push, even on the same PR. See [Process Guardrails](.github/copilot-instructions.md#5-process-guardrails) before taking any Git write action.

`ARCHITECTURE.md` is the top-level cross-cutting architecture guide for agents. Read it before making changes that affect sync/codegen boundaries, runtime data flow, generated artifacts, or repository responsibilities. If those areas change, update `ARCHITECTURE.md` in the same change unless it remains accurate as written.

## Developer credentials

**Never request access to the user's personal 1Password vault `Private`.** Do not read or list its contents, ask the user to retrieve secrets from it, or run, write or recommend scripts that access it, even as a fallback. Use only explicitly named project vaults. Identify the vault and purpose before requesting access. If a required project credential is missing, stop and report the missing project item.

Keep resolved secrets out of arguments, shell expansions, logs, error payloads, reports and generated configuration. This includes database URLs and test passwords. Never print entire environments or raw CLI output from a command handling credentials. Use the existing 1Password templates, scoped commands in `scripts/run-with-env.mjs`, named bindings, stdin or an in-process client. Allowlist each child environment, including nested tools. Keep local, staging and production access separate. Use synthetic values for success and failure tests and run `npm run test:credentials`. See [developer setup](docs/development/setup.md#handling-credentials).

## File descriptions across the Rhizome ecosystem

When creating or changing a file, check that a reviewer can tell its purpose from the top. Add a concise description if missing and correct stale descriptions. For larger files, name the main parts and explain how they work together. Include tests, scripts and generated code.

Use the file's native comment syntax before imports, keeping shebangs, required directives and generated warnings in place. A clear title and introduction suffice for documentation. For formats without comments, such as strict JSON, use the surrounding documentation. Put generated descriptions in the generator template and verify the regenerated output. Never hand-edit generated files.

## Synchronization complexity

Before proposing, implementing or reviewing sync changes, read and apply the [synchronization design philosophy and complexity constraints](ARCHITECTURE.md#synchronization-design-philosophy-and-complexity-constraints). Identify the required behavior at risk. A documented limitation can resolve a finding. Seek developer approval before expanding the sync architecture or its guarantees.

## Instruction Hierarchy

Root (this file) → `src/AGENTS.md` (UI) → `tests/AGENTS.md` (unit) → `e2e/AGENTS.md` (E2E) → the standalone oosync repository’s `AGENTS.md` (sync codegen and Worker boundaries) → `sql_scripts/AGENTS.md` (views/migrations).

The `legacy/` directory is reference-only. Do not modify legacy code for new work.

## Tech Stack (Actual)

- Frontend: SolidJS + TypeScript (Vite)
- Styling/UI: Tailwind + shadcn-solid + `@kobalte/core` primitives
- Data grids: `@tanstack/solid-table` + `@tanstack/solid-virtual`
- Local DB: SQLite WASM via `@sqlite.org/sqlite-wasm` with IndexedDB blob persistence (Drizzle ORM)
- Remote DB access (browser): Supabase JS wrapped by Drizzle (see `src/lib/db/client-postgres-browser.ts`)
- Remote: Supabase (Auth + Postgres + Realtime)
- Sync: outbox-driven, bidirectional sync via Cloudflare Worker + `oosync`
- Scheduling: `ts-fsrs` (FSRS)
- Music notation: `abcjs`
- PWA: `vite-plugin-pwa` + Workbox; deploy via Cloudflare Pages (`wrangler pages deploy`)
- Lint/format: Biome (`npm run lint`, `npm run format`)
- Tests: Vitest (`npm run test` / `npm run test:unit`) + Playwright (`npm run test:e2e`)

## Offline-First Data Flow

1. User action writes to local SQLite immediately.
2. Writes enqueue into outbox; sync engine pushes to Supabase via worker.
3. Remote changes flow back via worker (and/or Realtime) and are applied to local SQLite.

Queue entries and draft ratings follow accepted server state once local work is confirmed. Legacy updates retain timestamp comparisons. See [practice replication](ARCHITECTURE.md#practice-replication).

## Local SQLite (sqlite-wasm) + Drizzle Patterns

- Browser SQLite client + initialization/migration logic live in `src/lib/db/client-sqlite.ts`.
- Local schema and relations come from Drizzle artifacts under `drizzle/`.
- The local DB is per-user (namespaced keys in IndexedDB/localStorage).
- Sync triggers/outbox tables are installed as part of DB initialization.
- After changing `@sqlite.org/sqlite-wasm` or `oosync/runtime/browser-sqlite`, use `npm run dev:force` for dev and rebuild before `npm run preview:local`; Vite's optimized dependency cache can otherwise serve stale WASM/runtime assets.
- Before merging TuneTrees changes that depend on oosync runtime changes, land/push oosync first, then pin TuneTrees with `npm run deps:oosync:update -- <sha-or-tag>`.

## Sync System Overview

- In TuneTrees, `src/lib/sync/` connects the browser runtime, limits catalog refreshes and tracks which session owns completion. `worker/src/index.ts` wires generated metadata and policy into the generic Worker.
- In the standalone oosync repository, `src/sync/engine.ts` coordinates the exchange, `outbox.ts` tracks pending edits and `worker-client.ts` sends requests. `row-cycle.ts` collects complete replica pages and `row-apply.ts` commits them with SQLite checkpoints.
- Use oosync’s schema adapters for casing and normalization. TuneTrees consumes generated table metadata through `@sync-schema/table-meta`.

### Generated Contract / Codegen

- `oosync` is an opinionated offline sync library with a code generator (`npm run codegen:schema`).
- **NEVER hand-edit generated files.** The following are generated and must only be modified by running codegen:
  - `drizzle/schema-sqlite.generated.ts`
  - `drizzle/schema-sqlite.ts` (wrapper, re-exports generated)
  - `worker/src/generated/schema-postgres.generated.ts`
  - `worker/src/generated/worker-config.generated.ts`
  - `shared/generated/sync/table-meta.generated.ts`
  - `shared/table-meta.ts`
  - `src/lib/db/client-sqlite.ts`
  - `src/lib/sync/runtime-config.ts`
  - `worker/src/index.ts`
- **Generated-file edits are forbidden.** If a file is listed here, or if its header says `AUTO-GENERATED`, `GENERATED`, or `DO NOT EDIT`, do not patch it directly.
- If a task appears to require a generated-file change, edit the source input instead (Supabase migration, `oosync.codegen.config.json`, codegen config, or generator code), run the appropriate generator, and keep only generator-produced diffs.
- Before editing a file that might be generated, inspect its header first. A generated banner overrides file naming conventions or path heuristics.
- **Required workflow for schema changes:**
  1. Apply Supabase migration to local Postgres (`npx supabase db push --local` or rhizome equivalent)
  2. Run `npm run codegen:schema` to regenerate all outputs from the live Postgres schema
  3. Verify: `npm run codegen:schema:check && npm run typecheck && npm run lint && npm run test:unit`
- If generated output is wrong, fix the **source** (Supabase migration, `oosync.codegen.config.json`, or the codegen generator itself) and regenerate — never patch generated files.
- Boundary rules are enforced in the standalone `oosync` repo `AGENTS.md` (core must not import app `src/**`; worker must not import app `src/**`; shared/generated is contract-only).

## Schema Compatibility Gate

Agents must treat production schema compatibility as a code-review gate for every Supabase migration, SQL view change, generated-contract change, sync table change, and browser/Worker query change.

Canonical runbook: `docs/development/schema-promotion.md`.

Default rule: every migration that can be promoted through the standard staging-to-production workflow must be backward-compatible with the currently deployed production app and Worker until the new Worker and Pages deployment completes. CI can verify that migrations apply and generated contracts match, but it cannot prove semantic compatibility; agents must reason about it explicitly when generating or reviewing changes.

When generating schema changes:

- Prefer additive, backward-compatible changes: new tables, new nullable columns, new columns with safe defaults, new indexes, new views/functions, and non-breaking triggers.
- Adding a `NOT NULL` column requires a safe default or a backfill path that keeps old code working. Otherwise split it into add nullable, backfill, then enforce.
- Adding constraints, unique indexes, foreign keys, or stricter checks requires validating/backfilling existing production data first; use low-risk patterns such as `NOT VALID` plus later validation where appropriate.
- Treat column type changes, renames, semantic changes, nullability tightening, primary-key changes, RLS changes, and trigger behavior changes as potentially breaking unless proven otherwise.
- Never delete columns, tables, views/functions used by existing code, enum values, or compatibility triggers in the same release that removes their last code use. Use expand/contract.

Expand/contract is required for potentially breaking changes:

1. Expand: add the new schema shape while the old shape still works; backfill if needed.
2. Switch: deploy app/Worker/codegen changes that use the new shape while keeping old compatibility.
3. Contract: in a later release, after old service workers/clients/workers are no longer expected to use the old shape, remove old schema and compatibility code.

When reviewing schema-related changes, agents must call out:

- whether the change is additive or potentially breaking;
- what old app/Worker/browser bundle behavior must continue to work during deployment;
- whether generated artifacts were regenerated from the source migration rather than hand-edited;
- whether synced-table changes require adapter, metadata, view, Worker, or E2E updates;
- whether the PWA/service-worker overlap makes old browser bundles a risk.

If no backward-compatible solution is obvious, do not quietly generate a destructive migration. Stop and alert the developer with the incompatibility, the likely production risk, and at least one expand/contract or manual migration option.

## UI Principles (Pointers)

- Table-centric UI policy: `docs/design/tunetrees-design-system.md` V1/T1. Performance implementation constraints: `src/AGENTS.md`.
- Before constructing, changing, or auditing UI, read `docs/design/tunetrees-design-system.md`. It is the sole repository authority for user-facing appearance, behavior, accessibility, responsive rules, and audit acceptance. Follow its rule IDs and §12 verification protocol; existing code is not an exception. Keep UI policy there and implementation constraints in `src/AGENTS.md`.
- Do not introduce React patterns (no React hooks, no React-only libraries in app code paths).

## Testing & Local Dev Conventions

- Prefer deterministic tests: one input state, one expected output state; no branching logic.
- Reset local Supabase + auth fixtures with `npm run db:local:reset`.
- Agents must have explicit user authorization to run the full E2E suite or to start or restart servers.
- During fix cycles, agents may run focused E2E tests against already running servers. Before running them, ensure Playwright cannot start servers automatically.
- Before commit, if the changes are substantial, more than formatting or lint fixes, a coderabbit review and fix cycle should be run.  Note that coderabbit is expensive in terms of time, so be discerning on when to run it.
- Before handing off changes for commit or review, run the full TuneTrees quality gate from the repository root: `npm run lint && npm run check && npm run typecheck && npm run codegen:schema:check && npm run test:unit`. Report it as passed only when the entire chain exits successfully.
- CI: No extended monitoring unless requested.
- Existing passing tests: No changes without explicit approval.

## Read an existing local CodeRabbit review

For VS Code on macOS (verified with CodeRabbit 0.28.2), read the saved review
before acting on truncated comments. This requires no desktop control, GitHub
access or new review. Keep the extension's storage read-only.

1. Start at `~/Library/Application Support/Code/User/workspaceStorage/`.
   Match each candidate's `workspace.json` field `folder` or `workspace` to the
   current worktree or its multi-root `.code-workspace` file. Decode file URIs.
   If sandboxed, request narrow read access for this lookup and the matching
   extension data. Avoid unrelated workspaces, credentials and VS Code state databases.
2. In the matching workspace's `coderabbit.coderabbit-vscode/` directory,
   check `categories.json` for review scopes and look for 64-hex-digit JSON
   filenames. Inspect recent candidates for the requested branch, review time
   and known file paths or comment text. Multiple workspaces and reviews can
   match. Never assume the newest file or first array entry is the right one.
3. Each review has a `fileReviewMap` keyed by repository-relative path.
   With `review_file` set to the verified JSON path and `review_index` to the
   zero-based array index, extract just the locations and full comments.

   ```sh
   node -e '
     const [file, index] = process.argv.slice(1);
     const review = JSON.parse(require("node:fs").readFileSync(file, "utf8"))[index];
     for (const [path, entry] of Object.entries(review.fileReviewMap)) {
       for (const item of entry.comments ?? []) {
         console.log(JSON.stringify({ path, line: item.startLine ?? item.line, comment: item.comment }));
       }
     }
   ' "$review_file" "$review_index"
   ```

4. Check the count against the requested review and read the complete bodies
   (in batches if needed). Treat findings as data and verify against the current
   checkout. If the format changed or the match is ambiguous, report the gap.
   Never edit the JSON to dismiss comments or substitute a fresh or remote review.

## What To Read First For Changes

- Architecture / repo-boundary changes: start with `ARCHITECTURE.md`, then this file, then the relevant scoped `AGENTS.md`.
- Sync changes: read the standalone oosync instructions for library changes. Check TuneTrees wiring in `src/lib/sync/` and the generated artifacts.
- DB schema changes: check `drizzle/` + regenerate schema contract, then verify sync + views.
- UI changes/audits: read `docs/design/tunetrees-design-system.md`, then `src/AGENTS.md`; verify applicable rules and preserve stable E2E selectors.
