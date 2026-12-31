/** A combined session references independent, exact queues. Allocate once per tune and preserve independent histories. */
import type { SqliteDatabase } from "../db/client-sqlite";
import type { RepertoireWithSummary } from "../db/types";
import {
  type ActiveQueueWindowSummary,
  defaultQueueForDate,
  readQueueWindows,
  sameQueueDestination,
} from "../services/practice-queue";
import { getPracticeDate } from "../utils/practice-date";
import {
  dayLabel,
  deviceTimeZone,
  type QueueWindow,
} from "../utils/practice-day";
import { normalizePracticeTimestamp as utc } from "../utils/practice-history";
import {
  type CombinedOperation,
  GoalQueuePersistenceError,
  previewInstrumentQueue,
} from "./queue";
import { runGoalQueueCommand } from "./queue-commands";

export interface Instrument {
  repertoireId: string;
  label: string;
  initials?: string;
  shortName?: string;
}

export interface InstrumentQueue extends Instrument {
  window: QueueWindow;
  unstarted?: boolean;
}

export function practiceInstruments(
  rows: RepertoireWithSummary[]
): Instrument[] {
  const labels = rows.map(
    (row) =>
      [row.instrumentName, row.name]
        .filter((text, i, all) => text && all.indexOf(text) === i)
        .join(" · ") || "Repertoire"
  );
  return rows.map(({ repertoireId }, i) => ({
    repertoireId,
    label: distinct(labels, i),
  }));
}

function distinct(values: string[], i: number) {
  const value = values[i];
  const same = (v: string) => v.toLowerCase() === value.toLowerCase();
  return values.filter(same).length > 1
    ? `${value} ${values.slice(0, i + 1).filter(same).length}`
    : value;
}

export const defaultCombinedLimit = 10;
export type TunePlan = Map<string, string>;
type Option = ReturnType<typeof previewInstrumentQueue>["options"][number];
type Source = { repertoireId: string; options: Option[] };

function tier(option: Option) {
  if (option.draft) return 0;
  if (option.completed) return 1;
  if (option.pinned) return 2;
  return option.reason === "future_topup" ||
    option.reason === "unscheduled_topup"
    ? 4
    : 3;
}

/** Round-robin within a tier. Existing entries win over creating a duplicate.
 * On a shared tune prefer the stronger scheduling reason, then Current Repertoire. */
export function allocateCombinedTunes(
  sources: Source[],
  limit: number,
  preferred: string,
  keep: TunePlan = new Map()
) {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error("Choose a positive whole number of tunes.");
  const plan = new Map(keep);
  const ordered = sources
    .slice()
    .sort(
      (a, b) =>
        Number(b.repertoireId === preferred) -
        Number(a.repertoireId === preferred)
    );
  const best = new Map<string, { option: Option; repertoireId: string }>();
  const reasons = [
    "due_today",
    "recent_overdue",
    "old_overdue",
    "unscheduled_topup",
    "future_topup",
  ];
  function compare(a: Option, b: Option) {
    return (
      Number(b.saved) - Number(a.saved) ||
      tier(a) - tier(b) ||
      reasons.indexOf(a.reason) - reasons.indexOf(b.reason) ||
      (a.due ?? "").localeCompare(b.due ?? "")
    );
  }
  for (const { repertoireId, options } of ordered) {
    for (const option of options) {
      const prior = best.get(option.id);
      if (!prior || compare(option, prior.option) < 0)
        best.set(option.id, { option, repertoireId });
    }
  }
  for (const priority of [0, 1, 2, 3, 4]) {
    const lists = ordered.map(({ options }) =>
      options.filter((o) => tier(o) === priority).values()
    );
    let changed = true;
    while (changed) {
      changed = false;
      for (const list of lists) {
        // Never conceal a pending rating behind a smaller requested limit.
        if (priority > 0 && plan.size >= limit) return plan;
        let next = list.next();
        while (!next.done && plan.has(next.value.id)) next = list.next();
        if (next.done) continue;
        const id = next.value.id;
        plan.set(id, best.get(id)!.repertoireId);
        changed = true;
      }
    }
  }
  return plan;
}

/** The list shows a tune once. If any instrument finished or removed it, Add More
 * must not bring it back under another. Pending ratings and entries still saved
 * on another instrument after a removal stay available. So does an entry added by
 * hand after the practice, because Add to Review overrides the exclusion. */
function addMoreSources(
  sources: (Source &
    Pick<ReturnType<typeof previewInstrumentQueue>, "finished" | "removed">)[]
): Source[] {
  const finished = new Map<string, string>();
  for (const [id, at] of sources.flatMap((s) => [...s.finished]))
    if (at > (finished.get(id) ?? "")) finished.set(id, at);
  const removed = new Set(sources.flatMap((s) => [...s.removed]));
  const available = (o: Option) => {
    if (o.draft) return true;
    const at = finished.get(o.id);
    if (at) return o.manualAt !== null && o.manualAt > at;
    return o.saved || !removed.has(o.id);
  };
  return sources.map(({ repertoireId, options }) => ({
    repertoireId,
    options: options.filter(available),
  }));
}

/** Reopen the original saved window, even if another queue is now the default.
 * A repertoire with no entries can still be virtual, or have since acquired a queue. */
