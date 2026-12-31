# #986: Should a bounded queue reserve capacity for the oldest overdue tunes?

**Investigation complete; policy decision pending.** Nothing described here has shipped. Production scheduling, settings and schema are unchanged. [Issue #986](https://github.com/sboagy/tunetrees/issues/986) · Finding F4 of [epic #961](https://github.com/sboagy/tunetrees/issues/961)

This document covers the recommendation, current behaviour, method, results, design details for a later implementation, and the decisions that need human approval.

## Recommendation

**Reserve a small, fixed share for old-overdue work**, delivered as a separate change after approval. Keep current behaviour until then.

| Question | Recommendation |
| --- | --- |
| Share for each goal with finite maximum M | `k = 0` if M < 5, otherwise `max(1, floor(M / 10))`. So 1 of 10, 2 of 20, 5 of 50. |
| Combined instrument session with limit L | Apply the same formula to L, choosing the oldest across the selected repertoires. |
| Which tunes qualify | The existing `old_overdue` category (older than the goal's delinquency window), oldest first. |
| Unused share | Returns to the normal priorities. |
| Fixed or configurable | Fixed. No setting, schema change or migration. |
| Unlimited (maximum 0) | No reservation is needed. |
| Presentation | Reserved tunes must not be last in the queue. |
| Add More | Unchanged. |

**All three parts are required:** per-goal allocation, combined-session merging and presentation order. A per-goal change alone has no effect in combined sessions above the limit ([table 5](#5-combined-instrument-queues)) or for a musician who regularly stops before the end of the queue ([table 2](#2-partial-sessions)). If those parts will not be done, **no change** is better than a rule that appears to work and does not.

The main reasons:

- Under current rules, a saturated goal can leave the same oldest tunes unplayed indefinitely.
- While there is spare capacity, a reservation costs little or nothing.
- It never changes total workload or backlog size. It changes which tunes wait.
- 1 in 10 is the cautious choice. At exact capacity, 2 in 10 roughly halves the wait for the original backlog; under overload the gain is smaller. It displaces twice as much newer work.

This recommendation **does not help goals with a maximum of 2–4**, including the default maximum of 2 for Learn, Fluency, Session, Polish and custom goals. One slot there is 25–50% of the automatic workload. See [decisions](#decisions-needing-approval).

A reasonable alternative is **no change for Invited Alpha**. The shared workflow investigation suggested reserving a quota only if observed practice demonstrates starvation worth fixing. These simulations show the mechanism and its conditions. They do not show how often real musicians meet them.

### Decision record

| | |
| --- | --- |
| Recommended | Fixed reservation as above, as a follow-up change |
| Decision (@sboagy) | _Pending_ |
| Implemented | No |

## Current behaviour

- `orderGoalCandidates` orders due today, recently overdue, then old overdue, oldest first within each ([source](../../../src/lib/goals/queue-allocation.ts)). `allocateGoalQueue` fills each goal's maximum in that order. Retained completed, drafted and manual entries count against it.
- Pins are held first, even beyond the maximum.
- Add More takes the next tunes in the same order and may exceed the maximum ([source](../../../src/lib/goals/queue.ts)).
- A combined session builds each repertoire's candidates, then `allocateCombinedTunes` cuts them to one limit, taking turns between repertoires ([source](../../../src/lib/goals/combined-queue.ts)).
- The practice grid sorts by bucket, so old-overdue rows (bucket 4) appear after due-today and recently overdue rows ([source](../../../src/lib/db/queries/practice.ts)).
- Maximum 0 (Unlimited) queues all due work. It also removes FSRS's population-derived interval cap ([source](../../../src/lib/goals/fsrs.ts)).

## Method

[`scripts/simulate-oldest-overdue.ts`](../../../scripts/simulate-oldest-overdue.ts) imports the production classification, ordering, allocation, combined merger and FSRS-6 functions. A reservation is modelled by passing the chosen old tunes to `allocateGoalQueue` as already held, as pins are today. It uses no random numbers or current time, and writes nothing.

From the repository root, after `npm ci`:

```sh
node --input-type=module -e "const { runnerImport } = await import('vite'); await runnerImport('./scripts/simulate-oldest-overdue.ts', { resolve: { alias: { '@': process.cwd() + '/src' } } })"
```

**Arrival-stream model (tables 1–5).** A fixed number of tunes becomes due each day. A played tune does not return within the 90 days. Each goal starts with an "original backlog" of old tunes (30 unless the combined table says 15 per repertoire), three per due date, the newest 8 days overdue. Each practice day allocates a fresh queue.

**Closed-loop model (table 7).** A fixed library starts 8–127 days overdue. Every played tune is rated Good and rescheduled by FSRS-6 under the Recall defaults and effective interval cap, for 365 days.

**State checks (table 6).** Single allocations with retained, excluded and pinned rows.

**Policies.** Current; fixed 1 or 2 slots; `floor(10%)`, `ceil(10%)` and `floor(20%)`; and the proposed rule above. At a maximum of 10, the proportional rules equal Fixed 1 or Fixed 2, so tables omit the duplicates.

**Assumptions and limits**

- Delinquency window 7 days, UTC, minimum 0 (no unscheduled or future top-ups), one session per practice day.
- The whole queue is played except in table 2.
- No lapses, lower ratings, fuzz or newly learned tunes. Very overdue tunes are in practice more likely to lapse, which adds work.
- Combined repertoires share no tunes. Sync, multiple devices and saved queues carried between days are not simulated.
- Reservations exist only in the script. Grid order is modelled from the bucket sort, not exercised in the app.

**Measures.** _Original backlog played_ shows whether the same oldest tunes are ever reached. _Waiting_ is the number of due tunes not yet played, which shows backlog growth. _Oldest waiting_ is the age of the oldest of them at the end. _Longest wait_ is the most sessions any tune was left unplayed. _Played on due day_ shows newly due work displaced.

## Results

### Backlog growth and repeated exclusion are different problems

- **Growth** depends only on how much becomes due compared with how much is played. In table 1, the waiting counts are identical for every policy. Only raising the maximum, practising more or having less due work changes them.
- **Repeated exclusion** depends on allocation order. In scenario B, the backlog stays at exactly 30, yet under current rules it is the same 30 tunes for all 90 sessions.

It happens when due-today plus recently overdue work keeps filling the maximum (B, C, E, F). With spare capacity (A, D) or after a temporary break that later clears (G), current rules reach the old tunes. After a long break followed by heavy load (H), a reservation makes little difference within the period.

With `k` reserved slots that are actually played, an old tune with `R` older tunes ahead of it is reached within `ceil((R + 1) / k)` sessions while it stays eligible. Where `k` is at least 1, no eligible tune is skipped forever. If work turns old faster than `k` per session, the wait still grows (scenario C).

### 1. Arrival stream

Maximum 10, 90 days.

| Scenario | Policy | Original backlog played | Waiting at day 30 / 60 / 90 | Oldest waiting (days) | Longest wait (sessions) | Played on due day | Total played | Largest queue |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A. Daily, 7 due/day | Current | 30/30 | 0 / 0 / 0 | 0 | 9 | 630 | 660 | 10 |
| A. Daily, 7 due/day | Fixed 1 | 30/30 | 0 / 0 / 0 | 0 | 9 | 630 | 660 | 10 |
| A. Daily, 7 due/day | Fixed 2 | 30/30 | 0 / 0 / 0 | 0 | 9 | 630 | 660 | 10 |
| B. Daily, 10 due/day | Current | 0/30 | 30 / 30 / 30 | 106 | 90 | 900 | 900 | 10 |
| B. Daily, 10 due/day | Fixed 1 | 30/30 | 30 / 30 / 30 | 29 | 30 | 810 | 900 | 10 |
| B. Daily, 10 due/day | Fixed 2 | 30/30 | 30 / 30 / 30 | 14 | 15 | 720 | 900 | 10 |
| C. Daily, 13 due/day | Current | 0/30 | 120 / 210 / 300 | 106 | 90 | 900 | 900 | 10 |
| C. Daily, 13 due/day | Fixed 1 | 30/30 | 120 / 210 / 300 | 74 | 75 | 810 | 900 | 10 |
| C. Daily, 13 due/day | Fixed 2 | 30/30 | 120 / 210 / 300 | 59 | 60 | 720 | 900 | 10 |
| D. Every 3rd day, 3 due/day | Current | 30/30 | 20 / 10 / 6 | 1 | 23 | 90 | 294 | 10 |
| D. Every 3rd day, 3 due/day | Fixed 1 | 30/30 | 20 / 10 / 6 | 1 | 23 | 90 | 294 | 10 |
| D. Every 3rd day, 3 due/day | Fixed 2 | 30/30 | 20 / 10 / 6 | 1 | 12 | 90 | 294 | 10 |
| E. Every 3rd day, 4 due/day | Current | 6/30 | 50 / 70 / 90 | 104 | 30 | 120 | 300 | 10 |
| E. Every 3rd day, 4 due/day | Fixed 1 | 30/30 | 50 / 70 / 90 | 76 | 25 | 120 | 300 | 10 |
| E. Every 3rd day, 4 due/day | Fixed 2 | 30/30 | 50 / 70 / 90 | 58 | 19 | 120 | 300 | 10 |
| F. Weekly, 2 due/day | Current | 8/30 | 40 / 60 / 80 | 104 | 13 | 26 | 130 | 10 |
| F. Weekly, 2 due/day | Fixed 1 | 20/30 | 40 / 60 / 80 | 100 | 13 | 26 | 130 | 10 |
| F. Weekly, 2 due/day | Fixed 2 | 30/30 | 40 / 60 / 80 | 84 | 12 | 26 | 130 | 10 |
| G. Days 0–13 missed, 5 due/day | Current | 30/30 | 20 / 0 / 0 | 0 | 19 | 380 | 480 | 10 |
| G. Days 0–13 missed, 5 due/day | Fixed 1 | 30/30 | 20 / 0 / 0 | 0 | 19 | 380 | 480 | 10 |
| G. Days 0–13 missed, 5 due/day | Fixed 2 | 30/30 | 20 / 0 / 0 | 0 | 19 | 380 | 480 | 10 |
| H. Days 30–59 missed, 8 due/day | Current | 30/30 | 0 / 240 / 180 | 54 | 30 | 480 | 570 | 10 |
| H. Days 30–59 missed, 8 due/day | Fixed 1 | 30/30 | 0 / 240 / 180 | 53 | 30 | 480 | 570 | 10 |
| H. Days 30–59 missed, 8 due/day | Fixed 2 | 30/30 | 0 / 240 / 180 | 52 | 30 | 480 | 570 | 10 |

### Tradeoff: what waits instead

- **Daily practice at capacity (B):** Fixed 1 moves 90 plays from due-day to older work (900 to 810), one per session. The oldest waiting tune falls from 106 to 29 days overdue. Those displaced newer tunes now wait their turn. Fixed 2 gives 720 and 14 days.
- **Multi-day practice (E, F):** plays on the due day are unchanged. The reserved slots come from recently overdue work.
- **Total plays and largest queue** are the same under every policy.

### 2. Partial sessions

The queue holds 10, but the musician plays the first 7.

| Policy | Reserved rows | Original backlog played | Played on due day |
| --- | --- | --- | --- |
| Current | grid order (last) | 0/30 | 630 |
| Current | first | 0/30 | 630 |
| Fixed 1 | grid order (last) | 0/30 | 630 |
| Fixed 1 | first | 30/30 | 540 |
| Fixed 2 | grid order (last) | 0/30 | 630 |
| Fixed 2 | first | 30/30 | 450 |

In grid order, the reserved rows are exactly the ones never reached.

### 3. Small, large and Unlimited maxima

Each cell shows reserved slots and original backlog played, with as many tunes due each day as the maximum.

| Maximum | Current | Fixed 1 | Fixed 2 | floor(10%) | ceil(10%) | floor(20%) | Proposed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 1 slot(s), 30/30 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 0 slot(s), 0/30 | 0 slot(s), 0/30 |
| 2 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 0 slot(s), 0/30 | 0 slot(s), 0/30 |
| 3 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 0 slot(s), 0/30 | 0 slot(s), 0/30 |
| 5 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 1 slot(s), 30/30 | 1 slot(s), 30/30 |
| 10 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 1 slot(s), 30/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 1 slot(s), 30/30 |
| 20 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 2 slot(s), 30/30 | 2 slot(s), 30/30 | 4 slot(s), 30/30 | 2 slot(s), 30/30 |
| 50 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 5 slot(s), 30/30 | 5 slot(s), 30/30 | 10 slot(s), 30/30 | 5 slot(s), 30/30 |

At a maximum of 1, any reservation gives old work the only slot, so newly due tunes wait until the old backlog is gone. Unlimited reaches everything, but at 10 due a day its largest queue is 40 with regular practice and 180 after two missed weeks. It is not a substitute for a bounded policy.

### 4. Multiple goals

Recall has spare capacity and Fluency is overloaded. Maxima are independent, so Recall's spare slots do not help Fluency. The reservation is per goal, and rules that round down to zero leave the small goal unchanged.

| Policy | Goal | Maximum | Original backlog played | Oldest waiting (days) | Played on due day |
| --- | --- | --- | --- | --- | --- |
| Current | recall | 10 | 30/30 | 0 | 630 |
| Current | fluency | 2 | 0/30 | 106 | 180 |
| Fixed 1 | recall | 10 | 30/30 | 0 | 630 |
| Fixed 1 | fluency | 2 | 30/30 | 59 | 90 |
| ceil(10%) | recall | 10 | 30/30 | 0 | 630 |
| ceil(10%) | fluency | 2 | 30/30 | 59 | 90 |
| floor(20%) | recall | 10 | 30/30 | 0 | 630 |
| floor(20%) | fluency | 2 | 0/30 | 106 | 180 |
| Proposed | recall | 10 | 30/30 | 0 | 630 |
| Proposed | fluency | 2 | 0/30 | 106 | 180 |

### 5. Combined instrument queues

The combined limit of 10 is a second cap. It can starve old work even when each repertoire is within its own maximum (2 × 6 and 3 × 4). Each repertoire's list is cut from the end, so per-goal reservations are dropped.

| Repertoires × due/day | Policy | Reservation applied | Original backlog played | Total played |
| --- | --- | --- | --- | --- |
| 2 × 4 | Current | none | 30/30 | 750 |
| 2 × 4 | Fixed 1 | per goal only | 30/30 | 750 |
| 2 × 4 | Fixed 1 | per goal and combined | 30/30 | 750 |
| 2 × 4 | Fixed 2 | per goal only | 30/30 | 750 |
| 2 × 4 | Fixed 2 | per goal and combined | 30/30 | 750 |
| 2 × 6 | Current | none | 0/30 | 900 |
| 2 × 6 | Fixed 1 | per goal only | 0/30 | 900 |
| 2 × 6 | Fixed 1 | per goal and combined | 30/30 | 900 |
| 2 × 6 | Fixed 2 | per goal only | 0/30 | 900 |
| 2 × 6 | Fixed 2 | per goal and combined | 30/30 | 900 |
| 3 × 4 | Current | none | 0/45 | 900 |
| 3 × 4 | Fixed 1 | per goal only | 0/45 | 900 |
| 3 × 4 | Fixed 1 | per goal and combined | 45/45 | 900 |
| 3 × 4 | Fixed 2 | per goal only | 0/45 | 900 |
| 3 × 4 | Fixed 2 | per goal and combined | 45/45 | 900 |

### 6. Retained rows, sibling windows, pins and Add More

Each pool has 12 due-today and 12 old tunes.

| State | Result |
| --- | --- |
| New queue, Current | 10 today / 0 old |
| New queue, Fixed 2 | 8 today / 2 old |
| Refresh after 2 old + 3 today completed; retained old counts | 5 today / 0 old added |
| Refresh after 2 old + 3 today completed; retained old ignored | 3 today / 2 old added |
| 9 retained manual rows | 0 today / 1 old added |
| Two oldest reserved by a same-date sibling window | reserves old-02, old-03 |
| 8 pins | 2 reserved; queue 10 |
| 9 pins | 1 reserved; queue 10 |
| 12 pins | 0 reserved; queue 12 |
| Add More 2 after Fixed 2 (production ordering, no reservation) | 2 today / 0 old |

### 7. Closed-loop FSRS-6

| Library, practice | Interval cap (days) | Policy | Never played | Overdue at day 90 / 180 / 365 | Oldest waiting at end (days) | Worst overdue (days) | Total played | Largest queue |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 200, daily | 60 | Current | 0 | 0 / 0 / 0 | 0 | 127 | 1250 | 10 |
| 200, daily | 60 | Fixed 1 | 0 | 0 / 0 / 0 | 0 | 127 | 1250 | 10 |
| 200, daily | 60 | Fixed 2 | 0 | 0 / 0 / 0 | 0 | 127 | 1250 | 10 |
| 200, days 90–119 missed | 60 | Current | 0 | 0 / 0 / 0 | 0 | 127 | 1250 | 10 |
| 200, days 90–119 missed | 60 | Fixed 1 | 0 | 0 / 0 / 0 | 0 | 127 | 1250 | 10 |
| 200, days 90–119 missed | 60 | Fixed 2 | 0 | 0 / 0 / 0 | 0 | 127 | 1250 | 10 |
| 1000, daily | 120 | Current | 0 | 100 / 0 / 0 | 0 | 127 | 3050 | 10 |
| 1000, daily | 120 | Fixed 1 | 0 | 100 / 0 / 0 | 0 | 127 | 3050 | 10 |
| 1000, daily | 120 | Fixed 2 | 0 | 100 / 0 / 0 | 0 | 127 | 3050 | 10 |
| 1500, daily | 120 | Current | 300 | 600 / 300 / 300 | 395 | 395 | 3650 | 10 |
| 1500, daily | 120 | Fixed 1 | 55 | 600 / 299 / 299 | 376 | 376 | 3650 | 10 |
| 1500, daily | 120 | Fixed 2 | 0 | 600 / 298 / 298 | 149 | 277 | 3650 | 10 |
| 600, every 3rd day | 120 | Current | 200 | 300 / 200 / 200 | 411 | 411 | 1220 | 10 |
| 600, every 3rd day | 120 | Fixed 1 | 118 | 300 / 200 / 200 | 395 | 395 | 1220 | 10 |
| 600, every 3rd day | 120 | Fixed 2 | 36 | 300 / 200 / 200 | 379 | 379 | 1220 | 10 |

For a library of up to about `maximum × interval cap ÷ days between sessions` tunes, the capped schedule fits the capacity. At the Recall defaults that is about 1,200 tunes with daily practice, or 400 with practice every third day. Lapses and new tunes would lower it. Beyond it, the overdue count settles at a fixed level and **current rules never play part of the library**: 300 of 1,500 tunes, or 200 of 600, over a year. A reservation reduces that number. One slot is not enough to reach every tune within the year.

Interval ladders saturate much sooner. With every tune on the top rung, a daily maximum of 2 covers about 42 Fluency or Polish tunes (21-day top interval), 10 Session tunes (5 days) or 8 Learn tunes (4 days). These are arithmetic estimates from the default ladders, not simulated.

## Design details for a later implementation

- **Retained rows:** completed or drafted entries still count against the maximum. Those stored as `old_overdue` also count against the share. Otherwise each Refresh reserves another share (table 6).
- **Manual, Add More and pinned rows:** they are stored as `manual`, so they count against the maximum but not the share.
- **Pins:** held first, as now. The share uses only the remaining slots and never pushes a queue past the maximum.
- **Sibling windows and drafts:** existing exclusions apply first; the next oldest eligible tune takes the slot. Only the destination window's capacity counts.
- **Add More:** keeps the normal order, so it offers the displaced due-today tunes first. Any date used for ranking is [#985](https://github.com/sboagy/tunetrees/issues/985)'s concern.
- **Existing queues:** loading a saved queue adds nothing. The rule applies to new queues and Refresh.
- **FSRS:** the maximum is unchanged, so the interval cap is unchanged. Do not reduce the maximum passed to FSRS by the reserved share.
- **Storage:** reserved rows keep bucket 4 and reason `old_overdue`. A new reason value would violate the current database `CHECK` constraint and require a compatible migration.
- **Presentation:** the grid sorts by bucket before insertion order. Changing that sort, or how reserved rows are marked, needs a UI decision under the [design system](../../design/tunetrees-design-system.md).

Required regression tests: maxima 0, 1, 4, 5, 10 and 20; unused share; multiple goals; retained completed, drafted and manual rows; repeated Refresh; pins at and above the maximum; sibling exclusions; combined limits including L < 5; unchanged FSRS interval cap; and queue order for a partial session.

## Decisions needing approval

1. Adopt the reservation, or record **no change** (possibly until real backlog data justifies it).
2. Share size: 1 in 10 (recommended) or 2 in 10.
3. Maxima 2–4: accept no reservation (recommended, with a higher maximum or manual addition as workarounds), or reserve 1 slot. Alternating sessions would be a third option, but needs a rotation rule that was not designed or simulated.
4. Maximum 1 and combined limit below 5: confirm no reservation.
5. How to present reserved tunes so that partial sessions reach them. For example, show old-overdue rows first, or order by allocation rather than bucket. Both change existing ordering and need design review.
6. Whether fixed, non-configurable behaviour is acceptable for Invited Alpha.

## Checks run

- The simulation command above, twice, with identical output.
- `npx biome check scripts/simulate-oldest-overdue.ts`.
- A TypeScript no-emit check of the script with `tsconfig.app.json` settings.
- `npx vitest run src/lib/goals/queue.test.ts`.

No browser or E2E checks were run, since no product behaviour changed.
