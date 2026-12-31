/** Allocate and refresh practice queues, apply reviewed deletions and persist SQLite mutations. */
import { and, eq, inArray, sql } from "drizzle-orm";
import { persistDb, type SqliteDatabase } from "../db/client-sqlite";
import {
  assertValidPracticeHistory,
  latestPracticeRecordIdsForRepertoire,
  practiceTimestampSql,
} from "../db/practice-history-sql";
import {
  dailyPracticeQueue,
  practiceRecord,
  tableTransientData,
} from "../db/schema";
import {
  defaultQueueForDate,
  summarizeWindows,
  visibleQueueWindows,
} from "../services/practice-queue";
import {
  createQueueWindow,
  dayLabel,
  deviceTimeZone,
  type QueueWindow,
} from "../utils/practice-day";
import { normalizePracticeTimestamp } from "../utils/practice-history";
import { readEmptyWindows } from "../utils/queue-date-storage";
import {
  computeSchedulingWindows,
  type SchedulingWindows,
  schedulingWindows,
} from "../utils/scheduling-windows";
import { generateId } from "../utils/uuid";
import { pinsForAllocation } from "./practice-pins";
import {
  allocateGoalQueue,
  type ClassifiedGoalCandidate,
  classifyGoalCandidate,
  orderGoalCandidates,
  type QueueSelectionReason,
  queueBucketForReason,
} from "./queue-allocation";
import {
  type DeleteQueueAction,
  deleteReviewedQueue,
  type RemoveQueueEntries,
  removeReviewedEntries,
} from "./queue-deletion";
import { readGoalRepertoireSnapshot } from "./resolve";

type QueueRow = typeof dailyPracticeQueue.$inferSelect;
export interface GoalQueueRequest {
  userId: string;
  repertoireId: string;
  /** Device today. Dates a new queue and ranks Add More; never moves a saved destination. */
  practiceDate: Date;
  timeZone?: string;
  window?: QueueWindow;
  /** Injectable clock for stable metadata/tests; never used as the practice-day anchor. */
  now?: Date;
}
export type GoalQueueAction =
  | RemoveQueueEntries
  | DeleteQueueAction
  | {
      kind: "combined";
      tuneIds: readonly string[];
      operation: CombinedOperation;
    }
  | { kind: "load" }
  | { kind: "refresh" }
  | { kind: "add-more"; count: number; windowStart?: string }
  | { kind: "manual"; tuneIds: readonly string[]; windowStart?: string };

const DEFAULT_QUEUE_ACTION = Object.freeze({ kind: "load" } as const);

export interface GoalQueueResult {
  window: QueueWindow;
  /** Distinguish a deletion from a saved empty queue on every save attempt. */
  deleted?: true;
  rows: QueueRow[];
  addedTuneIds: string[];
  shortfalls: { goalId: string; missing: number }[];
  notices: { tuneId: string; message: string }[];
}

/** Retain the result so retrying a failed save never repeats an add-more action. */
export class GoalQueuePersistenceError extends Error {
  readonly result: GoalQueueResult;
  constructor(result: GoalQueueResult, cause: unknown) {
    super(
      result.deleted
        ? "Your queue was removed, but the change couldn't be saved. Choose Retry Saving."
        : "Queue changed in memory, but saving it failed. Retry the same queue action to save without allocating again.",
      { cause }
    );
    this.result = result;
  }
}

/** Retry only while the caller still owns the same user/database session. */
export async function persistGoalQueueResult(
  result: GoalQueueResult
): Promise<GoalQueueResult> {
  try {
    await persistDb();
  } catch (cause) {
    throw new GoalQueuePersistenceError(result, cause);
  }
  return result;
}

function readRows(db: SqliteDatabase, request: GoalQueueRequest) {
  return db
    .select()
    .from(dailyPracticeQueue)
    .where(
      and(
        eq(dailyPracticeQueue.userRef, request.userId),
        eq(dailyPracticeQueue.repertoireRef, request.repertoireId)
      )
    )
    .orderBy(dailyPracticeQueue.orderIndex, dailyPracticeQueue.id)
    .all();
}

