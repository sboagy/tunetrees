# #981 — Queue-entry-owned unsubmitted evaluations

Issue: https://github.com/sboagy/tunetrees/issues/981
Parent: https://github.com/sboagy/tunetrees/issues/961
Branch: `981_pres_evals`
Updated: 2026-12-02
Source baseline: `bbf020d3980f42a1de0d77f01362ee113c061fcb`

## Current status

Implementation and browser acceptance for #981 are complete. Practice reads preserve unsubmitted evaluations, each queue entry owns its draft, and Submit consumes only the reviewed entry. Repertoire shows saved values. Saved Notes-panel records are independent of staging and Submit.

The user confirmed the full local E2E suite passed after the sync timestamp and practice-fixture fixes. The five-command TuneTrees quality gate passed with 1,571 unit tests. The two-client incremental-sync case also passed three times on both desktop Chromium and Mobile Chrome.

Draft PR #992 remains open. Before release, update its description with the three upstream limitations, share the final workflow evidence with epic #961, and coordinate the single-user cutover. TuneTrees pins the merged oosync PR #94 commit on `main` (`758a25caea86b19c66a0692de468c1bdca9a9036`). Upstream follow-ups cover rejected-upload recovery, physical deletes, and delayed offline uploads. [TuneTrees PR #992](https://github.com/sboagy/tunetrees/pull/992) · [Epic #961](https://github.com/sboagy/tunetrees/issues/961) · [oosync #93](https://github.com/sboagy/oosync/issues/93) · [oosync #95](https://github.com/sboagy/oosync/issues/95) · [oosync #96](https://github.com/sboagy/oosync/issues/96)

## Status and authorization

