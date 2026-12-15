/**
 * User Genre Selection Queries
 *
 * Database queries for managing which genres users have selected for download/sync.
 *
 * @module lib/db/queries/user-genre-selection
 */

import { eq, inArray, sql } from "drizzle-orm";
import type { SqliteDatabase } from "../client-sqlite";
import { getSqliteInstance } from "../client-sqlite";
import {
  areSyncTriggersSuppressed,
  enableSyncTriggers,
  suppressSyncTriggers,
} from "../install-triggers";
import {
  genre,
  note,
  practiceRecord,
  reference,
  repertoireTune,
  tag,
  tune,
  tuneOverride,
  userGenreSelection,
} from "../schema";
import { sqliteResult } from "../sqlite-result";

// ============================================================================
// Types
// ============================================================================

export interface UserGenreSelectionData {
  userId: string;
  genreId: string;
}

// ============================================================================
// Queries
// ============================================================================

/**
 * Get all selected genre IDs for a user
 * @returns Array of genre IDs, or empty array if no selection exists
 */
export async function getUserGenreSelection(
  db: SqliteDatabase,
  userId: string
): Promise<string[]> {
  const results = await db
    .select({ genreId: userGenreSelection.genreId })
    .from(userGenreSelection)
    .where(eq(userGenreSelection.userId, userId));

  return results.map((r) => r.genreId);
}

/**
 * Get all genres with selection status for a user
 * @returns Array of genre objects with selected flag
 */
export async function getGenresWithSelection(
  db: SqliteDatabase,
  userId: string
): Promise<
  Array<{
    id: string;
    name: string | null;
    region: string | null;
    description: string | null;
    selected: boolean;
  }>
> {
  const selectedGenreIds = new Set(await getUserGenreSelection(db, userId));

  const allGenres = await db.select().from(genre);

  return allGenres.map((g) => ({
    id: g.id,
    name: g.name,
    region: g.region,
    description: g.description,
    selected: selectedGenreIds.has(g.id),
  }));
}

/**
 * Upsert user genre selection (replace all selections for user with provided genreIds)
 * @param genreIds Array of genre IDs to select (empty array = clear all)
 */
export function upsertUserGenreSelection(
  db: SqliteDatabase,
  userId: string,
  genreIds: string[]
): Promise<void> {
  return sqliteResult(() => {
    const now = new Date().toISOString();

    // SQLite mutations run synchronously so teardown cannot interleave a partial
    // selection replacement after the caller checks ownership.
    // Clear existing selections for this user
    db.delete(userGenreSelection)
      .where(eq(userGenreSelection.userId, userId))
      .run();

    // Insert new selections if any provided
    if (genreIds.length > 0) {
      const rows = genreIds.map((genreId) => ({
        userId,
        genreId,
        createdAt: now,
        lastModifiedAt: now,
        syncVersion: 1,
        deviceId: null,
      }));

      // Insert in batches if needed
      for (const row of rows) {
        db.insert(userGenreSelection).values(row).run();
      }
    }
  });
}

/**
 * Clear all genre selections for a user (defaults to all genres)
 */
export async function clearUserGenreSelection(
  db: SqliteDatabase,
  userId: string
): Promise<void> {
  await db
    .delete(userGenreSelection)
    .where(eq(userGenreSelection.userId, userId));
}

/**
 * Check if user has any genre selection
 * @returns true if user has selected at least one genre, false otherwise
 */
export async function hasUserGenreSelection(
  db: SqliteDatabase,
  userId: string
): Promise<boolean> {
  const result = await db
    .select({ count: userGenreSelection.userId })
    .from(userGenreSelection)
    .where(eq(userGenreSelection.userId, userId))
    .limit(1);

  return result.length > 0;
}

/**
 * Get genres required by the current repertoire (cannot be deselected).
 * Uses tune overrides when available.
 */
export async function getRequiredGenreIdsForUser(
  db: SqliteDatabase,
  userId: string
): Promise<string[]> {
  const [repertoireDefaults, tuneGenres] = await Promise.all([
    getRepertoireGenreDefaultsForUser(db, userId),
    getRepertoireTuneGenreIdsForUser(db, userId),
  ]);

  return Array.from(new Set([...repertoireDefaults, ...tuneGenres]));
}

/**
 * Get genre_default values from user repertoires (repertoires).
 */
export function getRepertoireGenreDefaultsForUser(
  db: SqliteDatabase,
  userId: string
): Promise<string[]> {
  return sqliteResult(() => {
    console.log(
      `[getRepertoireGenreDefaultsForUser] Querying for userId=${userId}`
    );

    const rows = db.all<{ genre: string | null }>(sql`
    SELECT DISTINCT v.genre_default AS genre
    FROM view_repertoire_joined v
    WHERE v.repertoire_deleted = 0
      AND v.user_ref = ${userId}
      AND v.genre_default IS NOT NULL
  `);

    console.log(
      `[getRepertoireGenreDefaultsForUser] Found ${rows.length} rows:`,
      rows
    );

    return rows
      .map((row) => row.genre)
      .filter((genreId): genreId is string => !!genreId);
  });
}

/**
 * Get genre IDs referenced by tunes in the user's repertoire.
 */
