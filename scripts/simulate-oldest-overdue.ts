/**
 * Deterministic workload simulations for #986 (reserving capacity for the
 * oldest overdue tunes). Results and method:
 * docs/development/plans/986_oldest_overdue_reservation.md
 *
 * Production classification, ordering, allocation, combined-queue merging and
 * FSRS-6 scheduling are imported unchanged. Only the candidate reservation
 * policies and the practice calendar are modelled here. Nothing is persisted.
 *
 * Run through Vite, which the combined-queue import chain requires:
 *   node --input-type=module -e "const { runnerImport } = await import('vite'); await runnerImport('./scripts/simulate-oldest-overdue.ts', { resolve: { alias: { '@': process.cwd() + '/src' } } })"
 *
 * Parts: policies and allocation, arrival-stream model, closed-loop FSRS model,
 * single-queue state checks, then the report.
 */
import { getBuiltInGoals } from "../src/lib/goals/builtins";
import { allocateCombinedTunes } from "../src/lib/goals/combined-queue";
import type { DailyGoalSettings } from "../src/lib/goals/config";
import { calculateFsrs, effectiveFsrsMaximum } from "../src/lib/goals/fsrs";
import {
  allocateGoalQueue,
  type ClassifiedGoalCandidate,
  classifyGoalCandidate,
  orderGoalCandidates,
  queueBucketForReason,
} from "../src/lib/goals/queue-allocation";
import { createQueueWindow } from "../src/lib/utils/practice-day";
import {
  type SchedulingWindows,
  schedulingWindows,
} from "../src/lib/utils/scheduling-windows";

// ---------------------------------------------------------------- policies

interface Policy {
  name: string;
  /** Slots held for old-overdue work out of a finite maximum. */
  quota: (maximum: number) => number;
}
const current: Policy = { name: "Current", quota: () => 0 };
const fixed1: Policy = { name: "Fixed 1", quota: () => 1 };
const fixed2: Policy = { name: "Fixed 2", quota: () => 2 };
const floor10: Policy = {
  name: "floor(10%)",
  quota: (m) => Math.floor(m / 10),
};
const ceil10: Policy = { name: "ceil(10%)", quota: (m) => Math.ceil(m / 10) };
const floor20: Policy = { name: "floor(20%)", quota: (m) => Math.floor(m / 5) };
/** The rule recommended by the investigation. Not approved or implemented. */
const proposed: Policy = {
  name: "Proposed",
  quota: (m) => (m < 5 ? 0 : Math.max(1, Math.floor(m / 10))),
};
const policies = [current, fixed1, fixed2, floor10, ceil10, floor20, proposed];
// At a maximum of 10, the proportional rules equal Fixed 1 or Fixed 2.
const atTen = [current, fixed1, fixed2];

// ------------------------------------------------------- dates and helpers

const DAY = 86_400_000;
const EPOCH = Date.UTC(2027, 0, 1);
/** Noon UTC on a simulation day; negative days precede the first session. */
const at = (day: number) => new Date(EPOCH + day * DAY + DAY / 2);
const windowCache = new Map<number, SchedulingWindows>();
function windowsFor(day: number) {
  let windows = windowCache.get(day);
  if (!windows) {
    const label = at(day).toISOString().slice(0, 10);
    windows = schedulingWindows(createQueueWindow(label, "UTC", at(day)));
    windowCache.set(day, windows);
  }
  return windows;
}

interface Tune {
  id: string;
  goalId: string;
  due: number;
}
function settings(maximum: number): DailyGoalSettings {
  // Minimum zero isolates due work; top-ups never compete with overdue tunes.
  return { minimum: 0, maximum, autoNew: true, delinquencyDays: 7 };
}
function classify(
  tunes: Iterable<Tune>,
  day: number,
  maximumFor: (goalId: string) => number
) {
  const windows = windowsFor(day);
  return [...tunes].map((tune) =>
    classifyGoalCandidate(
      {
        tuneId: tune.id,
        goalId: tune.goalId,
        daily: settings(maximumFor(tune.goalId)),
        scheduled: at(tune.due).toISOString(),
        latestDue: null,
        notices: [],
      },
      windows
    )
  );
}