export function resolveCombinedWindow(
  queue: InstrumentQueue,
  windows: ActiveQueueWindowSummary[]
): InstrumentQueue {
  if (queue.unstarted && !defaultQueueForDate(windows, queue.window.queueDate))
    return queue;
  const exact = windows.find((w) => sameQueueDestination(w, queue.window));
  if (
    !exact ||
    exact.conflictingMetadata ||
    (!queue.unstarted && utc(exact.createdAt) !== utc(queue.window.createdAt))
  )
    throw new Error(
      `The saved ${queue.label} queue is no longer available. Choose another queue.`
    );
  return {
    ...queue,
    unstarted: false,
    window: { ...queue.window, createdAt: exact.createdAt },
  };
}

export function checkDestination(
  db: SqliteDatabase,
  userId: string,
  queue: InstrumentQueue
) {
  const destination = defaultQueueForDate(
    readQueueWindows(db, userId, queue.repertoireId),
    queue.window.queueDate
  );
  if (!destination && queue.unstarted) return;
  if (
    !sameQueueDestination(destination, queue.window) ||
    destination?.conflictingMetadata
  )
    throw new Error(
      "The default queue changed. Select the current queue in the queue picker before adding tunes."
    );
}

interface OpenQueueOptions {
  userId: string;
  instruments: Instrument[];
  date: Date;
  zone: string;
  current: () => boolean;
  limit?: number;
  preferred?: string;
}

interface BuildQueueOptions extends OpenQueueOptions {
  instruments: (Instrument &
    Partial<Pick<InstrumentQueue, "window" | "unstarted">>)[];
  operation?: CombinedOperation;
  keep?: TunePlan;
  onMoreSaveFailure?: (result: {
    queues: InstrumentQueue[];
    plan: TunePlan;
  }) => void;
}

/** Plan across all repertoires before writing. Empty instruments remain virtual
 * until a rating needs a queue entry. Saved queues remain available in full. */
export async function buildCombinedQueue(
  db: SqliteDatabase,
  requestOptions: BuildQueueOptions
) {
  const {
    userId,
    instruments,
    date,
    zone,
    current,
    limit = defaultCombinedLimit,
    preferred = instruments[0]?.repertoireId,
    operation = "start",
    keep,
  } = requestOptions;
  if (
    !instruments.length ||
    new Set(instruments.map((i) => i.repertoireId)).size !== instruments.length
  )
    throw new Error("Select distinct repertoires.");
  const sources = instruments.map((instrument) => {
    const request = {
      userId,
      repertoireId: instrument.repertoireId,
      practiceDate: date,
      timeZone: zone,
      window: instrument.window,
    };
    const preview = previewInstrumentQueue(db, request, operation);
    const queue: InstrumentQueue = {
      ...instrument,
      window: preview.window,
      unstarted: !preview.reopening,
    };
    checkDestination(db, userId, queue);
    return {
      ...preview,
      request,
      queue,
      repertoireId: instrument.repertoireId,
    };
  });
  const plan = allocateCombinedTunes(
    operation === "more" ? addMoreSources(sources) : sources,
    limit,
    preferred,
    keep
  );
  // Refresh can choose a candidate that already has an unplayed entry
  // under a different instrument. Reuse it even if it is no longer due there.
  for (const [id, rep] of plan) {
    if (
      keep?.has(id) ||
      sources.some((s) => s.repertoireId === rep && s.saved.has(id))
    )
      continue;
    const existing = sources.find((s) => s.saved.has(id));
    if (existing) plan.set(id, existing.repertoireId);
  }
  const queues = sources.map((s) => s.queue);
  const written = new Set<string>();
  for (const { queue, request, saved, options } of sources) {
    if (!current()) throw new Error("Practice changed. Reopen the picker.");
    const ordered =
      operation === "more" ? [...plan.keys()] : options.map((o) => o.id);
    const tuneIds = ordered.filter(
      (id) =>
        plan.get(id) === queue.repertoireId && !saved.has(id) && !keep?.has(id)
    );
    if (!tuneIds.length) continue;
    try {
      const result = await runGoalQueueCommand(
        db,
        { ...request, window: queue.window },
        { kind: "combined", operation, tuneIds },
        () => {
          if (!current()) return false;
          checkDestination(db, userId, queue);
          return true;
        }
      );
      queue.window = result.window;
      queue.unstarted = false;
      written.add(queue.repertoireId);
    } catch (error) {
      if (
        operation === "more" &&
        error instanceof GoalQueuePersistenceError &&
        current()
      ) {
        // This transaction reached SQLite. Retry saves it without running this
        // planner again. Later instruments haven't written their picks yet.
        queue.window = error.result.window;
        queue.unstarted = false;
        written.add(queue.repertoireId);
        requestOptions.onMoreSaveFailure?.({
          queues,
          plan: new Map(
            [...plan].filter(
              ([id, rep]) =>
                keep?.has(id) ||
                written.has(rep) ||
                sources.some((s) => s.repertoireId === rep && s.saved.has(id))
            )
          ),
        });
      }
      throw error;
    }
  }
  if (!current()) throw new Error("Review the queues before continuing.");
  return {
    queues,
    plan,
    limit,
    preferred,
  };
}

export async function openInstrumentQueues(
  db: SqliteDatabase,
  options: OpenQueueOptions
) {
  const { date, zone, current } = options;
  const label = dayLabel(date, zone);
  const valid = () =>
    current() &&
    deviceTimeZone() === zone &&
    dayLabel(getPracticeDate(), zone) === label;
  return buildCombinedQueue(db, { ...options, current: valid });
}
