# Practice queue workflows: daily and multi-day practice

Investigation for [epic #961](https://github.com/sboagy/tunetrees/issues/961), reconciled December 30, 2026 against [main at 441bdecc](https://github.com/sboagy/tunetrees/tree/441bdecc98c3a07bbf56205c3a05a3ff3d627311). The original November 29 investigation used `03340ae1`. The December 3 and 6 revisions covered draft preservation and local practice days. The [musician guide](../user/practice-workflows.md) also provides the in-app Practice Help content.

## How to use this document

The child issues own their implementation and regression tests. Use this document for shared decisions and for checking that the workflows still fit together after integration. The behavior described as current refers to the baseline above.

- **Agreed changes.** Automatic Add More should prioritize device today and exclude tunes practiced today (#985). Flag completed tunes that become due again and let the musician choose Practice Again (#984). Apply a newer shared queue selection after sync, including while Practice is open (#1060).
- **Open decisions.** Set the minimum for short Recall intervals (#983), design due-again discovery and timing (#984), and evaluate the oldest-backlog policy (#986) and fuzz default (#987).
- **Scope.** Daily, retained multi-day and hybrid practice share one workflow. Calendar integration (#959), FSRS-7 (#924) and indefinite queue maintenance have separate decisions. Final combined acceptance remains open.

Use the [design system](../design/tunetrees-design-system.md) for authoritative UI policy. Keep this document focused on queue behavior and decisions rather than duplicating that policy. Update evidence and decisions as child work lands, and verify source citations against the implementation being changed.

## Conclusion

Daily and multi-day practice both work with the same scheduling model. A musician can resume an unfinished list, switch queues without losing staged ratings, or start a fresh list. Delayed Submit retains the practice timestamp recorded on the entry.

The date identifies when the list was started. A tune played and rated on Thursday from Monday’s list counts as Thursday practice. A combined list can draw on several repertoires while each rating still belongs to a particular instrument’s queue entry.

The important limitation is freshness: a retained queue does not automatically incorporate newly due tunes, and its completed tunes do not reopen when due again. This is a useful stable-worklist behavior, but it cannot also promise that the musician sees every due review. FSRS accounts for elapsed time when a review happens; it cannot compensate for reviews the user never sees or guarantee desired retention while they are delayed.

A second device can have all the same queue entries and still open a different list. The [shared selection decision](#shared-selection-across-devices) addresses this separately from the delivery of ratings and queue entries.

## Changes since the original investigation

| Merged change | Effect on the workflow |
| --- | --- |
| [#992](https://github.com/sboagy/tunetrees/pull/992) and [#1012](https://github.com/sboagy/tunetrees/pull/1012) | Entry-owned drafts, device-local days, exact saved windows and read-only navigation to missing dates. |
| [#1040](https://github.com/sboagy/tunetrees/pull/1040) | Incremental delivery of queue changes and reconciliation of drafts, including deletions and late offline writes. |
| [#1014](https://github.com/sboagy/tunetrees/pull/1014) | One queue picker, deliberate Start, protection when leaving unfinished work, guidance after Again, in-app Help and deletion of a particular saved queue. |
| [#1050](https://github.com/sboagy/tunetrees/pull/1050) | Saved local queues can open while startup sync runs. [Startup and recovery evidence](plans/1041_1045_1049_practice_startup.md) |
| [#1061](https://github.com/sboagy/tunetrees/pull/1061) | Combined practice across instruments, repertoire-specific pins and removal of selected entries. |

The four draft PRs [#1104](https://github.com/sboagy/tunetrees/pull/1104) (fuzz), [#1105](https://github.com/sboagy/tunetrees/pull/1105) (Add More), [#1106](https://github.com/sboagy/tunetrees/pull/1106) (preview) and [#1107](https://github.com/sboagy/tunetrees/pull/1107) (backlog study) are review inputs as of December 30. Verify the final merged changes before updating the current workflow.

## Source context

- [Issue #961](https://github.com/sboagy/tunetrees/issues/961) began as an Alpha investigation. The epic now requires explicit disposition of its child issues, combined acceptance and documentation that matches the delivered workflow.
- [Merged PR #940](https://github.com/sboagy/tunetrees/pull/940), merged November 28: configurable goals, FSRS/ladder/plugin dispatch, per-goal allocation, timestamped previews, guarded atomic Submit, displayed-event links, and Practice Again. Its body contains historical checkpoints and contradictory release-status prose; use the actual code and current checked checklist rather than treating every paragraph as current release evidence.
- [Architecture](../../ARCHITECTURE.md), [scheduling reference](../reference/scheduling.md), [practice-flow code map](../practice_flow.md), root/scoped agent guidance, and [design system](../design/tunetrees-design-system.md).
- [#959](https://github.com/sboagy/tunetrees/issues/959): calendar semantics explicitly undecided; values are stored but currently unenforced.
- [ts-fsrs date documentation](https://github.com/open-spaced-repetition/ts-fsrs/blob/v6.0.1/docs/src/en-US/guide/chrono/date.mdx): elapsed review time and due dates are separate. The original investigation used 6.0.0. This branch now pins 6.0.1.

## Terminology and invariants

| Term | Meaning |
| --- | --- |
| Queue date/window | The creation-day label may be shared. Owner, repertoire and normalized exact UTC start identify the window. |
| Practice time | Timestamp captured when the evaluation is staged; ordinary delayed Submit preserves it |
| Due time | Scheduler recommendation for the next review; an explicit scheduled override takes precedence during selection |
| Completion | This queue row has a submitted event; not a permanent statement that the tune no longer needs practice |
| Current queue | The individual window or combined list displayed in Practice. At this baseline both selections are device-local. |
| Goal allocation | Temporary per-goal accounting within a repertoire. A single queue can draw on multiple goals. |
| Combined queue | An ordered selection of distinct tunes across repertoire windows, with an active instrument per tune. Each source queue can contain additional tunes. |

Maintain separate meanings for queue date, event practice time, due date, and completion/save time. A queue's `completedAt` is written at Submit, whereas the event's `practiced` came from staging. History/reporting should use practice events for practice-day totals.

## What the code establishes

| Behavior | Evidence |
| --- | --- |
| Reload restores the last valid local selection. For an individual repertoire without a valid preference, Latest ranks saved dates, then creation time, then exact start. | [Individual selection](../../src/routes/practice/usePracticeQueueDate.ts) and [combined history](../../src/lib/utils/combined-queue-storage.ts) |
| Opening the picker lets the musician browse. Selecting a saved row makes it current. Start is deliberate, and the musician can cancel before leaving a different unfinished queue. | [Picker](../../src/components/practice/QueueDateSelector.tsx) and [practice trial](plans/1008_practice_queue_controls.md) |
| Reopening an existing queue preserves membership. Refresh can change unplayed rows while protecting completed work and valid drafts. | [Queue commands](../../src/lib/goals/queue.ts) |
| Evaluation on an older queue uses the actual rating time. | [Practice evaluations](../../src/routes/practice/usePracticeEvaluations.ts) |
| Submit validates captured inputs, appends an event, updates current due and the selected row's event link | `src/lib/goals/commit.ts`, `readGoalCommitItems`, `writeItem` |
| Practice Again starts a new attempt. Submit appends the event. Cancel preserves the prior completion. | `src/lib/goals/staging.ts`, `practice-session.ts`, `usePracticeEvaluations.ts` |
| For an individual queue, Add More and Refresh use the default window for the selected date. Candidate classification still uses that window at this baseline. | `resolveDestination` and `readQueueInputs` in [queue.ts](../../src/lib/goals/queue.ts) |
| Repertoire resolves its saved preference or Latest, displays the addition destination, and offers an explicit start-and-add action if needed. | `readPreferredQueue`, `RepertoireToolbar` |
| Loading or changing queues preserves unsubmitted evaluations. Refresh retains evaluated entries in its own queue. New allocations exclude tunes active, completed or drafted in another locally known window of the same date. Separate dates retain independent entry ownership. | `getPracticeList`, `updateGoalPracticeQueue`, and [read-preservation tests](../../tests/lib/db/practice-read-preservation.test.ts) |
| After retained work and eligible pins, automatic allocation favors due today, then recent overdue, then old overdue. Top-ups follow below the minimum. | [Goal allocation](../../src/lib/goals/queue-allocation.ts) and [queue selection](../../src/lib/goals/queue.ts) |
| Explicit additions bypass automatic budgets. A repeat can create another practice event for the same slot. | [Queue selection](../../src/lib/goals/queue.ts) and [Submit](../../src/lib/goals/commit.ts) |
| Combined practice draws distinct tunes in rounds. Pending ratings stay visible even above the requested count. | [Combined allocation](../../src/lib/goals/combined-queue.ts) and [combined grid](../../src/routes/practice/CombinedPractice.tsx) |

### Starting, repeating and removing work

The [picker and practice trial](plans/1008_practice_queue_controls.md) covers #1008, #632, #941 and #1013. Opening the picker alone creates nothing. **Open Today’s Queue** resumes an existing destination. **Start New Queue** creates a selection for today. Leaving unfinished work can prompt the musician to stay. Unplayed tunes and saved draft ratings have separate counts.

[Issue #941](https://github.com/sboagy/tunetrees/issues/941) was closed after the decision to explain Recall **Again** on successful Submit and in Help. The musician can return to the original queue, enable **Show Submitted** and choose **Practice Again**. Revisit the explanation if musicians still have trouble finding these tunes. The minimum-interval question remains with #983.

| Action | Effect |
| --- | --- |
| **Delete Queue** (#1013) | Recheck the exact window and reviewed entries, discard its confirmed drafts and retire its entries. Preserve other windows, repertoire membership, saved Notes and submitted history. Deleting the last queue leaves the no-queue state. |
| **Remove from Practice Queue** (#955) | Retire only the reviewed entries for the chosen instruments. Confirm discarded ratings. Keep completion links, history, pins, repertoire and notes. Add More skips removed tunes. Refresh can reconsider them and manual Add to Review can restore them. |
| Pin a tune (#1047) | Give the tune priority on new allocation and Refresh. Pins are local to a user, repertoire and device. Eligible pins may exceed a goal maximum. The combined list still has its own requested count. |

See [removal and deletion](../../src/lib/goals/queue-deletion.ts), [the instrument selection for removal](../../src/components/practice/QueueRemoval.tsx) and [practice pins](../../src/lib/goals/practice-pins.ts).

### Shared selection across devices

**Current behavior.** A phone and laptop can receive identical practice records, ratings and queues but display different work. [Individual selection](../../src/lib/utils/queue-date-storage.ts) saves the exact window start and manual flag in local storage per musician and repertoire. The [Practice route](../../src/routes/practice.tsx) separately restores the active combined list from up to 20 device-local [saved sessions](../../src/lib/utils/combined-queue-storage.ts).

For example, two saved instrument queues can each contain 20 tunes. A musician can choose a combined list of 10, change the list through Refresh and switch one tune from banjo to harmonica. Knowing the two window starts alone cannot reproduce those 10 tunes and choices. The saved session includes the source windows, ordered tune plan, instrument choices, preferred repertoire and limit. The ratings and schedules stay on their original entries.

**Decision for [#1060](https://github.com/sboagy/tunetrees/issues/1060).** Opening or creating a saved queue should write the current choice locally and replicate it through the ordinary sync path. Apply the winning choice on the other device as soon as its data is usable, even with Practice open. Preserve pending edits on their original entries and finish any in-flight operation safely. No confirmation or tab reopen is required. Use last-write-wins for competing explicit choices. A background reload, fallback, remote apply, missing-date preview or local empty marker must never publish a competing selection.

**Implementation questions.** Preserve the exact user, repertoire and UTC window start for individual queues. To reproduce a combined choice, distinguish the active view from each repertoire’s last selection and carry enough of the saved plan to restore it without allocating new work. Decide how to store that state and validate the conflict behavior with two clients. A selection arriving before its entries needs another lookup after sync. A confirmed deletion falls back to the latest available queue or the empty state. Keep the last 20 lists, short names and other device preferences outside the proposed sync scope unless separately requested.

The [selection hook](../../src/routes/practice/usePracticeQueueDate.ts) already observes `remoteSyncDownCompletionVersion()` but prefers the mounted window. Use that signal to reconcile the saved choice and update the individual or combined view, including the picker, grid and flashcards. Restoring a remote selection must avoid an echo write. See the [sync contract](../reference/sync.md#conflict-resolution) for the limits of timestamp comparisons and pending writes.

## Scheduler consequences

**Recall / FSRS:** `fsrs.ts` passes predecessor `lastReviewAt` and actual staged practice time to `scheduler.review`. Early and delayed practice therefore use actual elapsed time. No queue-age multiplier, reset, or backdating should be added. This is schedule calculation support, not evidence that any frequency of practice achieves the configured retention.

**Interval ladder:** `ladder.ts` changes index solely according to evaluation action and compatible prior ladder state, then sets due to practice time plus the chosen duration. A missed week does not automatically advance, reset, or penalize the ladder. The musician should choose the outcome that matches current performance. Frequent Advance evaluations can advance quickly even within a day; this is existing action semantics, not a multi-day defect.

**Plugins:** the contract supplies practice time and compatible previous state. Delay sensitivity depends on the plugin; do not promise FSRS-like adaptation. Errors remain unsubmitted with no fallback.

**Same-day repeats:** Practice Again provides explicit per-tune repetition inside an existing queue. It is not an automatic due-card loop or a separate per-card queue mode. Enabling `config.scheduler.allowSameDayReviews` changes FSRS due times, not queue re-entry. With that setting off (`calculateGoalPractice`, `src/lib/goals/calculate.ts:165-167`), the actual minimum helper uses a 25-hour buffer when an interval is under 24 hours; the reference's “next-day minimum” is imprecise. Ladder/plugin fractional intervals remain independent.

**Workload settings:** minima/maxima count queue allocations, not practice events or minutes. Keeping a 30-tune queue for three days does not make the setting a ten-tune-per-day target. Practice Again can produce many events from one slot. FSRS additionally couples finite maximum to an interval cap (`effectiveFsrsMaximum`); do not casually increase the maximum to build a multi-day batch without recognizing that it can shorten Recall intervals. No change to that existing policy is proposed without a separate concrete example.

## Findings and limitations

Finding numbers are stable references from the original investigation. Each section records the relevant baseline, current decision and remaining evidence. Treat scenarios without a recorded test or trial as source-derived.

### F3 — Resolved by #992: unsubmitted evaluations belong to individual queue entries

Monday and Thursday entries for the same tune can hold independent evaluations. Practice reads apply only the selected entry’s overrides. Repertoire shows durable saved/submitted values. Notes saved through the Notes panel live in the independent `note` table. Legacy transient note fields, when present, stay with their entry. [Implementation and acceptance](plans/981_preserve_evaluations.md)

The composite foreign key ties an evaluation to its queue row, user, repertoire and tune. Queue reads no longer perform stale-draft cleanup. Entering or changing a rating sets its practice time. Navigation and delayed Submit preserve it. Submit and explicit clear consume only the matching evaluation. A newer submitted event can make an older draft chronologically invalid. The rejected draft remains available for explicit edit or clear. When an earlier submission changes the predecessor of a later draft, refresh that entry and submit again.

The [#981 verification record](plans/981_preserve_evaluations.md) covers the original cleanup regression, including Sydney mornings. The older Worker could miss deletions and delayed uploads. [#1040](https://github.com/sboagy/tunetrees/pull/1040) subsequently introduced revision-based queue delivery and complete draft reconciliation. The [two-client suite](../../e2e/tests/sync-006-queue-entry-evaluations.spec.ts) exercises late offline edits, deletion of an older same-date queue, reconnect and rejected references.

Conflicting entry IDs can still leave a draft upload pending. Each entry has a UUID, while its logical key includes the user, repertoire, exact window start and tune. Two devices independently creating the same window can collide on that key. Keep failed work available for recovery and check sync before discarding an original draft. See [incremental delivery](../reference/sync.md#incremental-delivery) and [conflict recovery](https://github.com/sboagy/oosync/issues/93).

### F5 — Resolved in #1012: practice days across travel and DST

Starting captures the current device date and IANA timezone. A new queue stores the instants bounding that local day, inclusive start and exclusive end. Computing the two boundaries independently accommodates DST. Travel leaves a saved queue’s label, bounds, creation zone and entry IDs intact. Legacy queues retain their stored bounds and can display “timezone unknown.”

Same-date windows remain independently selectable. Rate, clear, Practice Again and Submit use the open entry. Add More, Add to Review and Refresh resolve the latest-created destination for that date and preserve the open selection. Known same-date siblings reserve tunes for new additions, including an inactive entry with a draft. Counts and limits belong to the destination window. An intentional empty window has a device-local marker.

A Boston Monday rating can fall inside Tuesday’s Paris bounds. The allocator there counts that tune as practiced in the window. History still contains one event at the actual rating instant. The merged tests cover this overlap, DST, legacy windows, duplicate destinations, travel and reload. See the [#982 verification record](plans/982_practice_day_boundaries.md#local-implementation-and-verification-december-5-2026).

### F6 — Future-date preview verification remains under [#980](https://github.com/sboagy/tunetrees/issues/980)

The original defect allocated a future queue just by browsing. [Selecting a missing date](../../src/routes/practice/usePracticeQueueDate.ts) now enters a preview with no write destination. Reload restores the prior valid window. A matching saved window arriving through sync can promote a still-selected preview. A saved queue dated ahead after travel remains usable. The picker also previews the tunes of an existing saved queue. Selecting that row makes it current.

[Selection tests](../../tests/routes/practice/queue-selection-ownership.test.ts) cover a missing destination and promotion. Verify queue rows, drafts, legacy note fields, saved notes, outbox and Add to Review targets through close, reload, navigation away and reconnect on two devices. Starting today explicitly is a separate write. Review [#1106](https://github.com/sboagy/tunetrees/pull/1106) against those cases.

### F7 — The minimum for short FSRS intervals remains open ([#983](https://github.com/sboagy/tunetrees/issues/983))

With same-day reviews disabled, an FSRS interval under 24 hours still yields practice time plus 25 hours. Monday 19:30 EST becomes Tuesday 20:30 EST, inside a named Boston Tuesday window. The old Wednesday 00:00Z cutoff applies only to a legacy UTC-midnight window. For a current boundary case, Monday 23:30 EST becomes Wednesday 00:30 EST, outside Tuesday’s local window. It can enter Tuesday’s queue as a future top-up if the minimum is unmet. Compare these cases and a DST transition when deciding the minimum policy. Ladder and plugin timing remain independent.

Resume #983 after the stable fuzz identity work (#987). The proposal is to use the later of the model’s due time and the start of the next local practice day when same-day reviews are disabled. Confirm the policy before implementation. Keep the same-day option, submitted history and existing due dates intact.

### F1 — Stable queue hides emerging work: confirmed tradeoff, not yet a defect ([#984](https://github.com/sboagy/tunetrees/issues/984))

Example: build Monday's queue; practice A Monday with a Wednesday due date; continue unfinished B on Thursday. A remains completed, and another tune first due Wednesday does not appear automatically. Show Submitted plus Practice Again allows deliberate A repetition; a new queue allows fresh selection. A retained batch can therefore miss short learning/ladder intervals.

Approved behavior: flag completed tunes when they become due again, and let the musician explicitly choose Practice Again. Preserve prior completion/history; do not automatically return the tune to unfinished work. UI design remains deliberately open: no badge placement, toolbar notice, or change to Show Submitted filtering has been approved. The precise trigger for the flag remains open under the agreed F5 day boundaries. Tunes outside the queue are a separate visibility question.

### F2 — Add More uses the original date: change to today-based priorities approved ([#985](https://github.com/sboagy/tunetrees/issues/985))

Example: on Thursday while using Monday's queue, an absent tune due Monday ranks as due-today and an absent tune due Thursday ranks as future-top-up. These priorities differ from a fresh Thursday selection. Exclusion of already practiced tunes also checks Monday's event window, not Thursday's; this may offer a tune practiced Thursday elsewhere if it is absent from Monday's queue. Explicit additions can intentionally select future work, so this alone does not establish invalid scheduling.

**Approved for #985.** Rank automatic Add More candidates against device today and exclude tunes already practiced in that local day. Preserve deliberate **Add to Review** and **Practice Again** overrides. Keep the resolved destination, existing order, IDs, drafts, completion links, removed-tune skips, sibling exclusions and save-only retries. Check both individual and combined lists, including the same tune on different instruments. Verify the change independently of Start and Refresh. [Implementation review #1105](https://github.com/sboagy/tunetrees/pull/1105)

### F4 — Backlog can be perpetually deferred: confirmed ordering consequence ([#986](https://github.com/sboagy/tunetrees/issues/986))

When fresh due/recent-overdue work repeatedly fills a goal's maximum, older overdue tunes receive no automatic slots. Starting a new queue does not guarantee every abandoned tune returns next day. This is existing daily allocation policy, not a reason to modify FSRS. Explicitly add selected neglected tunes or review workload settings. Reserve a backlog quota only if observed practice demonstrates starvation worth fixing.

Checking **Unlimited** (stored maximum zero) removes the per-goal cap on eligible due work and the population-derived FSRS interval cap. The configured maximum interval still applies. Retained entries, pins, sibling exclusions and the separate combined tune count affect what the musician sees.

`orderGoalCandidates` sorts by priority group, then earliest due time within each group (oldest overdue first; nearest due first for future work):

1. Due today.
2. Recently overdue.
3. Older overdue.
4. Unscheduled tunes, only when `daily.autoNew` is enabled and allocation remains below the minimum.
5. Future tunes, if allocation still remains below the minimum.

Evidence: [queue-allocation.ts](../../src/lib/goals/queue-allocation.ts), `priority` at lines 28-34, `orderGoalCandidates` at lines 72-81, and `allocateGoalQueue` selection limits at lines 104-117 of the reviewed commit. Unscheduled candidates have no due date; ties use goal and tune IDs.

Example: a goal maximum of 10 filled by 10 due-today tunes leaves no slots for older overdue tunes. The backlog has no guaranteed share.

One proposal reserves 2 of 10 slots for the oldest overdue tunes and returns unused slots to normal allocation. Check how long individual tunes wait and how much newly due work gets displaced. Compare sustained overload with repeated exclusion of the same tunes. [#1107](https://github.com/sboagy/tunetrees/pull/1107) is an investigation. A decision to keep current behavior is a valid outcome. No quota has been approved.

### F8 — Latent fuzz correlation when enabled ([#987](https://github.com/sboagy/tunetrees/issues/987))

`fsrs.ts:50,86` supplies the same `cardId: "goal-preview"` for every tune. Installed ts-fsrs fuzz middleware seeds its random generator from card ID plus repetitions (`node_modules/ts-fsrs/dist/middlewares-*.mjs`, seed around line 455). Tunes with the same repetition count therefore share a random factor. This reduces independent workload spreading; it does not imply identical due dates when base intervals/ranges differ. Fuzz defaults off (`builtins.ts:159`), but is a per-goal option. Source-derived, not reproduced; track as an existing conditional concern, not only future #924 work. Stable tune/repertoire identity and deterministic preview/commit behavior need joint verification if addressed.

Proposed approach: replace the shared placeholder with a stable scheduler ID unique to each tune within its repertoire, derived from those existing identities. Keep that identity stable when the tune appears in different queue entries. Use that same ID for initial scheduling, subsequent reviews, previews and Submit recalculation, including after reload and on other devices. The same tune and inputs should produce repeatable results, while different tunes receive independently varied intervals. Do not generate a new random ID on each calculation. Verify interval bounds and preview/Submit consistency; independent seeds do not guarantee different due dates for every pair of tunes. This remains a proposal, not an implemented change.

Investigate whether fuzz should be on by default for Recall/FSRS goals. Compare enabled and disabled scheduling on representative practice histories, looking at clustered due dates, daily workload limits, multi-day/perpetual queues, and short intervals where fuzz may have little or no effect. Assess whether spreading the workload helps the musician and whether the resulting dates remain understandable, including interaction with interval caps and the minimum-time policy. Address the shared-ID problem before judging fuzz's effectiveness. Any proposed default change must distinguish new/default configurations from existing user choices, preserve explicit overrides, and explain effects on future reviews without rewriting history or existing due dates. No default change is decided or approved yet.

## Proposed musician workflow

The [musician guide](../user/practice-workflows.md) opens from Practice Help and from the picker. These examples connect the instructions to the decisions and tests below.

### One queue per practice day

1. Set a manageable automatic workload per goal. For combined practice choose the number of distinct tunes under **Tunes to practice**. Pending ratings can take the list over that count.
2. Open **Practice Queue**. Choose **Start New Queue** or **Open Today’s Queue** as offered. Check the date and repertoire before rating a tune.
3. Play a tune, choose its current-goal evaluation, and Submit during or at the end of the session. Selection is a draft until Submit.
4. Stop when time is up. Unplayed tunes receive no fictitious event and their due dates are not advanced. A later new queue selects them according to due/backlog priority and available slots, not guaranteed carry-forward membership.
5. Use Practice Again for an intentional extra pass, or Add More/manual selection for extra work. These are workload exceptions.

### One queue over several days

1. Resume the current list or select the saved queue in the picker. Its date identifies the batch. Changing days does not require a new queue.
2. Work through unfinished tunes at a sustainable pace; evaluate each actual session and Submit it.
3. To repeat a completed tune, turn on **Show Submitted** and choose **Practice Again**. Cancel keeps the earlier completion. Submit saves a new event.
4. Decide deliberately when to revisit fresh due work. Build today's queue when ready to reprioritize. Submit earlier ratings for the same tune first to keep practice history in order. Use Add More to extend the batch, recognizing its current original-date ranking until the approved today-based behavior in F2 is implemented.
5. Do not require finishing every item before changing queues, and do not mark unplayed work complete. After a long break, either resume the familiar batch or start a fresh prioritized queue.

### Other useful patterns

- Hybrid practice — Keep a batch for a few sessions, then start today’s list for fresh priorities. Refresh revisits the selected date and can replace unplayed tunes.
- Several instruments — Choose the repertoires and target count in the picker. A tune appears once. Its instrument chooser controls which goal, rating and schedule apply. A rating on harmonica leaves the banjo schedule alone. Submit saves pending ratings across the selected repertoires. A later failure can leave earlier repertoires committed, so retry only the outstanding work.
- Focused rehearsal: manually add chosen repertoire tunes and repeat them; automatic allocation can be minimized. This is deliberate preparation, not a claim of following every scheduler recommendation.
- Extra short session: practice a few queued tunes on an otherwise non-practice day. Calendar preferences should not prohibit it.
- Perpetual queue — unresolved pattern requiring more work; see [Perpetual queue](#perpetual-queue) below.

No required mode switch is recommended for daily and multi-day practice. The musician chooses when to replace a selection; the existing event/scheduler model provides the foundation for both. This does not establish full support for a perpetual queue.

#### Perpetual queue

One could keep a queue indefinitely, adding and removing tunes as practice needs change. [#955](https://github.com/sboagy/tunetrees/issues/955) delivered selected removal and defined re-entry through Refresh or Add to Review. Today-based Add More, due-again discovery and portable selection still matter. Before promising indefinite use, verify repeated removal and re-entry, long-lived completed entries, draft safety and what happens when the last tune is removed on one device.

Protect issue #961's scope boundary by distinguishing between **supporting daily and multi-day queues reliably** and **supporting an indefinitely maintained queue**. The latter introduces additional decisions about removal, re-entry, empty queues, and discoverability. It may be valuable to the musician, but it deserves an explicit choice rather than becoming an incidental requirement.

Several existing child issues address capabilities useful to both patterns. Completing those shared capabilities does not, by itself, approve perpetual-queue support or make it an additional acceptance requirement for this epic. Decide explicitly whether any remaining perpetual-queue work belongs in #961 or a separate follow-up.

## User-guide review and publication checklist

The current [Practice Help text](../user/practice-workflows.md) explains daily and retained practice, individual and combined queues, switching instruments, pins, removal, deletion, repeats and device-local state. Keep it aligned with the actions available in the application. Describe each new behavior there after it lands.

### Publication checklist

- [x] Check the current picker labels, Start and Open behavior and the distinction between **Again** and **Practice Again** against the guide and implementation (#1014).
- [x] Check that the guide covers instrument changes, pinning, selected removal, discarded ratings, re-entry and saved combined lists (#1061).
- [x] Confirm that the guide explains the practice timestamp, ratings on separate queues, and independent Notes saves (#992).
- [ ] Verify the short-interval guidance after #983. Explain the impact of #987 if the default fuzz setting changes.
- [ ] After #985 lands, replace the queue-date ranking explanation with the verified device-today rules for individual and combined lists.
- [ ] Check that musicians can find completed tunes that are due again when **Show Submitted** is off. Document the chosen interaction after #984.
- [ ] Verify that selecting a missing date is read-only and distinguish it from viewing a saved queue’s tunes (#980).
- [ ] Walk through switching devices before revising the local-selection guidance (#1060). Include combined practice and a returning offline device.
- [ ] Compare Getting Started, Features and FAQ with the delivered controls. Link a musician-facing goals guide when one exists. Verify grid and flashcard instructions on desktop and phone.

## #959 calendar recommendation — proposed, not approved

Start with explicit preferred weekdays controlling automatic queue allocation. Preserve scheduler due timestamps and overdue age; don't move every due date onto a calendar day. Off-day manual selection, Add More, Practice Again, and continuing an existing queue remain available. Returning after missed days uses normal goal limits and overdue priorities, without multiplying the queue size by the days missed or inventing missed-practice events.

Define an explicit request for a new queue on an off-day as a deliberate override with understandable wording. Calendar edits affect future allocation requests; they do not rewrite existing queues, history, due dates, or previews. Unspecified weekdays preserve existing behavior. Use the creation-zone bounds delivered by #1012; unsupported stored rules must not silently appear active. Date exceptions and advanced rules can follow separately.

This keeps #959 in TuneTrees' allocation layer and preserves the scheduler contract. It does not require schema/Worker/codegen changes based on current evidence. If implementation reveals such a need, read shared PWA architecture, apply the schema compatibility gate, and use additive source migrations/codegen with old-browser overlap explicitly considered.

## Documentation cross-check

The [scheduling reference](../reference/scheduling.md) covers saved bounds, same-date destinations, per-goal ordering, explicit Practice Again and entry-owned drafts. The [practice flow map](../practice_flow.md) traces evaluation previews and Submit. When updating them:

- Replace the old **New Practice Queue** label with **Start New Queue** and **Open Today’s Queue**. Separate missing-date lookup from saved-list preview and distinguish either from a proposed scheduler result.
- Explain per-goal limits, pins and the combined tune count. Document which day Add More ranks against after #985 lands.
- Resolve the discrepancy between the “next-day minimum” description, the midnight example in [practice-date.ts](../../src/lib/utils/practice-date.ts) and the 25-hour implementation with #983.
- Keep the [architecture guide](../../ARCHITECTURE.md) and [sync reference](../reference/sync.md) consistent with the final selection storage and conflict behavior under #1060.

## Bounded implementation plan and acceptance

[#961](https://github.com/sboagy/tunetrees/issues/961) is now the parent epic. The child issues below own implementation and regression tests; their PRs normally merge independently to `main`. The parent PR owns shared workflow documentation and final combined acceptance, then incorporates merged child work from `main`. Keep child statuses authoritative rather than duplicating their progress here.

The references in parentheses give each finding number and its child issue. The finding numbers point to the numbered findings in “Findings and limitations” above. “F” means finding; the number is a stable reference, not a severity or implementation order. Each checklist item describes the work in plain language so you can read it without looking up the reference.

- [x] Read issue description/comments, PR context, architecture and scheduling reference.
- [x] Trace active allocation, navigation, timestamps, Repeat, Submit, and manual-add paths.
- [x] Distinguish scheduler behavior, queue tradeoffs, usability candidates, and verification gaps.
- [x] Run relevant existing tests: **228 passed across six files** (queue, resolver/commit, ladder, date resolution, FSRS compatibility, goal calculation).
- [x] Draft shared workflows and minimal options.
- [x] Re-check the supplied review against cleanup, navigation, allocation, trigger/Worker metadata, time helpers and installed fuzz code; revise findings and withdraw incorrect draft-survival guidance.
- [x] Create seven finding issues, attach the existing preview and removal issues, and establish the epic's scope and delivery policy.
- [x] Preserve unsubmitted evaluations across queue navigation and reload, including Sydney mornings. See F3 for the merged implementation, regression evidence and remaining sync limits (#981, #992).
- [ ] Complete preview data/outbox, reload and two-device acceptance against the read-only selection implemented in #1012 (F6, [#980](https://github.com/sboagy/tunetrees/issues/980)).
- [x] Adopt device-local creation days, retaining legacy UTC bounds and historical identities (F5, #982, #1012).
- [x] Deliver incremental sync for changed queues and draft removals, then cover reconnect and pending conflicts in the two-client suite (F3, #1040).
- [x] Deliver a single picker, deliberate Start, cancellation, contextual Again guidance and confirmed deletion of an exact queue (#1008, #632, #941, #1013, #1014).
- [x] Open saved queues during startup sync and provide recovery guidance (#1050).
- [x] Deliver selected removal, re-entry rules, combined instrument practice and pins (#955, #1047, #1048, #1061).
- [ ] Decide the short FSRS minimum using the Boston and DST examples after #987. Verify preview and Submit agree (F7, #983).
- [x] Decide to rank automatic Add More using device today and exclude tunes already practiced today. Keep explicit manual overrides (F2, #985).
- [x] Decide due-again behavior: flag completed tunes and require an explicit Practice Again action. (F1: [#984](https://github.com/sboagy/tunetrees/issues/984))
- [ ] Decide the due-again trigger and how musicians discover repeats with submitted rows hidden. Verify saved schedule overrides, newer practice and instrument changes (F1, #984).
- [x] Decide that a newer synchronized queue choice should update an open Practice view without prompting (#1060).
- [ ] Implement shared selection, protect pending work and verify live updates, offline conflict handling and deletion fallback on two devices ([#1060](https://github.com/sboagy/tunetrees/issues/1060)).
- [ ] Review the preferred-weekday proposal separately under [#959](https://github.com/sboagy/tunetrees/issues/959). Calendar implementation is outside this epic.
- [ ] Exercise entry preservation in combination with remaining child changes and the scenarios below in the actual app, including desktop, mobile and relevant sync behavior, when browser/dev-server work is authorized and available. (F3: [#981](https://github.com/sboagy/tunetrees/issues/981), F5: [#982](https://github.com/sboagy/tunetrees/issues/982), F6: [#980](https://github.com/sboagy/tunetrees/issues/980))
- [ ] Verify today-based Add More ranking and exclusion in individual and combined queues. Preserve the resolved destination, draft ownership, explicit overrides and save-only retry (F2, #985).
- [ ] Evaluate bounded capacity for the oldest overdue tunes and record an explicit policy decision; no quota is approved yet. (F4: [#986](https://github.com/sboagy/tunetrees/issues/986))
- [ ] Verify stable per-repertoire tune identities, deterministic preview and Submit, and unchanged fuzz-off behavior. Record or defer the default-setting decision separately (F8, #987).
- [ ] Update scheduling and practice-flow documentation to describe the verified behavior. Update architecture documentation if that behavior changes.
- [ ] Run relevant automated tests, typecheck, lint and formatting checks, then verify desktop/mobile interactions. Check clear action labels and scope, protection of unsaved work, error recovery, date explanations, evaluation controls, keyboard access and responsive layout using the design system's acceptance protocol. Source inspection alone does not establish UI compliance.
- [ ] Complete the parent epic and its documentation/integration PR when agreed child outcomes are resolved or explicitly deferred, combined workflows are verified, and documentation matches shipped behavior. No scheduler rewrite, migration, or mode preference without a demonstrated requirement. ([#961](https://github.com/sboagy/tunetrees/issues/961))

Focused acceptance scenarios:

| Scenario | Required observation |
| --- | --- |
| Monday queue, Thursday first evaluation | Event is Thursday; next due uses Thursday; queue remains Monday |
| Monday rating, Thursday Submit | Reading either queue preserves the entry and practice time. Submit Monday with its original time when valid. An intervening later event leaves the rejected draft intact. |
| Repeat same day/later day; cancel and retry | New event only on successful Submit; old event retained; exact save retry does not duplicate |
| New due tune outside retained queue | No silent membership change; fresh queue selects by current rules |
| Thursday Add More on Monday’s queue (#985) | Rank by Thursday and exclude already-practiced work for that local day. Preserve Monday’s default destination and its same-date siblings. Check explicit additions, repeats, removed tunes, combined lists and retry. |
| Completed tune becomes due again | Flag it without automatically reopening it; Practice Again remains explicit and prior history survives; UI/filter treatment awaits design |
| Same tune in two queues | Read, submit or clear either entry independently. Check Repertoire displays saved values and saved Notes-panel records survive. |
| Explicit empty window versus omitted window | Both reads preserve unrelated evaluations and generate no draft writes. Retain the #992 regression coverage. |
| Sydney morning and legacy UTC windows | Exercise the saved creation bounds and retain the #992 read-preservation regressions. |
| Missing future date, reload and sync | Browsing has no queue-write destination. Preserve existing ratings and outbox. Promote only a still-selected preview if its saved window arrives. Verify a saved ahead-dated queue supports normal practice. |
| Boston short Recall interval | Monday 19:30 EST plus 25 hours is inside local Tuesday. Monday 23:30 EST plus 25 hours falls outside. Exercise both with the minimum already filled. |
| Resume an older queue and deliberately start today | The picker identifies the destination. Cancel preserves the current selection, ratings and unplayed tunes. Reopening the same window needs no leave warning. |
| Remove entries or delete an exact queue | Verify selected instruments, draft disclosure, cancel, retained history and notes, last-entry removal, empty state, re-entry and offline deletion of the older same-date sibling. |
| Several instruments and one shared tune | Check the combined count, pending ratings above the limit, instrument choices and pins. Submit two ratings for one tune. Retry a partial failure without duplicating the successful event. |
| Two devices with edits offline | A delayed edit reaches a returning peer. Deleted drafts disappear. Rejected references remain recoverable. Use normal incremental sync before considering a manual full download. |
| Switch the shared selection (#1060) | With Practice open on both devices, choose an older window on A, then a later choice on B before B pulls. Verify convergence in both directions, no echo writes, entry-owned drafts, missing dependencies and deletion fallback. |
| Combined selection across devices (proposed #1060 coverage) | Restore the same limited, ordered subset and instrument choices without reallocating. Switch back to an individual queue. Keep local empty markers and missing-date previews from replacing the shared choice. |
| Fuzz enabled, equal review counts on distinct tunes | Check independent seeds, repeatability across devices, preview/Submit equality and valid bounds. Equal due dates can occur. |
| Missed week with large backlog | Bounded allocation, unchanged history, explicit priority behavior |
| Fully completed/empty queue, reload | No automatic extra batch; deliberate empty-day selection survives as designed |
| Goal change or remote new event while staged | Stale review/conflict handling; no reuse of incompatible state |
| Off-day, local midnight/DST, two devices | Manual practice allowed; agreed local-day boundaries; older work remains accessible |

The integrated walkthrough remains open. Record the tested revision, fixtures, device sizes, sync sequence, actual observations and gaps. Child-level verification provides starting points in the [entry preservation plan](plans/981_preserve_evaluations.md), [practice-day plan](plans/982_practice_day_boundaries.md), [picker trial](plans/1008_practice_queue_controls.md) and [startup trial](plans/1041_1045_1049_practice_startup.md).

## FSRS-7 / #924 summary

FSRS-7 remains a separate model/data migration, not a prerequisite for #961's draft-safety, preview and queue-day fixes. Its fractional elapsed timing and fast/slow memory components may help closely spaced Recall repetitions; benefit for musical practice is not established. It does not fix queue visibility, Add More ranking, draft deletion or preview writes. The same-day minimum and learning-step policies still require explicit decisions. See [#924](https://github.com/sboagy/tunetrees/issues/924), the [model guide](https://open-spaced-repetition.github.io/ts-fsrs/guide/model/fsrs-7), and the [migration guide](https://open-spaced-repetition.github.io/ts-fsrs/guide/migration) for the separate migration scope.

#924 should be rebased onto #940: modern explicit FSRS-6 API use, event scheduler identity/JSON, and forward learning-progress persistence already exist. Remaining work includes eligible history replay respecting goal/reset boundaries, matching per-card model/config fallback, a place for migrated memory without rewriting history, and offline-client/draft activation safety. Do not assume a new table is necessary or that adding one JSON property is sufficient. The shared card-ID fuzz concern already exists today (F8).

[PR #977](https://github.com/sboagy/tunetrees/pull/977) delivered the package-only update to ts-fsrs 6.0.1 for [#976](https://github.com/sboagy/tunetrees/issues/976). TuneTrees continues to use FSRS-6.

## Verification limits

The 228 tests from November 29 predate the #981 implementation. #992 separately reported 1,571 unit tests and full local E2E success. The December 30 reconciliation reviewed source, tests and merged records at the baseline above. It did not rerun the browser or multi-device scenarios. Production deployment status and the four draft PRs’ implementation quality require separate verification.