interface Held {
  tuneId: string;
  goalId: string;
  old?: boolean;
}
/**
 * Production allocation with an optional reservation. Reserved rows are handed
 * to allocateGoalQueue as already held, the same way updateGoalPracticeQueue
 * handles pins, so unused capacity follows the normal priorities.
 */
function allocate(
  candidates: ClassifiedGoalCandidate[],
  policy: Policy,
  held: Held[] = [],
  excluded: ReadonlySet<string> = new Set(),
  countHeldOld = true
) {
  const taken = new Set(held.map((row) => row.tuneId));
  const used = new Map<string, number>();
  const heldOld = new Map<string, number>();
  for (const row of held) {
    used.set(row.goalId, (used.get(row.goalId) ?? 0) + 1);
    if (row.old) heldOld.set(row.goalId, (heldOld.get(row.goalId) ?? 0) + 1);
  }
  const reserved: ClassifiedGoalCandidate[] = [];
  const reservedCount = new Map<string, number>();
  for (const row of orderGoalCandidates(candidates)) {
    const { maximum } = row.daily;
    if (row.reason !== "old_overdue" || !maximum) continue;
    if (taken.has(row.tuneId) || excluded.has(row.tuneId)) continue;
    const count = reservedCount.get(row.goalId) ?? 0;
    const already = countHeldOld ? (heldOld.get(row.goalId) ?? 0) : 0;
    if (count + already >= policy.quota(maximum)) continue;
    if (count + (used.get(row.goalId) ?? 0) >= maximum) continue;
    reserved.push(row);
    reservedCount.set(row.goalId, count + 1);
  }
  const normal = allocateGoalQueue(
    candidates,
    [...held, ...reserved],
    excluded
  ).selected;
  return { reserved, selected: [...reserved, ...normal] };
}

/** The practice grid sorts by bucket, then insertion order. */
function gridOrder(rows: ClassifiedGoalCandidate[]) {
  return [...rows].sort(
    (a, b) => queueBucketForReason(a.reason) - queueBucketForReason(b.reason)
  );
}

// ---------------------------------------------------- arrival-stream model

interface Source {
  goalId: string;
  maximum: number;
  /** Tunes becoming due on a day. A practiced tune leaves the horizon. */
  arrivals: (day: number) => number;
  backlog: number;
}
interface Scenario {
  sources: Source[];
  days?: number;
  practices?: (day: number) => boolean;
  /** Tunes actually played per session; default is the whole queue. */
  capacity?: number;
  reservedFirst?: boolean;
  /** Merge the sources as separate repertoires under this combined limit. */
  combined?: { limit: number; reserve: boolean };
}
interface GoalResult {
  served: number;
  onDueDay: number;
  initialServed: number;
  backlogByMonth: number[];
  /** Days overdue of the oldest tune still waiting at the end. */
  oldestAge: number;
  /** Most sessions any one due tune was left unplayed. */
  longestWait: number;
  largestQueue: number;
}

function combine(
  queues: ReturnType<typeof allocate>[],
  sources: Source[],
  policy: Policy,
  { limit, reserve }: { limit: number; reserve: boolean }
) {
  const options = queues.map((queue, index) => ({
    repertoireId: sources[index].goalId,
    options: orderGoalCandidates(queue.selected).map((row) => ({
      id: row.tuneId,
      reason: row.reason,
      due: row.due,
      saved: false,
      pinned: false,
      completed: false,
      draft: false,
    })),
  }));
  // A combined-level reservation passes the globally oldest rows as `keep`.
  const keep = new Map(
    reserve
      ? orderGoalCandidates(queues.flatMap((queue) => queue.selected))
          .filter((row) => row.reason === "old_overdue")
          .slice(0, policy.quota(limit))
          .map((row) => [row.tuneId, row.goalId])
      : []
  );
  const plan = allocateCombinedTunes(options, limit, sources[0].goalId, keep);
  return queues
    .flatMap((queue) => queue.selected)
    .filter((row) => plan.has(row.tuneId));
}