function resolveDestination(
  request: GoalQueueRequest,
  action: GoalQueueAction,
  summaries: ReturnType<typeof summarizeWindows>,
  markers: readonly QueueWindow[]
) {
  const zone = request.timeZone ?? deviceTimeZone();
  const label = dayLabel(request.practiceDate, zone);
  const captured =
    request.window?.windowStartUtc ??
    ("windowStart" in action ? action.windowStart : undefined);
  const destination = captured
    ? summaries.find(
        (w) =>
          normalizePracticeTimestamp(w.windowStartUtc) ===
          normalizePracticeTimestamp(captured)
      )
    : defaultQueueForDate(visibleQueueWindows(summaries, markers), label);
  if (destination?.conflictingMetadata)
    throw new Error("Conflicting creation details for this practice queue");
  if (destination) return destination;
  const fresh =
    request.window ?? createQueueWindow(label, zone, request.now ?? new Date());
  if (
    captured &&
    normalizePracticeTimestamp(captured) !==
      normalizePracticeTimestamp(fresh.windowStartUtc)
  )
    throw new Error(
      "Selected practice window is unavailable; reload the queue"
    );
  return fresh;
}

function readCandidates(
  db: SqliteDatabase,
  request: GoalQueueRequest,
  windows: SchedulingWindows
) {
  const snapshot = readGoalRepertoireSnapshot(
    db,
    request.userId,
    request.repertoireId
  );
  assertValidPracticeHistory(db, request.repertoireId);
  const latest = db
    .select()
    .from(practiceRecord)
    .where(
      inArray(
        practiceRecord.id,
        sql.join([
          sql.raw("("),
          latestPracticeRecordIdsForRepertoire(request.repertoireId),
          sql.raw(")"),
        ])
      )
    )
    .all();
  const byTune = new Map(latest.map((row) => [row.tuneRef, row]));
  const candidates = snapshot.members.map(({ assignment }) => {
    const resolved = snapshot.resolveAssignment(assignment);
    return classifyGoalCandidate(
      {
        tuneId: assignment.tuneRef,
        goalId: resolved.goalId,
        daily: resolved.config.daily,
        scheduled: assignment.scheduled,
        latestDue: byTune.get(assignment.tuneRef)?.due ?? null,
        notices: resolved.notices,
      },
      windows
    );
  });
  return { candidates, snapshot };
}

/** Latest practice time per tune within the window. */
function practicedInWindow(
  db: SqliteDatabase,
  request: GoalQueueRequest,
  windows: SchedulingWindows
) {
  const normalized = sql.raw(practiceTimestampSql("pr.practiced"));
  return new Map(
    db
      .all<{ tune: string; practiced: string }>(sql`
    SELECT pr.tune_ref AS tune, MAX(${normalized}) AS practiced
    FROM practice_record pr
    WHERE pr.repertoire_ref = ${request.repertoireId}
      AND ${normalized} >= ${normalizePracticeTimestamp(windows.startTs)}
      AND ${normalized} < ${normalizePracticeTimestamp(windows.endTs)}
    GROUP BY pr.tune_ref
  `)
      .map((row) => [row.tune, row.practiced])
  );
}

function freezeLegacyAllocations(
  db: SqliteDatabase,
  rows: QueueRow[],
  candidates: readonly ClassifiedGoalCandidate[],
  snapshot: ReturnType<typeof readGoalRepertoireSnapshot>,
  stamp: string
) {
  const byTune = new Map(candidates.map((row) => [row.tuneId, row]));
  for (const row of rows) {
    if (row.allocationGoalId !== null) continue;
    // Deleted/inaccessible assignments remain in frozen queues; they cannot lose
    // their accounting slot. This is transition-time attribution, not old intent.
    const allocationGoalId =
      byTune.get(row.tuneRef)?.goalId ??
      snapshot.resolveAssignment({ goalId: null, goal: null }).goalId;
    db.update(dailyPracticeQueue)
      .set({
        allocationGoalId,
        lastModifiedAt: stamp,
        syncVersion: row.syncVersion + 1,
      })
      .where(eq(dailyPracticeQueue.id, row.id))
      .run();
    row.allocationGoalId = allocationGoalId;
    row.lastModifiedAt = stamp;
    row.syncVersion += 1;
  }
}

