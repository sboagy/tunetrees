/** Snapshot a single queue for confirmation, then recheck it before removing its drafts and retiring its entries. */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SqliteDatabase } from "../db/client-sqlite";
import { practiceTimestampSql } from "../db/practice-history-sql";
import { dailyPracticeQueue, tableTransientData } from "../db/schema";
import {
  readQueueWindows,
  sameQueueDestination,
} from "../services/practice-queue";
import type { QueueWindow } from "../utils/practice-day";
import { normalizePracticeTimestamp as utc } from "../utils/practice-history";
import { forgetQueue, readEmptyWindows } from "../utils/queue-date-storage";

export interface DeleteQueueAction {
  kind: "delete";
  windowStart: string;
  snapshot: string;
}

const changed =
  "This queue changed. Check its tunes and ratings before deleting it.";

/** Read the whole window, including retired entries and repeat drafts. No
 * date-default resolution, grid filtering or counts as a proxy for identity. */
export function reviewQueueDeletion(
  db: SqliteDatabase,
  owner: string,
  repertoire: string,
  target: QueueWindow
) {
  const window = readQueueWindows(db, owner, repertoire).find((w) =>
    sameQueueDestination(w, target)
  );
  if (
    !window ||
    window.conflictingMetadata ||
    utc(window.createdAt) !== utc(target.createdAt)
  )
    throw new Error(changed);
  const start = utc(window.windowStartUtc);
  const timestamp = sql.raw(
    practiceTimestampSql("daily_practice_queue.window_start_utc")
  );
  const entries = db
    .select()
    .from(dailyPracticeQueue)
    .where(
      and(
        eq(dailyPracticeQueue.userRef, owner),
        eq(dailyPracticeQueue.repertoireRef, repertoire),
        eq(timestamp, start)
      )
    )
    .orderBy(dailyPracticeQueue.id)
    .all();
  const ids = entries.map((entry) => entry.id);
  const drafts = db
    .select()
    .from(tableTransientData)
    .where(
      and(
        eq(tableTransientData.userId, owner),
        eq(tableTransientData.repertoireId, repertoire),
        inArray(tableTransientData.queueEntryId, ids)
      )
    )
    .orderBy(tableTransientData.queueEntryId)
    .all();
  const marker = readEmptyWindows(owner, repertoire).find(
    (w) => utc(w.windowStartUtc) === start
  );
  const action: DeleteQueueAction = {
    kind: "delete",
    windowStart: start,
    snapshot: JSON.stringify({ owner, repertoire, marker, entries, drafts }),
  };
  return {
    action,
    ids,
    ratings: drafts.filter((d) => d.evaluationId || d.recallEval || d.practiced)
      .length,
    hasText: drafts.some((d) => d.notePrivate || d.notePublic || d.purpose),
  };
}

/** Retire entries through the update outbox so Start can reuse their natural
 * keys. Draft removals propagate through the complete draft replica. */
export function deleteReviewedQueue(
  db: SqliteDatabase,
  owner: string,
  repertoire: string,
  window: QueueWindow,
  action: DeleteQueueAction,
  stamp: string
) {
  const review = reviewQueueDeletion(db, owner, repertoire, window);
  if (
    review.action.snapshot !== action.snapshot ||
    review.action.windowStart !== action.windowStart
  )
    throw new Error(changed);
  if (review.ids.length) {
    db.delete(tableTransientData)
      .where(
        and(
          eq(tableTransientData.userId, owner),
          eq(tableTransientData.repertoireId, repertoire),
          inArray(tableTransientData.queueEntryId, review.ids)
        )
      )
      .run();
    db.update(dailyPracticeQueue)
      .set({
        active: 0,
        lastModifiedAt: stamp,
        syncVersion: sql.raw(`${dailyPracticeQueue.syncVersion.name} + 1`),
      })
      .where(
        and(
          inArray(dailyPracticeQueue.id, review.ids),
          eq(dailyPracticeQueue.active, 1)
        )
      )
      .run();
  }
  forgetQueue(owner, repertoire, window.windowStartUtc);
  return review.ids.length > 0;
}