function simulate(scenario: Scenario, policy: Policy) {
  const { sources, days = 90, practices = () => true } = scenario;
  const outstanding = new Map<string, Tune>();
  const waits = new Map<string, number>();
  const initial = new Set<string>();
  const results = new Map<string, GoalResult>(
    sources.map((s) => [
      s.goalId,
      {
        served: 0,
        onDueDay: 0,
        initialServed: 0,
        backlogByMonth: [],
        oldestAge: 0,
        longestWait: 0,
        largestQueue: 0,
      },
    ])
  );
  let serial = 0;
  function arrive(goalId: string, due: number) {
    const id = `${goalId}-${String(serial++).padStart(6, "0")}`;
    outstanding.set(id, { id, goalId, due });
    return id;
  }
  // The initial backlog is 8 or more days old, three tunes per due date.
  for (const source of sources)
    for (let i = 0; i < source.backlog; i++)
      initial.add(arrive(source.goalId, -8 - Math.floor(i / 3)));
  const maximumFor = (goalId: string) =>
    sources.find((s) => s.goalId === goalId)!.maximum;

  for (let day = 0; day < days; day++) {
    for (const source of sources)
      for (let i = 0; i < source.arrivals(day); i++) arrive(source.goalId, day);
    if (practices(day)) {
      const candidates = classify(outstanding.values(), day, maximumFor);
      const queues = scenario.combined
        ? sources.map((s) =>
            allocate(
              candidates.filter((c) => c.goalId === s.goalId),
              policy
            )
          )
        : [allocate(candidates, policy)];
      const rows = scenario.combined
        ? combine(queues, sources, policy, scenario.combined)
        : queues[0].selected;
      const reserved = new Set(
        queues.flatMap((q) => q.reserved.map((row) => row.tuneId))
      );
      let order = gridOrder(rows);
      if (scenario.reservedFirst)
        order = [...order].sort(
          (a, b) =>
            Number(reserved.has(b.tuneId)) - Number(reserved.has(a.tuneId))
        );
      const played = order.slice(0, scenario.capacity ?? order.length);
      for (const source of sources) {
        const result = results.get(source.goalId)!;
        result.largestQueue = Math.max(
          result.largestQueue,
          rows.filter((row) => row.goalId === source.goalId).length
        );
      }
      const playedIds = new Set(played.map((row) => row.tuneId));
      for (const tune of outstanding.values()) {
        const result = results.get(tune.goalId)!;
        if (playedIds.has(tune.id)) {
          result.served++;
          if (tune.due === day) result.onDueDay++;
          if (initial.has(tune.id)) result.initialServed++;
          outstanding.delete(tune.id);
        } else {
          const wait = (waits.get(tune.id) ?? 0) + 1;
          waits.set(tune.id, wait);
          result.longestWait = Math.max(result.longestWait, wait);
        }
      }
    }
    if ((day + 1) % 30 === 0)
      for (const [goalId, result] of results)
        result.backlogByMonth.push(
          [...outstanding.values()].filter((t) => t.goalId === goalId).length
        );
  }
  for (const tune of outstanding.values()) {
    const result = results.get(tune.goalId)!;
    result.oldestAge = Math.max(result.oldestAge, days - 1 - tune.due);
  }
  return results;
}

// ------------------------------------------------------- closed-loop FSRS

const recall = getBuiltInGoals()[0];

