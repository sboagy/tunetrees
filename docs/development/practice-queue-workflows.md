# Practice queue workflows: daily and multi-day practice

Investigation for [epic #961](https://github.com/sboagy/tunetrees/issues/961). Original source references and line numbers refer to November 29 at `03340ae1`. Updated December 3 against [merged PR #992](https://github.com/sboagy/tunetrees/pull/992), commit `178502b6`.

## How to use this document

This is the shared investigation and coordination document for the epic and its nine child issues. Child issues are authoritative for implementation status and issue-specific acceptance. This document records the shared workflow, evidence, decisions and unresolved questions; it is not a declaration that the proposed behavior has shipped.

- **Approved product decisions:** Add More prioritizes today's due work while preserving the selected queue's identity; completed tunes that become due again are flagged and require explicit Practice Again. The flag's UI and precise timing, and practiced-today exclusions, remain open.
- **Proposals awaiting decisions:** practice-day boundaries, minimum-interval policy, oldest-backlog capacity, fuzz defaults, calendar integration and indefinite queue maintenance. Creating a child issue does not approve an unresolved policy or UI design.
- **Verification:** The original investigation ran 228 tests. F3 below records the subsequent implementation and browser evidence for #981. Combined acceptance for the epic remains open.
- **Scope:** support daily and multi-day queues reliably. Perpetual queues remain an explicitly unresolved pattern, not an incidental acceptance requirement. This planning document does not authorize application changes.

Use the [design system](../design/tunetrees-design-system.md) for authoritative UI policy. Keep this document focused on queue behavior and decisions rather than duplicating that policy. Update evidence and decisions as child work lands, and verify source citations against the implementation being changed.

## Conclusion

Daily and multi-day queues can both record practice at the time the musician enters or changes an evaluation. #992 resolved the local evaluation-loss finding. The remaining workflow risks include future previews that create real queues, inconsistent practice-day boundaries, and the cross-device limitations listed under F3.

A queue is a dated selection of work. Its entries can be practiced days later without changing their queue date or requiring a separate scheduler.

The important limitation is freshness: a retained queue does not automatically incorporate newly due tunes, and its completed tunes do not reopen when due again. This is a useful stable-worklist behavior, but it cannot also promise that the musician sees every due review. FSRS accounts for elapsed time when a review happens; it cannot compensate for reviews the user never sees or guarantee desired retention while they are delayed.

The next shared decisions concern future-preview writes and practice-day boundaries. Exercise these alongside the entry-preservation regressions when integrating the remaining children.

## Source context

- [Issue #961](https://github.com/sboagy/tunetrees/issues/961), including both comments: bounded Alpha investigation; documented answer can complete it; consider #959 together without blocking all calendar improvements.
- [Merged PR #940](https://github.com/sboagy/tunetrees/pull/940), merged November 28: configurable goals, FSRS/ladder/plugin dispatch, per-goal allocation, timestamped previews, guarded atomic Submit, displayed-event links, and Practice Again. Its body contains historical checkpoints and contradictory release-status prose; use the actual code and current checked checklist rather than treating every paragraph as current release evidence.
- [Architecture](../../ARCHITECTURE.md), [scheduling reference](../reference/scheduling.md), [practice-flow code map](../practice_flow.md), root/scoped agent guidance, and [design system](../design/tunetrees-design-system.md).
- [#959](https://github.com/sboagy/tunetrees/issues/959): calendar semantics explicitly undecided; values are stored but currently unenforced.
- [ts-fsrs date documentation](https://github.com/open-spaced-repetition/ts-fsrs/blob/v6.0.1/docs/src/en-US/guide/chrono/date.mdx): elapsed review time and due dates are separate. The original investigation used 6.0.0. This branch now pins 6.0.1.

## Terminology and invariants

| Term | Meaning |
| --- | --- |
| Queue date/window | Identity and original selection window of a repertoire's worklist; not a claim that all its practice happened that day |
| Practice time | Timestamp captured when the evaluation is staged; ordinary delayed Submit preserves it |
| Due time | Scheduler recommendation for the next review; an explicit scheduled override takes precedence during selection |
| Completion | This queue row has a submitted event; not a permanent statement that the tune no longer needs practice |
| Current queue | Selected queue, normally the latest available window; older windows remain accessible |
| Goal allocation | Temporary selection/accounting within the combined queue, not another persisted queue |

Maintain separate meanings for queue date, event practice time, due date, and completion/save time. A queue's `completedAt` is written at Submit, whereas the event's `practiced` came from staging. History/reporting should use practice events for practice-day totals.

## What the code establishes

| Behavior | Evidence |
| --- | --- |
| Reload auto-resolves the latest active queue, which may include a persisted future “preview”; a valid explicit selection can override it | `usePracticeQueueDate` auto-resolution, `src/routes/practice/usePracticeQueueDate.ts:394`; `src/lib/services/practice-queue.ts:90` |
| Midnight/completion does not automatically replace it; the rollover prompt appears only for automatic selection, not a manually selected older queue | `src/routes/practice/useRolloverStateMachine.ts:69-92` |
| Loading an existing nonempty queue preserves membership | `updateGoalPracticeQueue`, `src/lib/goals/queue.ts:346`, `action.kind === "load" && active.length > 0` branch |
| Evaluation on an old queue uses now, not queue date | `src/routes/practice/usePracticeEvaluations.ts:300` |
| Submit validates captured inputs, appends an event, updates current due and the selected row's event link | `src/lib/goals/commit.ts`, `readGoalCommitItems`, `writeItem` |
| Practice Again appends; cancellation preserves prior completion | `src/lib/goals/staging.ts`, `practice-session.ts`, `usePracticeEvaluations.ts` |
| Add More targets the selected date and uses that date for classification and practiced-event exclusion | `src/routes/practice/usePracticeSubmit.ts:265`; `src/lib/goals/queue.ts`, `chooseWindows`, `practicedInWindow` |
| Repertoire Add to Review honors a validated preferred/latest queue, including a possible future window | `src/components/repertoire/RepertoireToolbar.tsx:207` |
| Loading or changing queues preserves unsubmitted evaluations. Refresh retains evaluated entries in its own queue. An evaluation in another queue does not exclude the tune from allocation here. | `getPracticeList`, `updateGoalPracticeQueue`, and [read-preservation tests](../../tests/lib/db/practice-read-preservation.test.ts) |
| New allocation favors due today, then recent overdue, then old overdue; top-ups follow only below minimum | `src/lib/goals/queue-allocation.ts` |
| Explicit additions bypass automatic budgets; repeated events are not additional allocation slots | `src/lib/goals/queue.ts`, `selectAdditions`; `src/lib/goals/commit.ts`, `writeItem` |

The older-session manual-add regression described in prior work is not assumed present: the current Repertoire caller explicitly targets the preferred/latest window.

## Scheduler consequences

**Recall / FSRS:** `fsrs.ts` passes predecessor `lastReviewAt` and actual staged practice time to `scheduler.review`. Early and delayed practice therefore use actual elapsed time. No queue-age multiplier, reset, or backdating should be added. This is schedule calculation support, not evidence that any frequency of practice achieves the configured retention.

**Interval ladder:** `ladder.ts` changes index solely according to evaluation action and compatible prior ladder state, then sets due to practice time plus the chosen duration. A missed week does not automatically advance, reset, or penalize the ladder. The musician should choose the outcome that matches current performance. Frequent Advance evaluations can advance quickly even within a day; this is existing action semantics, not a multi-day defect.

**Plugins:** the contract supplies practice time and compatible previous state. Delay sensitivity depends on the plugin; do not promise FSRS-like adaptation. Errors remain unsubmitted with no fallback.

**Same-day repeats:** Practice Again provides explicit per-tune repetition inside an existing queue. It is not an automatic due-card loop or a separate per-card queue mode. Enabling `config.scheduler.allowSameDayReviews` changes FSRS due times, not queue re-entry. With that setting off (`calculateGoalPractice`, `src/lib/goals/calculate.ts:165-167`), the actual minimum helper uses a 25-hour buffer when an interval is under 24 hours; the reference's “next-day minimum” is imprecise. Ladder/plugin fractional intervals remain independent.

**Workload settings:** minima/maxima count queue allocations, not practice events or minutes. Keeping a 30-tune queue for three days does not make the setting a ten-tune-per-day target. Practice Again can produce many events from one slot. FSRS additionally couples finite maximum to an interval cap (`effectiveFsrsMaximum`); do not casually increase the maximum to build a multi-day batch without recognizing that it can shorten Recall intervals. No change to that existing policy is proposed without a separate concrete example.

## Findings and limitations

Findings are ordered by priority below; existing F-identifiers are retained for continuity. Unless a runtime result is explicitly recorded, consequences are **source-derived, not reproduced**. Earlier passing tests did not exercise these newly identified failure paths.

### F3 — Resolved by #992: unsubmitted evaluations belong to individual queue entries

Monday and Thursday entries for the same tune can hold independent evaluations. Practice reads apply only the selected entry’s overrides. Repertoire shows durable saved/submitted values. Notes saved through the Notes panel live in the independent `note` table. Legacy transient note fields, when present, stay with their entry. [Implementation and acceptance](plans/981_preserve_evaluations.md)

The composite foreign key ties an evaluation to its queue row, user, repertoire and tune. Queue reads no longer perform stale-draft cleanup. Entering or changing a rating sets its practice time. Navigation and delayed Submit preserve it. Submit and explicit clear consume only the matching evaluation. A newer submitted event can make an older draft chronologically invalid. The rejected draft remains available for explicit edit or clear. When an earlier submission changes the predecessor of a later draft, refresh that entry and submit again.

#992 reports the full local E2E suite passed and the focused two-client case passed three times on both desktop Chromium and Mobile Chrome. SQLite read-preservation tests and Sydney browser cases cover the former deletion path. The PostgreSQL sync clock now uses transaction-stable timestamps. Three limits remain at the merged pin: independently created conflicting entry IDs can leave an upload pending, a peer may keep a physically deleted evaluation, and an offline edit uploaded late can miss a peer’s incremental pull. [Conflict recovery](https://github.com/sboagy/oosync/issues/93) · [Delete propagation](https://github.com/sboagy/oosync/issues/95) · [Delayed uploads](https://github.com/sboagy/oosync/issues/96)

The merge establishes the implementation baseline. Production rollout requires the coordinated cutover described in the [#981 plan](plans/981_preserve_evaluations.md#simple-single-user-cutover).

### F5 — P2 day-boundary mismatch ([#982](https://github.com/sboagy/tunetrees/issues/982))

Confirmed design consequence: `getPracticeDate()` returns local noon, while `formatAsWindowStart` and `computeSchedulingWindows(..., null)` use that instant's UTC calendar date. Interactive queue callers do not supply `localTzOffsetMinutes`. For US Eastern, Paris and Sydney, the resulting queue window is the named date's 00:00Z through the next 00:00Z, rather than local midnight to local midnight. In US Eastern it starts at 19:00/20:00 the previous local day; in Sydney it starts at 10:00/11:00 on the named local day. Do not generalize the same calendar label to all offsets: at UTC+13/+14, local noon is on the previous UTC date.

Due-today/future classification and `practicedInWindow` follow those UTC windows. US evening practice can count in the following date's window. Navigation and rollover compare local days, so their day boundary disagrees. These consequences are source-derived, not reproduced.

Decide a consistent calendar-date/timezone contract before #959 integration; protect existing persisted queue identities rather than silently relabeling them. DST transitions, extreme offsets, timezone travel, reload and two-device behavior remain verification gaps. Queue data syncs but selected-date intent is device-local (some keys are global); “keep this queue” is not a synchronized lock.

### F6 — P2: future “preview” dates create persisted, syncable queues ([#980](https://github.com/sboagy/tunetrees/issues/980))

`QueueDateSelector.tsx:136,400` marks future dates as previews; `practice.tsx:302` promises changes will not be saved. But `handleQueueDateChange` calls `setManualDate`, which calls `ensureDailyQueue` (`setManualDate`, `usePracticeQueueDate.ts:470`) with load. An empty window allocates real rows and persists them through `queue.ts`. Queue metadata is syncable and normal insert triggers enqueue writes. This contradicts the UI promise; source-derived, not reproduced.

Only Add More has an explicit future-date rejection in the examined interactive paths. Evaluation staging, Submit and Repertoire Add to Review have no equivalent date gate. Test those actions on a persisted future queue and verify that a read-only preview leaves real queue entries and evaluations untouched.

`getLatestActiveQueueWindow` has no today cap and is used by automatic date resolution and Add to Review. The recent-window summary in `syncQueueWindowState` does cap at today. Thus future rows can become the latest automatic/manual-add destination locally or after sync while absent from the recent-date summary. The `selectLatestQueueDate` action uses the capped `latestQueueDate` from that summary (`usePracticeQueueDate.ts:503-504`), so the latest-queue action and automatic reload can select different windows, including after sync. Automatic resolution sets `isManual` false; `useRolloverStateMachine` shows the rollover banner whenever the selected local day differs from today, even if it is in the future. A persisted future queue can therefore display the “Refresh Now” prompt. These interactions, including cross-device behavior, are source-derived, not reproduced.

Define genuine read-only preview semantics or explicitly remove/replace the preview promise. Preferred investigation target: previews should not mutate queues, drafts, outbox or current-selection resolution on another device. Check this alongside #959's calendar boundary before adding calendar features.

### F7 — P2: the 25-hour minimum can miss the next daily queue ([#983](https://github.com/sboagy/tunetrees/issues/983))

`ensureMinimumNextDay` (`practice-date.ts:168`) is a generic date helper that moves a due time under 24 hours from its reference time to reference time +25 hours. `calculateGoalPractice` applies it to FSRS results only when `config.scheduler.allowSameDayReviews` is false (`src/lib/goals/calculate.ts:165-167`), using actual practice time as the reference. Ladder and plugin schedules bypass this policy. An evening Again is due one hour later than the same time the next evening. For example, Monday 19:30 EST becomes Tuesday 20:30 EST (Wednesday 01:30Z), beyond Tuesday's queue end at Wednesday 00:00Z. It is classified `future_topup` and automatically selected only if allocation remains below the goal minimum. This is a concrete daily-practice consequence, source-derived, not reproduced, not merely imprecise documentation. It is timezone/time dependent, not true for every evening session.

Add an acceptance case for this exact boundary plus a session earlier in the day. Decide the intended minimum policy alongside the day-boundary contract; do not silently change FSRS mathematics or the saved same-day preference.

### F1 — Stable queue hides emerging work: confirmed tradeoff, not yet a defect ([#984](https://github.com/sboagy/tunetrees/issues/984))

Example: build Monday's queue; practice A Monday with a Wednesday due date; continue unfinished B on Thursday. A remains completed, and another tune first due Wednesday does not appear automatically. Show Submitted plus Practice Again allows deliberate A repetition; a new queue allows fresh selection. A retained batch can therefore miss short learning/ladder intervals.

Approved behavior: flag completed tunes when they become due again, and let the musician explicitly choose Practice Again. Preserve prior completion/history; do not automatically return the tune to unfinished work. UI design remains deliberately open: no badge placement, toolbar notice, or change to Show Submitted filtering has been approved. Exact due-again timing/day-boundary semantics remain to be specified alongside F5. Tunes outside the queue are a separate visibility question.

### F2 — Add More uses the original date: change to today-based priorities approved ([#985](https://github.com/sboagy/tunetrees/issues/985))

Example: on Thursday while using Monday's queue, an absent tune due Monday ranks as due-today and an absent tune due Thursday ranks as future-top-up. These priorities differ from a fresh Thursday selection. Exclusion of already practiced tunes also checks Monday's event window, not Thursday's; this may offer a tune practiced Thursday elsewhere if it is absent from Monday's queue. Explicit additions can intentionally select future work, so this alone does not establish invalid scheduling.

Approved choice: preserve the destination queue's identity, but prioritize unspecified Add More candidates using what is due today rather than the original queue date. Excluding tunes already practiced today remains a proposed supporting rule, not a separately approved decision. Specific manual selection remains an explicit override. This requires separating destination window from candidate-selection window in the service; simply changing `practiceDate` at the caller is insufficient because `chooseWindows` can restore the old window. The behavior choice is settled; implementation is tracked in #985.

### F4 — Backlog can be perpetually deferred: confirmed ordering consequence ([#986](https://github.com/sboagy/tunetrees/issues/986))

When fresh due/recent-overdue work repeatedly fills a goal's maximum, older overdue tunes receive no automatic slots. Starting a new queue does not guarantee every abandoned tune returns next day. This is existing daily allocation policy, not a reason to modify FSRS. Explicitly add selected neglected tunes or review workload settings. Reserve a backlog quota only if observed practice demonstrates starvation worth fixing.

Maximum 0 (Unlimited) removes maximum-based starvation of eligible overdue candidates, at the cost of an unbounded due queue. It also removes FSRS's population-derived interval cap, while retaining the configured maximum interval. Target-entry draft protections and other eligibility constraints still apply.

`orderGoalCandidates` sorts by priority group, then earliest due time within each group (oldest overdue first; nearest due first for future work):

1. Due today.
2. Recently overdue.
3. Older overdue.
4. Unscheduled tunes, only when `daily.autoNew` is enabled and allocation remains below the minimum.
5. Future tunes, if allocation still remains below the minimum.

Evidence: [queue-allocation.ts](../../src/lib/goals/queue-allocation.ts), `priority` at lines 28-34, `orderGoalCandidates` at lines 72-81, and `allocateGoalQueue` selection limits at lines 104-117 of the reviewed commit. Unscheduled candidates have no due date; ties use goal and tune IDs.

Example: a goal maximum of 10 filled by 10 due-today tunes leaves no slots for older overdue tunes. The backlog has no guaranteed share.

Proposed improvement: reserve some bounded capacity for the oldest overdue tunes, for example 2 of 10 slots, with the remaining 8 following existing priorities. Return unused backlog slots to normal allocation. This could advance neglected work without increasing the maximum; neither the quota nor this policy is approved.

### F8 — Latent fuzz correlation when enabled ([#987](https://github.com/sboagy/tunetrees/issues/987))

`fsrs.ts:50,86` supplies the same `cardId: "goal-preview"` for every tune. Installed ts-fsrs fuzz middleware seeds its random generator from card ID plus repetitions (`node_modules/ts-fsrs/dist/middlewares-*.mjs`, seed around line 455). Tunes with the same repetition count therefore share a random factor. This reduces independent workload spreading; it does not imply identical due dates when base intervals/ranges differ. Fuzz defaults off (`builtins.ts:159`), but is a per-goal option. Source-derived, not reproduced; track as an existing conditional concern, not only future #924 work. Stable tune/repertoire identity and deterministic preview/commit behavior need joint verification if addressed.

Proposed approach: replace the shared placeholder with a stable scheduler ID unique to each tune within its repertoire, derived from those existing identities. Keep that identity stable when the tune appears in different queue entries. Use that same ID for initial scheduling, subsequent reviews, previews and Submit recalculation, including after reload and on other devices. The same tune and inputs should produce repeatable results, while different tunes receive independently varied intervals. Do not generate a new random ID on each calculation. Verify interval bounds and preview/Submit consistency; independent seeds do not guarantee different due dates for every pair of tunes. This remains a proposal, not an implemented change.

Investigate whether fuzz should be on by default for Recall/FSRS goals. Compare enabled and disabled scheduling on representative practice histories, looking at clustered due dates, daily workload limits, multi-day/perpetual queues, and short intervals where fuzz may have little or no effect. Assess whether spreading the workload helps the musician and whether the resulting dates remain understandable, including interaction with interval caps and the minimum-time policy. Address the shared-ID problem before judging fuzz's effectiveness. Any proposed default change must distinguish new/default configurations from existing user choices, preserve explicit overrides, and explain effects on future reviews without rewriting history or existing due dates. No default change is decided or approved yet.

## Proposed musician workflow

The [draft user guide](../user/practice-workflows.md) translates these workflows into musician-facing instructions. The publication checklist below identifies decisions and interaction checks needed before publication; it does not approve additional behavior.

The workflows below assume the #992 implementation. A musician may leave an unsubmitted evaluation in its queue and return later. Cross-device limits are listed in F3.

### One queue per practice day

1. Set each goal's automatic workload to something manageable. The combined workload is the sum of selected goals; there is no global cap.
2. At the next practice session, build or select today's queue. Previous evaluations remain with their original entries. The rollover prompt appears only when selection is automatic; after manually selecting an older queue, choose today's date explicitly instead of waiting for that prompt. Selecting today clears the manual flag (`setManualDate`), returning to automatic selection and its rollover behavior; it does not itself guarantee that today's queue has been allocated.
3. Play a tune, choose its current-goal evaluation, and Submit during or at the end of the session. Selection is a draft until Submit.
4. Stop when time is up. Unplayed tunes receive no fictitious event and their due dates are not advanced. A later new queue selects them according to due/backlog priority and available slots, not guaranteed carry-forward membership.
5. Use Practice Again for an intentional extra pass, or Add More/manual selection for extra work. These are workload exceptions.

### One queue over several days

1. Keep the current queue when returning. Its date names the batch, not today's practice date. A manually selected older queue suppresses the rollover prompt; use explicit date navigation when ready to change it.
2. Work through unfinished tunes at a sustainable pace; evaluate each actual session and Submit it.
3. To repeat a completed tune, reveal submitted rows and choose Practice Again. This records another event and leaves earlier history intact.
4. Decide deliberately when to revisit fresh due work. Build today's queue when ready to reprioritize. Submit earlier ratings for the same tune first to keep practice history in order. Use Add More to extend the batch, recognizing its current original-date ranking until the approved today-based behavior in F2 is implemented.
5. Do not require finishing every item before changing queues, and do not mark unplayed work complete. After a long break, either resume the familiar batch or start a fresh prioritized queue.

### Other useful patterns

- Hybrid: retain a batch for two or three sessions, then refresh the selection. This needs no separate mode.
- Focused rehearsal: manually add chosen repertoire tunes and repeat them; automatic allocation can be minimized. This is deliberate preparation, not a claim of following every scheduler recommendation.
- Extra short session: practice a few queued tunes on an otherwise non-practice day. Calendar preferences should not prohibit it.
- Perpetual queue — unresolved pattern requiring more work; see [Perpetual queue](#perpetual-queue) below.

No required mode switch is recommended for daily and multi-day practice. The musician chooses when to replace a selection; the existing event/scheduler model provides the foundation for both. This does not establish full support for a perpetual queue.

#### Perpetual queue

Unresolved pattern requiring more work: keep one queue indefinitely, adding and removing tunes as practice needs change instead of creating a new dated queue. This depends on queue removal (#955), implementing today's priorities for Add More, designing due-again flagging with explicit Practice Again, and protecting entry-owned evaluations during removal and resolving day-boundary behavior. Define empty-queue persistence and whether removed tunes may re-enter before treating this as a supported workflow.

Protect issue #961's scope boundary by distinguishing between **supporting daily and multi-day queues reliably** and **supporting an indefinitely maintained queue**. The latter introduces additional decisions about removal, re-entry, empty queues, and discoverability. It may be valuable to the musician, but it deserves an explicit choice rather than becoming an incidental requirement.

Several existing child issues address capabilities useful to both patterns. Completing those shared capabilities does not, by itself, approve perpetual-queue support or make it an additional acceptance requirement for this epic. Decide explicitly whether any remaining perpetual-queue work belongs in #961 or a separate follow-up.

## User-guide review and publication checklist

The user guide describes the reviewed behavior, with a single known-issues notice. Approved future behavior belongs here until implemented and verified: Add More should prioritize today, and submitted tunes becoming due again should be discoverable without automatically reopening them. Precise timing, hidden-row treatment and controls remain open.

Writing the guide exposed these product questions; they are candidates for investigation, not newly approved UI requirements:

- **Starting today:** provide a discoverable route whether today's queue exists or not, including after manual selection (#961, #982). At the reviewed source, desktop has a visible **New Practice Queue** label. Mobile has an amber list/arrow icon beside Submit with a screen-reader label of the same name; the review's claim that both layouts are tooltip-only is incorrect. Touch discoverability still needs evaluation. A consistently available, visibly labeled action is a proposal, not a settled design.
- **Finding submitted tunes:** verify users can discover repeats and due-again tunes when Show Submitted is off (#984). Do not rely on documentation to repair an undiscoverable interaction.
- **New work outside a retained queue:** consider whether an in-app indication of other due tunes would help (#984, #985). No count, badge or additional toolbar control is approved. A suggested checkpoint after a few sessions is workflow advice, not a scheduler guarantee or fixed refresh policy.
- **Preview and day boundaries:** use the evaluation-preservation tests from #992 as regressions when verifying previews and day classification (#980, #982, #983).

The review's suggested “most recently due first” wording would misdescribe sorting within overdue groups. The user guide instead explains the outcome: today's and recently overdue work can fill the queue before older neglected tunes.

### Publication checklist

- [ ] Link the user guide's first explanation of goals to a musician-facing goals guide when that document exists.

- [x] Describe entry-owned evaluations and independently saved Notes-panel records (F3, #981, #992).
- [ ] Specify and test the exact route to today's queue when it exists and when it does not, including after manual selection. Distinguish selecting, refreshing, and adding work; verify labels and placement on desktop and mobile (#961, #982).
- [ ] Resolve day boundaries and the short-interval minimum so “today” and “next day” have an explanation musicians can rely on (#982, #983).
- [ ] Verify Add More uses today's priorities; decide how tunes already practiced today are handled before updating the user instructions (#985).
- [ ] Design and verify due-again discovery, including when submitted tunes are hidden, before adding a click-by-click instruction (#984).
- [ ] Add queue-removal instructions only after its controls, draft handling, re-entry and empty-queue behavior are agreed (#955). Keep perpetual queues explicitly unresolved unless separately approved.
- [ ] Verify future-date previews do not save queues or affect selection before documenting them as previews (#980).
- [ ] Walk through Monday-to-Thursday practice, an incomplete daily queue, an empty queue, a repeat/cancel, and a device switch. Check that the guide explains every decision without requiring knowledge of the scheduler implementation.
- [ ] Reconcile the older Getting Started, Features and FAQ guidance before publication. In particular, browser reload does not regenerate the queue, refresh is not a safe recovery instruction for unsubmitted work, and practice is not limited to Recall ratings.

- [ ] Verify the grid instructions in the actual app and separately establish the flashcard repeat path before broadening the guide's scope. Add labeled desktop/mobile screenshots when controls stabilize.
- [ ] Walk through the device-switch guidance with the three sync limitations in F3.

## #959 calendar recommendation — proposed, not approved

Start with explicit preferred weekdays controlling automatic queue allocation. Preserve scheduler due timestamps and overdue age; don't move every due date onto a calendar day. Off-day manual selection, Add More, Practice Again, and continuing an existing queue remain available. Returning after missed days uses normal goal limits and overdue priorities, without multiplying the queue size by the days missed or inventing missed-practice events.

Define an explicit request for a new queue on an off-day as a deliberate override with understandable wording. Calendar edits affect future allocation requests; they do not rewrite existing queues, history, due dates, or previews. Unspecified weekdays preserve existing behavior. Decide local calendar-day/timezone semantics before implementing; unsupported stored rules must not silently appear active. Date exceptions and advanced rules can follow separately.

This keeps #959 in TuneTrees' allocation layer and preserves the scheduler contract. It does not require schema/Worker/codegen changes based on current evidence. If implementation reveals such a need, read shared PWA architecture, apply the schema compatibility gate, and use additive source migrations/codegen with old-browser overlap explicitly considered.

## Documentation cross-check

`docs/reference/scheduling.md` correctly describes important domain boundaries, but it does not accurately describe the complete interactive lifecycle. Needed corrections and clarifications after behavior is decided/verified:

- “Daily queue” can be retained across several days; explain manual rollover and its consequences.
- Explain how Refresh preserves entry-owned evaluations and how Notes-panel saves work independently (F3).
- Queue selection uses UTC-day windows in the examined interactive paths while navigation uses local days (F5).
- Future dates currently create real persisted queues despite read-only preview wording (F6).
- Explain Add More's date anchor and that limits count allocations rather than total events/day.
- Explain that Practice Again is explicit; due-time passage never automatically reopens a completed row.
- Specify the actual +25-hour minimum for short FSRS intervals when `allowSameDayReviews` is false and its next-daily-queue consequence (F7). Correct both `docs/reference/scheduling.md:36` ("next-day minimum") and the `ensureMinimumNextDay` JSDoc in `src/lib/utils/practice-date.ts:145-167`, whose midnight promise/example contradict the implementation. Coordinate these corrections with the agreed minimum-time policy.
- Remove/update historical release prose separately if current deployment evidence warrants it; `ARCHITECTURE.md` still ends its practice storage section with production cutover pending, while #940's checklist marks execution complete. This investigation did not independently verify production.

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
- [ ] Verify whether opening a future-date “preview” saves a real queue and causes it to become the default queue on reload or another device. Decide what preview is allowed to change, then make its behavior match its promise that changes will not be saved. (F6: [#980](https://github.com/sboagy/tunetrees/issues/980))
- [ ] Decide whether practice days follow the user's local midnight or UTC midnight, and what “next-day minimum” should mean. Check the current 25-hour minimum with concrete evening-session examples: a tune may be omitted from the next day's automatic queue. Preserve existing queues and their history when correcting date handling. (F5: [#982](https://github.com/sboagy/tunetrees/issues/982), F7: [#983](https://github.com/sboagy/tunetrees/issues/983))
- [x] Decide Add More's priority date: use what is due today while adding to the retained queue. (F2: [#985](https://github.com/sboagy/tunetrees/issues/985))
- [x] Decide due-again behavior: flag completed tunes and require an explicit Practice Again action. (F1: [#984](https://github.com/sboagy/tunetrees/issues/984))
- [ ] Design how completed tunes are flagged as due again, including how users discover them when Show Submitted is off. No badge, notice, or filtering change is approved yet. Separately decide exactly when the flag appears and whether Add More should exclude tunes already practiced today. (F1: [#984](https://github.com/sboagy/tunetrees/issues/984), F2: [#985](https://github.com/sboagy/tunetrees/issues/985), F5: [#982](https://github.com/sboagy/tunetrees/issues/982))
- [ ] Review the proposal that preferred weekdays control queue allocation while leaving scheduler due dates unchanged. Keep implementation in the linked, separate calendar issue [#959](https://github.com/sboagy/tunetrees/issues/959); it is not a child of this epic. (F1: [#984](https://github.com/sboagy/tunetrees/issues/984), F4: [#986](https://github.com/sboagy/tunetrees/issues/986), F5: [#982](https://github.com/sboagy/tunetrees/issues/982), F7: [#983](https://github.com/sboagy/tunetrees/issues/983))
- [ ] Exercise entry preservation in combination with remaining child changes and the scenarios below in the actual app, including desktop, mobile and relevant sync behavior, when browser/dev-server work is authorized and available. (F3: [#981](https://github.com/sboagy/tunetrees/issues/981), F5: [#982](https://github.com/sboagy/tunetrees/issues/982), F6: [#980](https://github.com/sboagy/tunetrees/issues/980))
- [ ] Fix unintended writes from future previews, and inconsistent day boundaries first. Then implement Add More's approved today-based priorities. Preserve submitted history and valid drafts throughout. (F2: [#985](https://github.com/sboagy/tunetrees/issues/985), F3: [#981](https://github.com/sboagy/tunetrees/issues/981), F5: [#982](https://github.com/sboagy/tunetrees/issues/982), F6: [#980](https://github.com/sboagy/tunetrees/issues/980), F7: [#983](https://github.com/sboagy/tunetrees/issues/983))
- [ ] Evaluate bounded capacity for the oldest overdue tunes and record an explicit policy decision; no quota is approved yet. (F4: [#986](https://github.com/sboagy/tunetrees/issues/986))
- [ ] Track the shared randomization seed separately: when interval randomization (“fuzz”) is enabled, tunes with the same review count currently receive the same random factor. Any correction must keep scheduling previews and submitted results consistent. (F8: [#987](https://github.com/sboagy/tunetrees/issues/987))
- [ ] Deliver queue removal with safe draft handling, re-entry rules and intentionally empty queues. ([#955](https://github.com/sboagy/tunetrees/issues/955))
- [ ] Update scheduling and practice-flow documentation to describe the verified behavior. Update architecture documentation if that behavior changes. Coordinate toolbar changes with child issue [#955](https://github.com/sboagy/tunetrees/issues/955), which covers removing selected tunes from a practice queue, rather than expanding this into a general redesign.
- [ ] Run relevant automated tests, typecheck, lint and formatting checks, then verify desktop/mobile interactions. Check clear action labels and scope, protection of unsaved work, error recovery, date explanations, evaluation controls, keyboard access and responsive layout using the design system's acceptance protocol. Source inspection alone does not establish UI compliance.
- [ ] Complete the parent epic and its documentation/integration PR when agreed child outcomes are resolved or explicitly deferred, combined workflows are verified, and documentation matches shipped behavior. No scheduler rewrite, migration, or mode preference without a demonstrated requirement. ([#961](https://github.com/sboagy/tunetrees/issues/961))

Focused acceptance scenarios:

| Scenario | Required observation |
| --- | --- |
| Monday queue, Thursday first evaluation | Event is Thursday; next due uses Thursday; queue remains Monday |
| Monday rating, Thursday Submit | Reading either queue preserves the entry and practice time. Submit Monday with its original time when valid. An intervening later event leaves the rejected draft intact. |
| Repeat same day/later day; cancel and retry | New event only on successful Submit; old event retained; exact save retry does not duplicate |
| New due tune outside retained queue | No silent membership change; fresh queue selects by current rules |
| Add More on old queue | Prioritize what is due today; original queue identity preserved; decide practiced-today exclusion separately |
| Completed tune becomes due again | Flag it without automatically reopening it; Practice Again remains explicit and prior history survives; UI/filter treatment awaits design |
| Same tune in two queues | Read, submit or clear either entry independently. Check Repertoire displays saved values and saved Notes-panel records survive. |
| Explicit empty window versus omitted window | Both reads preserve unrelated evaluations and generate no draft writes. Retain the #992 regression coverage. |
| Sydney morning before UTC window start | Keep the existing browser regression for a staged rating across reload while changing day-boundary policy. |
| Future date preview, then reload/latest/Add to Review | Verify current queue writes, capped latest action versus uncapped reload, and future-queue rollover banner; acceptance: preview is read-only, leaves drafts/outbox/automatic and latest destinations unchanged locally and after sync, and cannot cause a spurious future-queue “Refresh Now” prompt |
| Monday 19:30 EST Again, next day's queue | Verify +25h due is Wednesday 01:30Z and `future_topup` under current policy; assert the explicitly agreed corrected behavior, including when minimum is already met |
| Automatic versus manual old-date selection | Rollover prompt only in automatic mode today; both intended workflows expose an understandable explicit next-queue path |
| Two devices, including an offline edit | Verify the supported reconnect and Submit path. Track conflicting entry IDs, returning-peer deletes and delayed incremental uploads separately under the upstream issues in F3. |
| Fuzz enabled, equal reps on two distinct tunes | Inspect shared-factor correlation; any future identity fix retains deterministic preview/commit and valid fuzz bounds |
| Missed week with large backlog | Bounded allocation, unchanged history, explicit priority behavior |
| Fully completed/empty queue, reload | No automatic extra batch; deliberate empty-day selection survives as designed |
| Goal change or remote new event while staged | Stale review/conflict handling; no reuse of incompatible state |
| Off-day, local midnight/DST, two devices | Manual practice allowed; agreed local-day boundaries; older work remains accessible |

The combined acceptance matrix still needs an integrated walkthrough. For completed child-level verification see F3.

## FSRS-7 / #924 summary

FSRS-7 remains a separate model/data migration, not a prerequisite for #961's draft-safety, preview and queue-day fixes. Its fractional elapsed timing and fast/slow memory components may help closely spaced Recall repetitions; benefit for musical practice is not established. It does not fix queue visibility, Add More ranking, draft deletion or preview writes. The same-day minimum and learning-step policies still require explicit decisions. See [#924](https://github.com/sboagy/tunetrees/issues/924), the [model guide](https://open-spaced-repetition.github.io/ts-fsrs/guide/model/fsrs-7), and the [migration guide](https://open-spaced-repetition.github.io/ts-fsrs/guide/migration) for the separate migration scope.

#924 should be rebased onto #940: modern explicit FSRS-6 API use, event scheduler identity/JSON, and forward learning-progress persistence already exist. Remaining work includes eligible history replay respecting goal/reset boundaries, matching per-card model/config fallback, a place for migrated memory without rewriting history, and offline-client/draft activation safety. Do not assume a new table is necessary or that adding one JSON property is sufficient. The shared card-ID fuzz concern already exists today (F8).

The branch uses ts-fsrs 6.0.1 with FSRS-6. The package-only update is tracked in [#976](https://github.com/sboagy/tunetrees/issues/976). The FSRS-7 history audit and migration remain separate.

## Verification limits

The 228 tests from November 29 predate the #981 implementation. #992 separately reports 1,571 unit tests and full local E2E success. See F3 for the specific two-client scope and outstanding upstream limitations.

The remaining preview, day-boundary, allocation and UI scenarios need their own acceptance evidence. Production cutover status was outside this review.
