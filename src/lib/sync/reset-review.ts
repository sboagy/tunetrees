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
  constructor() {
    super(
      "Nothing was erased. Check the account, connection and outstanding changes, then review the reset again."
    );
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
  if (!navigator.onLine || !db || db !== review.db || owner !== review.owner) {
    throw new ResetReviewChangedError();
  }
  const current = reviewLocalReset(owner, db);
  if (
    current.outstanding !== review.outstanding ||
    current.entryIds !== review.entryIds
  ) {
    throw new ResetReviewChangedError();
  }
}