/** A fixed library where every played tune is rated Good and rescheduled. */
async function simulateFsrs(
  librarySize: number,
  policy: Policy,
  practices: (day: number) => boolean,
  days = 365
) {
  if (recall.config.scheduler.id !== "builtin:fsrs6")
    throw new Error("Recall must use FSRS-6");
  const scheduler = recall.config.scheduler;
  const maximum = recall.config.daily.maximum;
  const maximumInterval = effectiveFsrsMaximum(recall.config, librarySize);
  const review = (
    rating: 3 | 4,
    day: number,
    predecessor: Parameters<typeof calculateFsrs>[0]["predecessor"]
  ) =>
    calculateFsrs({
      config: scheduler,
      maximumInterval,
      rating,
      practiced: at(day),
      predecessor,
    });
  // Each tune was last played "Easy" 60 days before its overdue schedule.
  const library = new Map<
    string,
    Tune & { last: number; state: Awaited<ReturnType<typeof review>> }
  >();
  for (let i = 0; i < librarySize; i++) {
    const id = `t-${String(i).padStart(5, "0")}`;
    const due = -8 - (i % 120);
    const last = due - 60;
    const state = await review(4, last, null);
    library.set(id, { id, goalId: recall.id, due, last, state });
  }
  const unplayed = new Set(library.keys());
  let longestOverdue = 0;
  let largestQueue = 0;
  let served = 0;
  const overdueCounts: number[] = [];
  for (let day = 0; day < days; day++) {
    if (practices(day)) {
      const due = [...library.values()].filter((t) => t.due <= day);
      const rows = allocate(
        classify(due, day, () => maximum),
        policy
      ).selected;
      largestQueue = Math.max(largestQueue, rows.length);
      for (const row of rows) {
        const tune = library.get(row.tuneId)!;
        longestOverdue = Math.max(longestOverdue, day - tune.due);
        const state = await review(3, day, {
          state: tune.state.state,
          practiced: at(tune.last),
          due: tune.state.due,
        });
        tune.state = state;
        tune.last = day;
        tune.due = Math.max(
          day + 1,
          Math.floor((state.due.getTime() - EPOCH) / DAY)
        );
        unplayed.delete(row.tuneId);
        served++;
      }
    }
    if (day === 89 || day === 179 || day === days - 1)
      overdueCounts.push(
        [...library.values()].filter((t) => t.due < day).length
      );
  }
  const oldestAge = Math.max(
    0,
    ...[...library.values()].map((t) => days - 1 - t.due)
  );
  return {
    maximumInterval,
    served,
    neverPlayed: unplayed.size,
    overdueCounts,
    longestOverdue: Math.max(longestOverdue, oldestAge),
    oldestAge,
    largestQueue,
  };
}

// ------------------------------------------------------ single-queue states

function states(prefix: string, count: number, due: number, goalId = "goal") {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}-${String(i).padStart(2, "0")}`,
    goalId,
    due: due - (prefix.startsWith("old") ? count - i : 0),
  }));
}
function mix(rows: ClassifiedGoalCandidate[]) {
  const old = rows.filter((r) => r.reason === "old_overdue").length;
  const today = rows.filter((r) => r.reason === "due_today").length;
  return `${today} today / ${old} old`;
}

// ------------------------------------------------------------------ report

function table(header: string[], rows: (string | number)[][]) {
  const line = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`;
  console.log(line(header));
  console.log(line(header.map(() => "---")));
  for (const row of rows) console.log(line(row));
}
const stream = (
  arrivals: number,
  maximum = 10,
  backlog = 30,
  goalId = "goal"
): Source => ({ goalId, maximum, backlog, arrivals: () => arrivals });
const every = (n: number) => (day: number) => day % n === 0;

const scenarios: [string, Scenario][] = [
  ["A. Daily, 7 due/day", { sources: [stream(7)] }],
  ["B. Daily, 10 due/day", { sources: [stream(10)] }],
  ["C. Daily, 13 due/day", { sources: [stream(13)] }],
  [
    "D. Every 3rd day, 3 due/day",
    { sources: [stream(3)], practices: every(3) },
  ],
  [
    "E. Every 3rd day, 4 due/day",
    { sources: [stream(4)], practices: every(3) },
  ],
  ["F. Weekly, 2 due/day", { sources: [stream(2)], practices: every(7) }],
  [
    "G. Days 0–13 missed, 5 due/day",
    { sources: [stream(5)], practices: (day) => day >= 14 },
  ],
  [
    "H. Days 30–59 missed, 8 due/day",
    { sources: [stream(8)], practices: (day) => day < 30 || day >= 60 },
  ],
];