function makeQueueRow(
  request: GoalQueueRequest,
  window: QueueWindow,
  candidate: ClassifiedGoalCandidate,
  orderIndex: number,
  stamp: string,
  action: GoalQueueAction,
  pinned: boolean
): typeof dailyPracticeQueue.$inferInsert {
  const reason: QueueSelectionReason =
    action.kind === "manual" ? "manual" : candidate.reason;
  // The grid sorts by bucket before order index. Keep the existing placement
  // of pins and Add More without marking automatic picks as explicit repeats.
  const bucket = queueBucketForReason(
    pinned || addsMore(action) ? "manual" : reason
  );
  return {
    id: generateId(),
    userRef: request.userId,
    repertoireRef: request.repertoireId,
    tuneRef: candidate.tuneId,
    mode: "per_day",
    queueDate: window.queueDate,
    queueTimeZone: window.queueTimeZone,
    windowStartUtc: window.windowStartUtc,
    windowEndUtc: window.windowEndUtc,
    bucket,
    orderIndex,
    snapshotCoalescedTs: candidate.due ?? window.windowStartUtc,
    scheduledSnapshot: candidate.scheduled,
    latestDueSnapshot: candidate.latestDue,
    acceptableDelinquencyWindowSnapshot: candidate.daily.delinquencyDays,
    tzOffsetMinutesSnapshot: window.tzOffsetMinutesSnapshot,
    allocationGoalId: candidate.goalId,
    selectionReason: reason,
    generatedAt: window.createdAt,
    lastModifiedAt: stamp,
    active: 1,
    syncVersion: 1,
    completedAt: null,
    displayedPracticeRecordId: null,
    exposuresCompleted: 0,
  };
}

function deactivateRemovedRows(
  db: SqliteDatabase,
  active: QueueRow[],
  retained: QueueRow[],
  selected: readonly { tuneId: string }[],
  stamp: string
) {
  const selectedIds = new Set(selected.map((row) => row.tuneId));
  const retainedIds = new Set(retained.map((row) => row.id));
  for (const row of active) {
    if (!retainedIds.has(row.id) && !selectedIds.has(row.tuneRef))
      db.update(dailyPracticeQueue)
        .set({
          active: 0,
          lastModifiedAt: stamp,
          syncVersion: row.syncVersion + 1,
        })
        .where(eq(dailyPracticeQueue.id, row.id))
        .run();
  }
}

function selectAdditions(
  inputs: QueueInputs,
  request: GoalQueueRequest,
  action: GoalQueueAction,
  retained: readonly QueueRow[],
  pins: Set<string>
) {
  if (action.kind === "combined")
    return combinedSelection(inputs, request, action);
  if (action.kind === "load" && inputs.reopening)
    return { selected: [], shortfalls: [] };

  const { candidates, excluded, siblings } = inputs;
  const allocations = retained.map((row) => {
    if (!row.allocationGoalId)
      throw new Error("Queue allocation identity is missing");
    return { tuneId: row.tuneRef, goalId: row.allocationGoalId };
  });

  if (action.kind === "manual") {
    const existing = new Set(retained.map((row) => row.tuneRef));
    const byTune = new Map(candidates.map((row) => [row.tuneId, row]));
    const selected = [...new Set(action.tuneIds)]
      .filter((id) => !existing.has(id) && !siblings.has(id))
      .map((id) => {
        const row = byTune.get(id);
        if (!row)
          throw new Error("Selected tune is not active in this repertoire");
        return row;
      });
    return { selected, shortfalls: [] };
  }
  if (action.kind === "add-more") {
    if (!Number.isSafeInteger(action.count) || action.count < 1)
      throw new Error("Add-more count must be a positive integer");
    const existing = new Set(retained.map((row) => row.tuneRef));
    // Explicit add-more is a deliberate budget exception. Candidates are ranked
    // for device today; respect autoNew when choosing unspecified tunes.
    const selected = orderGoalCandidates(candidates)
      .filter(
        (row) =>
          !existing.has(row.tuneId) &&
          !excluded.has(row.tuneId) &&
          (row.reason !== "unscheduled_topup" || row.daily.autoNew)
      )
      .slice(0, action.count);
    return { selected, shortfalls: [] };
  }
  // Reserve a slot per pin first, even if that exceeds the goal maximum.
  const seen = new Set(allocations.map((row) => row.tuneId));
  const pinned = candidates.filter(
    (row) =>
      pins.has(row.tuneId) && !seen.has(row.tuneId) && !excluded.has(row.tuneId)
  );
  const automatic = allocateGoalQueue(
    candidates,
    [...allocations, ...pinned],
    excluded
  );
  return {
    selected: [...pinned, ...automatic.selected],
    shortfalls: automatic.shortfalls,
  };
}

