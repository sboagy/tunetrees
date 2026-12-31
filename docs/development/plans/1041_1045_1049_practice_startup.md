# Open saved practice queues promptly and preserve local work

**December 18, 2026 · [PR #1050](https://github.com/sboagy/tunetrees/pull/1050) · Implementation complete for #1041 and #1045**

Saved queues now open from local storage while sync runs. Practice waits for a complete startup sync before allowing online edits. If the server can no longer continue a device’s practice history, the musician can still browse saved queues, check Database Status and decide how to recover.

| Issue | Outcome | Remaining evidence or work |
| --- | --- | --- |
| [#1041 · Startup delay](https://github.com/sboagy/tunetrees/issues/1041) | Accepted on laptop and phone in staging. In controlled trials, an extra five seconds of network delay left median time to open a queue preview at about 1.1 seconds. | The underlying upload cost remains. Matched timings on Android hardware and desktop are still open. |
| [#1045 · Misleading upload failure](https://github.com/sboagy/tunetrees/issues/1045) | TuneTrees distinguishes rejected writes from interrupted downloads. Manual reset now tolerates completed uploads, protects new edits and waits through download retries. | No data loss was observed during the rapid reset trial. A full recovery exercise on disposable data remains open. |
| [#1049 · Blocked upgrade](https://github.com/sboagy/tunetrees/issues/1049) | **Separate PR · Todo.** Phase 1 reproduced the upgrade block in isolated fixtures. | Phase 4 still needs a migration decision, implementation and upgrade trials. |

**Scope of PR #1050.** Phases 2 and 3 are ready for review together. The [release checks below](#phase-5--release-checks) distinguish the verified build from remaining follow-up. This PR leaves the schema, Worker and pinned oosync dependency unchanged. It adds no automatic reset. Production promotion is a separate decision.

**Reviewed baseline.** [TuneTrees 5bac4d4e](https://github.com/sboagy/tunetrees/tree/5bac4d4e1ad4b9600a7ac34f46a2e229a98123c0) and [oosync 52f7fe9b](https://github.com/sboagy/oosync/tree/52f7fe9b303c0d7fe3b4f342ed390e1d6f81b7af) on `1045_sync_upload_failed_oosync`. The installed dependency matches this revision. Editing its sibling checkout does not update the app. On December 17, the production bundle reported `5bac4d4`, staging reported `51569e9` and [the difference](https://github.com/sboagy/tunetrees/compare/5bac4d4e...51569e91) was a development lockfile update. The logs do not identify the exact bundle each browser had cached. All three issues were open without comments at review. The earlier local #1045 attempt was set aside. This plan uses the clean baseline.

## Phase 1 · Follow one queue through startup at the baseline

1. **Open the account’s local database.** TuneTrees stores SQLite in IndexedDB. On a compatible restart the app can read the saved profile and repertoire before the network responds. On a version change oosync checks whether a rebuild could lose local data. If that check stops startup, investigate #1049 first.
2. **Find the saved queue.** The [Practice page](../../../src/routes/practice/usePracticePageGate.tsx) can open once the local profile and repertoire are ready. But [queue selection](../../../src/routes/practice/usePracticeQueueDate.ts) requires another signal while online. It waits for the first sync completion before calling `readQueueWindows`. Offline, it can read immediately. The [picker](../../../src/components/practice/QueueDateSelector.tsx) treats the initial empty array as “No saved queues on this device” even while Start says it is waiting. An empty array at this point says nothing about what is on disk.
3. **Exchange changes.** An outbox is the list of edits still awaiting confirmation. With pending edits [oosync’s service](https://github.com/sboagy/oosync/blob/52f7fe9b/src/sync/service.ts) starts by submitting them. One request can both upload edits and fetch updates. The [Worker](https://github.com/sboagy/oosync/blob/52f7fe9b/worker/src/index.ts) verifies tracked tables, loads ownership information, applies writes in order, reads queues and drafts, refreshes collections and handles other tables. Its transaction timer includes more than database execution of the writes.
4. **Update the screen.** [TTAuthProvider](../../../src/lib/auth/TTAuthProvider.tsx) publishes a completion counter. Completion alone does not prove a successful, complete download. The queue reader selects an exact saved window and [the grid](../../../src/routes/practice/usePracticeListData.ts) queries its tunes. A later sync can cause another read without navigating the browser.

### Desktop evidence

Two staging Chrome captures from December 17 with sync diagnostics enabled. Times start at `auth-provider:mounted`, excluding any earlier navigation, bundle fetch or service worker work. The first nonzero grid count is a proxy for visibility. Neither capture times the first successful interaction.

| Milestone | 16:53 run | 18:22 run |
| --- | ---: | ---: |
| SQLite ready | 72 ms | 187 ms |
| Repertoire query returned | 133 ms | 346 ms |
| First request started | 163 ms | 410 ms |
| First request duration | 5,092 ms | 4,207 ms |
| Worker transaction within that request | 4,386 ms | 4,028 ms |
| First sync completion callback started | 5,285 ms | 4,656 ms |
| Queue window first logged | 5,359 ms | 4,762 ms |
| First practice list query | 23 ms | 56 ms |
| Grid first reported rows | 5,479 ms (12) | 4,936 ms (9) |
| Grid stabilized | 5,779 ms | 5,237 ms |
| Later one-change request / transaction | 1,905 / 1,377 ms | 1,551 / 1,276 ms |

The first request in each run carried ten changes and succeeded on the first attempt. The Worker transaction occupied about 86% and 96% of those requests. The later requests are different workloads. These samples do not isolate the cost per change. A faster Worker would help sync, but the app can avoid waiting to read local data independently.

The second capture includes the nine-row queue before and after one navigation. A prior request started at 18:22:37.299. Navigation was logged 4.458 seconds later with no completion for that request in the capture. The next startup reported ten pending changes again. Both startups logged a profile repair, which can enqueue a profile update. Equal counts do not identify the same writes. We cannot tell whether the earlier request committed, whether its acknowledgement was persisted or which tables made up the ten. The queue window and count matched after refresh. The log does not verify all row identities. There is no second recorded navigation, history rejection or blocked upgrade in this capture.

An isolated test of the existing hook with one and two saved queues and a delayed completion returned zero local reads while online. Advancing only the completion counter made one read and exposed all the same rows. The baseline test expected zero reads until the offline event. The [updated test](../../../tests/routes/practice/queue-selection-ownership.test.ts) covers local visibility during startup. Permission to start or delete is checked separately.

### Controlled experiments

**Upload cost and replay (#1041).** Used the installed Worker with the [incremental fixture](../../../scripts/test-incremental.mjs) adapted in a temporary harness. PostgreSQL 17.6 ran in a separate disposable container. Used the baseline queue columns and unique key (owner, repertoire, window start, tune), the incremental migration and generated Worker metadata. No shared, staging or production database was used. These are individual observations, not a prediction of staging speed.

| Delay added to each database response chunk | No writes | One new entry | Nine new entries | Replay same nine | Ten new entries |
| --- | ---: | ---: | ---: | ---: | ---: |
| None | 13 ms | 35 ms | 133 ms | 129 ms | 139 ms |
| 20 ms | 118 ms | 326 ms | 1,581 ms | 1,588 ms | 1,752 ms |
| 60 ms | 332 ms | 917 ms | 4,466 ms | 4,482 ms | 4,903 ms |

These are Worker transaction timings. To repeat, warm up the in-process Worker, request only `daily_practice_queue` with a current version 2 checkpoint and send new IDs for each batch. For the replay, submit the same nine IDs, data and pre-write checkpoint twice. Use a loopback relay between the Worker and disposable Postgres to delay only responses. Record `sync.push`, `sync.transaction`, row count and revision before and after. Keep upload order and owner checks intact. Do not run a reset against a shared database.

- At 60 ms, ten writes took 4,440 ms in the push phase alone. A statement trace showed an outer savepoint, a nested savepoint, a key lookup, the insert or update, and a release per successful queue write. [The Worker serializes rows](https://github.com/sboagy/oosync/blob/52f7fe9b/worker/src/index.ts#L1428-L1453) and [protects retries and ownership](https://github.com/sboagy/oosync/blob/52f7fe9b/worker/src/upsert.ts#L127-L171). More time waiting between the Worker and Postgres amplifies this cost. We did not measure that link on staging. The fixture excludes the full application’s other tables, policies and concurrent devices.
- Replaying nine accepted entries added zero rows but advanced the revision by 18 and took about as long as inserting them. This models a lost acknowledgement after commit. It does not prove that the browser repeated writes in the recorded session or that a late replay is safe after another device edits the same entry.
- **Next measurement.** Use existing `WORKER_DEBUG_PERF` phase timings in an authorized test environment to separate connection, writes, reads and commit. Compare a no-op, one write and a queue-sized batch. Check database placement and request latency before redesigning writes. Avoid parallelizing dependent changes or weakening identity checks based on this simulation.

**Browser reload during upload.** A separate, isolated Playwright Chromium probe used SQLite WASM, IndexedDB and the installed sync engine with the [incremental test fixture](https://github.com/sboagy/oosync/blob/52f7fe9b/src/sync/incremental.test.ts). One update was saved before sync. The transport was simulated and the browser actually reloaded. The observations below concern the client side.

| Reload point | In memory just before reload | Restored from IndexedDB |
| --- | --- | --- |
| Request sent, no reply | One pending, revision 1 | One pending, revision 1 |
| Reply processed, save paused | Zero pending, revision 2 | One pending, revision 1 |
| Save completed | Zero pending, revision 2 | Zero pending, revision 2 |

The pending cases resent the same key once on the next successful attempt and advanced to revision 2. Both original row keys survived. A client without a response cannot tell an uncommitted request from a lost reply. This is why replay can be correct. Do not clear a pending change merely because it was sent. The earlier Worker experiment separately covers accepted writes being repeated. Neither experiment models competing edits on a second device.

**Interrupted history (#1045).** A checkpoint pairs a table’s history ID with the last revision the browser received. Replacing the table can give revision 1 a new meaning. In the disposable fixture, truncating the queue rotated its history. The old checkpoint returned `reconcile_required`, while the current head returned `unchanged`. Sending one new write with the stale checkpoint returned a confirmed upload, one stored row and `reconcile_required` in the same response. An empty outbox does not establish agreement between browser and server.

The [Worker check](https://github.com/sboagy/oosync/blob/52f7fe9b/worker/src/row-sync.ts#L237-L253) also covers progress ahead of the server and an invalidated continuation. The [local seed](../../../supabase/seeds/baseline_local_20260217.sql#L6397-L6408) and [staging refresh](../../../scripts/lib/incremental-restore.mjs) intentionally rotate histories. The exact operation behind the original report is unknown. [Ordinary production promotion](../../../.github/workflows/deploy-production.yml) applies pending migrations without this refresh. A forced full read still carries the checkpoint. Do not erase it to bypass the check.

**Browser upgrade (#1049).** Version 30 used schema 2.7. The sole [new SQLite migration](../../../drizzle/migrations/sqlite/0031_queue_time_zone.sql) in 31 adds nullable `queue_time_zone`. The SQL applied to the old schema in memory. The [current runtime](https://github.com/sboagy/oosync/blob/52f7fe9b/src/runtime/browser-sqlite.ts#L1292-L1409) instead checks for safe disposal, rebuilds when database versions differ and separately clears data on a schema migration. Address both branches. Skipping the version check alone could still clear the data.

Four isolated SQLite WASM / fake IndexedDB tests used the December 5 migration list, version 30 bytes, prior sync timestamp, authenticated initialization, representative tracking triggers, the installed runtime and [TuneTrees’ actual approval policy](../../../src/lib/db/upgrade-policy.ts). These tested the safety check with minimal fixture rows and stubbed application hooks, not full device upgrades.

| Existing data | Observed on opening with version 31 |
| --- | --- |
| Empty control | New database created, all 32 migration files requested |
| Goal override only | `local_data` at `goal_user_settings` |
| Staged rating only | `local_data` at `table_transient_data` |
| Pending upload | `outbox` |

All three blocked fixtures retained the original database bytes and version and requested no migration files. The production message establishes `local_data` only. The actual table and outcome after the proposed discard remain unknown. Do not infer that any previous backup covers device-only edits.

### Progress and measurement protocol

- [x] Compare the two desktop captures, identify the online queue wait and separate it from the grid query.
- [x] Reproduce replay cost, a mixed push/pull result and blocked upgrades in isolation. Run existing targeted checks (165 passing tests in 10 files). Temporary probes are investigation evidence, not permanent regression tests.
- [x] Reload an isolated Chromium fixture before the reply, before local persistence and after persistence. Check the stored pending change, revision and retry.

**Follow-up measurements outside PR #1050**

- [ ] Repeat end to end with disposable TuneTrees profiles and the Worker. Interrupt before server commit, after commit before response, and after acknowledgement before local save. Compare queue IDs, drafts, pending edits, checkpoints and convergence after reopening, including an intervening edit on another device.
- [ ] Measure matched Android and desktop launches if further profiling is needed. The later staging trials were qualitative.

For each platform record build, environment, browser or installed PWA, network and whether diagnostics were enabled. Use the same account and network where possible. Keep the returning profile intact. Compare three runs each for a quiet restart, reload immediately after Start, reload after Delete with another queue remaining, and a separate fresh profile. Also check offline and delayed initial responses. Never reset a musician’s profile for this comparison.

Use `?ttSyncDiagnostics=true` to collect `[TTBaseline]` events and `?ttSyncDiagnostics=false` to turn them off. Keep the setting consistent across comparisons. Record navigation to mount separately, then SQLite ready, repertoire ready, first successful queue interaction, pending count, request durations, retries, Worker phases, local apply and durable save, and sync completion. Mark unavailable fields unknown. Report median and range, keeping browser and server timers separate. Use preserved navigation events to distinguish a page reload from a second grid read. Keep account IDs, tune data, tokens and raw snapshots out of shared reports.

## Implementation sequence and review decisions

Phase 1 established the baseline. Phases 2 and 3 record the agreed changes. Future work follows the [synchronization design constraints](../../../ARCHITECTURE.md#synchronization-design-philosophy-and-complexity-constraints).

### Phase 2 · Open existing practice locally (#1041)

- [x] Read saved windows in [usePracticeQueueDate](../../../src/routes/practice/usePracticeQueueDate.ts) when the local account, database and repertoire are available. A new profile still downloading shows a loading message. The grid and picker reserve empty messages for a completed read.
- [x] **Accepted behavior.** Allow browsing, selecting and previewing queues during online startup. Wait for the first complete sync of this database before changing ratings, submitting, changing goals or dates, adding tunes, starting, rebuilding or deleting. Existing offline practice remains available. During an initial failure the musician can browse cached queues and retry from the picker.
- [x] Refresh in place. Retain the exact window, same-date siblings, deliberate empty queues and filters. If the selection was retired, fall back to a surviving queue or the genuine empty state. Ignore stale callbacks across account and repertoire changes. Re-read saved ratings on refresh while preserving local edits.
- [x] Extend [selection](../../../tests/routes/practice/queue-selection-ownership.test.ts), [hydration](../../../tests/routes/practice/practice-hydration.test.ts), [picker](../../../tests/components/queue-date-selector.test.tsx), [sync ownership](../../../tests/lib/auth/sync-completion-lifecycle.test.tsx) and [PRACTICE-005](../../../e2e/tests/practice-005-date-rollover-banner.spec.ts) coverage. Hold the first sync response through keyboard and touch interactions. Verify that edits remain unavailable until release.
- [x] **Staging practice, December 18.** The musician accepted startup on laptop and phone. A queue and two submitted tunes went from laptop to phone. Unsubmitted ratings appeared in both directions, sometimes just after the cached state appeared. Deleting the open queue on the laptop returned the phone to the previous queue. No errors were observed. Physical device timings remain unmeasured.

**Implementation.** [TTAuthProvider](../../../src/lib/auth/TTAuthProvider.tsx) resets practice readiness when publishing a database. The existing completion counter still refreshes the screen. It can advance after a failure or a limited sync, so it cannot grant permission to edit. Later background syncs leave a ready session usable unless the server rejects its practice history (Phase 3). This change does not speed up uploads, replace checkpoints or rebuild databases.

#### Local results on December 17

Desktop Chromium on macOS, Vite and Worker on localhost, working tree based on `d328fc7d`. A temporary Playwright timing run reused the signed-in test fixture and a saved two-tune queue with one rating. No extra sync diagnostics were requested. After reload, hold the first POST response for at least the specified interval and through the keyboard and touch checks. Times below are test-runner milliseconds from calling reload, median (range) for three alternating trials per interval. The final column measures when Start became enabled. These times include navigation and have a different starting point from the staging captures.

| Added delay | Draft visible | Keyboard preview open | Start available |
| --- | ---: | ---: | ---: |
| 1 second | 1,070 (1,060–1,072) | 1,104 (1,096–1,107) | 2,109 (2,088–2,113) |
| 6 seconds | 1,063 (1,060–1,083) | 1,102 (1,098–1,120) | 7,104 (7,095–7,136) |

All six runs opened the queue before release, including a tap at 390 × 844. The extra five seconds affected editing. Preview timing stayed within the same range. Physical Android timing remains unknown.

Additional local browser probes checked a fresh download, a simulated HTTP 503 with a successful picker retry, and rating offline during a held request, then reconnecting and reloading. In two independent Chromium contexts, one changed the rating while the other was reloading. The new rating appeared in place. A second reload with the open queue deleted by its peer selected the surviving queue and restored its draft. The full TuneTrees quality gate passed with 1,702 unit tests. The timing, failure and two-browser probes used temporary harnesses with the existing signed-in fixture.

The standard PRACTICE-005 startup test passed three consecutive Chromium runs after waiting for the dialog to finish moving focus before keyboard navigation. It holds the response until keyboard and touch interactions finish, without a wall-clock performance threshold. The draft retention and last-queue deletion tests passed too.

**Retry after startup stops.** After three failed startup exchanges, the pinned service stops scheduling background work. A successful unrestricted manual retry now calls the existing `startAutoSync()` for the same live database and service. The service ignores the call if scheduling is already active. In a separate localhost Chromium probe, three HTTP 503 responses exhausted startup. After Retry, two successive rating changes each uploaded automatically and the pending count returned to zero without a manual sync.

### Phase 3 · Give accurate sync feedback (#1045)

- [x] **Decision, December 18.** Keep saved queues browsable. Pause practice changes only for a confirmed history interruption, including after going offline. Use Database Status and one inline explanation in Practice with **How to fix this**. See [E4a and B1a/B2](../../design/tunetrees-design-system.md). No automatic reset or repeated error toast.
- [x] The [auth provider](../../../src/lib/auth/TTAuthProvider.tsx) uses the [combined result](../../../src/lib/sync/practice-sync-status.ts) from pinned oosync. A rejected read can follow accepted writes. Show unconfirmed uploads separately, including alongside a rejected read. Generic failures remain uncertain. Never infer a failed upload from a rejected download or infer success from an empty outbox. Scoped success, held data or an incomplete baseline cannot clear the interruption.
- [x] Both entry points use the same [reset confirmation](../../../src/components/auth/SyncRecoveryDialog.tsx). Allow reset with outstanding or uncountable uploads only after explicit acknowledgement. Check the account, database, connection and [outbox entry IDs](../../../src/lib/sync/reset-review.ts) before teardown and again after audio saves and sync finish. [A new save can replace an acknowledged upload](../../../tests/lib/auth/reset-review.test.ts) without changing the count. That requires a fresh review. Retrying the same entries does not. An empty count cannot establish that all device-only work is safe.
- [x] [Status tests](../../../tests/lib/auth/practice-sync-status.test.ts) cover mixed errors, incomplete results and restoring an account’s interruption marker. [Dialog tests](../../../tests/components/sync-recovery-dialog.test.tsx) exercise confirmation with a mock reset, offline blocking, stale review and cancellation. [SYNC-007](../../../e2e/tests/sync-007-practice-interruption.spec.ts) passed on Chromium and Mobile Chrome with a simulated rejected practice read after a real local Worker response. The saved rating remained visible, both Cancel paths preserved it, and a complete sync restored editing.
- [x] **Follow-up from local E2E.** Two [SYNC-006](../../../e2e/tests/sync-006-queue-entry-evaluations.spec.ts) failures exposed a missing notification for a genuine write rejection. The pinned Worker returns an HTTP 500 with a specific `[PUSH] Failed applying` error. Restore the first notification only for that rejection and retain status through retries. A generic HTTP error remains ambiguous. In [GOALS-002](../../../e2e/tests/goals-002-layout.spec.ts), a successful refresh coincided with an open goal menu disappearing. Keep the scheduled grid’s data reference when the rows, order and values are unchanged. [GOALS-003](../../../e2e/tests/goals-003-practice-refresh.spec.ts) forces sync during keyboard use. Both goal cases and both sync cases passed on Chromium and Mobile Chrome with retries disabled.
- [x] **Reset feedback, December 18 (E4a, B1–B2, R2–R5).** On staging, a refused reset left the confirmation open with a disabled reset action (P2). The [confirmation](../../../src/components/auth/SyncRecoveryDialog.tsx) now closes on submission. [App-level progress](../../../src/components/auth/LocalResetStatus.tsx) stays visible across database replacement. A stale review explains that nothing was erased. A failed download makes no such claim. The initial floating errors were superseded by the mobile follow-up below.
  - **Pass** on `6ecce6b2` plus local edits. [Component tests](../../../tests/components/local-reset-status.test.tsx) cover the menu and Practice entry points, delayed completion, rejected review, failed download and account changes. Isolated Chromium on macOS used the real UI with simulated reset results at widths 320, 390, 667 (landscape), 768 and 1280 in light or dark mode. Checked Escape, keyboard confirmation, wait cursor, reduced motion, keyboard dismissal, focus return to Database Status after failure and horizontal fit. At that revision, any change to the upload count required a new review. The next revision narrowed this check.
  - **Not tested** with a real reset, screen reader, 200% zoom or a physical touch device. No new form fields or keyboard input (on-screen keyboard N/A).
- [x] **Mobile reset race, December 18 (E4a, B1–B2, R2–R5).** On `5a0a01be`, submitting an edit and quickly confirming a reset could cancel it when an upload finished (P1). The competing full download also timed out after 15 seconds while the replacement worker was still downloading (P2). A separate floating error could obscure Practice after sync succeeded. The [review](../../../src/lib/sync/reset-review.ts) now accepts remaining work only within the acknowledged set when IDs are available. The [provider](../../../src/lib/auth/TTAuthProvider.tsx) waits for the replacement worker, including the [pause between startup retries](../../../tests/lib/auth/reset-download.test.ts). A standard toast explains cancellation and Database Status shows unresolved failures.
  - **Pass** on `5a0a01be` plus local edits. [SQLite tests](../../../tests/lib/auth/reset-upload-race.test.ts) cover uploads completing and new saves with a falling count. A temporary provider test simulated 16 seconds of download with and without an upload finishing during teardown. Isolated Chromium with simulated data exercised Force Clean Local Reset at 320, 390, 667 (landscape), 768 and 1280 px, including Escape, keyboard confirmation, fresh acknowledgement, toast dismissal, menu warning and recovery. The standard toast can temporarily cover the menu button until dismissed.
  - **Staging follow-up on [`aebdc0d6`](https://github.com/sboagy/tunetrees/commit/aebdc0d637442c807f90d8c3d5293288ad91d30b).** The musician was satisfied with the result. Editing and immediately choosing **Force Clean Local Reset** did not produce observable data loss. The upload may have finished first. The trial cannot establish whether an unconfirmed edit remained at the instant of reset. A confirmed reset can still discard device-only work.
  - **Remaining limits.** The screenshots alone cannot establish the cause of either earlier staging event. Screen reader and 200% zoom checks remain unverified.

**Follow-up on disposable data**

- [ ] Check the [manual recovery procedure](../../reference/sync.md#recovering-a-stale-or-incompatible-replica) end to end on disposable data. Verify changed history and an ahead-of-server revision, offline reload, reconnection and a confirmed reset followed by a successful download. Keep the musician’s own devices intact.

### Phase 4 · Preserve compatible upgrades (#1049)

Deferred to a separate PR. The production SQLite 30 → 31 block happens before network sync. Keep #1049 open. Discuss the approach before implementation. If shared storage changes are required, land the companion oosync PR and pin it in TuneTrees before merging dependent changes.

- [ ] **Decision for review.** Evaluate one explicitly supported 30 → 31 upgrade on a copy of the saved image. Verify columns, views, triggers, foreign keys, checkpoints, drafts and outbox. Publish the upgraded image and version safely together. A crash or failed save must leave a recoverable original. No broad permission to discard formerly protected tables.
- [ ] Check the next two launches, offline edits, pending media, anonymous work, backups, interrupted persistence, old tabs and unsupported versions. Extend [upgrade policy tests](../../../src/lib/db/upgrade-policy.test.ts) and [runtime migration tests](https://github.com/sboagy/oosync/blob/52f7fe9b/src/runtime/browser-sqlite-migration.test.ts). Show a useful next step for genuine blocks. Record versions, reason, safe table name and outcome without row contents. Count one incident separately from repeated retries.
- [ ] Update [database upgrade guidance](../database-upgrades.md). Require a successful upgrade and restart with real version 30 fixtures, or preservation with actionable guidance for unsafe cases, before closure.

### Phase 5 · Release checks

**Verified application revision · [`aebdc0d6`](https://github.com/sboagy/tunetrees/commit/aebdc0d637442c807f90d8c3d5293288ad91d30b)**

- [x] Local lint, Biome checks, type checking, schema verification and all 1,745 unit tests passed. CodeRabbit identified a gap between automatic startup retries. The fix keeps progress visible through the gap. Simulated provider checks covered a successful retry, timeout, partial sync and later recovery.
- [x] [CI](https://github.com/sboagy/tunetrees/actions/runs/50423460248) passed all four Playwright shards, the offline PWA test, report merge, unit tests and quality checks. [CodeQL](https://github.com/sboagy/tunetrees/actions/runs/50423454794), [SonarQube](https://github.com/sboagy/tunetrees/actions/runs/50423460225) and [Lighthouse](https://github.com/sboagy/tunetrees/actions/runs/50423460254) passed. [#1051](https://github.com/sboagy/tunetrees/issues/1051) tracks existing CI-only test exclusions.
- [x] [Staging deployment](https://github.com/sboagy/tunetrees/actions/runs/50431390801) succeeded. The Phase 2 laptop and phone trial and Phase 3 rapid-reset feedback are recorded above. The earlier two-device trial covered draft changes in both directions, submission and queue deletion.
- [x] Recorded results and limitations for all three issues. Upgrade work and upgrade trials stay with #1049.

**Remaining release steps**

- [ ] Verify checks on the final PR head and merge #1050 into `main`.
- [ ] Decide on production promotion separately. The extended slow-network trial, including a reload during upload and comparison of notes, drafts and history after a quiet restart, remains unverified.