console.log("\n### 1. Arrival stream (maximum 10, 30 old tunes, 90 days)\n");
table(
  [
    "Scenario",
    "Policy",
    "Original backlog played",
    "Waiting at day 30 / 60 / 90",
    "Oldest waiting (days)",
    "Longest wait (sessions)",
    "Played on due day",
    "Total played",
    "Largest queue",
  ],
  scenarios.flatMap(([name, scenario]) =>
    atTen.map((policy) => {
      const r = simulate(scenario, policy).get("goal")!;
      return [
        name,
        policy.name,
        `${r.initialServed}/30`,
        r.backlogByMonth.join(" / "),
        r.oldestAge,
        r.longestWait,
        r.onDueDay,
        r.served,
        r.largestQueue,
      ];
    })
  )
);

console.log("\n### 2. Partial sessions (maximum 10, 7 played, 7 due/day)\n");
table(
  ["Policy", "Reserved rows", "Original backlog played", "Played on due day"],
  [current, fixed1, fixed2].flatMap((policy) =>
    [false, true].map((reservedFirst) => {
      const r = simulate(
        { sources: [stream(7)], capacity: 7, reservedFirst },
        policy
      ).get("goal")!;
      return [
        policy.name,
        reservedFirst ? "first" : "grid order (last)",
        `${r.initialServed}/30`,
        r.onDueDay,
      ];
    })
  )
);

console.log(
  "\n### 3. Small, large and Unlimited maxima (due/day = maximum, 90 days)\n"
);
table(
  ["Maximum", ...policies.map((p) => p.name)],
  [1, 2, 3, 5, 10, 20, 50].map((maximum) => [
    maximum,
    ...policies.map((policy) => {
      const r = simulate({ sources: [stream(maximum, maximum)] }, policy).get(
        "goal"
      )!;
      const slots = Math.min(maximum, policy.quota(maximum));
      return `${slots} slot(s), ${r.initialServed}/30`;
    }),
  ])
);
const unlimited = simulate({ sources: [stream(10, 0)] }, current).get("goal")!;
console.log(
  `\nUnlimited, 10 due/day: largest queue ${unlimited.largestQueue}, original backlog played ${unlimited.initialServed}/30.`
);
const unlimitedMissed = simulate(
  { sources: [stream(10, 0)], practices: (day) => day >= 14 },
  current
).get("goal")!;
console.log(
  `Unlimited after 14 missed days: largest queue ${unlimitedMissed.largestQueue}.`
);

console.log("\n### 4. Multiple goals (independent maxima, 90 days)\n");
const twoGoals: Scenario = {
  sources: [stream(7, 10, 30, "recall"), stream(3, 2, 30, "fluency")],
};
table(
  [
    "Policy",
    "Goal",
    "Maximum",
    "Original backlog played",
    "Oldest waiting (days)",
    "Played on due day",
  ],
  [current, fixed1, ceil10, floor20, proposed].flatMap((policy) => {
    const results = simulate(twoGoals, policy);
    return twoGoals.sources.map((s) => {
      const r = results.get(s.goalId)!;
      return [
        policy.name,
        s.goalId,
        s.maximum,
        `${r.initialServed}/30`,
        r.oldestAge,
        r.onDueDay,
      ];
    });
  })
);

console.log("\n### 5. Combined instrument queues (limit 10, 90 days)\n");
const instruments = (count: number, arrivals: number) =>
  ["flute", "banjo", "harp"]
    .slice(0, count)
    .map((id) => stream(arrivals, 10, 15, id));