function addsMore(action: GoalQueueAction) {
  return (
    action.kind === "add-more" ||
    (action.kind === "combined" && action.operation === "more")
  );
}

/** Add More tops up a queue that may be older or ahead of the device, so due
 * dates and practice are judged by device today. Other actions use the queue's day. */
function candidateWindows(
  request: GoalQueueRequest,
  action: GoalQueueAction,
  destination: QueueWindow
) {
  if (!addsMore(action)) return schedulingWindows(destination);
  return computeSchedulingWindows(
    request.practiceDate,
    0,
    request.timeZone ?? deviceTimeZone()
  );
}

/** Preview and write share the exact same window, sibling and history rules. */
function readQueueInputs(
  db: SqliteDatabase,
  request: GoalQueueRequest,
  action: GoalQueueAction
) {
  const allRows = readRows(db, request);
  const markers = readEmptyWindows(request.userId, request.repertoireId);
  const summaries = summarizeWindows(allRows, markers);
  const window = resolveDestination(request, action, summaries, markers);
  const windows = candidateWindows(request, action, window);
  const { candidates, snapshot } = readCandidates(db, request, windows);
  const start = normalizePracticeTimestamp(window.windowStartUtc);
  const windowRows = allRows.filter(
    (row) => normalizePracticeTimestamp(row.windowStartUtc) === start
  );
  if (new Set(windowRows.map((row) => row.tuneRef)).size !== windowRows.length)
    throw new Error(
      "Duplicate queue items for the same practice window; resolve before changing the queue"
    );
  const active = windowRows.filter((row) => row.active === 1);
  const stamp = (request.now ?? new Date()).toISOString();

  const siblingStarts = new Set(
    summaries
      .filter(
        (w) =>
          w.queueDate === window.queueDate &&
          normalizePracticeTimestamp(w.windowStartUtc) !== start
      )
      .map((w) => normalizePracticeTimestamp(w.windowStartUtc))
  );
  const siblingRows = allRows.filter((r) =>
    siblingStarts.has(normalizePracticeTimestamp(r.windowStartUtc))
  );
  const transient = db
    .select({
      id: tableTransientData.queueEntryId,
      evaluationId: tableTransientData.evaluationId,
      recallEval: tableTransientData.recallEval,
      practiced: tableTransientData.practiced,
    })
    .from(tableTransientData)
    .where(
      and(
        inArray(
          tableTransientData.queueEntryId,
          [...windowRows, ...siblingRows].map((row) => row.id)
        ),
        eq(tableTransientData.userId, request.userId),
        eq(tableTransientData.repertoireId, request.repertoireId)
      )
    )
    .all();
  const draftEntries = new Set(transient.map((row) => row.id));
  // Notes stay attached to their entry, but only an unsubmitted performance
  // justifies exceeding the musician's requested number of tunes.
  const ratings = new Set(
    transient
      .filter((row) => row.evaluationId || row.recallEval || row.practiced)
      .map((row) => row.id)
  );
  const drafts = new Set(
    windowRows
      .filter((row) => draftEntries.has(row.id))
      .map((row) => row.tuneRef)
  );
  const finished = practicedInWindow(db, request, windows);
  for (const row of windowRows)
    if (row.completedAt !== null && !finished.has(row.tuneRef))
      finished.set(row.tuneRef, normalizePracticeTimestamp(row.completedAt));
  const removed = new Set(
    windowRows
      .filter((row) => !row.active && row.outcome === "skip")
      .map((row) => row.tuneRef)
  );
  const excluded = new Set([...finished.keys(), ...drafts]);
  if (addsMore(action)) for (const tuneId of removed) excluded.add(tuneId);
  const existing = new Set(active.map((row) => row.tuneRef));
  const siblings = new Set(
    siblingRows
      .filter(
        (row) => row.active === 1 || row.completedAt || draftEntries.has(row.id)
      )
      .map((row) => row.tuneRef)
      .filter((id) => !existing.has(id))
  );
  for (const tune of siblings) excluded.add(tune);
  const reopening =
    active.length > 0 ||
    markers.some((w) => normalizePracticeTimestamp(w.windowStartUtc) === start);

  return {
    window,
    start,
    windowRows,
    active,
    candidates,
    snapshot,
    stamp,
    drafts,
    ratings,
    finished,
    removed,
    excluded,
    siblings,
    reopening,
  };
}
export type CombinedOperation = "start" | "more" | "refresh";
type QueueInputs = ReturnType<typeof readQueueInputs>;

