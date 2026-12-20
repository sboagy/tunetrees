/** Review exact entries before retiring a whole queue or removing selected tunes. */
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

import { clearPracticeEvaluationDraft } from "./staging";

export interface DeleteQueueAction {
  kind: "delete";
  windowStart: string;
  snapshot: string;
}

const changed =
  "This queue changed. Check its tunes and ratings before deleting it.";

/** Read the whole window, including retired entries and repeat drafts. No
 * date-default resolution, grid filtering or counts as a proxy for identity. */
function reviewWindow(
  db: SqliteDatabase,
  owner: string,
  repertoire: string,
  target: QueueWindow,
  selected?: ReadonlySet<string>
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
  const all = db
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
  const entries = selected
    ? all.filter((row) => row.active === 1 && selected.has(row.id))
    : all;
  if (selected && (!selected.size || entries.length !== selected.size))
    throw new Error(
      "The selected entries changed. Review the queue and try again."
    );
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
  return {
    entries,
    drafts,
    ids,
    all,
    start,
    snapshot: JSON.stringify({ owner, repertoire, marker, entries, drafts }),
  };
}

export function reviewQueueDeletion(
  db: SqliteDatabase,
  owner: string,
  repertoire: string,
  target: QueueWindow
) {
  const { ids, drafts, start, snapshot } = reviewWindow(
    db,
    owner,
    repertoire,
    target
  );
  const action: DeleteQueueAction = {
    kind: "delete",
    windowStart: start,
    snapshot,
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

export interface RemoveQueueEntries {
  kind: "remove";
  windowStart: string;
  ids: string[];
  snapshot: string;
}

export function reviewEntryRemoval(
  db: SqliteDatabase,
  owner: string,
  repertoire: string,
  target: QueueWindow,
  selected: readonly string[]
) {
  const { ids, drafts, start, snapshot } = reviewWindow(
    db,
    owner,
    repertoire,
    target,
    new Set(selected)
  );
  const action: RemoveQueueEntries = {
    kind: "remove",
    windowStart: start,
    ids,
    snapshot,
  };
  return {
    action,
    ratings: drafts
      .filter((d) => d.evaluationId || d.recallEval || d.practiced)
      .map((d) => d.queueEntryId),
  };
}

/** Called inside the queue command transaction. Keep notes, purpose and completed event links. */
export function removeReviewedEntries(
  db: SqliteDatabase,
  userId: string,
  repertoireId: string,
  window: QueueWindow,
  action: RemoveQueueEntries,
  stamp: string
) {
  const selected = new Set(action.ids);
  const review = reviewWindow(db, userId, repertoireId, window, selected);
  if (
    review.snapshot !== action.snapshot ||
    action.windowStart !== review.start
  )
    throw new Error(
      "The selected entries changed. Review their ratings before removing them."
    );
  for (const draft of review.drafts) clearPracticeEvaluationDraft(db, draft);
  db.update(dailyPracticeQueue)
    .set({
      active: 0,
      // Only unused outcomes can represent an explicit skip. Preserve recorded outcomes.
      outcome: sql.raw(`coalesce(${dailyPracticeQueue.outcome.name}, 'skip')`),
      lastModifiedAt: stamp,
      syncVersion: sql.raw(`${dailyPracticeQueue.syncVersion.name} + 1`),
    })
    .where(inArray(dailyPracticeQueue.id, review.ids))
    .run();
  return review.all.filter((row) => row.active === 1 && !selected.has(row.id));
}
