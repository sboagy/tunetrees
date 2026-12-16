/**
 * Reference Database Queries
 *
 * Complete CRUD operations for tune references (URLs to YouTube, sheet music, etc.)
 * Selects grid title destinations and maintains one favorite per owner and tune.
 *
 * @module lib/db/queries/references
 */

import { and, asc, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import {
  matchesHostname,
  parseAbsoluteUrl,
  pathHasExtension,
} from "@/lib/utils/url";
import { generateId } from "@/lib/utils/uuid";
import type { SqliteDatabase } from "../client-sqlite";
import * as schema from "../schema";
import type { Reference } from "../types";

export type { Reference };

const incrementReferenceVersion = sql.raw(
  `${schema.reference.syncVersion.name} + 1`
);

/**
 * Data for creating a new reference
 */
export interface CreateReferenceData {
  url: string;
  tuneRef: string; // UUID
  refType?: string;
  title?: string;
  comment?: string;
  public?: boolean;
  favorite?: boolean;
}

/**
 * Data for updating a reference
 */
export interface UpdateReferenceData {
  url?: string;
  refType?: string;
  title?: string;
  comment?: string;
  public?: boolean;
  favorite?: boolean;
  displayOrder?: number;
}

export type FavoriteReference = Pick<
  Reference,
  "id" | "tuneRef" | "title" | "url" | "refType"
>;

/** One local read for all grids. Legacy or concurrent edits can leave ties. */
export function getFavoriteReferences(db: SqliteDatabase, userId: string) {
  const ref = schema.reference;
  const rows = db
    .select({
      id: ref.id,
      tuneRef: ref.tuneRef,
      title: ref.title,
      url: ref.url,
      refType: ref.refType,
    })
    .from(ref)
    .where(
      and(eq(ref.userRef, userId), eq(ref.deleted, 0), eq(ref.favorite, 1))
    )
    .orderBy(desc(ref.lastModifiedAt), desc(ref.id))
    .all();
  const favorites = new Map<string, FavoriteReference>();
  for (const row of rows) {
    if (!favorites.has(row.tuneRef)) favorites.set(row.tuneRef, row);
  }
  return favorites;
}

/** Run inside the same transaction as the successful favorite write, including uploads. */
export function clearOtherFavorites(
  tx: Pick<SqliteDatabase, "update">,
  selected: Pick<Reference, "id" | "userRef" | "tuneRef">,
  now: string
) {
  if (!selected.userRef) return;
  const ref = schema.reference;
  tx.update(ref)
    .set({
      favorite: 0,
      lastModifiedAt: now,
      syncVersion: incrementReferenceVersion,
    })
    .where(
      and(
        eq(ref.userRef, selected.userRef),
        eq(ref.tuneRef, selected.tuneRef),
        eq(ref.deleted, 0),
        eq(ref.favorite, 1),
        ne(ref.id, selected.id)
      )
    )
    .run();
}

/**
 * Get all references for a specific tune
 * Returns only non-deleted references, ordered by display order
 *
 * @param db - Database instance
 * @param tuneId - Tune UUID
 * @param userId - Supabase UUID (optional - filters to user's private references if provided)
 * @returns Array of references
 */
export async function getReferencesByTune(
  db: SqliteDatabase,
  tuneId: string, // UUID
  userId?: string
): Promise<Reference[]> {
  // Visibility semantics:
  // - owner-owned references: user_ref = userId
  // - system/legacy references: user_ref IS NULL
  // - shared/public references: public = 1
  const baseConditions = [
    eq(schema.reference.tuneRef, tuneId),
    eq(schema.reference.deleted, 0),
  ];

  const visibilityCondition = userId
    ? or(
        eq(schema.reference.userRef, userId),
        isNull(schema.reference.userRef),
        eq(schema.reference.public, 1)
      )
    : or(isNull(schema.reference.userRef), eq(schema.reference.public, 1));

  return db
    .select()
    .from(schema.reference)
    .where(and(...baseConditions, visibilityCondition))
    .orderBy(asc(schema.reference.displayOrder), desc(schema.reference.id))
    .all();
}

/**
 * Get a single reference by ID
 *
 * @param db - Database instance
 * @param referenceId - Reference UUID
 * @returns Reference or undefined if not found
 */
export async function getReferenceById(
  db: SqliteDatabase,
  referenceId: string // UUID
): Promise<Reference | undefined> {
  const references = db
    .select()
    .from(schema.reference)
    .where(
      and(eq(schema.reference.id, referenceId), eq(schema.reference.deleted, 0))
    )
    .all();

  return references[0];
}

/**
 * Create a new reference
 *
 * @param db - Database instance
 * @param data - Reference data
 * @param userId - Supabase UUID for the user creating the reference
 * @returns Created reference with ID
 */
export async function createReference(
  db: SqliteDatabase,
  data: CreateReferenceData,
  userId: string
): Promise<Reference> {
  const now = new Date().toISOString();

  const result = db.transaction((tx) => {
    const saved = tx
      .insert(schema.reference)
      .values({
        id: generateId(),
        url: data.url,
        tuneRef: data.tuneRef,
        userRef: userId,
        refType: data.refType || null,
        title: data.title || null,
        comment: data.comment || null,
        public: data.public ? 1 : 0,
        favorite: data.favorite ? 1 : 0,
        deleted: 0,
        lastModifiedAt: now,
        syncVersion: 1,
      })
      .returning()
      .get();
    if (data.favorite && saved) clearOtherFavorites(tx, saved, now);
    return saved;
  });

  // Sync is handled automatically by SQL triggers populating sync_outbox

  // CRITICAL: Persist to IndexedDB immediately to prevent data loss on refresh
  // Auto-persist runs every 30s, but user might refresh before that fires
  const { persistDb } = await import("../client-sqlite");
  await persistDb();

  return result;
}

/**
 * Update an existing reference
 *
 * @param db - Database instance
 * @param referenceId - Reference UUID to update
 * @param data - Updated reference data
 * @param userId - Owner of the reference being edited
 * @returns Updated reference or undefined if not found
 */
export async function updateReference(
  db: SqliteDatabase,
  referenceId: string, // UUID
  data: UpdateReferenceData,
  userId: string
): Promise<Reference | undefined> {
  const now = new Date().toISOString();

  const updateData: Partial<typeof schema.reference.$inferInsert> = {
    lastModifiedAt: now,
  };

  if (data.url !== undefined) {
    updateData.url = data.url;
  }

  if (data.refType !== undefined) {
    updateData.refType = data.refType;
  }

  if (data.title !== undefined) {
    updateData.title = data.title;
  }

  if (data.comment !== undefined) {
    updateData.comment = data.comment;
  }

  if (data.public !== undefined) {
    updateData.public = data.public ? 1 : 0;
  }

  if (data.favorite !== undefined) {
    updateData.favorite = data.favorite ? 1 : 0;
  }

  if (data.displayOrder !== undefined) {
    updateData.displayOrder = data.displayOrder;
  }

  const result = db.transaction((tx) => {
    const saved = tx
      .update(schema.reference)
      .set({
        ...updateData,
        syncVersion: incrementReferenceVersion,
      })
      .where(
        and(
          eq(schema.reference.id, referenceId),
          eq(schema.reference.deleted, 0),
          eq(schema.reference.userRef, userId)
        )
      )
      .returning()
      .get();
    if (data.favorite && saved) clearOtherFavorites(tx, saved, now);
    return saved;
  });

  // Sync is handled automatically by SQL triggers populating sync_outbox

  // CRITICAL: Persist to IndexedDB immediately to prevent data loss on refresh
  const { persistDb } = await import("../client-sqlite");
  await persistDb();

  return result;
}

/**
 * Update display order for multiple references
 * Takes an array of reference IDs in the desired order and updates their display_order
 *
 * Note: Uses sequential updates which is acceptable for typical reference counts (1-5 per tune).
 * For very large lists, consider using a transaction wrapper for better performance.
 */
export async function updateReferenceOrder(
  db: SqliteDatabase,
  referenceIds: string[] // UUIDs in desired order
): Promise<void> {
  const now = new Date().toISOString();

  // Update each reference's display_order based on its index in the array
  // Sync is handled automatically by SQL triggers populating sync_outbox
  for (let i = 0; i < referenceIds.length; i++) {
    db.update(schema.reference)
      .set({
        displayOrder: i,
        lastModifiedAt: now,
      })
      .where(eq(schema.reference.id, referenceIds[i]))
      .run();
  }

  // CRITICAL: Persist to IndexedDB immediately after batch updates
  const { persistDb } = await import("../client-sqlite");
  await persistDb();
}

/**
 * Soft delete a reference
 * Sets deleted = 1 instead of removing from database
 *
 * @param db - Database instance
 * @param referenceId - Reference ID to delete
 * @returns True if deleted successfully
 */
export async function deleteReference(
  db: SqliteDatabase,
  referenceId: string // UUID
): Promise<boolean> {
  const now = new Date().toISOString();

  const result = db
    .update(schema.reference)
    .set({
      deleted: 1,
      lastModifiedAt: now,
    })
    .where(eq(schema.reference.id, referenceId))
    .returning()
    .get();

  db.update(schema.mediaAsset)
    .set({
      deleted: 1,
      syncVersion: sql.raw(`${schema.mediaAsset.syncVersion.name} + 1`),
      lastModifiedAt: now,
    })
    .where(eq(schema.mediaAsset.referenceRef, referenceId))
    .run();

  // Sync is handled automatically by SQL triggers populating sync_outbox

  // CRITICAL: Persist to IndexedDB immediately to prevent data loss on refresh
  const { persistDb } = await import("../client-sqlite");
  await persistDb();

  return result !== undefined;
}

/**
 * Get count of references for a specific tune
 *
 * @param db - Database instance
 * @param tuneId - Tune UUID
 * @returns Count of non-deleted references
 */
export async function getReferenceCount(
  db: SqliteDatabase,
  tuneId: string // UUID
): Promise<number> {
  const references = await getReferencesByTune(db, tuneId);
  return references.length;
}

/**
 * Validate URL format
 *
 * @param url - URL to validate
 * @returns True if valid URL format
 */
export function isValidUrl(url: string): boolean {
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * Detect reference type from URL
 * Returns suggested type based on URL patterns
 *
 * @param url - URL to analyze
 * @returns Reference type (video, sheet-music, article, other)
 */
export function detectReferenceType(url: string): string {
  const parsedUrl = parseAbsoluteUrl(url);

  if (!parsedUrl) {
    return "website";
  }

  // Video platforms
  if (
    matchesHostname(parsedUrl, "youtube.com") ||
    matchesHostname(parsedUrl, "youtu.be") ||
    matchesHostname(parsedUrl, "vimeo.com")
  ) {
    return "video";
  }

  // Sheet music / PDF
  if (
    matchesHostname(parsedUrl, "thesession.org") ||
    pathHasExtension(parsedUrl, ".pdf") ||
    matchesHostname(parsedUrl, "musescore.com")
  ) {
    return "sheet-music";
  }

  // Audio platforms
  if (
    matchesHostname(parsedUrl, "soundcloud.com") ||
    matchesHostname(parsedUrl, "spotify.com") ||
    matchesHostname(parsedUrl, "bandcamp.com") ||
    pathHasExtension(parsedUrl, ".mp3") ||
    pathHasExtension(parsedUrl, ".wav") ||
    pathHasExtension(parsedUrl, ".ogg") ||
    pathHasExtension(parsedUrl, ".m4a")
  ) {
    return "audio";
  }

  // Social media
  if (
    matchesHostname(parsedUrl, "facebook.com") ||
    matchesHostname(parsedUrl, "instagram.com") ||
    matchesHostname(parsedUrl, "twitter.com") ||
    matchesHostname(parsedUrl, "x.com")
  ) {
    return "social";
  }

  // Default to 'website' for better UX than 'other'
  return "website";
}

/**
 * Extract title from URL (basic implementation)
 * Returns the domain name or path as a fallback title
 *
 * @param url - URL to extract title from
 * @returns Suggested title
 */
export function extractTitleFromUrl(url: string): string {
  try {
    const urlObj = new URL(url);

    // Special case for YouTube
    if (matchesHostname(urlObj, "youtube.com")) {
      const videoId = urlObj.searchParams.get("v");
      if (videoId) {
        return `YouTube Video (${videoId})`;
      }
    }

    // Special case for youtu.be short links
    if (matchesHostname(urlObj, "youtu.be")) {
      const videoId = urlObj.pathname.substring(1);
      if (videoId) {
        return `YouTube Video (${videoId})`;
      }
    }

    // Special case for The Session
    if (matchesHostname(urlObj, "thesession.org")) {
      const parts = urlObj.pathname.split("/");
      const tuneName = parts.at(-1);
      if (tuneName) {
        return `The Session: ${tuneName.replaceAll("-", " ")}`;
      }
    }

    // Default: use hostname
    return urlObj.hostname;
  } catch {
    return "Unknown";
  }
}