function combinedOptions(
  inputs: QueueInputs,
  request: GoalQueueRequest,
  operation: CombinedOperation
) {
  const { window, active, candidates, drafts, excluded, reopening } = inputs;
  const pins = pinsForAllocation(request.userId, request.repertoireId);
  const saved = new Map(active.map((r) => [r.tuneRef, r]));
  const byId = new Map(candidates.map((c) => [c.tuneId, c]));
  const available = new Set<string>();
  for (const entry of active) {
    if (
      operation !== "refresh" ||
      entry.completedAt ||
      drafts.has(entry.tuneRef)
    )
      available.add(entry.tuneRef);
  }
  if (operation === "more") {
    for (const c of candidates) {
      if (
        !excluded.has(c.tuneId) &&
        (c.reason !== "unscheduled_topup" || c.daily.autoNew)
      )
        available.add(c.tuneId);
    }
  } else if (!reopening || operation === "refresh") {
    const retained = active
      .filter((r) => available.has(r.tuneRef))
      .map((r) => ({
        tuneId: r.tuneRef,
        goalId:
          r.allocationGoalId ??
          byId.get(r.tuneRef)?.goalId ??
          inputs.snapshot.resolveAssignment({ goalId: null, goal: null })
            .goalId,
      }));
    for (const c of candidates) {
      if (
        pins.has(c.tuneId) &&
        !excluded.has(c.tuneId) &&
        !available.has(c.tuneId)
      ) {
        retained.push(c);
        available.add(c.tuneId);
      }
    }
    for (const c of allocateGoalQueue(candidates, retained, excluded).selected)
      available.add(c.tuneId);
  }
  return {
    window,
    reopening,
    saved,
    finished: inputs.finished,
    removed: inputs.removed,
    options: orderGoalCandidates(
      candidates.filter((c) => available.has(c.tuneId))
    ).map((c) => {
      const row = saved.get(c.tuneId);
      return {
        id: c.tuneId,
        reason: c.reason,
        due: c.due,
        saved: !!row,
        pinned: pins.has(c.tuneId),
        completed: !!row?.completedAt,
        draft: !!row && inputs.ratings.has(row.id),
        // Older clients also marked pins and Add More picks as manual.
        manualAt:
          row?.selectionReason === "manual" && !row.completedAt
            ? normalizePracticeTimestamp(row.lastModifiedAt)
            : null,
      };
    }),
  };
}

/** Project a repertoire's possible contributions without inserting a single entry. */
export function previewInstrumentQueue(
  db: SqliteDatabase,
  request: GoalQueueRequest,
  operation: CombinedOperation
) {
  const inputs = readQueueInputs(db, request, {
    kind: "combined",
    operation,
    tuneIds: [],
  });
  return combinedOptions(inputs, request, operation);
}

function combinedSelection(
  inputs: QueueInputs,
  request: GoalQueueRequest,
  action: Extract<GoalQueueAction, { kind: "combined" }>
) {
  const eligible = new Set(
    combinedOptions(inputs, request, action.operation)
      .options.filter((c) => !c.saved)
      .map((c) => c.id)
  );
  const ids = new Set(action.tuneIds);
  for (const id of ids)
    if (!eligible.has(id))
      throw new Error(
        "Practice changed. Reopen the combined queue to review the available tunes."
      );
  if (action.operation === "more") {
    // The combined plan already ranked these picks, including pins. Preserve
    // that order when the musician reopens this instrument on its own.
    const byId = new Map(inputs.candidates.map((c) => [c.tuneId, c]));
    return { selected: [...ids].map((id) => byId.get(id)!), shortfalls: [] };
  }
  return {
    selected: inputs.candidates.filter((c) => ids.has(c.tuneId)),
    shortfalls: [],
  };
}

/** Complete goal-aware queue boundary. UI activation is coordinated with goal settings/Submit.
 * Snapshot reads and writes never yield; persistence happens after the atomic batch.
 * A failed disk save is retryable: load/manual retries always persist again.
 */
