# Open saved practice queues promptly and preserve local work

**December 17, 2026 · Phase 2 local validation · proposed TuneTrees PR to `main`**

A returning musician should be able to open the queue they left on this device even while a slow upload is finishing. An upgrade should preserve their work. When the server can no longer continue a sync, the musician needs to know what is still safe and what to do next.

| Issue | Where it happens | What would resolve it |
| --- | --- | --- |
| [#1041 · Slow startup sync](https://github.com/sboagy/tunetrees/issues/1041) | Practice is open, but the list can stay empty until the first sync completes. | Separate time to usable practice from time to synced data. Remove avoidable waiting and measure the result on desktop and the affected Android device. |
| [#1045 · Upload failed on startup](https://github.com/sboagy/tunetrees/issues/1045) | A sync request can accept writes and then reject the browser’s place in the server’s history. | Identify the actual failure, preserve local changes and offer an understandable way forward without repeated misleading alerts. |
| [#1049 · Upgrade blocked](https://github.com/sboagy/tunetrees/issues/1049) | Opening the browser database can stop before there is any network sync. | Upgrade compatible devices without requiring a discard. Protect local work and explain any genuine block. |

**Scope.** Keep one TuneTrees branch, `1045_sync_upload_failed`, with independently testable changes. Link all three issues and close each on its own evidence. A change to shared storage or Worker behavior belongs in a companion oosync PR. Land and pin it before merging dependent TuneTrees code. If the upgrade needs a wider migration design, ship the proven startup improvements independently and leave #1049 open. No new recovery service, silent rebuild or automatic checkpoint replacement is proposed.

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

An isolated test of the existing hook with one and two saved queues and a delayed completion returned zero local reads while online. Advancing only the completion counter made one read and exposed all the same rows. The [existing test](../../../tests/routes/practice/queue-selection-ownership.test.ts) explicitly expects zero reads until the offline event. Distinguish local visibility from permission to start or delete when revising it.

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
- [ ] Repeat end to end with disposable TuneTrees profiles and the Worker. Interrupt before server commit, after commit before response, and after acknowledgement before local save. Compare queue IDs, drafts, pending edits, checkpoints and convergence after reopening, including an intervening edit on another device.
- [ ] Measure Android and matched desktop baselines and repeat after each change. No Android device was available during this pass.

For each platform record build, environment, browser or installed PWA, network and whether diagnostics were enabled. Use the same account and network where possible. Keep the returning profile intact. Compare three runs each for a quiet restart, reload immediately after Start, reload after Delete with another queue remaining, and a separate fresh profile. Also check offline and delayed initial responses. Never reset a musician’s profile for this comparison.

Use `?ttSyncDiagnostics=true` to collect `[TTBaseline]` events and `?ttSyncDiagnostics=false` to turn them off. Keep the setting consistent across comparisons. Record navigation to mount separately, then SQLite ready, repertoire ready, first successful queue interaction, pending count, request durations, retries, Worker phases, local apply and durable save, and sync completion. Mark unavailable fields unknown. Report median and range, keeping browser and server timers separate. Use preserved navigation events to distinguish a page reload from a second grid read. Keep account IDs, tune data, tokens and raw snapshots out of shared reports.

## Implementation sequence and review decisions

These are recommendations for discussion. No runtime change is part of Phase 1. Follow both repositories’ [synchronization design constraints](../../../ARCHITECTURE.md#synchronization-design-philosophy-and-complexity-constraints). Agree on user-visible behavior and any expanded sync guarantees first.

### Phase 2 · Open existing practice locally (#1041)

- [x] Read saved windows in [usePracticeQueueDate](../../../src/routes/practice/usePracticeQueueDate.ts) when the local account, database and repertoire are available. A new profile still downloading shows a loading message. The grid and picker reserve empty messages for a completed read.
- [x] **Decision for the trial.** Allow browsing, selecting and previewing queues during online startup. Wait for the first complete sync of this database before changing ratings, submitting, changing goals or dates, adding tunes, starting, rebuilding or deleting. Existing offline practice remains available. During an initial failure the musician can browse cached queues and retry from the picker.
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
  - **Pass** on `6ecce6b2` plus local edits. [Component tests](../../../tests/components/local-reset-status.test.tsx) cover the menu and Practice entry points, delayed completion, rejected review, failed download and account changes. Isolated Chromium on macOS used the real UI with simulated reset results at widths 320, 390, 667 (landscape), 768 and 1280 in light or dark mode. Checked Escape, keyboard confirmation, wait cursor, reduced motion, keyboard dismissal, focus return to Database Status after failure and horizontal fit. Changing the upload count before confirmation blocked the reset and required a new acknowledgement on retry.
  - **Not tested** with a real reset, screen reader, 200% zoom or a physical touch device. No new form fields or keyboard input (on-screen keyboard N/A).
- [x] **Mobile reset race, December 18 (E4a, B1–B2, R2–R5).** On `5a0a01be`, submitting an edit and quickly confirming a reset could cancel it when an upload finished (P1). The competing full download also timed out after 15 seconds while the replacement worker was still downloading (P2). A separate floating error could obscure Practice after sync succeeded. The [review](../../../src/lib/sync/reset-review.ts) now accepts remaining work only within the acknowledged set when IDs are available. The [provider](../../../src/lib/auth/TTAuthProvider.tsx) waits for the replacement worker, including the [pause between startup retries](../../../tests/lib/auth/reset-download.test.ts). A standard toast explains cancellation and Database Status shows unresolved failures.
  - **Pass** on `5a0a01be` plus local edits. [SQLite tests](../../../tests/lib/auth/reset-upload-race.test.ts) cover uploads completing and new saves with a falling count. A temporary provider test simulated 16 seconds of download with and without an upload finishing during teardown. Isolated Chromium with simulated data exercised Force Clean Local Reset at 320, 390, 667 (landscape), 768 and 1280 px, including Escape, keyboard confirmation, fresh acknowledgement, toast dismissal, menu warning and recovery. The standard toast can temporarily cover the menu button until dismissed.
  - **Not tested** on the staging phone, with real data, a screen reader or 200% zoom. The screenshots alone cannot establish the cause of either staging event.
- [ ] Check the [manual recovery procedure](../../reference/sync.md#recovering-a-stale-or-incompatible-replica) end to end on disposable data. Verify changed history and an ahead-of-server revision, offline reload, reconnection and a confirmed reset followed by a successful download. Keep the musician’s own devices intact.

### Phase 4 · Preserve compatible upgrades (#1049)

- [ ] **Decision for review.** Evaluate one explicitly supported 30 → 31 upgrade on a copy of the saved image. Verify columns, views, triggers, foreign keys, checkpoints, drafts and outbox. Publish the upgraded image and version safely together. A crash or failed save must leave a recoverable original. No broad permission to discard formerly protected tables.
- [ ] Check the next two launches, offline edits, pending media, anonymous work, backups, interrupted persistence, old tabs and unsupported versions. Extend [upgrade policy tests](../../../src/lib/db/upgrade-policy.test.ts) and [runtime migration tests](https://github.com/sboagy/oosync/blob/52f7fe9b/src/runtime/browser-sqlite-migration.test.ts). Show a useful next step for genuine blocks. Record versions, reason, safe table name and outcome without row contents. Count one incident separately from repeated retries.
- [ ] Update [database upgrade guidance](../database-upgrades.md). Require a successful upgrade and restart with real version 30 fixtures, or preservation with actionable guidance for unsafe cases, before closure.

### Phase 5 · Release checks

- [ ] Run focused tests after each change, then quality checks, queue and sync Playwright suites, offline PWA, two-device and upgrade trials. Coordinate shared servers and E2E databases before running. Verify the exact pinned Worker and client together. Request independent review after implementation.
- [ ] During staging practice, resume an older queue on a slow connection, rate a tune, reload, confirm the draft, submit once and compare history on a second device. Start and delete a disposable queue, then reload during upload. Verify the surviving selection, notes and drafts. Recheck after a quiet restart.
- [ ] Record before/after results and remaining limitations against each issue. Keep the PR in draft until the relevant evidence is available. Production promotion is a separate decision.
