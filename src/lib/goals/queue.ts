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
  type SchedulingWindows,
  schedulingWindows,
} from "../utils/scheduling-windows";
import { generateId } from "../utils/uuid";
import {
  allocateGoalQueue,
  type ClassifiedGoalCandidate,
  classifyGoalCandidate,
  orderGoalCandidates,
  type QueueSelectionReason,
  queueBucketForReason,
} from "./queue-allocation";
import { type DeleteQueueAction, deleteReviewedQueue } from "./queue-deletion";
import { readGoalRepertoireSnapshot } from "./resolve";

type QueueRow = typeof dailyPracticeQueue.$inferSelect;
export interface GoalQueueRequest {
  userId: string;
  repertoireId: string;
  practiceDate: Date;
  timeZone?: string;
  window?: QueueWindow;
  /** Injectable clock for stable metadata/tests; never used as the practice-day anchor. */
  now?: Date;
}
export type GoalQueueAction =
  | DeleteQueueAction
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

function practicedInWindow(
  db: SqliteDatabase,
  request: GoalQueueRequest,
  windows: SchedulingWindows
) {
  const normalized = sql.raw(practiceTimestampSql("pr.practiced"));
  return new Set(
    db
      .all<{ tune: string }>(sql`
    SELECT DISTINCT pr.tune_ref AS tune FROM practice_record pr
    WHERE pr.repertoire_ref = ${request.repertoireId}
      AND ${normalized} >= ${normalizePracticeTimestamp(windows.startTs)}
      AND ${normalized} < ${normalizePracticeTimestamp(windows.endTs)}
  `)
      .map((row) => row.tune)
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
  manual: boolean
): typeof dailyPracticeQueue.$inferInsert {
  const reason: QueueSelectionReason = manual ? "manual" : candidate.reason;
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
    bucket: queueBucketForReason(reason),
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
  action: GoalQueueAction,
  candidates: readonly ClassifiedGoalCandidate[],
  retained: readonly QueueRow[],
  excluded: Set<string>,
  siblings: Set<string>
) {
  const allocations = retained.map((row) => {
    if (!row.allocationGoalId)
      throw new Error("Queue allocation identity is missing");
    return { tuneId: row.tuneRef, goalId: row.allocationGoalId };
  });
  const automatic = allocateGoalQueue(candidates, allocations, excluded);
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
    // Explicit add-more is a deliberate budget exception. Use the same date and
    // goal classification; respect autoNew when choosing unspecified tunes.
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
  return automatic;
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
    const allRows = readRows(db, request);
    const markers = readEmptyWindows(request.userId, request.repertoireId);
    const summaries = summarizeWindows(allRows, markers);
    const window = resolveDestination(request, action, summaries, markers);
    const windows = schedulingWindows(window);
    const { candidates, snapshot } = readCandidates(db, request, windows);
    const start = normalizePracticeTimestamp(windows.startTs);
    const windowRows = allRows.filter(
      (row) => normalizePracticeTimestamp(row.windowStartUtc) === start
    );
    if (
      new Set(windowRows.map((row) => row.tuneRef)).size !== windowRows.length
    )
      throw new Error(
        "Duplicate queue items for the same practice window; resolve before changing the queue"
      );
    const active = windowRows.filter((row) => row.active === 1);
    const stamp = (request.now ?? new Date()).toISOString();
    freezeLegacyAllocations(db, active, candidates, snapshot, stamp);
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
    const draftEntries = new Set(
      db
        .select({ id: tableTransientData.queueEntryId })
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
        .all()
        .map((row) => row.id)
    );
    const drafts = new Set(
      windowRows
        .filter((row) => draftEntries.has(row.id))
        .map((row) => row.tuneRef)
    );
    const retained =
      action.kind === "refresh"
        ? active.filter(
            (row) => row.completedAt !== null || drafts.has(row.tuneRef)
          )
        : active;
    const excluded = practicedInWindow(db, request, windows);
    for (const row of windowRows)
      if (row.completedAt !== null) excluded.add(row.tuneRef);
    for (const tuneId of drafts) excluded.add(tuneId);
    const existing = new Set(active.map((row) => row.tuneRef));
    const siblings = new Set(
      siblingRows
        .filter(
          (row) =>
            row.active === 1 || row.completedAt || draftEntries.has(row.id)
        )
        .map((row) => row.tuneRef)
        .filter((id) => !existing.has(id))
    );
    for (const tune of siblings) excluded.add(tune);
    const selection =
      action.kind === "load" &&
      (active.length > 0 ||
        markers.some(
          (w) => normalizePracticeTimestamp(w.windowStartUtc) === start
        ))
        ? { selected: [], shortfalls: [] }
        : selectAdditions(action, candidates, retained, excluded, siblings);
    deactivateRemovedRows(db, active, retained, selection.selected, stamp);
    let order =
      retained.reduce((max, row) => Math.max(max, row.orderIndex), -1) + 1;
    const added: string[] = [];
    const byTune = new Map(windowRows.map((row) => [row.tuneRef, row]));
    for (const candidate of selection.selected) {
      const previous = byTune.get(candidate.tuneId);
      if (previous?.completedAt)
        throw new Error("Use Practice again to repeat a completed queue item");
      const row = makeQueueRow(
        request,
        window,
        candidate,
        order++,
        stamp,
        action.kind === "manual" || action.kind === "add-more"
      );
      if (previous) {
        // Reuse the natural-key row instead of relying on unsynchronized deletes.
        db.update(dailyPracticeQueue)
          .set({
            active: 1,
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