table(
  [
    "Repertoires × due/day",
    "Policy",
    "Reservation applied",
    "Original backlog played",
    "Total played",
  ],
  (
    [
      [2, 4],
      [2, 6],
      [3, 4],
    ] as const
  ).flatMap(([count, arrivals]) =>
    atTen.flatMap((policy) =>
      (policy === current ? [false] : [false, true]).map((reserve) => {
        const results = simulate(
          {
            sources: instruments(count, arrivals),
            combined: { limit: 10, reserve },
          },
          policy
        );
        const sum = (key: "initialServed" | "served") =>
          [...results.values()].reduce((total, r) => total + r[key], 0);
        return [
          `${count} × ${arrivals}`,
          policy.name,
          policy === current
            ? "none"
            : reserve
              ? "per goal and combined"
              : "per goal only",
          `${sum("initialServed")}/${count * 15}`,
          sum("served"),
        ];
      })
    )
  )
);

console.log(
  "\n### 6. Retained rows, sibling windows, pins and Add More (maximum 10)\n"
);
const DAY0 = 0;
const pool = [...states("today", 12, 0), ...states("old", 12, -8)];
const candidates = classify(pool, DAY0, () => 10);
const load = allocate(candidates, fixed2);
const checks: [string, string][] = [
  ["New queue, Current", mix(allocate(candidates, current).selected)],
  ["New queue, Fixed 2", mix(load.selected)],
];
const completed: Held[] = [
  ...load.reserved,
  ...load.selected.filter((r) => r.reason === "due_today").slice(0, 3),
].map((r) => ({
  tuneId: r.tuneId,
  goalId: r.goalId,
  old: r.reason === "old_overdue",
}));
const done = new Set(completed.map((r) => r.tuneId));
for (const count of [true, false])
  checks.push([
    `Refresh after 2 old + 3 today completed; retained old ${count ? "counts" : "ignored"}`,
    `${mix(allocate(candidates, fixed2, completed, done, count).selected)} added`,
  ]);
const manual: Held[] = states("manual", 9, 0).map((r) => ({
  tuneId: r.id,
  goalId: r.goalId,
}));
checks.push([
  "9 retained manual rows",
  `${mix(allocate(candidates, fixed2, manual).selected)} added`,
]);
const sibling = allocate(candidates, fixed2, [], new Set(["old-00", "old-01"]));
checks.push([
  "Two oldest reserved by a same-date sibling window",
  `reserves ${sibling.reserved.map((r) => r.tuneId).join(", ")}`,
]);
for (const pins of [8, 9, 12]) {
  const pinned = states("pin", pins, 5);
  const all = classify([...pool, ...pinned], DAY0, () => 10);
  const held = pinned.map((r) => ({ tuneId: r.id, goalId: r.goalId }));
  const result = allocate(all, fixed2, held);
  checks.push([
    `${pins} pins`,
    `${result.reserved.length} reserved; queue ${pins + result.selected.length}`,
  ]);
}
const loaded = new Set(load.selected.map((r) => r.tuneId));
checks.push([
  "Add More 2 after Fixed 2 (production ordering, no reservation)",
  mix(
    orderGoalCandidates(candidates)
      .filter((r) => !loaded.has(r.tuneId))
      .slice(0, 2)
  ),
]);
table(["State", "Result"], checks);

console.log(
  "\n### 7. Closed-loop FSRS-6 (Recall, maximum 10, all Good, 365 days)\n"
);
const fsrsRows: (string | number)[][] = [];
for (const [size, label, practices] of [
  [200, "daily", () => true],
  [200, "days 90–119 missed", (d: number) => d < 90 || d >= 120],
  [1000, "daily", () => true],
  [1500, "daily", () => true],
  [600, "every 3rd day", every(3)],
] as const) {
  for (const policy of atTen) {
    const r = await simulateFsrs(size, policy, practices);
    fsrsRows.push([
      `${size}, ${label}`,
      r.maximumInterval,
      policy.name,
      r.neverPlayed,
      r.overdueCounts.join(" / "),
      r.oldestAge,
      r.longestOverdue,
      r.served,
      r.largestQueue,
    ]);
  }
}
table(
  [
    "Library, practice",
    "Interval cap (days)",
    "Policy",
    "Never played",
    "Overdue at day 90 / 180 / 365",
    "Oldest waiting at end (days)",
    "Worst overdue (days)",
    "Total played",
    "Largest queue",
  ],
  fsrsRows
);
