/** Apply a complete, caller-bound membership snapshot before gathering uploads. */
import type { SqliteRawDatabase } from "oosync/runtime/browser-sqlite";
import {
  areSyncTriggersSuppressed,
  enableSyncTriggers,
  suppressSyncTriggers,
} from "../db/install-triggers";

// This read-only RPC uses POST, so the client won't retry a gateway failure.
// The last sync before a tab closes may be our only chance to see a revocation.
export async function readGroupAccess<T extends { status: number }>(
  read: () => PromiseLike<T>,
  assertRequestOwner: () => void
): Promise<T> {
  assertRequestOwner();
  const result = await read();
  if (![502, 503, 504].includes(result.status)) return result;
  await new Promise((resolve) => setTimeout(resolve, 250));
  assertRequestOwner();
  return read();
}

function ids(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((id) => typeof id === "string" && id.length > 0)
  );
}

export function reconcileGroupAccess(
  db: SqliteRawDatabase,
  userId: string,
  snapshot: unknown
): boolean {
  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    !("subject" in snapshot) ||
    snapshot.subject !== userId ||
    !("groups" in snapshot) ||
    !ids(snapshot.groups) ||
    !("contacts" in snapshot) ||
    !ids(snapshot.contacts)
  )
    return false;

  const suppressed = areSyncTriggersSuppressed(db);
  const changes = () => db.exec("SELECT total_changes()")[0].values[0][0];
  db.run("BEGIN");
  try {
    if (!suppressed) suppressSyncTriggers(db);
    const before = changes();
    // Missing membership rows in incremental sync cannot signal revocation.
    // Mark only our own previously downloaded memberships, never an owned group.
    db.run(
      `UPDATE group_member SET deleted=1
      WHERE user_ref=? AND deleted=0 AND group_ref NOT IN (SELECT value FROM json_each(?))
      AND group_ref IN (SELECT id FROM user_group WHERE owner_user_ref<>?)`,
      [userId, JSON.stringify(snapshot.groups), userId]
    );

    // Keep IDs and display names for foreign keys and public attribution.
    db.run(
      `UPDATE user_profile SET phone_verified=NULL, sr_alg_type=NULL,
        acceptable_delinquency_window=NULL, byos_provider=NULL, byos_storage_config=NULL, device_id=NULL
      WHERE id<>? AND coalesce(phone_verified,sr_alg_type,acceptable_delinquency_window,
        byos_provider,byos_storage_config,device_id) IS NOT NULL`,
      [userId]
    );
    db.run(
      `UPDATE user_profile SET email=NULL, phone=NULL, avatar_url=NULL
      WHERE id<>? AND id NOT IN (SELECT value FROM json_each(?))
      AND coalesce(email,phone,avatar_url) IS NOT NULL`,
      [userId, JSON.stringify(snapshot.contacts)]
    );

    // Failed entries retain their rows and payloads for explicit recovery.
    db.run(
      `WITH departed AS (
        SELECT id FROM user_group WHERE owner_user_ref<>? AND id NOT IN (SELECT value FROM json_each(?))
      ), lists AS (
        SELECT id FROM setlist WHERE group_ref IN departed AND user_ref IS NOT ?
      ),
      sets AS (SELECT id FROM tune_set WHERE group_ref IN departed)
      UPDATE sync_push_queue SET status='failed', last_error='Group access removed'
      WHERE status='pending' AND (table_name, row_id) IN (
        SELECT 'user_group', id FROM departed
        UNION ALL SELECT 'group_member', id FROM group_member WHERE group_ref IN departed
        UNION ALL SELECT 'setlist', id FROM lists
        UNION ALL SELECT 'setlist_item', id FROM setlist_item WHERE setlist_ref IN lists
        UNION ALL SELECT 'tune_set', id FROM sets
        UNION ALL SELECT 'tune_set_item', id FROM tune_set_item WHERE tune_set_ref IN sets
        UNION ALL SELECT 'event', id FROM event WHERE group_ref IN departed
      )`,
      [userId, JSON.stringify(snapshot.groups), userId]
    );
    const changed = before !== changes();
    if (!suppressed) enableSyncTriggers(db);
    db.run("COMMIT");
    return changed;
  } catch (error) {
    db.run("ROLLBACK");
    throw error;
  }
}
