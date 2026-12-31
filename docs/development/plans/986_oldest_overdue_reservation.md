# Should a bounded queue reserve slots for the oldest overdue tunes?

[issue #986](https://github.com/sboagy/tunetrees/issues/986) · Finding F4 of [issue #961](https://github.com/sboagy/tunetrees/issues/961) · [PR #1107](https://github.com/sboagy/tunetrees/pull/1107)

## Recommendation and decision

**Recommendation.** Keep the current allocation. Revisit if musicians who finish capped queues repeatedly miss the same eligible old tunes and would accept delaying newer work. The experiments demonstrate a mechanism. They do not measure how frequently musicians encounter it or the musical cost of each delay.

- At ten due and ten played daily, one reserved slot reached all 30 original tunes in 30 sessions. It cost 90 due-day plays over 90 days. Two slots reached them in 15 sessions at a cost of 180. All three policies ended with 30 waiting.
- With seven due and ten played when available, the original backlog cleared under every policy. With seven due and only the first seven played, the same three old tunes kept appearing unplayed. A membership quota alone cannot solve that case.
- In the largest Recall example, two slots reached all 1,500 tunes within a year, yet 300 tunes still waited at year end. The data do not establish an optimal share.

**User decision, December 31, 2026.** Keep current allocation for Invited Alpha and revisit if repeated exclusion is observed. The investigation changes no queue, display order, setting, scheduler, data or schema. No quota or follow-up implementation is approved.

## Current behaviour

Reviewed against [main at b1976c04](https://github.com/sboagy/tunetrees/tree/b1976c04a764969d49dadcfd15681990d16b89eb). The [epic workflow](https://github.com/sboagy/tunetrees/blob/961_mulitid/docs/development/practice-queue-workflows.md) identifies this quota as open. Its older Add More baseline has since changed on main under [issue #985](https://github.com/sboagy/tunetrees/issues/985).

- [Allocation](../../../src/lib/goals/queue-allocation.ts) uses the explicit schedule, falling back to the latest event due date. It fills each goal in each repertoire independently, in order of due today, recent overdue, old overdue. Earlier dates win within each class, then goal and tune IDs. The delinquency boundary itself is recent. Only a minimum shortfall can bring in unscheduled tunes (if enabled), then future tunes.
- [Queue commands](../../../src/lib/goals/queue.ts) reopen an existing window without filling it. Starting a fresh queue and Refresh rank against the destination's day. An unplayed tune gets no event or new due date. Refresh retains active completed and drafted rows (including note-only drafts) against their frozen allocation goals. Plain unplayed manual rows can be replaced. Eligible pins take priority even above the maximum.
- The latest-created individual window on the selected date receives additions and Refresh. Only destination rows consume capacity. Other locally known windows on that date exclude active, completed or drafted tunes from new additions, including inactive rows with drafts. A draft on another date alone does not exclude a tune. Offline devices can know different windows.
- Add More can exceed the maximum. It ranks for **device today**, skips tunes practiced today and respects existing rows, removals, drafts, sibling exclusions and the automatic-new setting. Combined Add More checks across participating instruments. Explicit Add to Review and Practice Again remain deliberate overrides. See the [scheduling reference](../../reference/scheduling.md#daily-queue-allocation).
- [Row creation](../../../src/lib/goals/queue.ts) records `manual` for an explicit manual addition. Automatic pins and Add More now **keep their scheduling reason** but use bucket 1. Older clients could record them as manual. An ordinary old-overdue pick uses bucket 4. The [practice query](../../../src/lib/db/queries/practice.ts) orders by bucket then order index. Selection order alone does not predict playback.
- [Combined lists](../../../src/lib/goals/combined-queue.ts) have a separate distinct-tune limit, default 10. The merger takes turns within tiers, starting with the preferred repertoire. Pending ratings can exceed the limit, then completions, pins, due work and top-ups have priority in that order. A tune on two instruments appears once, with saved entries preferred for assignment.
- Maximum zero means Unlimited for that goal’s automatic due work. It also removes the [population-derived FSRS cap](../../../src/lib/goals/fsrs.ts). The configured interval ceiling and any combined limit still apply.

## Method

Run the [simulator](../../../scripts/simulate-oldest-overdue.ts) from the repository root with dependencies installed.

```sh
node --input-type=module -e "const { runnerImport } = await import('vite'); await runnerImport('./scripts/simulate-oldest-overdue.ts', { resolve: { alias: { '@': process.cwd() + '/src' } } })"
```

Each session uses a UTC day and a seven-day delinquency window. The simulator calls production classification, ordering and allocation. **Current** leaves them unchanged. **Fixed 1** and **Fixed 2** hold up to one or two of the earliest eligible `old_overdue` tunes per finite goal before normal allocation. Held rows consume slots. Unused slots return to normal allocation. Only the comparison script models a quota.

**Tables 1–5** start each practice day with a fresh queue. A constant or alternating stream of distinct tunes arrives over 90 days. Played tunes leave the model. Initial old tunes come three per due date, starting eight days overdue and working backward. Each source starts with 30, or 15 per repertoire for combined lists. Minimum zero isolates due work. The entire queue is played except in table 2. Practicing every third day means days 0, 3, …, 87. Continuing one saved queue over three days is different and creates no new automatic slots.

**Measurements.** Day 30 means the end of zero-based day 29, including arrivals that day. Waiting counts all unplayed work due by then. Oldest waiting measures calendar days past due at the end, zero for an empty backlog. Longest wait counts missed practice opportunities during the run, including still-waiting tunes. It omits non-practice days and time before day 0. Due-day plays count new arrivals played that day. Original coverage counts distinct initial IDs. Table 6 supplies synthetic queue state. Table 7 reschedules a fixed library.

## Results

### 1. Arrival stream

For these single-goal, full sessions, end-of-day waiting equals previous waiting plus arrivals minus plays. On a practice day, plays equal the smaller of ten and the available work. Changing priority alone cannot change those counts in this model. It changes who waits. In B the same 30 remain under Current. In C the backlog grows by three a day regardless of policy.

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
| I. Daily, alternating 15 and 5 | Current | 0/30 | 30 / 30 / 30 | 106 | 90 | 675 | 900 | 10 |
| I. Daily, alternating 15 and 5 | Fixed 1 | 30/30 | 30 / 30 / 30 | 17 | 29 | 630 | 900 | 10 |
| I. Daily, alternating 15 and 5 | Fixed 2 | 30/30 | 30 / 30 / 30 | 11 | 14 | 585 | 900 | 10 |

B and I have identical average demand. With alternating days, the low day’s five spare slots normally go to yesterday’s spillover. Fixed 1 costs 45 due-day plays instead of 90. In E and F it displaces recently overdue work while preserving due-day plays. In H the original cohort cleared before the break, so its coverage says little about the later backlog.

If at least `k > 0` oldest slots actually get played each session, a continuously eligible tune with `R` ahead is reached within `ceil((R + 1) / k)` sessions **provided nobody moves ahead of it**. This conditional bound excludes lost slots, earlier-due entrants, combined trimming and partial playback. A finite simulation alone cannot prove permanent exclusion.

### 2. Partial sessions

Seven tunes become due each day. The musician plays only the first seven of ten. “Selected” counts distinct initial tunes ever queued, even if unplayed. Bucket order models the ordinary query order. “Reserved first” moves only the hypothetical reserved rows ahead for playback. No UI was exercised.

| Policy | Playback | Original selected | Original played | Played on due day |
| --- | --- | --- | --- | --- |
| Current | bucket order | 3/30 | 0/30 | 630 |
| Current | reserved first | 3/30 | 0/30 | 630 |
| Fixed 1 | bucket order | 3/30 | 0/30 | 630 |
| Fixed 1 | reserved first | 30/30 | 30/30 | 540 |
| Fixed 2 | bucket order | 3/30 | 0/30 | 630 |
| Fixed 2 | reserved first | 30/30 | 30/30 | 450 |

All policies already admit three old tunes on day 0. Playing in bucket order repeatedly misses those same three, so the other 27 never enter. The gain in this example comes from **which rows get played**. It does not establish a need to change the grid or an individual musician’s preferred order.

### 3. Small, large and Unlimited maxima

Here daily arrivals equal the finite maximum. Cells give the available reservation and original coverage. “Proposed” is an unapproved example only, zero below five and otherwise `max(1, floor(maximum / 10))`. The other percentage columns round as labelled. All reservations are clipped to free slots. At ten these variants duplicate Fixed 1 or Fixed 2.

| Maximum | Current | Fixed 1 | Fixed 2 | floor(10%) | ceil(10%) | floor(20%) | Proposed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 1 slot(s), 30/30 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 0 slot(s), 0/30 | 0 slot(s), 0/30 |
| 2 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 0 slot(s), 0/30 | 0 slot(s), 0/30 |
| 3 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 0 slot(s), 0/30 | 0 slot(s), 0/30 |
| 4 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 0 slot(s), 0/30 | 0 slot(s), 0/30 |
| 5 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 1 slot(s), 30/30 | 1 slot(s), 30/30 |
| 10 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 1 slot(s), 30/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 1 slot(s), 30/30 |
| 20 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 2 slot(s), 30/30 | 2 slot(s), 30/30 | 4 slot(s), 30/30 | 2 slot(s), 30/30 |
| 50 | 0 slot(s), 0/30 | 1 slot(s), 30/30 | 2 slot(s), 30/30 | 5 slot(s), 30/30 | 5 slot(s), 30/30 | 10 slot(s), 30/30 | 5 slot(s), 30/30 |

At one, a reserved slot can displace every new arrival while old work persists. At two, one slot takes half the budget. Learn, Fluency, Session, Polish and custom goals default to two. The example avoids this cost by leaving small goals exposed. Unlimited needs no reservation. With ten daily arrivals its largest queue was 40 under daily practice and 180 after 14 missed days (30 original plus 15 days of arrivals).

### 4. Multiple goals

Seven arrive daily for Recall and three for Fluency. These labels identify independent budgets, with no rescheduling in this experiment. Recall’s spare slots cannot cover Fluency. One reserved slot there reaches all original tunes but halves due-day plays.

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

Each repertoire has one goal capped at ten. The combined limit is ten. The experiment uses fresh, disjoint pools without pins, completions or drafts. “Per goal and combined” first reserves within each goal, then protects up to the indicated number of oldest **among the resulting options** across repertoires, inside the same combined limit.

| Repertoires × due/day | Policy | Reservation applied | Played on due day | Original backlog played | Total played |
| --- | --- | --- | --- | --- | --- |
| 2 × 4 | Current | none | 720 | 30/30 | 750 |
| 2 × 4 | Fixed 1 | per goal only | 720 | 30/30 | 750 |
| 2 × 4 | Fixed 1 | per goal and combined | 720 | 30/30 | 750 |
| 2 × 4 | Fixed 2 | per goal only | 720 | 30/30 | 750 |
| 2 × 4 | Fixed 2 | per goal and combined | 720 | 30/30 | 750 |
| 2 × 6 | Current | none | 900 | 0/30 | 900 |
| 2 × 6 | Fixed 1 | per goal only | 900 | 0/30 | 900 |
| 2 × 6 | Fixed 1 | per goal and combined | 810 | 30/30 | 900 |
| 2 × 6 | Fixed 2 | per goal only | 900 | 0/30 | 900 |
| 2 × 6 | Fixed 2 | per goal and combined | 720 | 30/30 | 900 |
| 3 × 4 | Current | none | 900 | 0/45 | 900 |
| 3 × 4 | Fixed 1 | per goal only | 900 | 0/45 | 900 |
| 3 × 4 | Fixed 1 | per goal and combined | 810 | 45/45 | 900 |
| 3 × 4 | Fixed 2 | per goal only | 900 | 0/45 | 900 |
| 3 × 4 | Fixed 2 | per goal and combined | 720 | 45/45 | 900 |
| 2 × 10 | Current | none | 900 | 0/30 | 900 |
| 2 × 10 | Fixed 1 | per goal only | 900 | 0/30 | 900 |
| 2 × 10 | Fixed 1 | per goal and combined | 810 | 30/30 | 900 |
| 2 × 10 | Fixed 2 | per goal only | 900 | 0/30 | 900 |
| 2 × 10 | Fixed 2 | per goal and combined | 720 | 30/30 | 900 |

In the two-by-six case, each repertoire already offers old tunes. Five turns apiece still take only today’s work. With ten arrivals each, the current per-goal cut excludes old tunes before the merge. A combined-only reservation could not pick them. These examples do not establish that per-goal changes always disappear when a combined limit binds.

The simulation seeds the merger’s `keep` map **only to compare membership**. The real [combined writer](../../../src/lib/goals/combined-queue.ts) skips kept IDs when creating entries. Passing fresh reservations as kept IDs there would leave them unwritten. Shared tunes, retained rows, cross-instrument priority and persistence need separate coverage before any implementation.

### 6. Retained rows, sibling windows, pins and Add More

Start with 12 due and 12 old tunes. These checks supply held IDs and exclusions to the allocator. They do not execute SQLite commands. The first Refresh comparison counts two completed old picks toward the hypothetical share, then ignores them for the share only. Both variants charge all five completions to the goal.

| State | Result |
| --- | --- |
| New queue, Current | 10 today / 0 old |
| New queue, Fixed 2 | 8 today / 2 old |
| Refresh after 2 old + 3 today completed; retained old counts | 5 today / 0 old added |
| Refresh after 2 old + 3 today completed; retained old ignored | 3 today / 2 old added |
| Refresh with old and manual drafts, next three old held by siblings | 7 today / 1 old added, reserves old-04 |
| 8 pins | 2 reserved; queue 10 |
| 9 pins | 1 reserved; queue 10 |
| 12 pins | 0 reserved; queue 12 |
| Day 3 Add More 2 into day 0 after Fixed 2 | fresh-01, today-10 |

- With one old rating staged and a manual row drafted, eight slots remain. Sibling examples stand for active, completed and inactive drafted rows. They skip the next three old IDs without using destination capacity. A different-date draft alone would leave the tune eligible, as covered by the [queue command tests](../../../src/lib/goals/queue.test.ts).
- Pins here are future tunes. Twelve pins already exceed the maximum without a quota. With one eligible old tune, a separate Fixed 2 check returns the unused slot and selects nine due today.
- The day 0 queue already holds eight of that day’s arrivals and two old tunes. On day 3, of two fresh arrivals one was practiced today. Of the remaining day 0 arrivals, one was removed and another held by a sibling. Ranking the eligible remainder adds one fresh and one now recent, taking the queue to 12. See also [combined command tests](../../../tests/lib/db/combined-practice.test.tsx).

### 7. Closed-loop FSRS-6

The fixed library uses [Recall defaults](../../../src/lib/goals/builtins.ts), minimum three, maximum ten, fuzz off. Each seed is an Easy review 16–135 days before day 0. Its actual eight-day interval puts the tune 8–127 days overdue. Each simulated play is Good at noon UTC. [Production goal calculation](../../../src/lib/goals/calculate.ts) supplies card identity, state, timestamps and next due date. Only the preceding event is needed for this simulation. The script makes no history writes.

Early plays are future top-ups to the minimum. Unplayed counts distinct tunes with no play **during the year**. Waiting includes work due today still outstanding after that day. Worst overdue includes both waits ended by a play and those still open at the end.

| Library, practice | Interval cap (days) | Policy | Unplayed in year | Waiting at day 90 / 180 / 365 | Oldest waiting at end (days) | Worst overdue (days) | Early plays | Total played | Largest queue |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 200, daily | 60 | Current | 0 | 0 / 0 / 0 | 0 | 127 | 169 | 1335 | 10 |
| 200, daily | 60 | Fixed 1 | 0 | 0 / 0 / 0 | 0 | 127 | 169 | 1335 | 10 |
| 200, daily | 60 | Fixed 2 | 0 | 0 / 0 / 0 | 0 | 127 | 169 | 1335 | 10 |
| 200, days 90–119 missed | 60 | Current | 0 | 0 / 0 / 0 | 0 | 127 | 295 | 1335 | 10 |
| 200, days 90–119 missed | 60 | Fixed 1 | 0 | 0 / 0 / 0 | 0 | 127 | 295 | 1335 | 10 |
| 200, days 90–119 missed | 60 | Fixed 2 | 0 | 0 / 0 / 0 | 0 | 127 | 295 | 1335 | 10 |
| 1000, daily | 120 | Current | 0 | 100 / 0 / 0 | 0 | 127 | 84 | 3075 | 10 |
| 1000, daily | 120 | Fixed 1 | 0 | 100 / 0 / 0 | 0 | 127 | 84 | 3075 | 10 |
| 1000, daily | 120 | Fixed 2 | 0 | 100 / 0 / 0 | 0 | 127 | 84 | 3075 | 10 |
| 1500, daily | 120 | Current | 300 | 600 / 300 / 300 | 395 | 395 | 0 | 3650 | 10 |
| 1500, daily | 120 | Fixed 1 | 55 | 600 / 300 / 300 | 376 | 376 | 0 | 3650 | 10 |
| 1500, daily | 120 | Fixed 2 | 0 | 600 / 300 / 300 | 149 | 277 | 0 | 3650 | 10 |
| 600, every 3rd day | 120 | Current | 200 | 300 / 200 / 200 | 411 | 411 | 0 | 1220 | 10 |
| 600, every 3rd day | 120 | Fixed 1 | 118 | 300 / 200 / 200 | 395 | 395 | 0 | 1220 | 10 |
| 600, every 3rd day | 120 | Fixed 2 | 36 | 300 / 200 / 200 | 379 | 379 | 0 | 1220 | 10 |

For 1,500 tunes the end count is 300 in every run. Under Current, those 300 were never reached during the year. Under Fixed 2, all tunes were reached at least once and 300 repeat reviews remained due. With a missed month in the 200-tune case, three snapshots show no waiting, but cannot show the peak during the break. The different number of early plays shows why a minimum-zero model would miss some of the workload.

The extra interval ceiling in days is `max(1, round(3 × clamp(goal population, 50, 400) / daily maximum))`, subject to the configured ceiling. For 1,500 tunes this is 120. Ten plays per day over 120 days allow at most 1,200 reviews, or 400 with sessions every third day. These are optimistic capacity estimates if intervals reach the ceiling. They do not guarantee that a smaller library stays current. Shorter intervals, missed days and clustered due dates matter. No simulation here estimates lapse rates, learning, actual user preferences, offline conflicts or musical benefit.

## If evidence warrants revisiting

First distinguish old tunes repeatedly absent from full queues from tunes regularly offered but left unplayed. Check the same tune IDs, eligible opportunities, retained capacity and displacement of newer work. A growing count alone cannot identify exclusion.

For a future experiment, compare a **fixed** share per goal and repertoire before adding a preference. Leave maxima below five and Unlimited unchanged in the cutoff example. Use only free destination slots after retained work, exclusions and eligible pins. Credit retained old picks toward the share to avoid repeatedly taking more on Refresh. A stored `old_overdue` reason can also come from a pin or Add More, so it cannot identify a reserved pick. Define that distinction before promising a quota.

Keep Add More and deliberate overrides separate. Never lower the daily maximum supplied to FSRS to make room. Any later policy needs its own approval and tests for actual writes, repeated Refresh, small limits, shared tunes, pending ratings, order and displacement. No change to automatic allocation, combined merging or presentation is part of this decision.

## Verification

The simulator checks exact-capacity displacement, bounds, unused capacity, seed dates, duplicate IDs, retained and sibling inputs, pins and Add More ranking. Two runs produced identical tables. An independent day-by-day calculation matched all 27 rows in table 1. Direct Biome and TypeScript checks covered the script, which sits outside the routine project checks. The targeted queue, calculation, combined-practice and Add More tests and the full quality gate passed. No local browser or E2E run was performed.
