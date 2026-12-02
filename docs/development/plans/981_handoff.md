# Handoff prompt for continuing #981

Continue implementing TuneTrees #981 in this same chat. Read the current working tree and `docs/development/plans/981_preserve_evaluations.md` first; it is the authoritative implementation checklist. Mark completed items `[x]` as you go. Do not treat the first read-safety fix as completion of #981.

## Workspace and delivery

- TuneTrees: `/Users/sboag/gittt/tunetrees.worktrees/981_pres_evals`, branch `981_pres_evals`.
- Existing draft PR: https://github.com/sboagy/tunetrees/pull/992; parent epic #961.
- oosync: `/Users/sboag/gittt/oosync.worktrees/981_pres_evals_oo_1`.
- oosync PR: https://github.com/sboagy/oosync/pull/94. Its commit `2005f19cedb2ce63f8a6a24f70aaea39ad757a1d` is pushed and pinned in TuneTrees package.json/package-lock.json. Do not merge it; the user wants to review later and test the consumer first.
- Initial plan commit `3ff0faf9` is pushed. Check git status/log for the subsequent implementation checkpoint: the user approved `fix: preserve unsubmitted evaluations during practice reads (#981)` and authorized commit/push. Verify the resulting commit and remote status.

## Completed implementation

- oosync codegen now emits ordered composite SQLite foreign keys with actions, preserves single-column generation, rejects unsupported FK semantics in strict mode, and avoids treating scope columns as parent IDs in inferred pull rules. See PR #94.
- TuneTrees pins that exact pushed commit.
- Removed `clearStaleStagedEvaluations` and its call/imports from `src/lib/db/queries/practice.ts`. Practice-list reads no longer delete transient rows based on queue membership or timestamps.
- Added `tests/lib/db/practice-read-preservation.test.ts`: six real SQLite WASM tests using migrations, views and actual sync triggers. Assert complete transient-row preservation, saved-note preservation and no outbox changes after fixture writes. Five tests fail on the old implementation; all six pass with the fix.
- ARCHITECTURE.md documents read-only practice-list behavior.

## Verified checkpoint

- TuneTrees typecheck, lint, format:check, codegen:schema:check all passed.
- TuneTrees full unit suite: 121 files / 1,561 tests passed.
- User reports E2E passed. The agent did not run the full E2E suite; exact invocation/browser coverage was not supplied.
- oosync exact gates passed: `npm run lint && npm run check && npm run typecheck && npm run test:unit` (70 tests); `npm run test:postgres` passed (69 tests).
- Existing local Postgres collation-version warning and jsdom scrollTo diagnostics are not new failures.

## Approved design — do not reopen

- A draft means a `table_transient_data` row, containing several grid overrides, not just an evaluation field.
- Add required `queue_entry_id` identifying an individual `daily_practice_queue.id`. Extend transient PK `(tune_id,user_id,repertoire_id)` with it.
- Use composite FK `(queue_entry_id,user_id,repertoire_id,tune_id)` to queue `(id,user_ref,repertoire_ref,tune_ref)` with matching parent uniqueness. Do not add deletion cascades that silently consume drafts.
- Monday and Thursday entries for the same tune have independent evaluations. Scope staging, preview overlay joins, clear, recovery, Submit, receipts and asynchronous request ownership to the exact entry. Preserve original practice time unless the evaluation is explicitly changed.
- D2: Repertoire and all queue-independent views show only saved/submitted values, with no transient overrides or Staged indicator. This deliberately lets the user inspect values obscured by Practice overrides. Saved Notes-panel notes remain independent.
- D1: Keep UUIDv7 entry IDs and existing natural-key conflict behavior. Rare independently created same-logical-entry IDs may cause constraint rejection on one device. The user accepts that limitation; retry/recovery belongs to https://github.com/sboagy/oosync/issues/93. Do not add deterministic IDs or a reconciliation subsystem.
- User approved a simple breaking single-user cutover with an empty transient table, backup and stopped/synced clients; no legacy-row migration or expand/contract scheme. Unexpected nonempty transient data must stop migration. Prefer existing guarded local rebuild/re-download. No production deployment is authorized.

## Remaining implementation

No queue-entry schema migration or ownership propagation has been implemented yet. Follow the full plan, especially:

1. Source Supabase migration, local SQLite migration/version inputs, then regenerate artifacts from live local Postgres. Never hand-edit generated files. Recheck transient emptiness before local migration. Verify new parent uniqueness does not replace the queue's existing natural upsert key.
2. Propagate entry identity through `goals/staging.ts`, `commit.ts`, `practice-session.ts`, practice hooks, test APIs and fixtures. Goal assignment must invalidate incompatible drafts across all entries, preserving notes; goal deletion must still inspect all pending work.
3. Scope transient joins before COALESCE. Separate queue-specific overrides from durable non-queue views in `init-views.ts` and Postgres views. Reject ambiguous space/T duplicate logical entries; never select MIN(id).
4. Allocation/Refresh/Add More must protect the current entry's draft without excluding a tune solely because another queue owns a draft.
5. Audit purge/reset order: delete transient dependents before queue parents, including catalog purge, fallback migration clear, auth paths and E2E fixtures.
6. Add ownership, stale/chronological Submit, async navigation, FK/outbox and two-client regressions; update DB integration scripts. Record genuine remaining browser/sync gaps.
7. Update ARCHITECTURE.md, plan checkboxes and PR description to reflect final implementation and accepted D1/D2 decisions.

## User boundaries

- Only the user runs the full E2E suite.
- Only the user starts/restarts servers unless explicitly authorizing otherwise. Agents may run focused E2E sets during fix cycles against user-started servers. Playwright's webServer config can auto-start missing servers: prevent that behavior rather than accidentally violating this rule.
- Do not merge oosync or deploy production.
- Get commit-message approval before committing; commit/push only when authorized. The user approved the message and commit/push for this checkpoint; future commits still require approval.
- Ask genuine product questions one at a time and stop until answered. Do not re-request approval for already approved design decisions or routine implementation.
- Read current AGENTS.md, scoped instructions and ARCHITECTURE.md; use the design system for UI changes. No new subagents without explicit authorization.
