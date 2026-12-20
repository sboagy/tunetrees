/** Serialize queue changes and retry failed local saves without repeating mutations. */
import type { SqliteDatabase } from "../db/client-sqlite";
import {
  defaultQueueForDate,
  readQueueInventory,
} from "../services/practice-queue";
import {
  createQueueWindow,
  dayLabel,
  deviceTimeZone,
  type QueueWindow,
} from "../utils/practice-day";
import { normalizePracticeTimestamp as utc } from "../utils/practice-history";
import { recordQueueResult } from "../utils/queue-date-storage";
import { canonicalJson } from "./config";
import {
  type GoalQueueAction,
  GoalQueuePersistenceError,
  type GoalQueueRequest,
  type GoalQueueResult,
  persistGoalQueueResult,
  updateGoalPracticeQueue,
} from "./queue";

interface PendingSave {
  userId: string;
  repertoireId: string;
  kind: GoalQueueAction["kind"];
  key: string;
  result: GoalQueueResult;
}
interface QueueCommands {
  tail: Promise<unknown>;
  inFlight: Map<
    string,
    { work: Promise<GoalQueueResult>; owners: Set<() => boolean> }
  >;
  lastKey?: string;
  pending?: PendingSave;
}
// Deletion already removed the exact marker. Never turn its zero-row
// receipt into a newly started empty queue, even after a failed save.
function recordSavedWindow(
  scope: Pick<PendingSave, "userId" | "repertoireId">,
  kind: PendingSave["kind"],
  result: GoalQueueResult
) {
  if (kind !== "delete")
    recordQueueResult(
      scope.userId,
      scope.repertoireId,
      result.window,
      !result.rows.length
    );
}

// Share receipts across queue callers in the same DB session. Navigating away
// must not turn a failed Add more save into another allocation on retry.
const sessions = new WeakMap<SqliteDatabase, QueueCommands>();

/** Serialize commands and retry durability before permitting another allocation. */
export async function runGoalQueueCommand(
  db: SqliteDatabase,
  request: GoalQueueRequest,
  action: GoalQueueAction,
  isCurrent: () => boolean
): Promise<GoalQueueResult> {
  if (action.kind === "remove" && !request.window)
    throw new Error("Select a saved queue before removing tunes.");
  if (action.kind === "delete" && !request.window)
    throw new Error("Select a saved practice queue to delete.");
  const timeZone = request.timeZone ?? deviceTimeZone();
  const label = dayLabel(request.practiceDate, timeZone);
  const requestedStart =
    "windowStart" in action ? action.windowStart : undefined;
  function resolveExisting() {
    if (request.window) return request.window;
    const { visible, summaries } = readQueueInventory(
      db,
      request.userId,
      request.repertoireId
    );
    const existing = requestedStart
      ? visible.find((w) => utc(w.windowStartUtc) === utc(requestedStart))
      : defaultQueueForDate(visible, label);
    if (existing) return existing;
    const proposed = createQueueWindow(
      label,
      timeZone,
      request.now ?? new Date()
    );
    // Reactivating rows at the proposed start inherits their original creation metadata.
    return (
      summaries.find(
        (w) => utc(w.windowStartUtc) === utc(proposed.windowStartUtc)
      ) ?? proposed
    );
  }
  const target = resolveExisting();
  if (requestedStart && utc(target.windowStartUtc) !== utc(requestedStart))
    throw new Error(
      "Selected practice window is unavailable; reload the queue"
    );
  const captured = {
    ...request,
    timeZone,
    window: target,
    practiceDate: new Date(request.practiceDate),
  };
  const command = structuredClone(action);
  const commandKey = (window: QueueWindow) =>
    canonicalJson(
      {
        userId: captured.userId,
        repertoireId: captured.repertoireId,
        queueDate: window.queueDate,
        zone: window.queueTimeZone,
        start: utc(window.windowStartUtc),
        end: utc(window.windowEndUtc),
        action: command,
      },
      Number.MAX_SAFE_INTEGER
    );
  const key = commandKey(target);
  let session = sessions.get(db);
  if (!session) {
    session = { tail: Promise.resolve(), inFlight: new Map() };
    sessions.set(db, session);
  }
  const state = session;
  const running = state.lastKey === key ? state.inFlight.get(key) : undefined;
  if (running) {
    running.owners.add(isCurrent);
    return running.work;
  }
  const owners = new Set([isCurrent]);
  const ownsCommand = () => [...owners].some((owns) => owns());
  const work = state.tail
    .catch(() => undefined)
    .then(async () => {
      if (!ownsCommand()) throw new Error("Practice queue selection changed");
      if (state.pending) {
        const pending = state.pending;
        if (pending.userId !== captured.userId)
          throw new Error("Unsaved queue belongs to a different user session");
        if (pending.key !== key)
          throw new Error(
            "Queue changes are not saved. Retry the previous queue action before continuing."
          );
        await persistGoalQueueResult(pending.result);
        recordSavedWindow(pending, pending.kind, pending.result);
        state.pending = undefined;
        if (!ownsCommand()) throw new Error("Practice queue selection changed");
        // Repeating the failed command saves its receipt; it never adds twice.
        return pending.result;
      }
      try {
        const result = await updateGoalPracticeQueue(db, captured, command);
        recordSavedWindow(captured, command.kind, result);
        return result;
      } catch (error) {
        if (error instanceof GoalQueuePersistenceError) {
          state.pending = {
            userId: captured.userId,
            repertoireId: captured.repertoireId,
            kind: command.kind,
            key: commandKey(error.result.window),
            result: error.result,
          };
        }
        throw error;
      }
    });
  state.tail = work;
  state.lastKey = key;
  state.inFlight.set(key, { work, owners });
  try {
    return await work;
  } finally {
    if (state.inFlight.get(key)?.work === work) {
      state.inFlight.delete(key);
      if (state.lastKey === key) state.lastKey = undefined;
    }
  }
}

/** Recovery is independent of the current date/action; it never allocates rows. */
export async function retryGoalQueueSave(
  db: SqliteDatabase,
  userId: string,
  isCurrent: () => boolean
) {
  const state = sessions.get(db);
  if (!state) return;
  const work = state.tail
    .catch(() => undefined)
    .then(async () => {
      if (!isCurrent()) throw new Error("Practice session changed");
      if (!state.pending) return;
      if (state.pending.userId !== userId)
        throw new Error("Unsaved queue belongs to a different user session");
      const pending = state.pending;
      await persistGoalQueueResult(pending.result);
      recordSavedWindow(pending, pending.kind, pending.result);
      state.pending = undefined;
      return pending;
    });
  state.tail = work;
  return await work;
}

export function hasPendingGoalQueueSave(db: SqliteDatabase, userId: string) {
  return sessions.get(db)?.pending?.userId === userId;
}