export function getRepertoireTuneGenreIdsForUser(
  db: SqliteDatabase,
  userId: string
): Promise<string[]> {
  return sqliteResult(() => {
    const rows = db.all<{ genre: string | null }>(sql`
    SELECT DISTINCT COALESCE(o.genre, t.genre) AS genre
    FROM repertoire_tune pt
    JOIN repertoire p
      ON p.repertoire_id = pt.repertoire_ref AND p.deleted = 0
    JOIN tune t
      ON t.id = pt.tune_ref AND t.deleted = 0
    LEFT JOIN tune_override o
      ON o.tune_ref = t.id
      AND o.user_ref = ${userId}
      AND o.deleted = 0
    WHERE pt.deleted = 0
      AND p.user_ref = ${userId}
  `);

    return rows
      .map((row) => row.genre)
      .filter((genreId): genreId is string => !!genreId);
  });
}

/**
 * Get counts for user repertoires and repertoire_tune rows.
 */
export function getUserRepertoireStats(
  db: SqliteDatabase,
  userId: string
): Promise<{ repertoireCount: number; repertoireTuneCount: number }> {
  return sqliteResult(() => {
    const repertoireRows = db.all<{ count: number }>(sql`
    SELECT COUNT(*) AS count
    FROM repertoire p
    WHERE p.deleted = 0
      AND p.user_ref = ${userId}
  `);
    const repertoireCount = Number(repertoireRows?.[0]?.count ?? 0);

    const tuneRows = db.all<{ count: number }>(sql`
    SELECT COUNT(*) AS count
    FROM repertoire_tune pt
    JOIN repertoire p
      ON p.repertoire_id = pt.repertoire_ref AND p.deleted = 0
    WHERE pt.deleted = 0
      AND p.user_ref = ${userId}
  `);
    const repertoireTuneCount = Number(tuneRows?.[0]?.count ?? 0);

    return { repertoireCount, repertoireTuneCount };
  });
}

/**
 * Purge local tunes for deselected genres that are not in the current repertoire.
 * Deletions are local-only (sync triggers suppressed).
 */
export async function purgeLocalCatalogForGenres(
  db: SqliteDatabase,
  userId: string,
  genreIds: string[],
  isCurrent: () => boolean = () => true
): Promise<{ tuneIds: string[] }> {
  if (!isCurrent() || genreIds.length === 0) return { tuneIds: [] };

  const escaped = genreIds.map((id) => `'${id.replaceAll("'", "''")}'`);
  const genreList = escaped.join(", ");

  const sqliteDb = await getSqliteInstance();
  if (!isCurrent()) return { tuneIds: [] };
  // Read references after the final await. Even a draft in a deselected
  // genre must keep its tune and all dependent local data.
  const rows = db.all<{ id: string }>(sql`
    SELECT DISTINCT t.id AS id
    FROM tune t
    LEFT JOIN tune_override o
      ON o.tune_ref = t.id
      AND o.user_ref = ${userId}
      AND o.deleted = 0
    WHERE t.deleted = 0
      AND NOT EXISTS (SELECT 1 FROM daily_practice_queue q WHERE q.tune_ref=t.id)
      AND NOT EXISTS (SELECT 1 FROM table_transient_data d WHERE d.tune_id=t.id)
      AND COALESCE(o.genre, t.genre) IN (${sql.raw(genreList)})
      AND NOT EXISTS (
        SELECT 1
        FROM repertoire_tune pt
        JOIN repertoire p
          ON p.repertoire_id = pt.repertoire_ref AND p.deleted = 0
        WHERE pt.tune_ref = t.id
          AND pt.deleted = 0
          AND p.user_ref = ${userId}
      )
  `);

  const tuneIds = rows.map((row) => row.id).filter(Boolean);
  if (tuneIds.length === 0) return { tuneIds };

  if (!sqliteDb)
    throw new Error("Catalog purge requires an active SQLite database");
  const wasSuppressed = areSyncTriggersSuppressed(sqliteDb);
  // Keep the guarded, trigger-suppressed SQLite batch in one JS turn.
  // A pending edit can block even the last statement. Roll back the entire purge.
  sqliteDb.run("SAVEPOINT purge_catalog");
  try {
    if (!wasSuppressed) suppressSyncTriggers(sqliteDb);
    db.delete(note).where(inArray(note.tuneRef, tuneIds)).run();
    db.delete(reference).where(inArray(reference.tuneRef, tuneIds)).run();
    db.delete(tag).where(inArray(tag.tuneRef, tuneIds)).run();
    db.delete(practiceRecord)
      .where(inArray(practiceRecord.tuneRef, tuneIds))
      .run();
    db.delete(repertoireTune)
      .where(inArray(repertoireTune.tuneRef, tuneIds))
      .run();
    db.delete(tuneOverride).where(inArray(tuneOverride.tuneRef, tuneIds)).run();
    db.delete(tune).where(inArray(tune.id, tuneIds)).run();
    if (!wasSuppressed) enableSyncTriggers(sqliteDb);
    sqliteDb.run("RELEASE purge_catalog");
  } catch (error) {
    sqliteDb.run("ROLLBACK TO purge_catalog");
    sqliteDb.run("RELEASE purge_catalog");
    throw error;
  }

  return { tuneIds };
}
