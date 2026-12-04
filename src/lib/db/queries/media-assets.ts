/**
 * Media asset queries for uploaded reference audio.
 *
 * @module lib/db/queries/media-assets
 */

import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { ByosProviderId } from "@/lib/byos/types";
import { UnsavedAudioPosition } from "@/lib/media/audio-save-lifetime";
import { generateId } from "@/lib/utils/uuid";
import type { SqliteDatabase } from "../client-sqlite";
import * as schema from "../schema";
import type { MediaAsset } from "../types";

export type { MediaAsset };

export interface CreateMediaAssetData {
  id?: string;
  referenceRef: string;
  userRef: string;
  storagePath: string;
  originalFilename: string;
  contentType: string;
  fileSizeBytes: number;
  durationSeconds?: number;
  regionsJson?: string;
  storageKind?: "r2" | "byos";
  byosProvider?: ByosProviderId;
  providerFileId?: string;
  publicUrl?: string;
  locatorVersion?: number;
}

export interface AudioAssetTarget {
  referenceId: string;
  listenerId: string;
  assetId: string;
}

export function buildByosStoragePath(
  providerId: ByosProviderId,
  providerFileId: string
) {
  return `byos:${providerId}:${providerFileId}`;
}

function validateCreateMediaAsset(data: CreateMediaAssetData) {
  const storageKind = data.storageKind ?? "r2";
  if (
    storageKind === "byos" &&
    (!data.byosProvider ||
      !data.providerFileId ||
      !data.storagePath.startsWith("byos:"))
  ) {
    throw new Error(
      "BYOS media requires a provider, provider file ID, and synthetic locator."
    );
  }
  if (storageKind === "r2" && (data.byosProvider || data.providerFileId)) {
    throw new Error("Legacy R2 media cannot include a BYOS provider locator.");
  }
}

export async function getMediaAssetsByTune(
  db: SqliteDatabase,
  tuneId: string,
  userId: string
): Promise<MediaAsset[]> {
  const rows = db
    .select({ mediaAsset: schema.mediaAsset })
    .from(schema.mediaAsset)
    .innerJoin(
      schema.reference,
      eq(schema.mediaAsset.referenceRef, schema.reference.id)
    )
    .where(
      and(
        eq(schema.reference.tuneRef, tuneId),
        eq(schema.reference.userRef, userId),
        eq(schema.reference.deleted, 0),
        eq(schema.mediaAsset.userRef, userId),
        eq(schema.mediaAsset.deleted, 0)
      )
    )
    .orderBy(
      asc(schema.reference.displayOrder),
      desc(schema.mediaAsset.lastModifiedAt)
    )
    .all();

  return rows.map((row) => row.mediaAsset);
}

export async function getMediaAssetByReferenceId(
  db: SqliteDatabase,
  referenceId: string,
  userId?: string
): Promise<MediaAsset | undefined> {
  const conditions = [
    eq(schema.mediaAsset.referenceRef, referenceId),
    eq(schema.mediaAsset.deleted, 0),
  ];

  if (userId) {
    conditions.push(eq(schema.mediaAsset.userRef, userId));
  }

  const rows = db
    .select()
    .from(schema.mediaAsset)
    .where(and(...conditions))
    .all();

  return rows[0];
}

export async function createMediaAsset(
  db: SqliteDatabase,
  data: CreateMediaAssetData
): Promise<MediaAsset> {
  validateCreateMediaAsset(data);
  const now = new Date().toISOString();

  const result = db
    .insert(schema.mediaAsset)
    .values({
      id: data.id || generateId(),
      referenceRef: data.referenceRef,
      userRef: data.userRef,
      storagePath: data.storagePath,
      originalFilename: data.originalFilename,
      contentType: data.contentType,
      fileSizeBytes: data.fileSizeBytes,
      durationSeconds: data.durationSeconds ?? null,
      regionsJson: data.regionsJson ?? null,
      storageKind: data.storageKind ?? "r2",
      byosProvider: data.byosProvider ?? null,
      providerFileId: data.providerFileId ?? null,
      publicUrl: data.publicUrl ?? null,
      locatorVersion: data.locatorVersion ?? 1,
      deleted: 0,
      syncVersion: 1,
      lastModifiedAt: now,
    })
    .returning()
    .get();

  const { persistDb } = await import("../client-sqlite");
  await persistDb();

  return result;
}

export function updateAudioAssetState(
  db: SqliteDatabase,
  target: AudioAssetTarget,
  merge: (stored: string | null) => string | null,
  duration: number | null,
  positionOnly = false
): "missing" | "unchanged" | "updated" {
  const asset = schema.mediaAsset;
  const scope = and(
    eq(asset.id, target.assetId),
    eq(asset.userRef, target.listenerId),
    eq(asset.referenceRef, target.referenceId),
    eq(asset.deleted, 0)
  );
  let rejectedEdit: UnsavedAudioPosition | undefined;
  try {
    return db.transaction((tx) => {
      try {
        const row = tx
          .select({ json: asset.regionsJson })
          .from(asset)
          .where(scope)
          .get();
        if (!row) return "missing";
        const regionsJson = merge(row.json);
        if (regionsJson === row.json) return "unchanged";
        const updated = tx
          .update(asset)
          .set({
            regionsJson,
            ...(duration !== null ? { durationSeconds: duration } : {}),
            lastModifiedAt: new Date().toISOString(),
            syncVersion: sql`${asset.syncVersion} + 1`,
          })
          .where(scope)
          .returning({ id: asset.id })
          .get();
        return updated ? "updated" : "missing";
      } catch (error) {
        if (!positionOnly) throw error;
        rejectedEdit = new UnsavedAudioPosition(
          "Couldn’t save your audio position.",
          { cause: error }
        );
        throw rejectedEdit;
      }
    });
  } catch (error) {
    // Drizzle rethrows the callback error after ROLLBACK. A begin, commit or
    // rollback failure, or a failed SQLite integrity check, is never optional.
    if (rejectedEdit && error === rejectedEdit) {
      const check = db.get<{ quick_check: string }>(sql`PRAGMA quick_check(1)`);
      if (check?.quick_check !== "ok")
        throw new Error("Audio database integrity check failed", {
          cause: error,
        });
    }
    throw error;
  }
}