export async function updateGoalPracticeQueue(
  db: SqliteDatabase,
  request: GoalQueueRequest,
  action: GoalQueueAction = DEFAULT_QUEUE_ACTION
) {
  if (action.kind === "remove") {
    const window = request.window;
    if (!window) throw new Error("Select a saved queue before removing tunes.");
    const rows = db.transaction(() =>
      removeReviewedEntries(
        db,
        request.userId,
        request.repertoireId,
        window,
        action,
        (request.now ?? new Date()).toISOString()
      )
    );
    return persistGoalQueueResult({
      window,
      rows,
      addedTuneIds: [],
      shortfalls: [],
      notices: [],
    });
  }
  if (action.kind === "delete") {
    const window = request.window;
    if (!window) throw new Error("Select a saved practice queue to delete.");
    const hasEntries = db.transaction(() =>
      deleteReviewedQueue(
        db,
        request.userId,
        request.repertoireId,
        window,
        action,
        (request.now ?? new Date()).toISOString()
      )
    );
    const result: GoalQueueResult = {
      window,
      deleted: true,
      rows: [],
      addedTuneIds: [],
      shortfalls: [],
      notices: [],
    };
    // Removing a marker-only queue already persisted its only state in localStorage.
    return hasEntries ? persistGoalQueueResult(result) : result;
  }
  const result: GoalQueueResult = db.transaction(() => {
    const inputs = readQueueInputs(db, request, action);
    const {
      window,
      start,
      windowRows,
      active,
      candidates,
      snapshot,
      stamp,
      drafts,
      reopening,
    } = inputs;
    freezeLegacyAllocations(db, active, candidates, snapshot, stamp);
    const retained =
      action.kind === "refresh"
        ? active.filter(
            (row) => row.completedAt !== null || drafts.has(row.tuneRef)
          )
        : active;
    const pins =
      (action.kind === "load" && !reopening) || action.kind === "refresh"
        ? pinsForAllocation(request.userId, request.repertoireId)
        : new Set<string>();
    const selection = selectAdditions(inputs, request, action, retained, pins);
    deactivateRemovedRows(db, active, retained, selection.selected, stamp);
    let order =
      retained.reduce((max, row) => Math.max(max, row.orderIndex), -1) + 1;
    const added: string[] = [];
    const byTune = new Map(windowRows.map((row) => [row.tuneRef, row]));
    for (const candidate of selection.selected) {
      const previous = byTune.get(candidate.tuneId);
      if (
        previous?.completedAt &&
        action.kind === "manual" &&
        previous.outcome === "skip"
      ) {
        // Restore the completed entry as submitted. Practice Again is still explicit.
        db.update(dailyPracticeQueue)
          .set({
            active: 1,
            outcome: null,
            orderIndex: order++,
            lastModifiedAt: stamp,
            syncVersion: previous.syncVersion + 1,
          })
          .where(eq(dailyPracticeQueue.id, previous.id))
          .run();
        added.push(candidate.tuneId);
        continue;
      }
      if (previous?.completedAt)
        throw new Error("Use Practice again to repeat a completed queue item");
      const row = makeQueueRow(
        request,
        window,
        candidate,
        order++,
        stamp,
        action,
        pins.has(candidate.tuneId)
      );
      if (previous) {
        // Reuse the natural-key row instead of relying on unsynchronized deletes.
        db.update(dailyPracticeQueue)
          .set({
            active: 1,
            outcome: previous.outcome === "skip" ? null : previous.outcome,
            orderIndex: row.orderIndex,
            bucket: row.bucket,
            allocationGoalId: row.allocationGoalId,
            selectionReason: row.selectionReason,
            snapshotCoalescedTs: row.snapshotCoalescedTs,
            scheduledSnapshot: row.scheduledSnapshot,
            latestDueSnapshot: row.latestDueSnapshot,
            acceptableDelinquencyWindowSnapshot:
              row.acceptableDelinquencyWindowSnapshot,
            lastModifiedAt: stamp,
            syncVersion: previous.syncVersion + 1,
          })
          .where(eq(dailyPracticeQueue.id, previous.id))
          .run();
      } else db.insert(dailyPracticeQueue).values(row).run();
      added.push(candidate.tuneId);
    }
    const rows = readRows(db, request).filter(
      (row) =>
        row.active === 1 &&
        normalizePracticeTimestamp(row.windowStartUtc) === start
    );
    return {
      window,
      rows,
      addedTuneIds: added,
      shortfalls: selection.shortfalls,
      notices: candidates.flatMap((row) =>
        row.notices.map((message) => ({ tuneId: row.tuneId, message }))
      ),
    };
  });
  return persistGoalQueueResult(result);
}