- [x] Investigate read-triggered deletion and distinguish saved notes from transient fields.
- [x] Review downstream allocation, Submit, explicit clear and catalog purge.
- [x] Resolve ownership with the user: option B, evaluations belong to individual queue entries.
- [x] Agree on a single-user schema cutover with an empty transient table, preferring the existing guarded local rebuild/re-download; use the existing blocked-database recovery flow if needed, with no mandatory separate manual reset.
- [x] Replace the earlier minimal-cleanup plan with this queue-entry scope.
- [x] Complete independent review and incorporate its two test refinements and reset-order audit pointer.
- [x] Review the third review against source and incorporate concrete caller/reset/test requirements.
- [x] Keep UUIDv7 entry IDs; treat rare identity-conflict recovery as separate oosync work.
- [x] Resolve D2: Repertoire shows saved/submitted values without any queue-specific transient overrides.
- [x] Commit/push the reviewed plan and open draft PR #992 (`3ff0faf9`).
- [x] Begin implementation preflight: inspect installed codegen FK support and local transient row count.
- [x] Implement and validate composite-FK generator support in `oosync.worktrees/981_pres_evals_oo_1`.
- [x] Commit/push the oosync dependency: `2005f19cedb2ce63f8a6a24f70aaea39ad757a1d`; open [oosync PR #94](https://github.com/sboagy/oosync/pull/94).
- [x] Test the new schema against the oosync PR head (`2005f19cedb2ce63f8a6a24f70aaea39ad757a1d`) before the upstream merge.
- [x] Verify the TuneTrees manifest and lockfile both pin oosync `758a25caea86b19c66a0692de468c1bdca9a9036`. This is the upstream `main` commit and its Git tree matches the tested PR head.
- [x] Accept the returning-device deletion limitation for #981. Keep physical deletes for `table_transient_data` and leave propagation to [sboagy/oosync#95](https://github.com/sboagy/oosync/issues/95).
- [x] Implement source migration, generated contract and scoped readers/writers.
- [x] Complete focused tests, browser/sync acceptance and repository checks.
- [ ] Execute the separately coordinated deployment.

On 2026-12-02, the user moved this plan to `docs/development/plans/981_preserve_evaluations.md` and authorized committing/pushing the plan, opening a brief draft PR, then proceeding with implementation. Use this tracked file as the implementation checklist and mark `- [x]` only when the corresponding work is complete. Production deployment remains separately coordinated. If a product question is necessary, ask and stop until the user answers.

## Agreed behavior and terminology

“Draft” means a `table_transient_data` row holding an unsubmitted evaluation and its calculated scheduling values. These values act as overrides in the practice grid. Retain that mechanism; do not introduce a new draft subsystem, separate queue entity or pending-work dashboard.

An evaluation entered in Monday's queue belongs exclusively to Monday's queue entry. Thursday's entry for the same tune cannot display, edit, clear or submit Monday's transient override. Both entries may have their own unsubmitted evaluations. Selecting/changing an evaluation records the practice time at that action; reading, navigation and later Submit do not retimestamp it.

Successful Submit consumes only the matching entry's reviewed transient row. Existing explicit clear/cancel and note recovery remain available. Queue reads never mutate transient data. “Preserve as left” applies to navigation; it does not bypass stale-context checks after another practice event or a deliberate goal change.

Saved Notes-panel notes remain in the independent `note` table. Preserve any existing transient `note_private`, `note_public` and `purpose` values within their entry as defensive compatibility behavior, without inventing an editor for those fields.

## Data model

- Add required `table_transient_data.queue_entry_id`, referencing `daily_practice_queue.id`. The latter identifies an entry, not an entire queue.
- Extend the existing transient primary key to `(tune_id, user_id, repertoire_id, queue_entry_id)`, including the staging upsert conflict target. This permits distinct entries for the same tune/user/repertoire.
- Keep the existing owner/tune/repertoire fields. Prefer a composite foreign key `(queue_entry_id, user_id, repertoire_id, tune_id)` referencing `(id, user_ref, repertoire_ref, tune_ref)` on `daily_practice_queue`, with a matching UNIQUE constraint on the parent. This enforces the association without custom validation rules. Verify that installed codegen emits and enforces composite references correctly in SQLite before choosing this implementation; a simple ID-only FK is not sufficient ownership validation. Retain local active-entry validation and existing authorization.
- Keep prospective `practice_record_id` stable within an entry's draft and distinct between entries. Submitted `practice_record` storage remains unchanged; each queue entry continues to link to its submitted event through `displayed_practice_record_id`.
- Do not add a cascade that silently deletes evaluations when an entry disappears. Audit deletion ordering for existing catalog purge; explicitly remove its transient dependents before deleting queue entries if required by the new reference.
- Preserve entry IDs during load/Refresh/Add More. Existing refresh protection must use the matching entry's transient row. Missing/inactive references are integrity/edge conditions, not permission to adopt a draft into another queue or erase it during a read. New queue-removal policy belongs to #955.

## Implementation sequence

### 0. Keep existing IDs; bound the scope of sync-conflict work

Retain UUIDv7 generation and existing entry IDs. Do not rekey queues, introduce deterministic IDs, or build a general reconciliation system for #981. The user accepts rare device-local conflicts as a limitation, provided database integrity is maintained and failure/recovery is explicit.

Source confirms that independently created entries for the same owner/repertoire/window/tune can retain different local IDs. With the new FK, conflicting uploads may be rejected rather than creating dangling references. This is an accepted edge-case limitation, not successful convergence. Do not weaken the FK or acknowledge rejected uploads as successful.

Retry limits, permanent rejection state, dependency-aware recovery and a possible user-directed reset belong to [sboagy/oosync#93](https://github.com/sboagy/oosync/issues/93), which already covers this problem. A preflight check or reconciliation UI is an idea to evaluate there, not approved #981 implementation. A preflight alone cannot prevent another device from writing afterward.

- [x] Preserve IDs on ordinary load, Refresh and Add More and reuse downloaded entries. Step 4 of the cutover covers initial queue sync on each production client.
- [x] Reproduce the divergent-ID upload at the Worker and verify the effect on unrelated work in the same transaction. The synchronized-parent browser scenario is tracked under Tests and acceptance.
- [x] Trace error handling in the pinned client and record the recovery gap under #93. A failed Worker response leaves the upload pending. The sync service reports repeated non-network errors through the app’s sync error notification.
- [x] Confirm the losing browser’s pending outbox and visible sync failure with a rejected upload.
- [x] Keep the existing logical entry conflict target when adding the parent UNIQUE constraint. Check generator selection does not inadvertently change it.
- [x] Reject ambiguous entries for a tune in the same normalized window before staging. Space/T duplicates must not be resolved by silently selecting MIN(id) or merging evaluations.

### 1. Source schema and generated contract

- [x] Read root/scoped AGENTS, `ARCHITECTURE.md`, the shared PWA architecture and `docs/development/schema-promotion.md` before implementation. The planning review has consulted the architecture/runbook; source edits must follow current instructions.
- [x] Create a Supabase migration for the reference, primary key and required ownership validation. Inventory dependent views/functions/triggers and constraints before altering the key, including `guard_staged_goal_visibility` in `20261117090000...`, the loop in `20261117100000...`, and the baseline readable/practice views. Identify authoritative sources; leave duplicate `sql_scripts/view_practice_list_staged*.sql` / `scripts/create-views*.ts` variants untouched unless an active workflow uses them.
- [x] Treat this as a breaking schema change using the explicitly agreed manual single-user cutover below, not as a rolling-compatible standard promotion. No legacy draft backfill, dual-write scheme or expand/contract compatibility layer is planned.
- [x] Make an unexpected nonempty transient table a clear stop condition for the cutover migration; do not silently truncate it or assign old rows to guessed entries. Fresh test databases and the agreed emptied database are supported.
- [x] Apply to local Postgres (`npx supabase db push --local` or the repository equivalent), then run `npm run codegen:schema`. Reset/reinitialize local browser SQLite through the supported workflow; adjust migration/version inputs as required by that workflow, never generated wrappers directly.
- [x] Inspect generator-produced SQLite/Postgres schema, table metadata, composite outbox keys, Worker upsert/delete conflict handling and dependency ordering. Existing sync metadata already orders queue entries before transient data and local apply defers FK failures; retain this and test it rather than inventing new ordering infrastructure. Separately verify dependent deletes precede parent deletes.
- [x] Update `oosync.codegen.config.json` only if necessary for the new field/policy. Prefer existing generator/runtime capabilities; do not assume an oosync change is needed. If required, follow its boundary instructions and land/pin it first.
- [x] Run `npm run codegen:schema:check`, `npm run typecheck`, `npm run lint` and `npm run test:unit` once the implementation is coherent; run typecheck immediately after code changes as required by repository instructions.

### 2. Scope staging, mutation and async ownership

- [x] Thread `queue_entry_id` through staging input, draft identity, where predicates, upsert target, reviewed receipts, restoration after failures and explicit clear/recovery. Resolve the actual selected active entry; do not infer it from practice time or latest queue date.
- [x] Update `src/lib/goals/staging.ts`, `commit.ts`, `practice-session.ts` and their consumers in `src/routes/practice/` so reads and writes match entry plus owner/tune/repertoire.
- [x] Include entry identity in async request ownership and snapshot comparisons. A request started on Monday must never overwrite or restore Thursday's evaluation after navigation. Preserve existing lifetime and database/user checks.
- [x] `readGoalCommitItems` selects only matching transient rows for the selected queue. Commit validates receipt entry identity again and deletes only the consumed row; retry remains idempotent. Clear/cancel and reviewed-note recovery likewise affect only the specified entry.
- [x] Audit deliberate all-entry operations separately: goal assignment invalidates incompatible evaluations for that tune/repertoire across entries while preserving notes, and goal deletion continues checking all relevant pending work. Do not accidentally turn those into first-row-only queries after key expansion.
- [x] Audit every `tableTransientData`/`table_transient_data` caller, including legacy app services still callable, test APIs, diagnostics, SQL and fixtures. Retire or adapt paths that cannot supply a queue entry; do not synthesize a fallback that shares overrides across queues. If an active non-queue evaluation workflow needs a new policy, ask and wait.

Concrete caller checklist (not exhaustive):

- [x] `staging.ts`: `practiceDraftWhere`, upsert conflict target, `clearPracticeEvaluationDraft` and `clearReviewedDraftNotes` all include entry identity.
- [x] `usePracticeEvaluations.ts:restoreStagedEvaluation`: remove the ambiguous tune-only `.get()` lookup.
- [x] `usePracticeSubmit.ts:refreshStaleEvaluations`: match reviewed items by `queueRowId`, pass it into re-staging and retain the original `practiced` time.
- [x] `assignment.ts`: replace the single-row `.get()` with explicit iteration across entries and evaluate each row's incompatible goal independently.
- [x] `practice.ts:PracticeListStagedWithQueue` and `getPracticeList`: return the actual queue-row ID for grid/flashcard staging. Reject normalized-window ambiguity before choosing an entry.
- [x] `commit.ts`: reuse existing `GoalCommitItem.queueRowId`, include entry in draft predicates and assert `draft.queueEntryId === item.queueRowId`; no extra receipt abstraction is needed.
- [x] `src/test/test-api.ts`: update tune-only transient lookup and joins around staging/queue reads so multiple entry overrides cannot multiply unrelated rows.

### 3. Keep grid overrides correctly scoped

- [x] Change practice view/query composition so queue entry identity participates in the transient join **before** COALESCE/override calculations. Joining by tune/user/repertoire first and applying GROUP BY afterward can mix values or duplicate rows; it is not a valid fix.
- [x] Audit all consumers of `practice_list_staged`, both SQLite view definitions in `src/lib/db/init-views.ts` and Postgres source views. Carry entry identity through the relevant row types. Queue-less repertoire/catalog consumers must remain one row per intended item and must not arbitrarily select a queue's evaluation. Approved D2: use durable tune/history values there. Repertoire is the place to inspect the underlying saved values without the selected practice queue's transient overrides, across all overridden fields—not just the evaluation. `getRepertoireTunesStaged` currently exposes staged goal/latest values, recall evaluation, transient notes/purpose and has_staged; removing these previews is the explicitly approved behavior. Do not merely hide the Staged indicator while leaving transient values in other columns. Include `tests/lib/db/init-views.test.ts` and `view-column-meta.test.ts`. Audit the Postgres practice view even if no active app/Worker reader is found; prevent misleading duplicate rows rather than leaving its old join accidentally intact.
- [x] Inspect initialization/recreation of local views during the approved reset and generated view outputs. Modify source SQL/configuration and regenerate where applicable; never patch generated banners.
- [x] Remove `clearStaleStagedEvaluations` and its call in `getPracticeList` after confirming no other callers. Remove helper-only `persistDb`, `BetterSQLite3Database`, `AnyDatabase` and the misleading defensive-cleanup comment; retain `SqliteDatabase`.
- [x] Keep existing window normalization, mixed-format MAX fallback, ordering and queue membership selection unchanged except for entry-scoped overrides. Do not fix #982 date semantics here.

### 4. Allocation and explicit cleanup

- [x] Change `src/lib/goals/queue.ts` draft protection/exclusion from any draft for a tune to drafts belonging to entries of the queue being operated on. Monday's draft alone must not prevent Thursday from allocating or adding that tune; other ordinary eligibility rules still apply.
- [x] Characterize automatic allocation, Refresh, Add More and manual addition separately. Manual addition currently bypasses the exclusion set; preserve intentional selection behavior while ensuring entry-specific reads/staging.
- [x] Retain existing active entries with evaluations during Refresh. New entries start without another entry's override; do not clone transient rows when generating a queue.
- [x] `src/lib/db/migration-version.ts`: raw reset disables foreign keys, but the fallback clear path does not and currently clears queue rows before transient rows while catching failures. Put transient rows before parents in the fallback; do not refactor the safe raw path just for this change. Inspect the corresponding table lists in `src/lib/auth/TTAuthProvider.tsx` for actual execution order, not merely presence in an inventory.
- [x] Required catalog purge fix in `user-genre-selection.ts`: delete transient rows before queue rows. Sync trigger suppression does not disable foreign-key checks. Preserve its existing scope and suppression. Do not add read-time orphan cleanup, expiry, cross-queue transfer or automatic submission.

## Tests and acceptance

Start with real SQLite service tests; follow with browser/sync evidence. Use `getTestSqlite` from `tests/lib/db/sqlite-wasm-test-utils.ts`, real trigger patterns in `tests/lib/db/install-triggers.test.ts`, real views from `init-views.ts`, and focused fixtures from `src/lib/goals/resolve.test.ts`.

Separate existing deletion regressions from new ownership requirements and unchanged guards. Only tests exercising the original destructive reads must fail on the original implementation. Tests requiring the new schema need not run against the old schema.

| Scenario | Required observation |
| --- | --- |
| Same tune in Monday and Thursday, only Monday evaluated | Monday shows override; Thursday shows no staged evaluation; Thursday Submit leaves Monday untouched |
| Independently evaluate both entries | Two transient rows with separate values/event IDs/times; no cross-entry overwrite |
| Edit/clear/recover Thursday | Monday row unchanged; Thursday explicit mutation only |
| Submit Thursday | Thursday event/completion only; Monday transient row and queue row preserved |
| Submit Monday after Thursday has recorded a later practice event | Existing chronological validation rejects the older event, retains Monday's draft and leaves its completion/history unchanged; no automatic refresh, retimestamp, deletion or duplicate event. Use the existing explicit evaluation edit/clear behavior to resolve it |
| Submit Monday first, then Thursday | Thursday reports stale predecessor; refresh only Thursday's matching entry using its original practice time, and require another explicit Submit; Monday remains unchanged |
| Mixed space/T windows contain duplicate logical entries | Refuse ambiguous staging; never silently select MIN(id) |
| One queue has several evaluations | Submit consumes exactly reviewed matching-entry rows; successful persistence retry does not duplicate |
| Navigate away/back or reload same queue | Full transient values, fingerprints, timestamps and sync versions unchanged; no read-generated outbox writes |
| Draft timestamp predates selected window; Sydney morning/DST | Entry-specific override survives without timestamp repair |
| Explicit empty/future window | Empty result and all transient rows preserved; other preview behavior remains #980 |
| Omitted/blank window with/without fallback | Existing selection/early-return behavior; no transient deletion |
| Other owner/repertoire or mismatched entry reference | Unrelated rows untouched; invalid owner/tune/repertoire association rejected locally/remotely |
| Refresh/Add More/new allocation with Monday pending | Monday entry retained where relevant; Thursday not excluded solely by Monday's row |
| Transient notes/purpose and saved Notes-panel records | Correct entry's transient text protected; saved notes independent of Submit |
| Goal change/delete | Intended all-entry invalidation/blocking remains correct, with notes preserved |
| Catalog purge | Same authorized local purge behavior, no unintended sync operations or FK failure |
| Queue-independent view consumers | No row multiplication; all displayed values come from durable data, with no transient overrides or Staged indication |
| Stage an evaluation that changes multiple preview fields, then switch Practice → Repertoire → Practice | Practice shows its entry-specific overrides; Repertoire shows underlying saved values for every affected field; returning to Practice restores the same display without changing the transient row |
| Async staging followed by queue/user/DB switch | Old request cannot alter or restore another entry's evaluation |

- [x] Assert outbox deltas after fixture setup, not an empty outbox that ignores legitimate writes. Assert independent composite keys for two entries and deletion of only the submitted/cleared row.
- [x] Exercise two independently chosen IDs for the same logical entry at the Worker boundary. Verify the rejected batch preserves the accepted parent and draft and rolls back an unrelated valid write. The losing browser’s outbox and error display are tracked in section 0.
- [x] Exercise parent-plus-draft upload and composite-key deletion through the SQLite outbox and Worker integration fixture. Both distinct entry drafts reach the server and a peer pull. Browser offline/reconnect is tracked below.
- [x] Update DB integration fixtures in `scripts/test-goal-cutover-transaction.mjs` and `scripts/test-goal-practice-storage.mjs` to create valid parent entries and supply entry IDs; run `npm run test:db:goal-cutover` and `npm run test:db:practice-goals` (the former is a CI gate).
- [x] Fix E2E remote reset ordering in `e2e/helpers/practice-scenarios.ts`: the DETERMINISTIC_TABLES loop and explicit queue-before-transient clears must delete transient dependents first. Check `e2e/setup/auth.setup.ts` across its user_ref/user_id table loops. Preserve already-safe `deleteDependentTuneRows` ordering. Exercise real reset helpers against the new FK.
- [x] Run existing evaluation, hydration, ownership, staging-race, goal and Submit suites; add narrow regressions where coverage is absent.
- [x] Reuse `e2e/tests/sync-005-queue-utc-midnight-timezone.spec.ts`, `practice-evaluation-reset.spec.ts`, and `sync-001-queue-stable-on-reload.spec.ts` where applicable. Use deterministic standard-time, DST and transition instants with browser `timezoneId: "Australia/Sydney"`; Node `TZ` alone is insufficient.
- [x] With both clients using shared queue-entry IDs, stage independent evaluations, reconnect the offline client and verify both on the server. After a full download, confirm reload and Submit delete only the selected evaluation on the submitting client and server. The other entry’s draft survives.
- [x] Reproduce the delayed offline upload and defer its incremental delivery to [sboagy/oosync#96](https://github.com/sboagy/oosync/issues/96). Once TuneTrees pins the upstream fix, re-enable the incremental-pull assertion in `sync-006-queue-entry-evaluations.spec.ts`. The reconnect, full-download and Submit assertions remain active.

**Follow-up after #981.** Once TuneTrees pins the fix for [sboagy/oosync#95](https://github.com/sboagy/oosync/issues/95), repeat the two-client test with the peer offline during Submit or Clear. On reconnect, verify incremental sync removes the previously downloaded draft from the peer and preserves the other entry. This check is deferred from #981 acceptance.
- [x] Use isolated test fixtures. Obtain authorization before starting/restarting dev servers. Read the design system before UI interaction review and apply relevant checks; no UI redesign is planned.
- [x] Run focused tests, `npm run test:unit`, `npm run format`, `npm run lint`, `npm run typecheck`, `npm run format:check`, and `npm run codegen:schema:check`. Include the CI quality job (`npm run check`, `npm run typecheck` and `node --test worker/scripts/run-wrangler-dev.test.mjs`). Inspect formatting diffs. Record browser/sync gaps explicitly rather than claiming unit tests prove them.

## Documentation and delivery

- [x] Update `ARCHITECTURE.md` in the implementation: transient overrides are queue-entry-owned; reads never mutate them; Submit/clear operate on matching entries; deliberate goal changes/catalog purge retain their defined scope; allocation no longer excludes a tune solely for another queue's draft. Document D2: Repertoire and other views not tied to a queue show only saved/submitted values, with no transient overrides or Staged indicator. Document the accepted D1 limitation: two devices independently creating the same logical queue entry can encounter database-constraint rejection during sync; retry/recovery is tracked in [sboagy/oosync#93](https://github.com/sboagy/oosync/issues/93).
- [ ] Disclose the delayed-upload (oosync#96), stale-draft (oosync#95) and queue-entry conflict / recovery (oosync#93) limitations in the final PR description.
- [x] Update affected architecture, schema/view documentation and fixtures.
- [ ] Coordinate final workflow evidence with #961. #980 preview behavior, #982 date semantics and #955 queue removal remain separate.
- [x] Prepare a concise implementation summary recording source migration/codegen provenance, validation and the manual cutover requirement. The current GitHub issue's earlier narrow description will need reconciliation when issue updates are requested.
- [x] Keep local/uncommitted/committed/pushed status distinct. No commit, push or PR without instruction; obtain commit-message approval before a requested commit.

## Simple single-user cutover

The user explicitly chose a direct schema change and local reset. They report production transient data is empty and will ensure it is empty for deployment. This removes the need to convert old drafts; it does not make the new schema compatible with old writers. Use a short coordinated maintenance cutover, not a compatibility subsystem.

1. Take the normal production database backup before the production change. Preserve unrelated repertoire, notes and submitted history.
2. With the user, finish/sync or deliberately clear pending evaluations and stop their TuneTrees clients. Confirm `table_transient_data` is empty at deployment and no old local pending writes will be replayed. If not empty, stop; do not infer deletion permission.
3. Apply the source migration and deploy the matching generated Worker and Pages build while clients remain stopped. Rehearse this sequence locally/staging first. Do not promote this breaking migration alone through an unattended normal rollout.
4. Confirm the updated app version before staging: the first open can still run an old service-worker bundle. Prefer the existing guarded local schema rebuild/re-download when its prerequisites are met, including empty outbox/transient table and required sync/ownership state; no separate manual reset is mandatory. If blocked, use the existing blocked-database flow with the user, never bypass its checks. Do not reset shared auth or sibling-app data. Complete initial queue sync before offline practice, including adoption of retained historical entry IDs.
5. Verify schema/Worker/client versions, normal sync, and independent Monday/Thursday staging and submission. If deployment is partial, keep clients stopped and correct the deployment; do not run old code against the new key.

No legacy-row backfill, rolling upgrade support, new discard UI or new recovery dashboard is planned. No production emptiness or deployment verification has yet been performed by this agent.

## Resolved decisions and review focus

Q1/Q2 are resolved by queue-entry ownership: old evaluations stay in their entries, other queues can independently contain/evaluate the same tune, and Submit cannot consume another entry's row. Unreachable drafts remain integrity edge cases; this plan prevents ordinary reads from deleting data and does not build a discovery feature.

Review this plan for missing callers, unsafe view multiplicity, incomplete key propagation, all-entry mutation regressions, sync dependencies and avoidable complexity. Implementation may choose routine details within this structure. If review discovers a genuine product decision or an active workflow incompatible with required entry ownership, ask the user and stop until answered.

## Earlier independent review follow-up

The second review accepted the ownership and single-user cutover direction. Two evidence requirements were initially added: independently created same-window entries on two offline clients must retain valid transient references through natural-key reconciliation (subsequently narrowed below to integrity/rejection characterization by the user); and submitting Monday's older evaluation after a later Thursday event must exercise the existing chronological rejection and retain Monday's row. Neither behavior has been runtime-tested in this planning turn.

## Third review: user decisions resolved

**D1 — Keep UUIDv7; accept rare explicit device-local conflict.** The user prioritizes simple, good-enough sync and does not want #981 to solve general distributed reconciliation. Retain current IDs; enforce integrity, characterize rejected-write behavior and track retry/recovery separately in oosync#93. Deterministic IDs are not part of this plan. New preflight/reconciliation UI is not authorized.

**D2 — Repertoire display outside a queue (approved 2026-12-02).** Show saved/submitted values in Repertoire and other queue-independent views; show unsubmitted overrides only inside their owning practice queue. The user explicitly wants Repertoire to provide access to the underlying values obscured by Practice's transient overrides. This applies to every overridden field, not just evaluation, and removes the Staged indication outside a queue. Saved notes remain unchanged. This is intended behavior to implement and test, not a claim that the current Repertoire query already behaves this way.

The source-backed caller, fixture and deletion-order corrections above are plan updates only. Composite-FK codegen support, full runtime sync behavior and upgrade behavior for the final migration remain verification tasks. At the end of planning, no application code, migrations, resets or tests had been executed; update the checklist and evidence as implementation proceeds.

## Implementation history — 2026-12-02

The following checkpoints record the state at each stage. The current status and checklist above reflect the final acceptance run.

- Initial plan commit: `3ff0faf9`, pushed to `origin/981_pres_evals`.
- Draft PR: https://github.com/sboagy/tunetrees/pull/992 (base `main`).
- Source preflight: installed `node_modules/oosync/src/codegen-schema.ts`, `buildForeignKeyByTableColumn` (around lines 2086–2106), explicitly throws `Unsupported composite foreign key` in strict mode; lenient mode skips it. The adjacent oosync main checkout contains the same limitation. Do not bypass with lenient codegen or hand-edit generated schema.
- Local Postgres read-only check: `public.table_transient_data` count was 0. This is local evidence only, not a production check or permission to clear data.
- The user provided `/Users/sboag/gittt/oosync.worktrees/981_pres_evals_oo_1` for the dependency implementation. Composite-FK support is now implemented there; no app-specific ownership-validation fallback is needed.
- oosync changes (committed/pushed as `2005f19`, PR #94): emit composite SQLite foreign keys as ordered tuple constraints with update/delete actions; retain single-column output; reject unsupported deferred, MATCH FULL, cross-schema and partial-column delete semantics in strict mode; avoid using scope columns as parent IDs in inferred pull rules. Architecture/README updated.
- Validation passed: the exact required sequence `npm run lint && npm run check && npm run typecheck && npm run test:unit` (exit 0; 11 test files, 70 tests); `npm run test:postgres` (69 tests, including 6 new codegen integration cases); `git diff --check`. The new tests use disposable schemas on local Postgres, compile generated TypeScript, verify actual SQLite constraints, and exercise generation plus positive/negative drift checking.
- TuneTrees baseline validation: invoking the modified worktree generator with `--check --config=oosync.codegen.config.json` passes against the current local schema without changing consumer artifacts.
- Quality-gate rerun after user feedback: aligned oosync `biome.json` schema with installed CLI 2.6.8, then reran the exact lint/check/typecheck/test:unit chain successfully with no Biome diagnostics (70 tests). The separate local Postgres collation-version diagnostic remains unchanged.
- TuneTrees schema migration, application changes, reset and feature acceptance have not run. The initial TuneTrees plan and the oosync dependency are pushed. This TuneTrees checklist update remains local/uncommitted; the oosync worktree is clean.

### Consumer integration checkpoint

- Pinned root package and lockfile to oosync `2005f19cedb2ce63f8a6a24f70aaea39ad757a1d`; the Worker resolves this root dependency. No merge is required to test the pushed commit.
- Removed the read-triggered transient deletion and its unused imports from `getPracticeList`; documented read-only behavior in `ARCHITECTURE.md`.
- Added six real SQLite WASM regressions using the migration chain, actual views and sync triggers. They assert complete transient-row preservation, saved-note preservation and unchanged outbox after fixture writes for older drafts, future/empty windows, space/T input, omitted/blank window and no fallback queue. Five fail against the original implementation; all six pass with the removal.
- Queue-entry schema, scoped staging/Submit/views, and browser/two-client acceptance remain pending. These consumer edits are local and uncommitted.
- Consumer verification passed with the pinned dependency: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run codegen:schema:check`, and `npm run test:unit` (121 files, 1,561 tests). Codegen still reports the pre-existing local Postgres collation warning. The full unit run also prints existing jsdom `scrollTo` diagnostics; no test failures.

- User reports E2E passed for this checkpoint. This is user-run evidence; the agent did not run the full suite. Only the user may run the full E2E suite or start/restart servers unless explicitly authorized otherwise. Agents may run focused E2E sets during fix cycles against already running servers, ensuring Playwright cannot auto-start servers.


### Queue-entry implementation and cross-device decision

Local implementation after `af110054` adds migration 0030 and Postgres migration
20261202090000, regenerates the contract, scopes queue reads, staging, Submit,
clear, goal assignment and allocation, and updates dependent delete ordering.
The local transient table was empty. Supabase also applied the two preceding
built-in label migrations. The generated natural conflict target required an
explicit tableMeta override. DB cutover and Worker storage tests passed.

A real Worker integration probe uploaded drafts for two entries with shared
parent identities and confirmed both in a peer pull. After a successful delete,
only the surviving entry was present on the server. An incremental pull since
the peer's pre-delete watermark returned zero changes. Existing peer SQLite
copies therefore miss the deletion. This also affects explicit clear and is
independent of D1. A phone that previously downloaded Thursday’s draft can still
show it as staged after the laptop submits or clears it and the phone syncs.
The user accepts this limitation for #981. The general fix belongs to
[sboagy/oosync#95](https://github.com/sboagy/oosync/issues/95). TuneTrees will
keep its existing physical-delete behavior without a table-specific workaround.


Validation at this decision point: 1,564 unit tests passed. Typecheck, lint,
format and codegen drift checks passed. Three focused Chromium specs on the
user-started servers passed (5 including auth setup, 2 existing skips). The first
run caught a comment-prefixed SQL chunk skipped by the browser migration
runner. Removing its leading comment fixed fresh initialization. Postgres
catalog verification confirmed the revised view retains security_invoker.
The divergent-ID Worker probe rejected the conflicting parent update with
23503 and preserved the accepted parent and draft. Browser two-client
acceptance remains open. The full E2E run reported for af110054 predates
these changes.

The subsequent CI gate check caught unsorted imports in `src/test/test-api.ts`. After correcting them, the Biome check, typecheck and five Worker launcher tests passed. The coverage-enabled unit suite passed all 1,564 tests. The schema, seed and four database test commands from CI also exited successfully.

The user reports that the full E2E suite passed for the queue-entry implementation after review fixes. The pre-commit verification passed all five TuneTrees quality gates (1,564 unit tests), the format check and all five Worker launcher tests. At that checkpoint the separate two-client browser acceptance item was still open.

### Acceptance reconciliation

- The queue-entry implementation was committed and pushed in `815c1e54`. The source migrations, regenerated schemas, queue-scoped views and readers, saved-only Repertoire behavior and guarded cutover are in that commit. Production deployment remains separately coordinated.
- The acceptance tests exercise four allocation paths, deferred staging after a queue switch, stale Thursday Submit after a Monday commit, and the four-part DELETE key emitted by an explicit clear. The tests use the same tune and repertoire across entries so a tune-only predicate would affect the wrong draft.
- The Worker integration reproduced PostgreSQL error `23503` on a conflicting parent. The accepted parent and draft survived. An unrelated entry in the rejected upload was absent on the server and succeeded when sent in a separate valid upload. This establishes transaction scope. A focused Chromium test put the offline client and server on different IDs for the same logical entry. On reconnect the periodic uploader displayed “Sync upload failed (attempt 1)”. The local draft and pending outbox survived, and the server had no draft referencing the rejected ID. Retry and recovery are tracked in [sboagy/oosync#93](https://github.com/sboagy/oosync/issues/93).
- On the acceptance changes, the full five-command TuneTrees quality gate passed with 1,571 unit tests. The format check, five Worker launcher tests and practice-goals database integration also passed.
- All three Sydney Chromium cases passed. The entry’s full transient row survived reload during standard time, daylight time and the spring transition. Only the user runs the full E2E suite. Their earlier passing run predates the new acceptance cases.
- Two authenticated Chromium clients with live clocks reproduced a separate incremental-sync defect. Both had the same parent IDs before editing. The phone staged Hard offline at 18:45:54.436 UTC. The laptop synced at 18:45:56.707 UTC. The Worker accepted the phone’s upload at 18:45:57.855 UTC. The laptop’s next incremental pull returned zero changes. The Worker filters rows by their client modification time, which preceded the laptop’s last sync. A full download returned both evaluations. After reload, submitting Good removed only that draft on the laptop and server, preserving Hard. Both clients were online at the failing assertion. The test used the running dev server on port 5173. The user approved deferring incremental delivery to [sboagy/oosync#96](https://github.com/sboagy/oosync/issues/96). The focused test skips only that assertion.
- The first focused Chromium rerun after deferring #96 stopped before the application loaded. Port 5173 refused the connection and the local Worker was also stopped. After those services became available, the focused run overlapped the user’s full E2E suite on shared test accounts. The two-client case found an empty historical queue before offline staging. The rejected-upload case passed. The agent stopped the focused runner and left the combined browser verification open for an isolated result.
- After the full E2E runner stopped, the isolated Chromium run passed all five #981 cases plus auth setup in 49.2 seconds against the existing dev server and Worker. This completes browser acceptance for the agreed scope. The delayed-upload assertion remains deferred to oosync#96.
- Two CodeRabbit passes on the acceptance changes each found one minor timing issue. The rejected-upload test now waits for SQLite to persist its draft. The two-client test derives its dates from the queue created during setup, including when setup crosses UTC midnight. All five quality gates passed after both fixes. The isolated post-review Chromium rerun passed all five #981 cases plus auth setup in 49.3 seconds on the existing dev server and Worker.

### Full-suite follow-up

The local full run reported 902 passes, 61 skips, and two failures. Both traces show the server-seeded historical queue entry missing from the first client after an incremental pull returned zero changes. This happened before offline staging. A diagnostic full download supplied the parent on both projects. The final browser test retains its original incremental pull and exact parent-ID assertion.

A separate Postgres probe reproduced stale table-change timestamps. On one connection, the real change-log trigger reused the sixth transaction’s timestamp for writes seven through twelve. The clock function `public.sync_now_iso()` calls `now()` and was declared `IMMUTABLE`. A session-local copy marked `STABLE` recorded the correct time for all twelve transactions. The browser traces omit the server-side change-log timestamps, so the link to these specific misses is unconfirmed. The user approved fixing the database clock in #981.

- [x] Apply migration `20261202211000` locally. It marks the existing function `STABLE` and preserves its signature, UTC millisecond format and transaction-time semantics for deployed clients and Workers. The migration changes no table shape or user data.
- [x] Verify the real Worker incremental pull against two writes on a single connection with a cached trigger plan. Before migration the second update was missing. After migration the same request returned the updated queue entry.
- [x] Run schema codegen against migrated local Postgres. Generated files had no diff. The five TuneTrees quality gates passed, including codegen drift and 1,571 unit tests. The focused two-client test passed three times each on desktop and Mobile Chrome, plus auth setup (7 passes, 47.2 seconds).
- [x] CodeRabbit reviewed all five changed files, including the new migration, and reported zero findings.

The next full run passed the #981 two-client case on both projects (902 passed, 61 skipped, two Mobile Chrome setup timeouts). Both traces recorded `net::ERR_NETWORK_CHANGED` during initial sync. The subsequent run cleared both timeouts (903 passed, 61 skipped, one desktop Chromium failure). In SCHEDULING-004 an upstream error left Morrison’s Jig without a scheduled date during fixture setup. The practice fixture now includes the date in the retried repertoire write. The focused desktop Chromium rerun evaluated all ten tunes and passed through Day 5 with retries disabled.

- [x] The user confirmed the full local E2E suite passed after the fixture fix.
- [x] Final pre-commit verification passed all five quality gates (121 unit test files, 1,571 tests). CodeRabbit reviewed all six changed files and reported zero findings.
