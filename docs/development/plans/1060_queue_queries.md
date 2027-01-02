# Practice queues as saved queries

## Problem

A musician can leave a practice queue open on a laptop and find a different queue on the phone, even after sync. Switching devices should let the musician resume the same tunes in the same order, with instrument choices, pins and pending ratings intact.

- [Issue #1060 — Synchronize the selected practice queue](https://github.com/sboagy/tunetrees/issues/1060) describes how an older queue selected on one device can give way to a newer one on another.
- [Issue #1109 — Missing instruments on mobile](https://github.com/sboagy/tunetrees/issues/1109) reports a combined queue showing only flute tunes until the musician switches instruments.
- [Issue #1110 — Multi-instrument practice](https://github.com/sboagy/tunetrees/issues/1110) asks how musicians can see the work remaining on each instrument. This plan includes a [UI experiment](#multi-instrument-ui-experiment) using the [shared query result model](https://github.com/sboagy/tunetrees/issues/1110#issuecomment-8297780296).

This plan supports [issue #961, the daily and multi-day practice epic](https://github.com/sboagy/tunetrees/issues/961). The [scope clarification on PR #1108](https://github.com/sboagy/tunetrees/pull/1108#issuecomment-8244778249) also requires saved combined lists and practice pins to sync.

[Agreed decisions](#agreed-design-decisions) · [Multi-instrument UI](#multi-instrument-ui-experiment) · [Pins](#pins) · [Queue history](#queue-history-and-deletion) · [Query templates](#parameterized-query-catalog) · [Data contract](#data-and-synchronization-contract) · [Implementation](#implementation-sequence) · [Cleanup](#cleanup-and-removal-of-legacy-queue-paths) · [Migration](#one-time-migration-and-deployment) · [Verification](#verification-in-sqlite-wasm-and-on-devices) · [Follow-up issues](#proposed-follow-up-issues)

## The model

The `TuneScheduler` determines when a tune is due. The `ScheduledTuneTriager` chooses automatic assignments. Musicians can also pin tunes they want to practice regardless of their schedules. Each `QueueQuery` combines assignments with applicable pins. The musician can leave one device and resume the same work on another without scheduling it again.

```text
                    Repertoire
                        │
                        ▼
                   TuneScheduler
               When is this tune due?
                        │
                        ▼
                  ScheduledTunes
                        │
                        ▼
               ScheduledTuneTriager
              What should we assign?
                        │
                        ▼
             daily_practice_queue       practice_pin
                        │                    │
                        └─────────┬──────────┘
                                  ▼
                             QueueQuery
                       Flute, banjo or combined
                                  │
                                  ▼
                          PracticeQueueView
                                  │
                                Submit
                                  ▼
                           PracticeRecord ───► TuneScheduler
```

Each saved query reads its own repertoire and window parameters. The query includes pins before the picker, grid and flashcards consume the result. `ScheduledTunes` represents due information already in the repertoire. Submit records the evaluation and updates the next due date. Opening a queue never runs this loop.

**Design for review · January 1, 2027.** Review the proposed behavior against the [daily and retained workflows on 961_mulitid](https://github.com/sboagy/tunetrees/blob/99647fbf4fef87e28d4e1c74e44f7e22773318bf/docs/development/practice-queue-workflows.md#shared-selection-across-devices).

| Concept | Meaning and responsibility |
| --- | --- |
| Scheduled tune | A tune in a repertoire with a due date determined by its goal and `TuneScheduler`. Keep FSRS, SM-2 and other scheduler algorithms unchanged. |
| Practice window | The time period that groups assignments for a repertoire. For example, January 2 for Irish Flute runs from local midnight to the next midnight in the [saved time zone](../../../src/lib/utils/practice-day.ts#L25-L59). A tune assigned at 9 AM belongs to that same day. A combined query can use this group without a separate flute queue. |
| Practice assignment | One tune, repertoire and exact practice window. `ScheduledTuneTriager` selects work under the existing goals, due priorities, instrument balance and allocation budget. Explicit additions and first ratings can also create assignments. Keep the physical table name `daily_practice_queue`. |
| Saved queue | A synced `queue` object with a UUIDv7 primary key, a creation timestamp, a template ID and fixed parameters. An individual queue names one source. A combined queue names several. Participating instruments belong to the definition even when a source contributes zero rows. |
| Queue result | Matching assignments plus eligible pins for the latest window of each participating repertoire. Each tune/instrument pair appears once per source. A pin-only result has no queue entry ID yet. |
| `PracticeQueueView` | The picker, grid and flashcards present the tune/instrument results, optionally group them by tune, show progress and direct actions to the correct instrument and exact window. |
| Evaluation and history | A pending evaluation in `table_transient_data` belongs to an exact queue entry. Submit appends a `practice_record` event, updates scheduling and marks the entry completed. A view owns neither the draft nor the event. |

**Invariant.** Reading, selecting or soft-deleting a query definition never alters the underlying assignments. Only creation runs automatic triage. Adding and removing work are explicit commands. A Start action can both create assignments and save a query. A submission changes completion information and the next due date, while the [assignment stays in its window](../../../src/lib/goals/commit.ts#L369-L420).

This explains why a live query can still support a week of practice. The December 29 queue reads assignments already chosen for December 29. Practicing Belltable on December 31 changes its next due date. It still belongs to the December 29 queue. An explicit addition or removal can change that membership.

## From the Mac to the phone and back

1. On the Mac, choose flute, banjo and harmonica with a **ten-tune allocation budget**. Triage assigns four, three and three distinct tunes respectively. The picker gains **one combined queue**. It shows ten tunes. No separate flute, banjo or harmonica queue is created.
2. Change two instrument choices. Submit four tunes and stage a rating on a fifth. The same ten remain available. A phone that has synchronized the same definitions, assignments and drafts shows the same work, even if Practice was already open.
3. Add five new tunes to the same flute window. The combined query now shows **15 tunes, four submitted and eleven left**. Hiding submitted work changes the visible count. It consumes no budget and creates no assignments.
4. Add a flute assignment for a tune already on banjo. There are now **16 assignments and 15 distinct tunes**. Each instrument retains its own draft, schedule and history. Opening the same flute assignment through another queue reveals the same progress.
5. Remove the last flute assignment. Flute remains a participant in the combined definition. If the musician separately saved a flute query, it still opens with zero matches. Select flute for another eligible tune on the phone. Its [first rating can create the entry](../../../src/routes/practice/CombinedPractice.tsx#L287-L335). The Mac should see that entry and its draft after sync.

The `ScheduledTuneTriager` applies [the existing goal settings](../../../src/components/user-settings/GoalEditor.tsx#L503) [separately in each repertoire](../../../src/lib/goals/queue-allocation.ts#L85-L121) before the query runs. Remove pin-specific priority from [individual selection](../../../src/lib/goals/queue.ts#L528-L567) and [combined selection](../../../src/lib/goals/combined-queue.ts#L64-L134). Evaluate what to reuse or rewrite in `combined-queue.ts` during implementation. Tests should assert the agreed triage rules and query results independently.

## Agreed Design Decisions

These decisions guide PR #1108. The [decision history](#decision-history) preserves the original discussions. Implementation and data changes require separate approval.

### Scheduling and triage

- **D1.** The `TuneScheduler` determines when a tune is due. The `ScheduledTuneTriager` chooses assignments. A `QueueQuery` combines assignments and pins. The `PracticeQueueView` presents that result.
- **D2.** The allocation budget governs automatic picks at creation. It places no display limit on the query. Add five new tunes to ten and all fifteen appear, even if four have already been submitted.
- **D3.** Keep the existing per-goal budgets, applied separately in each repertoire. Triage ignores pins entirely. A pinned tune can still qualify on its normal merits. Only automatic picks count against the allocation budget. Defer an overall [Practice Triage budget](#explore-a-shared-practice-triage-budget).

### Queues and practice history

- **D4.** Queries can overlap. Two views of one assignment share progress. The same tune on two instruments can have separate evaluations and schedules.
- **D5.** Submission leaves the assignment in its exact window. A completed queue stays available. A grouping inferred solely from assignments disappears with its last row. An explicitly saved query remains available under D15.
- **D6.** A combined queue retains its participating instruments when one loses its last tune. The musician can still choose that instrument for another eligible tune.
- **D7.** Keep parameterized SQL templates in the application. Store template IDs and validated parameters with saved queries. The query definition contains no executable SQL.

### Cross-device continuity

- **D8.** An [explicit selection or creation](https://github.com/sboagy/tunetrees/issues/1060#issuecomment-8244235136) follows the musician to an already-open device as soon as the required data is ready and in-flight edits are safe. Preserve exact windows, including same-date siblings. Restore, preview, fallback and remote apply never publish a competing choice.
- **D9.** Sync individual and combined choices, [recent combined lists and repertoire-specific pins](https://github.com/sboagy/tunetrees/pull/1108#issuecomment-8244778249), and instrument short names. Preserve pending evaluations on their original entries, submitted history, schedules and repertoire data.
- **D10.** Use ordinary oosync last-write-wins behavior. Support offline edits and reload. Keep existing protections for unsent work and incomplete downloads.
- **D11.** Use the Mac as the sole source of legacy browser preferences during a coordinated migration. All devices are peers afterward.

### Assignment and query rules

- **D12.** Run automatic triage once, when creating a queue. Reopening, syncing, refreshing, pinning, adding or removing tunes never refills the budget or rebalances the existing assignments. Submit still updates the next due date for each evaluated tune.
- **D13.** Include every matching assignment from the requested windows. A query over existing assignments never allocates more work or trims results to a budget. See [Practice Triage](#explore-a-shared-practice-triage-budget) for future allocation policy.
- **D14.** Interleave assignments by position within each window, then saved instrument order, then entry ID. In a grouped view, show a shared tune at its first occurrence. The musician can sort the grid independently.
- **D15.** Keep non-deleted individual and combined queries in the picker even at zero matches. Later matching assignments appear automatically.
- **D16.** Execute each saved query independently against its own data. If created separately, flute, banjo and flute plus banjo are three distinct queues. The combined query reads assignments and applicable pins directly for each repertoire and its exact window. It works even if neither individual query exists.
- **D17.** Ship `scheduled-window` for individual and combined queues and use `latest-window` for Most Recent. Define and test `unfinished-window` now. Defer its picker option and dedicated `pinned-tunes` browsing.

### Practice commands

- **D18.** Pinning a tune in Repertoire or Practice updates the applicable [queue queries](#pins) immediately without switching tabs. This supersedes the earlier rule that pins affect only future queues. A pin can increase the visible count beyond the allocation budget without creating an assignment.
- **D19.** Unpin deletes only the pin. A tune shown solely because of that pin disappears. Keep any assignment, pending evaluation, submitted history and schedule intact.
- **D20.** Refresh re-executes the active query against current data. It never runs the `ScheduledTuneTriager`, replaces assignments or changes evaluations.
- **D21.** **Delete saved queue** marks only the selected definition as deleted. **Remove tunes** deactivates the reviewed assignments in their exact windows. Pins survive removal under D32. Neither command triggers triage. See [queue history and deletion](#queue-history-and-deletion).

### Migration and instrument preferences

- **D22.** Migrate the Mac’s combined queue definitions and instrument choices. Reopen historical queues with all matching assignments in the agreed default order. The old automatically chosen subset and its ordering may change. Preserve underlying assignments, pending evaluations and practice history.
- **D23.** Sync each repertoire’s short name, optional one-letter initial and optional color. Infer missing initials and colors consistently across devices. Keep the full instrument name available for accessibility.

### Queue identity

- **D24.** Each saved queue has its own UUIDv7 primary key. Two queues with identical templates and parameters are separate instances. Each can be selected or soft-deleted independently. Creating another queue, even after deleting the original, generates a new UUID. Matching queues still share the underlying assignments and progress under D4.
- **D25.** Changing **Current Repertoire** leaves the selected Practice queue unchanged, whether it contains one instrument or several. Switching from flute to banjo to work on the banjo repertoire and then opening Practice still shows the same flute queue. The saved query determines which repertoires participate. A repertoire switch never publishes a Practice selection.

### Current Repertoire and Add to Review

- **D26.** Keep **Current Repertoire** visible in its existing position on the app toolbar across tabs, including Practice. Repertoire uses it for editing and [Catalog uses it for Add to Repertoire](../../../src/components/catalog/CatalogToolbar.tsx#L131-L172).
- **D27.** **Add to Review** keeps tunes in the repertoire being edited. Look for that repertoire in the selected query’s parameters, even if it currently contributes zero tunes. Use its date when present. Otherwise offer that repertoire’s latest window. Show the actual destination instrument and date before adding. Adding to an existing window leaves the selected queue and its participants unchanged. Offer to open a matching queue afterward.

### Storage and synchronization

- **D28.** Use [three tables](#data-and-synchronization-contract). `queue` stores each saved query under its UUIDv7. `practice_selection` remembers one current queue per user and the musician’s instrument choices, independent of Current Repertoire. `practice_pin` stores each user’s pins by repertoire and tune. Queue switches leave unrelated preferences unchanged. Pin changes preserve scheduling timestamps.
- **D29.** Sync all three tables through existing owner-scoped oosync snapshots with ordinary last-write-wins per row. Apply incoming changes reactively once the required data is available and in-progress edits are safe. Preserve distinct queue UUIDs even when parameters match. No additional conflict resolution is required.

### QueueQuery includes pins

- **D30.** A pin belongs to a user, repertoire and tune. Record the pin date in `practice_pin.pinned_at`. Each query adds pin-only tunes to the **latest practice window for each participating repertoire**. The pin date records when the musician pinned the tune. Apply the [same-date eligibility check](#pin-eligibility-and-explicit-restart) before including an extra result.
- **D31.** A matching assignment and pin yield one result for that instrument. Switching instruments changes which pin the row displays. It never transfers a pin. The first rating of a pin-only tune creates or reuses its exact assignment before staging the evaluation.
- **D32.** **Remove tunes** removes the assignment and preserves the pin. In the latest window the tune remains visible through that pin if eligible under D49. For a pin-only tune offer **Unpin**. Removing both contributions takes both actions.
- **D33.** Pins obey display filters. **Show Submitted** off hides submitted work even when pinned. Keep pending repeats reviewable. A pin never initiates another evaluation or overrides the repeat rules.

### Queue history and deletion

- **D34.** Retain saved queues and practice assignments indefinitely. Delete a saved queue by setting `queue.deleted_at` to the UTC deletion time. Keep its UUID, creation time and parameters. Preserve associated practice data. Removing assignments continues to set `daily_practice_queue.active = 0`. Neither operation physically deletes those rows. Preserve submitted history, scheduling data and unrelated work.
- **D35.** Keep the user’s current selection row in `practice_selection` permanently. Set `queue_id` to `NULL` to clear the selection and preserve other fields. A selection can reference a soft-deleted queue after offline sync. The reference remains valid, but Practice must never open that queue.
- **D36.** Initially show the 20 most recently created non-deleted queues in the picker. This is a display limit only. Retain older definitions and resolve the selected UUID across the full collection. The picker can offer [More…](#browse-older-practice-queues) to show earlier queues. No age or count threshold prunes history.
- **D37.** A saved `queue` definition is immutable after creation except for soft deletion. Order the picker by creation time, newest first. Opening an existing queue updates only `queue_id` and sync metadata on the user’s `current` row in `practice_selection`. Highlight the current UUID without moving it. There is no `last_opened_at` field.
- **D38.** Remember explicit per-tune instrument choices in `practice_selection`, scoped to the musician and saved queue UUID. For example, Belltable can open on harmonica in one queue and flute in another, even before the first rating. A dropdown change never edits `queue`, moves a draft or changes a pin. Revisit the need for these choices if [issue #1110](https://github.com/sboagy/tunetrees/issues/1110) removes the instrument chooser.

### Instrument choice storage

- **D39.** Use two kinds of rows in `practice_selection`. One permanent `current` row per musician identifies the selected queue. A queue with explicit instrument choices has its own row keyed by musician and queue UUID. Its `instrument_choices` JSON maps tune UUIDs to repertoire UUIDs. Create that row only on an explicit choice or import. Opening a queue never writes its choices. Changing a choice never selects a queue.
- **D40.** Instrument choices are transient display preferences. Apply ordinary oosync last-write-wins to the whole JSON row. Concurrent offline changes in the same queue can overwrite one another, even for different tunes. The musician can reselect an instrument. No per-tune merge or conflict prompt is needed. This concession applies only to display choices. A lost choice must never discard, move or submit an evaluation, change a pin or alter assignments, schedules or practice history.

### Local database upgrade

- **D41.** Use the developer-coordinated manual reset and fresh download for this release. oosync runs migration files only when creating a local database. Upgrading existing copies in place would require custom work in the [startup hooks](../../../src/lib/db/oosync-browser-sqlite-hooks.ts#L140-L158), which fails the zero-added-complexity condition. Preserve the Mac import source and pending work [before cutover](#one-time-migration-and-deployment). Never reset automatically or weaken [data protection checks](../database-upgrades.md).

### Queue creation and Open Today

- **D42.** One queue creation event creates exactly one saved query. A combined Start creates a single queue with all requested sources. A practice window can hold assignments without having an individual queue. Adding assignments, rating a tune on another instrument or synchronizing a window creates no extra picker entries.
- **D43.** **Open Today** opens the live matching queue with the greatest UUIDv7 (`ORDER BY id DESC LIMIT 1`), even when another match is selected. Keep every match independently selectable. This rule applies only to Open Today. The picker keeps its creation-time order under D37 and an explicit selection still opens the exact UUID.

### Practice window identity

- **D44.** Match assignments by owner, repertoire and exact normalized UTC window start. A change in the earliest assignment timestamp alone cannot block reopening or **Remove tunes**. Revalidate the selected entries and drafts before removal. An earlier assignment arriving by sync can change the [derived window `createdAt`](../../../src/lib/services/practice-queue.ts#L43-L68) while the practice day stays the same. The saved queue keeps its UUID and immutable `queue.created_at` under D24 and D37.

### Triage and query results

- **D45.** The `ScheduledTuneTriager` owns allocation, including when some repertoires already have assignments. It determines what to add to `daily_practice_queue` before `QueueQuery` reads it. Keep the per-goal limits under D3. Defer changes to shared budget accounting to [Practice Triage](#explore-a-shared-practice-triage-budget).
- **D46.** Return one result per tune and repertoire, retaining each instrument’s assignment ID when present, completion, pending rating and pin. Only `PracticeQueueView` decides how to present those results. See the [two layouts in issue #1110](https://github.com/sboagy/tunetrees/issues/1110#issuecomment-8297780296).

### Completion by instrument

- **D47.** Determine completion separately for each tune and repertoire before grouping. With **Show Submitted** off, submitting Belltable on flute leaves unfinished banjo work visible and actionable. Keep a pending repeat visible even on a submitted entry. Apply the same rule to [`unfinished-window`](#unfinished-window). A grouped tune stays visible while any instrument qualifies.
- **D48.** Include [issue #1110](https://github.com/sboagy/tunetrees/issues/1110#issuecomment-8297780296) in this work. Experiment with the presentation once per-instrument results are available. Choose the layout after trying it on desktop and phone. Both proposals use D46–D47.

### Pin eligibility and explicit restart

- **D49.** Omit a pin-only result if the existing same-date rule would prevent creating the assignment needed to rate it. Preserve the pin, every actual assignment and its drafts. Two saved queues reading the same exact window do not conflict. Reuse the [existing eligibility check](#pins) without adding persistent state or UI.
- **D50.** After removing all tunes and deleting the last saved queue for that window, an explicit new Start may pick those tunes again if still eligible. Reopening, refreshing, syncing and deleting never refill a queue. Add More still respects prior removals.

## Parameterized query catalog

The delivery column reflects the scope in D17. Keep a small registry in TuneTrees source. A template ID selects reviewed SQL and a parameter validator. Bind values through the existing SQLite adapter. The signed-in database context supplies the owner. Synced records contain data only. Unknown IDs or malformed parameters make the affected definition unavailable without widening the read, executing supplied SQL or overwriting the original.

| Template ID | Parameters | Meaning | Delivery |
| --- | --- | --- | --- |
| `scheduled-window` | Ordered list of repertoire IDs paired with exact UTC starts | Active assignments, including submitted entries, plus eligible pin-only tunes under D30 | Required for individual and combined queues |
| `latest-window` | Repertoire ID | Resolve the newest eligible exact window using practice window ordering | Reuse now for Most Recent and fallback. A continuously following saved query is optional. |
| `unfinished-window` | Same sources as `scheduled-window` | Unfinished results, including pin-only tunes and pending repeat ratings | First additional query to evaluate. Define and test now, expose in the picker after review. |
| `pinned-tunes` | One or more repertoire IDs | Pinned repertoire members, including tunes without an assignment | Discovery view proposed for follow-up |

These examples use local SQLite. `visible_windows` and `queue_results` denote intermediate results. Supply the same validated source and pin rules to each applicable template. No saved query depends on running another saved query.

### scheduled-window

Run once per validated repertoire/window pair, preserving the exact pairs in a combined definition. Bind `:latest_start_utc` from the [window ordering](#latest-window) for **this** repertoire. Use `NULL` if unresolved. Only the extra pin rows depend on that match. Existing assignments retain their own pin indicator. Apply D49 to the pin-only candidates from this fragment before passing results to any view or filter. This reduced projection shows the identities and status needed before enriching rows with [practice details](../../../src/lib/db/queries/practice.ts#L96-L148).

```sql
WITH pins AS (
  SELECT p.tune_id
  FROM practice_pin AS p
  JOIN repertoire AS r ON r.repertoire_id = p.repertoire_id
  JOIN repertoire_tune AS t ON t.repertoire_ref = p.repertoire_id
                           AND t.tune_ref = p.tune_id
  WHERE p.user_id = :user_id AND r.user_ref = :user_id
    AND p.repertoire_id = :repertoire_id
    AND r.deleted = 0 AND t.deleted = 0
), assigned AS (
  SELECT q.id AS entry_id, q.tune_ref, q.repertoire_ref,
         q.bucket, q.order_index, q.completed_at,
         (d.evaluation_id IS NOT NULL OR d.recall_eval IS NOT NULL
          OR d.practiced IS NOT NULL) AS pending
  FROM daily_practice_queue AS q
  LEFT JOIN table_transient_data AS d
    ON d.queue_entry_id = q.id AND d.user_id = q.user_ref
   AND d.repertoire_id = q.repertoire_ref AND d.tune_id = q.tune_ref
  WHERE q.user_ref = :user_id AND q.active = 1
    AND q.repertoire_ref = :repertoire_id
    AND {{utc_start}} = :start_utc
)
SELECT a.*, p.tune_id IS NOT NULL AS pinned
FROM assigned AS a
LEFT JOIN pins AS p ON p.tune_id = a.tune_ref
UNION ALL
SELECT NULL, p.tune_id, :repertoire_id, NULL, NULL, NULL, 0, 1
FROM pins AS p
WHERE :start_utc = :latest_start_utc
  AND NOT EXISTS (SELECT 1 FROM assigned AS a WHERE a.tune_ref = p.tune_id)
```

`{{utc_start}}` stands for the fixed, application-generated [practiceTimestampSql](../../../src/lib/db/practice-history-sql.ts#L8-L30) expression for `q.window_start_utc`. Bind the [six-digit normalized instant](../../../src/lib/utils/practice-history.ts#L1-L15). Preserve historical space-separated timestamps, offsets, fractional seconds and same-date siblings. The draft predicate follows [Submit eligibility](../../../src/lib/goals/commit.ts#L65-L98). A note alone never counts as a rating.

Carry the source’s exact window with every result. Order assigned rows by bucket, order index and entry ID within each source, then interleave as in D14. For a stable default, append pin-only results in saved source order and tune ID order. Pass each instrument result to the view under D46. For a grouped row, consider only instruments visible under D47. Use an eligible saved instrument override first, then the preferred repertoire if assigned, then the first matching source. Changing instruments never reorders the grid. No display limit or live due-date predicate applies.

### latest-window

Use the [practice window ordering](../../../src/lib/services/practice-queue.ts#L25-L76) independently per repertoire. This resolves the latest assignment window for pins and destinations. D37 orders saved definitions separately. Saving a new query over December 19 does not make December 19 the latest window. Include live saved windows with zero assignments under D15. A tombstone alone cannot supply a visible window. Other live definitions and surviving assignments keep their own window identity. Apply the picker page limit only after resolving the latest window. Resolve distinct, valid source windows before adding pins or applying filters, so the presence of a pin can never determine which window is latest. Use normalized timestamps for same-date siblings.

```sql
SELECT start_utc
FROM visible_windows
WHERE user_id = :user_id AND repertoire_id = :repertoire_id
ORDER BY queue_date DESC, created_at_utc DESC, start_utc DESC
LIMIT 1
```

For pins and addition destinations, use all eligible windows, including those with no individual query. For **Most Recent** in the individual picker, restrict the input to windows named by live individual definitions for that repertoire. A combined source alone cannot appear as a flute queue. A [specific Most Recent row](../../../src/routes/practice/usePracticeQueueDate.ts#L221-L237) opens its own UUID. Automatic fallback saves nothing and never invents a queue from assignments.

### unfinished-window

Apply D47 to the same assignment and pin results as `scheduled-window`. Keep each qualifying row intact, including its repertoire and entry ID. Apply the usual ordering and any presentation grouping afterward.

```sql
SELECT *
FROM queue_results
WHERE completed_at IS NULL OR pending = 1
```

A pin-only result qualifies. Pinning a submitted assignment does not make it unfinished. A pending repeat qualifies only for its own instrument. A note alone never counts as a pending rating.

In the December 29 example, the full queue shows six tunes, five fully submitted and one remaining assignment on Belltable. The unfinished query shows only Belltable. After Submit it shows zero. Reopening the full queue still shows six. **Show Submitted** remains a local display control. A saved unfinished query would travel with the account. Make the active filter clear before offering both controls together.

### pinned-tunes

Read the following for each requested repertoire, then resolve authorized tune details with the existing catalog rules.

```sql
SELECT p.repertoire_id, p.tune_id
FROM practice_pin AS p
JOIN repertoire AS r ON r.repertoire_id = p.repertoire_id
JOIN repertoire_tune AS t ON t.repertoire_ref = p.repertoire_id
                         AND t.tune_ref = p.tune_id
WHERE p.user_id = :user_id AND r.user_ref = :user_id
  AND p.repertoire_id = :repertoire_id
  AND r.deleted = 0 AND t.deleted = 0
ORDER BY p.tune_id
```

This optional browser lists pinned repertoire members independently of practice windows. D30 already applies in ordinary practice and requires no separate picker option. A standalone pin supplies no destination for an evaluation.

## Data and synchronization contract

Keep `daily_practice_queue`, `table_transient_data` and `practice_record` as the sources of assignments, drafts and history. Use the existing TuneTrees `public` schema and local SQLite mirror. Under D28 and D29, `queue` stores both individual and combined definitions. Both use the same replication path.

| New table | Primary key | Payload |
| --- | --- | --- |
| `queue` | `id` (UUIDv7) | Owner `user_id`, immutable UTC `created_at`, nullable `deleted_at`, template ID, validated ordered source list, initial preferred repertoire and requested allocation budget. |
| `practice_selection` | `(user_id, scope)` | For `scope = current`, `queue_id` is nullable and the row holds the Start default. For a queue UUID scope, `queue_id` matches that UUID and the row holds `instrument_choices`. Keep the [same-owner foreign key](#selection-upload-order) for each non-null `queue_id`. Clearing the current selection preserves the default and choice rows. |
| `practice_pin` | `(user_id, repertoire_id, tune_id)` | Presence means pinned. `pinned_at` records the UTC instant of the pin action, distinct from sync metadata. Allow an unknown date for legacy pins. Unpin deletes the row. Re-pinning records a new instant. |

Each table needs standard sync metadata, including `last_modified_at`. Use the existing owner snapshot strategy with ordinary last accepted upload per row. Distinct pins and distinct queues sync independently. A delayed offline selection can replace a newer selection. It must never rewrite either definition. Keep existing outbox protection, periodic sync and configured Realtime. No new arbitration, import flags or polling service. Anonymous practice stays local.

### Identity and lifetime

- Generate `queue.id` once at creation, including offline, using [TuneTrees’ UUIDv7 generator](../../../src/lib/utils/uuid.ts#L13-L42). Reuse it on save retries, sync, restore and reopen. Enforce ownership separately. Never derive an ID or uniqueness constraint from the template, repertoire, window or parameter values.
- The picker, selection, history and deletion address a definition by UUID. A template ID selects application code. The repertoire and window parameters select assignments. Neither identifies the saved queue. A missing UUID cannot be resolved by substituting a definition with matching parameters.
- Store validated source references at creation. Validate explicit choices separately under D38. Keep the exact window bounds, saved day, zone and offset. Remove the [creation-time comparison on reopen](../../../src/lib/goals/combined-queue.ts#L163-L181) under [D44](#practice-window-identity). Preserve [end, date and time zone checks](../../../src/lib/services/practice-queue.ts#L90-L99), conflicting metadata checks and [destination checks before adding tunes](../../../src/lib/goals/combined-queue.ts#L185-L202). Reject duplicate repertoires, malformed windows, impossible budgets and choices outside the participant list. An override can name an eligible instrument without a queue entry. Do not store live controllers, copied ratings, display labels or a second ordered result list.
- List only definitions with `deleted_at IS NULL`, independently of the assignment count under D15. An empty result alone neither creates a definition nor clears a selection. An empty marker is a browser note that a repertoire window exists even with no active assignments. Its successor is the saved definition itself. Retire [empty marker writes](../../../src/lib/goals/queue-commands.ts#L41-L55), [marker visibility](../../../src/lib/services/practice-queue.ts#L108-L116) and [marker-based reopening](../../../src/lib/goals/queue.ts#L495-L497). Preserve inactive assignment IDs, notes, completion links and re-entry exclusions. Completed assignments still count. A filtered-out row is never evidence of deletion.
- Retain an explicitly chosen participant when its last tune is removed. Deleting an individual definition leaves the combined definition intact under D21. Preserve its target window and order, including the existing `unstarted` case. Never use a failed lookup alone to declare it unstarted. Recheck before writing. Keep choices scoped to the saved UUID and drafts to their exact entry IDs. Revalidate the reviewed entries separately before destructive actions.
- Order the owner’s live definitions by `created_at DESC, id DESC`. Apply the 20-row limit only to the picker list. Use the same ordering for subsequent pages. Resolve the current selection’s `queue_id` across the entire collection. A change of selection, a sync or a reload cannot change the order of existing definitions.
- Sync a queue tombstone as a normal row update on both Supabase and SQLite. Use the application field `deleted_at` and keep tombstones in owner snapshots and restores. The oosync `deleted` signal can physically remove the local row. Restrict visibility in Practice reads while retaining the parent for foreign keys. Do not apply this retention rule to Unpin.
- Opening a saved queue never publishes its definition or its instrument choices. This prevents a stale device from overwriting choices or undoing a soft deletion. Resolve the current UUID from the permanent selection row. A change to another queue’s instrument choices never activates that queue.
- Backfill must preserve a tombstone’s identity on retry. Never infer a replacement definition just because retained assignments outlive a deleted one. An explicit new queue receives its own UUID under D24.

Add a nullable short name and optional one-letter initial and color under D23 to [repertoire](../../../worker/src/generated/schema-postgres.generated.ts#L327-L343). Extend the existing short-name editor. Infer missing initials and colors deterministically. Preserve full-name fallbacks and accessible text. These values identify an instrument to the musician and never participate in the database key.

### Selection upload order

Retain the foreign key from `practice_selection` to the same owner’s `queue` for both scopes. Keep the local creation order, owner checks and tombstones. A tombstone protects an existing reference, but a new queue might never have reached the server. If it is edited offline after an instrument choice, oosync can put that choice in an earlier upload batch than the queue.

Track the fix in [oosync issue #120](https://github.com/sboagy/oosync/issues/120). Continue independent implementation. Before merging dependent TuneTrees changes, [pin the corrected oosync version](../../../AGENTS.md#L63) and pass the cross-batch test below against the Worker. Keep retries and dependency ordering in oosync.

## Commands and ownership

| Action | Writes and constraints |
| --- | --- |
| [Starter repertoire onboarding](../../../src/components/onboarding/OnboardingOverlay.tsx#L278-L319) | Treat the existing starter queue creation as one Start under D42. Save and select one individual queue for the starter repertoire using the normal command, even when triage returns zero tunes. Reuse the same result on a save retry. Skipping setup or finding no matching template tunes does not trigger Start. |
| Start New Queue | Save one definition under [D42](#queue-creation-and-open-today) and then its selection. Reuse active assignments without topping up that source. Run automatic triage only for new work at creation. See [Start cases](#start-cases). Report success only after both writes are durable. |
| Open Today | Search all live matching definitions for today under D43, including beyond the first picker page. For flute alone, a combined queue containing flute is ineligible. If there is no match, offer Start New Queue. Opening never allocates work. |
| Explicit picker selection, Latest, history reopen or return to single | Resolve a live definition by UUID, including beyond the first page. Update the user’s selection. Reopening never rewrites the definition or allocates work. |
| Change instruments | Update only this queue’s JSON row in `practice_selection`. Preserve the other locally known choices under D39–D40. Never save an inferred default on render. Changing Current Repertoire leaves every Practice selection and override intact under D25. Read the pin for the active repertoire. Never move a pin or an existing draft. |
| Add More | Add only the requested work to the reviewed source windows under the [same-date destination rules](../../../src/lib/services/practice-queue.ts#L159-L172). Explicit additions can exceed the original budget. Preserve prior removals and same-day repeat protections. |
| Add to Review | Apply D27 by looking up the edited repertoire ID in the query’s sources. All queries use the same lookup, regardless of source count. Resolve the [default window for that date](../../../src/lib/services/practice-queue.ts#L159-L172) and [recheck the displayed destination](../../../src/components/repertoire/RepertoireToolbar.tsx#L261-L334) before writing. Preserve the manual-add rules. |
| Refresh | Re-execute only the active query for both individual and combined queues. Replace the [current combined rebuild](../../../src/routes/practice/CombinedPractice.tsx#L438-L478) with a read. Preserve assignments, drafts, completions and budget. |
| Delete saved queue | Set `deleted_at` on the reviewed UUID. If it is still selected locally, clear only the matching `queue_id` in the same local operation. Leave other selections, assignments, drafts and overlapping definitions intact. Never invoke the [existing whole-window deletion](../../../src/lib/goals/queue-deletion.ts#L120-L159) for this command. |
| Remove tunes | [Set `active = 0` only on the reviewed entries](../../../src/lib/goals/queue-deletion.ts#L207-L227) in their exact windows. Remove the [creation-time comparison](../../../src/lib/goals/queue-deletion.ts#L27-L43) under D44. Keep exact owner, repertoire, window boundaries, date, zone and conflict checks. Recheck selected active IDs, entry contents and their drafts inside the transaction. Require fresh review if any changed. Keep existing confirmation for discarding reviewed drafts. Preserve saved definitions, repertoire membership, pins, notes, schedules and submitted history. Re-evaluate affected queries without refilling. Apply D32 when a pin remains. |
| Rate, Practice Again, Submit | Before staging a first rating, [ensure the assignment exists](#pins). Keep the exact user, repertoire, tune and queue-entry identity through staging, retry and submission. Check the [actual batch against reviewable ratings](../../../src/routes/practice/CombinedPractice.tsx#L379-L406). Never submit a hidden, unreviewed evaluation because another query overlaps. |

### Start cases

- **Existing assignments.** If a combined Start assigned four flute tunes, a flute-only Start for the same day and exact window reuses those four entries without topping up to a goal minimum.
- **Mixed sources.** Keep per-goal limits and characterize today’s [combined selection](../../../src/lib/goals/combined-queue.ts#L76-L134) without pins. With disjoint due tunes, equal priority, sufficient candidates and no drafts or completions, the current ten-tune round-robin can pick five existing flute tunes and add five banjo tunes. Different priorities can change that split. D45 leaves the algorithm with the triager. Verify separately that the query includes all matching assignments.
- **Explicit restart.** Under D50, [reuse a removed entry](../../../src/lib/goals/queue.ts#L742-L772) if it qualifies again. Preserve completed work and draft protections.

**Empty saved queues.** Load, sync and Refresh resolve the saved UUID and its sources even if the first Start found nothing or the musician removed the last tune. After the required data arrives, display zero matches. Never infer permission to run triage from an empty result. Explicit Add More or Add to Review can add work. Matching assignments or eligible pins can appear later under the normal query rules.

**Mistaken creation.** If the musician chose Start while looking for an existing queue ([issue #1008](https://github.com/sboagy/tunetrees/issues/1008)), Delete saved queue removes the unwanted picker entry under D21. Other queries can still show its assignments. To remove unwanted assignments, review and use Remove tunes while the queue is open. Explain the effect on overlapping queries and preserve the existing draft safeguards. Update the [old deletion instructions](../../user/practice-workflows.md#L85-L91) for this distinction. No combined delete-and-undo command is planned.

Keep [command recovery](../../../src/lib/goals/queue-commands.ts#L41-L64) for partial multi-instrument writes and failed persistence. Retry saving the actual result without rerunning allocation or submitting twice. Neither a failed definition write nor a view switch may discard successful assignments or pending work.

For example, when editing banjo with a flute-only queue selected, show the destination before writing, such as **Add to Review · Banjo · Dec 29**. Never add banjo to the flute definition. Offer **Open queue** if a saved query matches the destination. Use the picker if several match. If banjo has no window, retain **Start New Queue and Add to Review**. That explicit creation selects the new queue under D8. A pending download alone does not establish that a window is missing.

### Pins

**The query decides membership.** Pin and Unpin write only `practice_pin`. Apply the same read to the picker preview, grid, flashcards and progress counts. React to a synchronized pin or change in latest window without writing back. No pin processor, stored union or special assignment reason is needed.

**Latest is relative to each repertoire.** A December 29 banjo window still gets new pins on December 31 if it remains the latest banjo window. Once a newer banjo window exists, extra banjo pins move there. Older assignments stay in place. A combined queue can have the latest banjo window and an older flute window. Only banjo gains pin-only results. With no valid window, retain the pin until a window exists. Never create a queue just to show a pin.

**Belltable example.** Belltable is pinned on banjo and assigned on harmonica. The query returns both instrument results. A grouped view can show one tune. Selecting harmonica shows its own pin state and leaves banjo pinned. Both layouts under [issue #1110](https://github.com/sboagy/tunetrees/issues/1110) can use these results.

**Same-date eligibility (D49).** Reuse the [manual addition rule](../../../src/lib/goals/queue.ts#L339-L344) in the query. For a pin-only candidate, check the same owner, repertoire and tune on the same saved practice date at a [different normalized UTC start](../../../src/lib/goals/queue.ts#L430-L441). If that other window has an [active entry, completion or attached transient data](../../../src/lib/goals/queue.ts#L485-L494), suppress the extra result before grouping or counting. An actual assignment in the target window always keeps its own status. Recompute when assignments, drafts or windows change.

**First rating.** In individual and combined practice, recheck the selected instrument, window and existing entry at the time of the rating. Follow the [existing alternative-instrument flow](../../../src/routes/practice/CombinedPractice.tsx#L287-L355) to create or reuse the exact assignment, then [stage against its ID](../../../src/lib/goals/staging.ts#L26-L46). Preserve same-date, repeat and draft protections. If the destination changed or a sibling prevents the write, report it without silently redirecting the rating. If staging fails after creation, retry against that entry. The assignment now keeps the tune in the window even after unpinning.

**Removal and submission.** Pin-only results offer Unpin. Removing a pinned assignment in the latest window leaves a pin-only result when eligible under D49. In an older window the removed assignment disappears. Preserve submitted events, require the existing draft confirmation for removal and keep Practice Again explicit. Deduplicate against submitted assignments before filtering, so a hidden submitted row cannot reappear as a pin-only row.

## Receiving changes while Practice is open

The report in [issue #1109](https://github.com/sboagy/tunetrees/issues/1109) is consistent with the phone receiving every assignment but reopening flute. The [browser-local history](../../../src/lib/utils/combined-queue-storage.ts#L113-L168) and [one-time restore](../../../src/routes/practice.tsx#L534-L566) make this possible. Verify the failing layer before claiming the fix.

1. Read cached SQLite immediately under current startup rules. Observe local writes, account/database identity, `remoteSyncDownCompletionVersion()`, source readiness and release of busy guards. Re-read the winning selection and definition together. Reject stale async completions.
2. Look up the exact UUID for the current owner outside the paged picker. Resolve participants only for a live definition. The selection, definition, assignments, pins and drafts may arrive separately. While waiting, keep the last usable view or the existing loading state. Never publish a flute-only reconstruction. A [scoped pull](../../../src/lib/auth/TTAuthProvider.tsx#L2399-L2415), held table or failed page cannot prove deletion. Use [existing completion evidence](../../../src/lib/sync/practice-sync-status.ts#L20-L57). For a cleared selection, a confirmed tombstone or confirmed unavailability, show the existing valid fallback or no queue. Never write back a fallback or resurrect a deleted UUID. Recheck later arrivals.
3. Wait for staging, unsaved edits, Submit, removal or retryable save failures to settle before disruptive switches. Then read the latest winner again. A durably staged rating alone does not block switching. No additional dialog or preference.
4. Apply the result in a Solid batch to the picker, preview, grid, flashcards, progress, controls, history and Repertoire toolbar. Apply a changed UUID even if the sources and visible rows match. Resolve Practice participants from the definition even when Current Repertoire differs. Never redirect an unrelated editor. [Rebind controllers](../../../src/routes/practice/CombinedPractice.tsx#L85-L134) only when sources change. Preserve focus, and update pin indicators and choices even when the queue ID is unchanged.
5. Split [display from save](../../../src/routes/practice/usePracticeQueueDate.ts#L92-L173). Remove [autosave of the derived list](../../../src/routes/practice/CombinedPractice.tsx#L153-L194). Mount, offline reload, remote apply, fallback, preview promotion, future-date browsing and presentation filters must never create competing writes.

**Delivery timing.** D8 applies once oosync has delivered the required data and editing is safe. A device can display its previous selection until then. The normal periodic download interval is about two minutes. Offline or busy devices can wait longer. [Configured Realtime](../../../src/lib/auth/TTAuthProvider.tsx#L1219-L1222) can deliver changes sooner. The [earlier foreground and reconnect proposal on PR #1108](https://github.com/sboagy/tunetrees/pull/1108#issuecomment-8244871276) is separate from reactive display. Keep the existing sync triggers and measure delivery and rendering separately.

## Implementation sequence

Each step has a check before the next. Begin with steps 1 and 2 and the issue #1110 trial. Work on the [oosync dependency](#selection-upload-order) can proceed separately.

Keep one read path for the picker, grid and flashcards. In `src/lib/services/practice-queue.ts`, resolve the saved definition into exact source windows. In `src/lib/db/queries/practice.ts`, combine each source’s assignments and pins before presenting results. In `src/lib/goals/combined-queue.ts`, keep the logic that decides which assignments to create separate from the read that returns one result per tune and repertoire. Grouping belongs to the view. The [per-instrument controller](../../../src/routes/practice/useInstrumentQueue.ts) continues to own evaluation and Submit actions.

At the route boundary, let [usePracticeQueueDate](../../../src/routes/practice/usePracticeQueueDate.ts#L92-L173) and [Practice](../../../src/routes/practice.tsx#L480-L566) resolve one selected queue ID. [CombinedPractice](../../../src/routes/practice/CombinedPractice.tsx#L143-L213) consumes that result and issues explicit commands. No second stored plan or independent startup selection should compete with it.

1. **Reproduce and characterize.** Add isolated tests for the flute-only report, exact window resolution, delayed participants and pending ratings. Supply known assignments for overlapping queries, later additions and shared tunes. Verify the returned entry IDs independently of the allocation algorithm.
2. **Establish the query boundary.** Separate read-only template resolution from [combined creation](../../../src/lib/goals/combined-queue.ts#L227-L311). Reuse per-source reads and entry-specific draft access. Verify D30–D33, D46–D47 and D49 in both individual and combined queries. Use those results for the [issue #1110 experiment](#multi-instrument-ui-experiment) before committing to a chooser layout. Verify deterministic ordering, independent UUIDv7 lifecycles, input validation, stable handoff and zero writes on read. Keep `pinned-tunes` and new picker controls out of this first delivery.
3. **Expand storage after approval.** Use [D41](#local-database-upgrade) for local installation. Audit all three new tables against the [rebuild policy](../../../src/lib/db/upgrade-policy.ts#L5-L86). Only mark a table redownloadable after verifying tracked writes, complete owner restore and recovery of tombstones where applicable. Unproven tables stay protected. Follow [schema promotion](../schema-promotion.md) and the [oosync workflow](../oosync-workflow.md#incremental-delivery-rollout). Add owner-only RLS, repertoire authorization, restricted Worker grants, normal log triggers and forward snapshot capture. The [original installer](../../../supabase/migrations/20261214183000_incremental_delivery.sql#L10) is guarded. Preserve existing histories and checkpoints. References cannot grant access to another musician's data. A missing local catalog parent must not block unrelated sync.
4. **Wire and verify replication.** Before finalizing the D29 contract for the first release, measure a snapshot with several years of synthetic definitions and tombstones. Compare initial download, unchanged sync and one changed queue. Record bytes, page count and time including local application. The picker limit does not bound transfer. oosync stores the strategy in each checkpoint and refuses a changed contract without reconciliation. Bring evidence of any unacceptable cost back before changing strategy. Set keys, scope, push rules, snapshot strategies and view categories in [codegen configuration](../../../oosync.codegen.config.json). Regenerate contracts. Test the [cross-batch upload case](#selection-upload-order) with the generated contracts in both directions. Use normal oosync ordering without extra retries. Update [restore](../../../scripts/lib/incremental-restore.mjs#L32-L46), [grant verification](../../../scripts/lib/worker-grant.sql#L49-L75), [profile bootstrap](../../../src/lib/sync/profile-bootstrap.ts#L60-L75), scoped refresh and recovery coverage. Verify a fresh installation and the coordinated reset, tracking triggers, independent late uploads, pin deletions, account isolation and interrupted baselines. Keep [upgrade safeguards](../database-upgrades.md) intact.
5. **Connect local commands and reactive reads.** Implement definition and selection writes, instrument preferences and pins. Route starter onboarding through Start. First ratings only create or reuse assignments under D42. Replace storage-event dependencies in both tabs. Test all commands above, including retry and late completion.
6. **[Clean up the old queue implementation](#cleanup-and-removal-of-legacy-queue-paths).** Remove superseded paths as each replacement lands. Check the integrated result before release rehearsal.
7. **Rehearse cutover and handoff.** Complete the migration checks and two-device matrix below before release. Use the [design-system acceptance checks](../../design/tunetrees-design-system.md) and [routine quality gate](../../../AGENTS.md). Ask separately before changing a passing test, starting services or executing E2E.

### Multi-instrument UI experiment

During Practice UI work, try the [issue #1110 proposals](https://github.com/sboagy/tunetrees/issues/1110#issuecomment-8297780296) with the same queue on a phone and a laptop. Compare one row per tune and instrument with one row per tune showing labeled, colored instrument initials. Make membership, pin and rating status understandable without relying on color alone.

Use Belltable to test the choice. Submit flute, leave banjo unfinished and pin harmonica without an assignment. Hide submitted work. Can the musician identify what remains, rate the intended instrument and resume on the other device without disturbing another rating? Replace the [current group-wide completion check](../../../src/routes/practice/CombinedPractice.tsx#L540-L573) in either layout.

Review the trial with the musician before choosing what to ship. There is no commitment to maintain two modes. If a grouped view filters out a remembered instrument, show an eligible one without overwriting the preference. If separate rows eliminate the chooser, revisit D38–D40 before retaining chooser-specific storage. The selected queue UUID remains independent of layout.

## Cleanup and removal of legacy queue paths

The release candidate must have one way to select a queue, one way to read its assignments and one destination rule for Add to Review. Isolate all reads of retired Practice keys in the one-time Mac import. Keep the importer out of routine startup and recovery.

### Before release rehearsal

1. **Trace the callers.** Search for the [legacy preference keys](#one-time-migration-and-deployment) and the functions that use them. Check the picker, grid, flashcards, Repertoire toolbar, queue commands, recovery and [test API](../../../src/test/test-api.ts#L139). Move callers to the same UUID selection and query reads as the app. Keep D27’s destination lookup separate from the active Practice selection.
2. **Remove competing state.** Retire runtime reads and writes in [queue-date storage](../../../src/lib/utils/queue-date-storage.ts) and [combined storage](../../../src/lib/utils/combined-queue-storage.ts), including empty-window markers, per-repertoire selection, saved tune lists, short names and their storage listeners. Replace [local pins](../../../src/lib/goals/practice-pins.ts) and the [local Start default](../../../src/routes/practice.tsx#L601-L682). Remove obsolete fallback writes, effects, signals, imports and unused helpers once their callers move.
3. **Remove the second selection pass.** Eliminate the persisted `TunePlan`, [derived-list autosave](../../../src/routes/practice/CombinedPractice.tsx#L153-L194) and Refresh rebuild. Evaluate [existing allocation logic](../../../src/lib/goals/combined-queue.ts#L76-L134) only for use by the triager. No second allocation pass belongs in the view. Remove pin-specific candidate injection, priority tiers and bucket overrides from [individual triage](../../../src/lib/goals/queue.ts#L365-L383) and [combined triage](../../../src/lib/goals/combined-queue.ts#L64-L74). Reads and Refresh must never invoke allocation. Keep entry-specific rating, Submit, recovery and explicit addition safeguards. Remove history trimming and any delete-on-overflow path. Verify Delete saved queue issues an update and cannot invoke whole-window deletion.
4. **Retire obsolete commands and callers.**
   - Replace [`handleQueueReset`](../../../src/routes/practice/usePracticeSubmit.ts#L409-L435), its route callbacks and the [combined rebuild](../../../src/routes/practice/CombinedPractice.tsx#L438-L488) with a read-only Refresh. Retire the individual and combined `refresh` actions. Preserve Add More. Remove [`deactivateRemovedRows`](../../../src/lib/goals/queue.ts#L298-L318) and its shared call once no path replaces unplayed assignments.
   - Replace the [whole-window deletion flow](../../../src/routes/practice.tsx#L444-L460) with D21. Remove the [`delete` action](../../../src/lib/goals/queue.ts#L669-L685), `reviewQueueDeletion`, `deleteReviewedQueue` and `forgetQueue`. Keep [`reviewEntryRemoval` and `removeReviewedEntries`](../../../src/lib/goals/queue-deletion.ts#L169-L226), including entry and draft revalidation.
   - Replace marker-based [visibility](../../../src/lib/services/practice-queue.ts#L108-L116), [`reopening`](../../../src/lib/goals/queue.ts#L484-L497) and [`checkDestination`](../../../src/lib/goals/combined-queue.ts#L185-L202) with saved source and assignment checks. Keep exact destination checks for writes to empty sources. Drop the marker from [`reviewWindow`](../../../src/lib/goals/queue-deletion.ts#L79-L88). Retire `readEmptyWindows`, `recordQueueResult` and [`recordSavedWindow`](../../../src/lib/goals/queue-commands.ts#L41-L55) including their retry callers. Preserve save recovery and serialization.
5. **Check the surrounding workflow.** Remove obsolete device-only messages, mocks and fixture setup after replacing any coverage that depends on them. Update the [musician guide](../../user/practice-workflows.md), architecture and sync reference. Preserve behavioral coverage and obtain approval before changing passing tests. Keep Current Repertoire for Catalog and Repertoire, local presentation preferences and unrelated storage listeners.

**Exit check.** Repeat the caller and key search. Account for each remaining hit in the review, including migration fixtures and intentional app-level preferences. Verify [the cleanup scenario](#verification-in-sqlite-wasm-and-on-devices) against both a profile with stale browser preferences and a clean profile. Block release if normal operation still depends on old Practice storage or can publish a second selection.

### After the coordinated upgrade

Once the Mac transfer, fresh download and rollback checks succeed and old clients have retired, remove temporary import entry points and compatibility code from the shipped app. Follow the [expand/contract rules](../../../AGENTS.md#L108-L114) for any later database cleanup. Keep historical migrations intact. This phase authorizes no deletion of browser keys, database rows, drafts, outbox entries or backups. It requires no reset.

## One-time migration and deployment

**One active musician. The Mac is authoritative for legacy preferences.** Supabase retains the practice assignments, repertoire, schedules, evaluations and submitted events already synchronized. No device-priority rule survives cutover.

1. Pause edits. Preserve the Mac’s legacy preferences for the one-time transfer through approved application access before replacing any local database. No Android or Linux preference inventory, merge or automatic startup import. Before any manual reset, sync or otherwise preserve pending evaluations and unrelated unsent work. If work is at risk, leave that device untouched.
2. Deploy the additive server migration and enable change capture. Backfill one individual definition with a fresh UUIDv7 per active owner/repertoire/normalized UTC window from Supabase. Include completed windows. Preserve the historical window creation time for backfilled definitions. Never sort imported history by the time a migration generated its UUID. Use [existing metadata and creation rules](../../../src/lib/services/practice-queue.ts#L30-L76), including inactive rows needed to identify a window. This one-time grouping preserves the old picker’s individual history. Do not repeat it for new or late-arriving assignments or generate individual definitions from the Mac’s combined queries. Keep the generated IDs for mapping the Mac’s active selection. Resume with those IDs if interrupted. Verify existing assignments, drafts, practice history and schedules remain unchanged.
3. Deploy the compatible Worker, then the PWA. Apply [D41](#local-database-upgrade) on the Mac first. Use [Force Clean Local Reset](../../reference/sync.md#recovering-a-stale-or-incompatible-replica) in a running app or the [existing recovery screen](../database-upgrades.md#explicit-discard-from-blocked-startup) if startup is blocked. Both replace the database and outbox. Proceed only after step 1. Verify cached old apps during overlap and check for missing definitions after cutover. Keep a compatible Worker during rollback because older Workers reject unfamiliar tracked tables.
4. Transfer the Mac preferences once through normal local writes and sync. Assign each imported combined definition its own UUIDv7. Reuse the original import IDs and timestamps on retry. The [old combined format](../../../src/lib/utils/combined-queue-storage.ts#L113-L135) has no independent queue creation timestamp. Where the original time is unknown, a source-window timestamp is a possible estimate. Preserve the original Mac data. Import explicit instrument choices into `practice_selection` using the mapped UUID for each queue. Verify the selected definition, exact windows, participating repertoires and instrument choices. Report unresolved references or failed writes. Expect historical combined results to include all matching assignments under D22. No per-list comparison or reconstruction of former subsets is required.
5. Verify the Mac import on the server and in a fresh download before moving the other devices to the same release using the chosen path. Keep all [upgrade safeguards](../database-upgrades.md) enabled. No automatic reset or deletion of browser keys.

| Mac source | Destination |
| --- | --- |
| `TT_QUEUE_SELECTION`, `tunetrees:selectedRepertoire`, `TT_COMBINED_LIMIT` | If individual practice is active, map the Mac’s selected repertoire and exact window to one backfilled queue UUID. Otherwise use the active combined UUID. Preserve the Start default and original local preferences. No per-repertoire selection rows. |
| `TT_COMBINED_QUEUES` | Import all available definitions (the legacy browser kept up to 20) with participants, choices, budgets and active selection by imported UUID. Omit the old automatically selected tune list and its order. |
| `TT_PRACTICE_PINS`, `TT_INSTRUMENT_SHORT_NAME` | Import each [legacy tune ID](../../../src/lib/goals/practice-pins.ts#L1-L14) with its owner and repertoire. Leave `pinned_at` null where no original pin date exists. Transfer repertoire short names. Leave missing initials and colors unset and infer them under D23. Import must not create assignments. |
| `TT_EMPTY_WINDOWS`, `TT_EMPTY_QUEUE_WINDOW` | Ignore legacy marker-only windows. Never promote one into the shared selection. |

Keep Show Submitted, flashcard mode and fields, grid layout, tune-set filters, focus and navigation separate from membership. Leave sync bookkeeping, media caches and YouTube markers alone.

## Verification in SQLite WASM and on devices

**Planning check.** The original four SQL examples passed 11 assertions in isolated SQLite WASM with synthetic inputs. The revised `unfinished-window` example separately passed six visibility checks and one assignment retention check for D47. Migration, application behavior, sync and presentation still require implementation tests.

**Use a new test database.** The app's live database is a SQLite WASM instance backed by a per-account IndexedDB image. A shell SQLite client cannot directly query that running instance. The tests below need no access to the musician's browser profile.

- For isolated tests, use [getTestSqlite](../../../tests/lib/db/sqlite-wasm-test-utils.ts#L13-L25) and create a fresh in-memory WASM database for each case. Follow [combined-practice.test.tsx](../../../tests/lib/db/combined-practice.test.tsx#L99-L130) to apply the configured SQLite migrations, wrap the adapter in Drizzle, initialize views, seed synthetic owners and repertoires and close the database. Call the production query functions. Assert IDs, ordering and outbox changes.
- For reload tests, reopen an exported **test** image in a new WASM instance. For handoff, use independent desktop and phone-sized browser contexts with separate storage, synthetic accounts and the actual Worker. Observe each via the app's test interface and UI. A second read of one database cannot establish cross-device sync.
- For issue #1109, start B on flute with no saved combined state. Compare per-instrument assignments, active key, definition, raw result and visible rows. Deliver flute first and the other instruments later. Repeat cold and already open, with filters off and on. Require all participants without switching instruments, reloading or echoing a shortened definition.

| Scenario | Required evidence |
| --- | --- |
| Local upgrade (D41) | With a staged evaluation, populated `goal_user_settings` and an unsent edit, verify an unsafe rebuild is blocked and data survives cancellation. Separately rehearse reset and download with recoverable synthetic data. Check views, triggers, assignments, drafts, history, schedules, repertoire, selections and pins after reopen. Test the next rebuild with each new table populated and its protection checks intact. |
| Cleanup | Give one test profile stale, conflicting Practice keys and another none. Use the same synced UUID, assignments, pins and drafts. Reopen offline from a completed sync, reconnect, Refresh and switch devices. Verify identical results, no reads or writes of retired keys outside import, no selection echo or triage, and unchanged drafts, history and schedules. Verify unrelated writes remain queued until acknowledged. Exercise Add to Review separately and confirm both profiles offer the same destination. |
| Combined creation | Start flute, banjo and harmonica together. Verify exactly one new definition and one picker entry on both devices. Rate the first tune in a previously empty source. Verify the assignment and draft sync without another definition. A flute-only Start can reuse the flute assignments. |
| Queue identity | Create identical queues for today offline on two devices. After sync, verify both UUIDs and shared assignments. Select the smaller UUID explicitly. Open Today must select the greater UUID on either device regardless of arrival order. Retry without creating a third queue. Soft-delete the greater UUID and verify Open Today opens the survivor with drafts and history intact. Recreate the deleted query and verify a new UUID. |
| Repertoire switch | Select a flute-only queue, change Current Repertoire to banjo, visit Catalog and return to Practice. Verify Catalog targets banjo, the flute UUID and drafts survive locally and after sync, and no Practice selection write occurs. Repeat with a combined query. Verify the app toolbar selector stays visible in the same position across tabs. |
| Add to Review | Test a banjo source with and without assignments, a query that excludes banjo, and multiple windows on one date. Verify the displayed destination matches the write. A changed destination requires fresh review. Check the no-window action and verify only explicit creation or opening changes the selection. |
| Earlier assignment arrives (D44) | With identical January 2 boundaries, open a combined queue whose earliest flute entry was generated at 9 AM. Sync an offline flute entry generated at 8 AM. Verify the open view updates and the same UUID reopens with both entries, unchanged queue creation time and the original draft on its own entry. Review removal of the 9 AM entry before the 8 AM entry arrives. Confirm only the reviewed entry is removed. Changed ratings, selected entries, window ends or time zones must still invalidate review. |
| Daily and retained | Both directions, same-date siblings beyond page one, normalized offsets and microseconds, DST, overnight reload, older manual choice, Latest, preview and fallback. No scheduling or timestamps change on read. |
| Shared tunes | Verify the 10 → 15 example, 16 assignments for 15 tunes, independent ratings and no duplicate events. Submit flute while banjo remains unfinished. Verify both source results remain intact. With Show Submitted off, keep banjo visible and actionable in the grid and flashcards. Progress must reflect the remaining work. Verify `unfinished-window` returns banjo alone, both instruments when flute has a pending repeat, and zero once both are submitted without pending ratings. A note alone cannot restore a submitted result. Submit only the reviewed ratings. |
| Onboarding | Complete starter setup with matching template tunes. Verify one selected definition and the same assignment IDs after save retry, reload and download on another signed-in device. Cover zero eligible assignments, setup skipped and no template matches separately. |
| Start cases | Verify reuse of the four flute entries and the mixed-source fixture above. Change relative priorities and verify the displayed result includes every matching assignment. Verify a still-due removed entry can return under its original ID on an explicit D50 restart. Reopen the saved empty queue separately and verify no refill. |
| Triage | Independent repertoire Starts preserve goal minimums, maximums, Unlimited and top-up rules. After Add More, verify only the requested additions. Refresh individual and combined queues and assert zero writes and zero triage calls. |
| Soft deletion | Delete the flute definition. Check both replicas and the server retain its UUID, parameters and deletion time. The picker and fallback exclude it. Preserve drafts, assignments and combined results. Remove one assignment separately and verify the same entry ID remains inactive without refill or history loss. |
| Cross-batch upload (oosync issue #120) | Offline, create and select X, choose an instrument, queue 101 distinct practice records, then soft-delete X and clear the selection. Sync to a server that never saw X. Verify the choice cannot precede its parent, unrelated writes commit, the outbox drains and X stays hidden. Repeat across a restart. |
| Offline selection | Create and select a queue offline, then sync and reopen on the other device. Verify the parent precedes the reference. Separately, delete X on the Mac while an offline phone selects X. Upload that selection alongside unrelated ratings and practice records. Verify they sync, X stays hidden and fallback writes nothing. Confirm another owner’s UUID is rejected. |
| Clear and restore | Explicitly clear the selection. Verify the same user row, null queue ID and unchanged Start default after sync and reload. A delayed deletion for X must not clear a selection of Y. |
| Sync delivery | With Realtime off, observe an already-open device, foreground return and reconnect. Record time to download separately from time to render. After safe delivery require a reactive update without another sync, reload or tab switch. Record the step 4 snapshot measurements before release. |
| Retained history | With more than 20 live queues and interleaved tombstones, verify the first page contains the newest 20 by creation time, including a timestamp tie and backfilled queues. Resolve an older selection after reload, offline use and a fresh download. Verify no trimming, accidental recreation or writes on paging. Measure snapshot size and handoff time with several years of history. |
| Stale open | On the Mac change Belltable’s instrument to harmonica. Open the same queue on an offline phone still showing flute. Verify only the selection is queued for upload, the picker order stays fixed, and both devices show harmonica after sync. Repeat after a remote soft deletion and verify the phone cannot resurrect the queue. |
| Instrument choice | Choose harmonica for Belltable in queue A without rating it. Switch to B and choose flute for Belltable. Reopen both queues on the other device and verify their independent choices. Clearing the current selection preserves both. Verify no definition, assignment, pin or draft changes. |
| Offline choice conflict | On two offline devices, change different instrument dropdowns in the same queue. After sync, accept one winning JSON map. Verify the musician can reselect an instrument, both devices converge, and the current selection, pins, exact draft entry IDs, submitted history and schedules are unchanged. |
| Pins and triage | With identical candidates, pin changes leave automatic selection, ordering and budget unchanged. Pin in Repertoire without switching tabs. Verify the date, offline sync, removal and re-pin. Compare a ten-assignment result with two overlapping pins and one extra pin. Expect eleven results. |
| Latest window per repertoire | Retain a latest queue across midnight. Add a pin, then sync a newer window. Only the latest window gains the extra result. Exercise a saved empty window, same-date siblings and a combined query with one current and one older source. |
| Same-date pins (D49) | Two queries sharing an exact window both show the same eligible pin. With different starts on the same date, test active, completed and draft-bearing entries in the other window. Exclude only the blocked pin-only copy. Keep the pin and original work. Check different dates and repertoires, a real target assignment and a blocking entry arriving between display and rating. Never move or duplicate an evaluation. |
| Pin lifecycle | Switch Belltable from banjo to harmonica without moving the pin. Verify Unpin on a pin-only tune, Remove tunes on an assigned pin and Unpin after first rating. Exercise failed staging and retry. Check one exact assignment, preserved drafts and history, Show Submitted off after Submit, and an explicit pending repeat. |
| Instruments and empty results | Start empty and separately remove the last assignment. Reopen after restart and sync with no marker and with a stale marker. Assert zero triage calls, no revived removals and a working explicit addition. Test all submitted, delete and recreate. Retain flute with zero entries, then rate through flute on B. Verify exact draft on A. Reopen saved individual and combined queries at zero matches. Test short-name clearing, inferred initials and colors on both devices, explicit overrides and accessible fallback. |
| Recovery and contention | Stale local preference, held draft, failed save, partial Add More, two switches during Submit, competing offline selections, delayed uploads, same-session choice updates, user switch and no receive-triggered outbox entries. |
| Cutover | Migrate a legacy subset over a larger set of assignments. Verify every matching assignment appears with instrument choices, drafts and submissions intact. Retry the import and verify stable UUIDs and the selected queue. Exercise malformed input, pending outbox, old/new overlap, grants, restore, cross-account rejection, anonymous operation and rollback. |

The [existing replacement test](../../../tests/components/combined-queue-navigation.test.tsx#L167-L173) changes only `createdAt` and expects reopening to fail. D44 rules out that inference. Obtain approval before changing the expectation and retain rejection coverage for genuinely incompatible window metadata.

Existing passing tests for [final removal](../../../tests/lib/db/practice-queue-features.test.tsx#L277-L294), [empty-window navigation](../../../tests/routes/practice/queue-selection-ownership.test.ts#L131-L146) and [retained empty queues](../../../src/lib/goals/queue.test.ts#L1051-L1066) explicitly assume old behavior. Review affected expectations before editing. Preserve coverage of failed-save retry, date bounds, identity, account isolation and pending work.

## Proposed Follow-up Issues

These are separate design or implementation candidates. They do not block the first release except where an unresolved migration would lose data.

### Explore a shared Practice Triage budget

A musician may have time for ten tunes today. With Recall set to 3–5 reviews per repertoire, starting three repertoires independently can already produce 9–15 Recall assignments before Learn, Fluency, Polish or Session contribute anything. A combined Start count cannot coordinate those separate decisions.

Investigate whether a **Practice Triage** panel should give the musician one overall budget and whether the Shared Practice Calendar belongs there. Coordinate with [issue #959](https://github.com/sboagy/tunetrees/issues/959) on calendar behavior. Keep individual due-date calculation separate from deciding which work fits today.

Compare today's limits against two alternatives. One gives goals unlimited maximums by default and lets the ScheduledTuneTriager distribute the budget. The other keeps goal-specific guidance, such as a cap on new material or a preference for Recall, with an explicit rule when competing minimums exceed available capacity.

Include the case where one repertoire already has assignments and another needs new work. Work through independent and combined Starts in both orders, a tune shared by two instruments, extra pins outside the budget, a retained queue spanning days and explicit Add More. Decide what counts as one unit, when it counts, and how to avoid charging twice for overlapping queries. Show the resulting assignments for each alternative and recommend the simplest policy that respects the musician's priorities. Preserve explicit additions, pending evaluations, completed work and history. A documented recommendation is enough for this investigation.

### Offer a saved unfinished queue

Prototype a picker option for the D47 query. Verify that unfinished work reopens across devices, a pending repeat stays reachable and an empty result does not delete the saved query.

### Explore pinned repertoire browsing

Evaluate `pinned-tunes` across selected instruments. Distinguish tunes already assigned from those needing an explicit Add to Review destination. Decide whether a dedicated browser adds value over a Repertoire filter.

### Consider an optional queue choice after a repertoire switch

If changing Current Repertoire causes confusion in practice, evaluate offering to open a matching queue when the selected query excludes the new repertoire. Reuse the D27 destination lookup. Dismissing the offer would leave Practice alone. Defer any prompt until the workflow shows a need for it. Keep the toolbar placement in D26.

### Browse older practice queues

Consider **More…** below the initial 20 live entries. Continue in the same stable order, preserve the active selection and make older queues accessible without allocating work. Retained history may inform future triage research. This plan leaves the ScheduledTuneTriager’s inputs unchanged.

### Evaluate reusable query variants

Explore a continuously following `latest-window` and user-defined names for distinguishing queues in the picker. D24 already permits multiple queries with identical parameters. Leave arbitrary SQL, a graphical editor and a general query migration framework outside the first release.

## Decision history

<details>
<summary>Earlier proposals and responses for the agreed decisions</summary>

These discussions record how the [agreed decisions](#agreed-design-decisions) evolved. Some original proposals were superseded.

### Q1

Resolved in D13.

**Should a combined queue include all assignments already present in its source windows?**

Three windows of twenty distinct tunes already contain sixty assignments before the musician requests a budget of ten.

**Recommendation** — Show all sixty and make no additional automatic picks. The budget applies to new work.

**Tradeoff** — Showing only ten would require a rule for choosing the subset and deciding which later additions enter it.

```text
<response>
Agreed, but this should reference [Practice Triage Budget](#explore-a-shared-practice-triage-budget) I think?
</response>
```

### Q2

Resolved in D22.

**How should we handle a Mac list that a live query cannot reproduce exactly?**

A saved ten-tune subset may expand to sixty, or the same tunes may reopen in a different order.

**Recommendation** — Compare each list before switching. Transfer exact matches and preserve the original data for review wherever results differ.

**Tradeoff** — Accepting differences simplifies migration but changes the musician’s saved lists. Preserving every subset exactly requires additional membership or ordering data.

```text
<response>
Agreed.  Are we comfortable allowing historical combined queues to reflect all their matching assignments under the new model?  Yes.
</response>
```

### Q3

Resolved in D14.

**How should tunes from different instruments be ordered?**

Each source has its own order. A shared tune may appear at different positions in two sources.

**Recommendation** — Interleave sources by their existing positions, break ties by saved instrument order and stable entry ID, and show each tune at its first occurrence.

**Tradeoff** — Grouping by instrument keeps each source together. Strictly appending every new tune across instruments requires a shared ordering rule or stored positions.

```text
<response>
Agreed.  I think it's just important to have some stable sort, and the user can sort in the grid as well.
</response>
```

### Q4

Resolved in D3, D18 and D30–D33. The pin-only contribution comes from the query. The original assignment-on-pin proposal below is superseded.

**When should pinning a tune add it to an open queue?**

Practice and Repertoire can be showing different contexts. A pin can also arrive from a device viewing a different date.

**Recommendation** — On a deliberate pin in either tab, add once only when the reviewed destination is unambiguous and eligible. Allow this explicit addition beyond the budget. Keep existing automatic pin limits. Receiving a pin only refreshes state.

**Tradeoff** — Applying pins only during the next triage avoids ambiguous writes but delays inclusion. Letting automatic pins exceed the combined budget can increase the workload beyond the requested count.

```text
<response>
Agreed I think.  A pin is a pin.  It only affects the practice view, not the repertoire view, except that in the repertoire view the user can "pin" a tune, which would immediately make it appear in the practice tab (though obviously pinning a tune in the repertoire tab should NOT cause the practice tab to come to front!).  In the practice tab a user can also pin a tune, which just ensures that tune will appear regardless of scheduling.  Note a pinned tune can also be a scheduled tune, in which case it's kind of a no-op.  A user can also unpin a tune in the practice tab, in which case it should pretty immediately disappear from the view IF it's not also scheduled.  Thus the user, if they wanted to re-pin that un-pinned and unscheduled tune, would have to go back to the repertoire tab and re-pin the tune, that's fine.
</response>
```

### Q5

Resolved in D19 and D32. Unpin leaves all assignments intact.

**Should unpinning also remove an assignment?**

A tune may already have been due, added manually, rated or submitted before the pin changed.

**Recommendation** — Remove the preference only. Use the existing reviewed removal action for an assignment.

**Tradeoff** — Automatic removal would need reliable evidence that the pin alone created the assignment and safeguards for drafts and completed work.

```text
<response>
Agreed I think.  See pin lifecycle description in my response above.
</response>
```

### Q6

Resolved in D12 and D20.

**What should combined Refresh do when queries overlap?**

Retiring an assignment in a combined queue also changes every other query using it.

**Original recommendation (superseded by D12)** — Keep the current assignments and fill unused budget. Preserve individual Refresh behavior.

**Tradeoff** — Replacing unplayed tunes across all source windows would change individual queues. Replacing them only in the combined view would require private membership or exclusions.

```text
<response>
Yes, Refresh simply re-executes the query against current data. It never invokes the ScheduledTuneTriager. We might eventually eliminate the Refresh button altogether if reactive updates make it redundant.

If I remove a tune that's in my queue view, it gets removed from the `daily_practice_queue`.  Which only affects the results of other queries if they are specifying that window or whatever.  Removeing a tune via queue view (i.e. removing it from `daily_practice_queue`) shouldn't cause re-triaging to occur!

I think we need to be clear that the "(TuneScheduler->ScheduledTuneTriager)" operation happens once during creating of a new queue.  It is not re-run.  After "(TuneScheduler->ScheduledTuneTriager)" runs, other operations can add (by pinning) or subtract (by deleting) from `daily_practice_queue`, but there's no overall budget fitting etc. that occurs again.  That should be a clear unambigious model that we should strictly stick to.
</response>
```

### Q7

Resolved in D15.

**Should an explicitly saved query remain in the picker when it returns zero matches?**

Removing the last standalone entry is covered by D5. A saved combined or unfinished query can also return zero matches while its criteria remain useful.

**Recommendation** — Keep explicitly saved definitions visible at zero matches so they can be reopened or refilled.

**Tradeoff** — Hiding them keeps the picker shorter, but the musician needs another way to find an empty saved query.

```text
<response>
Agreed.  The number of tunes a queue query returns does not affect its existence.
</response>
```

### Q8

Resolved in D21 and D34–D36. Delete saved queue preserves the definition as a tombstone and leaves its assignments untouched.

**What should happen to a combined query when a source queue is explicitly deleted?**

Deleting a source window is different from removing its last tune under D6. A replacement may share the same displayed date.

**Original recommendation (assumes deleting a window, still under discussion)** — Mark the affected combined query unavailable and fall back without publishing a new choice. Preserve the definition, other assignments and drafts.

**Tradeoff** — Keeping the remaining list open would require an explicit rule for whether the deleted instrument may receive new assignments and which window they belong to.

```text
<response>
I think you should recompose this question per our side conversation.

You said (in our side conversation):

> However, the existing Delete Queue implementation deactivates assignments and deletes associated reviewed drafts. That is a materially different operation.

So, yes, distinguish two commands not only conceptually, but actually.  Delete saved queue deletes they queue query.  Remove tunes removes tunes from the `daily_practice_queue`.
</response>
```

### Q9

Resolved in D17.

**Which query templates should ship in PR #1108?**

The [catalog](#parameterized-query-catalog) describes four templates. A tested query and a new picker option have different scope.

**Recommendation** — Ship `scheduled-window` and exact resolution through `latest-window`. Test `unfinished-window` now. Defer new picker options and `pinned-tunes` browsing.

**Tradeoff** — Shipping unfinished work now gives a useful cross-device filter but requires decisions about grouped completion, hidden ratings and Show Submitted.

```text
<response>
Agreed, I think.  Though I have to study the query templates more, as I have to admit I don't have them sorted in my head.  I do want to make sure it's clear that each queue query is completely autonomious, i.e. there should be no piping of one query to the next.
</response>
```

### Q11

Resolved in D23.

**Should the instrument initial and color ship alongside synchronized short names?**

Short names already belong to the musician across devices. The extra fields would also support the display ideas in [issue #1110](https://github.com/sboagy/tunetrees/issues/1110).

**Recommendation** — Include an optional one-letter initial and color on the repertoire if the existing editor can support them simply. Preserve accessible full names.

**Tradeoff** — Deferring both keeps this release smaller but may require another migration when instrument indicators are introduced.

```text
<response>
Agreed. One-letter initial and color should be inferred if not present.
</response>
```

### Q12

Resolved in D27.
**Where should Add to Review send banjo tunes while Practice shows a flute-only queue?**

Today [Repertoire](../../../src/components/repertoire/RepertoireToolbar.tsx#L273-L334) passes the repertoire being edited to [the destination lookup](../../../src/lib/services/practice-queue.ts#L159-L172). That lookup uses the last individual selection for that repertoire or its latest window. D25 separates the active Practice queue from this choice.

**Original recommendation** — Keep additions in the repertoire being edited. If the selected query includes banjo, use its banjo date. Otherwise offer the latest banjo window. In either case, show the instrument and actual destination date before adding, preserve the existing same-date rule and recheck the destination on click. Adding to an existing window leaves the selected query and its instruments alone. Offer **Open queue** when a saved queue matches the destination. If several match, let the musician choose in the picker. If banjo has no window, keep the explicit **Start New Queue and Add to Review** action, which selects the new queue under D8.

**Tradeoff** — The latest banjo window may be older than intended. Requiring an explicit destination every time avoids that assumption but adds a step. Automatically adding banjo to the flute query would change its meaning and affect every device.

</details>
