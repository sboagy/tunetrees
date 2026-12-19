/** Bind an explicit reset confirmation to the local account and outstanding work reviewed. */
import { sql } from "drizzle-orm";
import type { SqliteDatabase } from "../db/client-sqlite";

export interface ResetReview {
  owner: string;
  db: SqliteDatabase;
  outstanding: number | null;
  /** Sorted outbox IDs, absent when the queue is empty or unreadable. */
  entryIds?: string;
}

export class ResetReviewChangedError extends Error {
  constructor(
    reason = "New changes were saved. Review them before resetting."
  ) {
    super(`Reset canceled. Nothing was erased. ${reason}`);
  }
}

export function reviewLocalReset(
  owner: string,
  db: SqliteDatabase
): ResetReview {
  // The final audio save can add one entry while sync retires another.
  // Compare the trigger-generated hex IDs across all tables and statuses.
  // Upload retries change the status of an entry but keep its ID.
  try {
    const row = db.get<{ count: number; ids: string | null }>(sql`
      SELECT COUNT(*) AS count, group_concat(id) AS ids
      FROM (SELECT id FROM sync_push_queue ORDER BY id) AS ordered_entries
    `);
    if (row) {
      const review: ResetReview = { owner, db, outstanding: row.count };
      if (row.ids) review.entryIds = row.ids;
      return review;
    }
  } catch (error) {
    console.warn("Could not check outstanding changes", error);
  }
  return { owner, db, outstanding: null };
}

export function assertResetReview(
  review: ResetReview,
  owner: string,
  db: SqliteDatabase | null
) {
  if (!navigator.onLine) {
    throw new ResetReviewChangedError("Reconnect before resetting.");
  }
  if (!db || db !== review.db || owner !== review.owner) {
    throw new ResetReviewChangedError(
      "The account or local database changed. Review the reset again."
    );
  }
  const current = reviewLocalReset(owner, db);
  if (current.outstanding === null || review.outstanding === null) {
    if (current.outstanding !== review.outstanding) {
      throw new ResetReviewChangedError(
        "The upload count changed or is unavailable. Review the reset again."
      );
    }
    return;
  }
  // Completed uploads only reduce the work at risk. A new save needs
  // fresh consent even when more than one reviewed upload has finished.
  if (current.outstanding === 0) return;
  const reviewed = new Set(review.entryIds?.split(","));
  const remaining = current.entryIds?.split(",");
  if (
    remaining?.length !== current.outstanding ||
    remaining.some((id) => !reviewed.has(id))
  ) {
    throw new ResetReviewChangedError();
  }
}
