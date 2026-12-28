/**
 * Keep a local foreign-key parent available during onboarding and reset.
 * Only create a remote profile when a complete Worker lookup finds none.
 */
import type { SyncResponse } from "@oosync/shared/protocol";
import { WorkerClient } from "@oosync/sync";
import type { Session, User } from "@supabase/supabase-js";
import { sql } from "drizzle-orm";
import { getSqliteInstance, type SqliteDatabase } from "../db/client-sqlite";
import {
  enableSyncTriggers,
  suppressSyncTriggers,
} from "../db/install-triggers";
import { userProfile } from "../db/schema";

// The normal download must win even when the saved profile is years old.
const ANCHOR_TIME = new Date(0).toISOString();

function getDisplayNameFromAuthUser(authUser: User): string | null {
  const metadataName = authUser.user_metadata?.name;
  if (typeof metadataName === "string" && metadataName.trim().length > 0) {
    return metadataName;
  }
  return authUser.email?.split("@")[0] ?? null;
}

// Legacy roster cache writes queued profile IDs as if they were own edits.
// Even failed queue pointers block suppressed updates in oosync. Only the
// database owner's profile is writable. Keep the rows and all unrelated edits.
export function discardForeignProfileUploads(
  db: SqliteDatabase,
  userId: string
) {
  if (!userId) throw new Error("Profile cleanup requires a database owner");
  return db.all(sql`
    DELETE FROM sync_push_queue
    WHERE table_name='user_profile' AND row_id <> ${userId}
    RETURNING id
  `).length;
}

export async function createProfileAnchor(db: SqliteDatabase, user: User) {
  // The database is not published yet. Keep the placeholder out of the outbox.
  const raw = await getSqliteInstance();
  if (raw) suppressSyncTriggers(raw);
  try {
    await db.insert(userProfile).values({
      id: user.id,
      name: getDisplayNameFromAuthUser(user),
      email: user.email ?? null,
      srAlgType: "fsrs",
      lastModifiedAt: ANCHOR_TIME,
      deviceId: "local",
    });
  } finally {
    if (raw) enableSyncTriggers(raw);
  }
}

const PROFILE_DEPENDENT_PENDING_TABLES = [
  "daily_practice_queue",
  "goal",
  "group_member",
  "media_asset",
  "note",
  "practice_record",
  "prefs_scheduling_options",
  "prefs_spaced_repetition",
  "reference",
  "repertoire",
  "repertoire_tune",
  "setlist",
  "table_state",
  "table_transient_data",
  "tag",
  "tune",
  "tune_override",
  "tune_set",
  "user_genre_selection",
  "user_group",
] as const;

async function hasRemoteProfile(userId: string, session: Session | null) {
  if (!session?.access_token || session.user.id !== userId)
    throw new Error("Profile sync session changed.");
  const client = new WorkerClient(session.access_token);
  let pullCursor: string | undefined;
  let syncStartedAt: string | undefined;
  // WorkerClient has no abort option. Bound the whole lookup so startup
  // can retry. A late response cannot reach the outbox write.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("Profile lookup timed out.")),
      30_000
    );
  });
  try {
    do {
      const page: SyncResponse = await Promise.race([
        timeout,
        client.sync([], undefined, {
          overrides: { pullTables: ["user_profile"] },
          pullCursor,
          syncStartedAt,
        }),
      ]);
      if (page.error) throw new Error(page.error);
      // The RPC also returns authors of shared notes and references.
      for (const change of page.changes) {
        if (change.table === "user_profile" && change.data.id === userId)
          return true;
      }
      pullCursor = page.nextCursor;
      syncStartedAt = page.syncStartedAt ?? syncStartedAt;
    } while (pullCursor);
  } finally {
    clearTimeout(timer);
  }
  return false;
}

// Runs before oosync gathers its first upload, including after offline startup.
// A pending child alone is not evidence that its server parent is missing.
export async function prepareProfileUpload(
  db: SqliteDatabase,
  userId: string,
  session: Session | null,
  assertOwner: () => void
) {
  const needsParent = db.all(sql`
    SELECT 1 FROM user_profile WHERE id = ${userId}
      AND (last_modified_at = ${ANCHOR_TIME} OR EXISTS (
        SELECT 1 FROM sync_push_queue
        WHERE table_name IN (${sql.join([...PROFILE_DEPENDENT_PENDING_TABLES], sql.raw(", "))})
          AND status IN ('pending', 'failed', 'in_progress')
      ))
      AND NOT EXISTS (
        SELECT 1 FROM sync_push_queue WHERE table_name = 'user_profile'
          AND row_id = ${userId}
      )
  `);
  if (!needsParent.length || (await hasRemoteProfile(userId, session))) return;
  assertOwner();
  db.transaction((tx) => {
    // A real profile edit during the lookup already queued the parent.
    const updated = tx.get(sql`
      UPDATE user_profile SET last_modified_at = ${new Date().toISOString()}
      WHERE id = ${userId} AND NOT EXISTS (
        SELECT 1 FROM sync_push_queue WHERE table_name = 'user_profile'
          AND row_id = ${userId}
      ) RETURNING id
    `);
    // The engine sorts parents first only within a finite upload batch.
    if (updated)
      tx.run(sql`
      UPDATE sync_push_queue SET changed_at = ${ANCHOR_TIME}
      WHERE table_name = 'user_profile' AND row_id = ${userId}
    `);
  });
}
