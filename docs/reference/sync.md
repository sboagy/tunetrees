# Sync Engine Reference

Detailed technical reference for the TuneTrees synchronization system.

## Architecture

```
┌────────────────────────────────────────────────────────┐
│                     SyncService                         │
│  - Orchestrates sync operations                         │
│  - Manages auto-sync intervals                          │
│  - Exposes public API                                   │
└────────────────────┬───────────────────────────────────┘
                     │
         ┌───────────┴───────────┐
         ▼                       ▼
┌─────────────────┐    ┌─────────────────────────────────┐
│   SyncQueue     │    │         SyncEngine              │
│ - Queue writes  │    │ - Process queue items           │
│ - Track status  │    │ - Transform data                │
│ - Batch items   │    │ - Upload/download               │
└─────────────────┘    │ - Conflict resolution           │
                       └─────────────────────────────────┘
                                      │
                                      ▼
                       ┌─────────────────────────────────┐
                       │       RealtimeManager           │
                       │ - Subscribe to changes          │
                       │ - Trigger sync on update        │
                       └─────────────────────────────────┘
```

## Files

| File | Purpose |
|------|---------|
| `node_modules/oosync/src/sync/service.ts` | High-level sync API |
| `node_modules/oosync/src/sync/engine.ts` | Core sync logic |
| `node_modules/oosync/src/sync/queue.ts` | Queue management |
| `node_modules/oosync/src/sync/realtime.ts` | Supabase Realtime |
| `node_modules/oosync/src/shared/protocol/sync-types.ts` | TypeScript interfaces |

## SyncService

Main entry point for sync operations.

### API

- `sync()` runs a bidirectional cycle. `syncUp()` can also pull. Use `syncUp({tables: []})` for a selection upload with no incidental download.
- `syncDown()` protects pending uploads. `syncDownTables(tables)` limits normal downloads, including post-Submit practice refreshes.
- `forceFullSyncDown()` requests full baselines. `forceFullSyncDown({tables})` reads without a cutoff only within the intersection of the allowed and requested scopes. Scoped results cannot complete a pending global upgrade or advance the global watermark.
- Automatic sync and optional Realtime notifications share the same service lock. Pending changes can delay a comparison. The next eligible sync retries without requiring another notification.

## Incremental delivery

The client negotiates `rowSync.version = 2`. Postgres maintains a table-wide revision in the existing log. The first page fixes a target. The Worker returns queue changes through that target and adds all owner IDs when a removal may have occurred. A change beyond that target remains eligible next time. The Worker reduces the first page’s row count to fit all IDs. If the IDs still cannot fit on a usable 1 MiB page, a fresh read-only snapshot replaces the entire attempt. A changed draft table always gets a complete snapshot. Only a complete snapshot or complete ID set grants deletion authority.

The app stages all pages, checks the session and compares exact primary keys. A savepoint protects the connected queue and draft tables. Unsent work holds affected progress. A failed FK or identity replacement rolls back both tables. Failed uploads stay protected from age-based cleanup. A missing tune may trigger one fresh authorized genre, user profile and tune read. An unresolved parent holds draft progress. Independent clean siblings can still arrive. A repeated complete miss for the same IDs waits for a changed set, a new session or a manual full refresh before repeating the parent lookup.

When rating and submitting offline, several pending entries can name one draft. Sync sends its latest queued operation and keeps the earlier entries until that operation is confirmed. A new edit made during upload stays pending. If the confirmed state exists only in memory and saving the browser database fails, closing the tab may restore the old outbox. A repeat upload can overwrite a later edit from another device.

Legacy downloads keep their own timestamp after successful apply and persistence, even when a draft is held. A pending local edit on a legacy row prevents a suppressed remote update or delete from overwriting it. A blocked cascade can still fail. Genre purges roll back as one unit. A pending first baseline keeps upgrade recovery active until a later successful unrestricted sync.

Before enabling a device inspect local SQLite, including offline devices on return. This query works before the first baseline and avoids logging payloads.

```sql
SELECT table_name,status,count(*) AS entries,min(changed_at) AS oldest
FROM sync_push_queue
WHERE table_name IN ('daily_practice_queue','table_transient_data')
GROUP BY table_name,status;
```

After negotiation inspect `SELECT table_name, history_id, revision FROM oosync_checkpoints` in SQLite. Compare with `SELECT table_name, history_id, revision, last_removal_revision FROM public.sync_change_log WHERE revision IS NOT NULL` on the server. The browser's own `sync_change_log` serves a separate purpose.

- `capture_invalid` means the Worker could not verify or read capture. Check the installed migration and run the schema check.
- `unconfirmed_push` holds the table. Verify ownership and the complete submitted key. Only IDs represented by the confirmed operation can be cleared. A missing local row without a queued successor requires inspection. It stays queued while other uploads proceed.
- `reconcile_required` means the history changed or local progress is ahead. Restoring the server with new history IDs causes this on previously synchronized devices.
- `Unverified local replica requires reconciliation` can occur on first adoption if this device still has a clean draft or queue entry that was deleted elsewhere. Sync refuses to infer that the local copy is disposable.
- `Replica definition changed. Reconcile before syncing.` or `Invalid local checkpoint` blocks the affected tables. Check that the installed client matches the intended schema.
- `incomplete_page` or a persistence failure calls for retry from durable state. A local-only edit made while triggers were disabled may have no queue evidence.

### Recovering a stale or incompatible replica

When the server rejects a signed-in device’s saved practice history, **Practice sync interrupted** appears in Practice and Database Status. Saved queues remain browsable. Practice edits stay paused even offline until a complete sync verifies practice history again. A connection failure alone does not cause this pause. Uploads may already have succeeded. Check for a separate upload warning before deciding what to preserve.

**A manual full download keeps the checkpoint and cannot fix these reconciliation errors.** The current recovery action replaces the signed-in account’s whole local database, including the outbox.

1. Stop editing on this device. Inspect **all** tables with `SELECT table_name,status,count(*) FROM sync_push_queue GROUP BY table_name,status`. Check for backups, offline drafts and local-only work. An empty outbox alone cannot prove an older device is safe to erase.
2. Upload outstanding work where possible and verify the actual server data. Keep a recoverable copy of any work that exists only locally. If you cannot account for it, stop before resetting.
3. Once you have verified the server copy and any backups, go online. Choose **How to fix this → Reset Local Database…** in Practice or **Force Clean Local Reset…** in Database Status. Check the account and the outstanding change count. Cancel keeps your local data.
4. If changes are outstanding or the count is unavailable, you must acknowledge the possible loss before choosing **Reset Local Database**. This discards any remaining local-only work for that account on this device. Uploads may finish during confirmation. If new work appears, TuneTrees cancels the reset before erasing anything. Review the new work before deciding whether to reset.
5. Allow the download to finish and verify the practice data and new checkpoints. If the download is interrupted after the reset, check **Database Status** and retry the download without erasing the database again. Repeat only on affected devices.

See [installation and restore](../development/oosync-workflow.md#incremental-delivery-rollout) and [the worked example](../../ARCHITECTURE.md#practice-replication).

## Sync Queue

SQLite triggers record insert, update and delete operations in `sync_push_queue`. The engine reads live values for inserts and updates. Deletes carry the original key. Never clear a queue manually as a sync repair.

## Sync Engine

Adapters map snake_case database columns to camelCase payloads. The Worker resolves tables and conflict targets from generated metadata. `daily_practice_queue` uses `id` as its primary key and `(user_ref, repertoire_ref, window_start_utc, tune_ref)` as its natural conflict target. A submitted unused ID may replace the existing ID where ownership and references allow. Draft deletes require all four columns `(tune_id, user_id, repertoire_id, queue_entry_id)`. A surviving child reference can block a parent replacement.

## Current Data Visibility Semantics

The Worker scopes personal rows to the signed-in owner. The tune rule includes selected public genres, public tunes referenced by the owner's server drafts and the owner's own private tunes. A reference cannot authorize another user's private tune. Only the server can supply `draftTuneIds`. Catalog display still applies local genre preferences.

Use generated rules and the configured RPCs for shared annotations. An annotation's visibility does not grant permission to write the associated private record.

## Persistence

SQLite writes enqueue changes via triggers. Persist the image after local mutations. Keep trigger suppression confined to synchronous replica or maintenance work. A suppressed user edit must explicitly enqueue its key and operation atomically or roll back.

### Immutable Practice Records

`practice_record` rows are never updated or deleted. Each practice event creates a new row.

## Realtime Manager

Subscribes to Supabase Realtime for live updates from other devices.

```typescript
class RealtimeManager {
  subscribe(tables: string[]): void {
    for (const table of tables) {
      supabase
        .channel(`db-${table}`)
        .on("postgres_changes", { event: "*", schema: "public", table }, 
          (payload) => this.handleChange(table, payload)
        )
        .subscribe();
    }
  }

  private async handleChange(table: string, payload: any): Promise<void> {
    // Trigger syncDown to pull changes
    await this.syncService.syncDown();
    this.onUpdate?.(table, payload);
  }
}
```

## Conflict Resolution

Clean queue entries and drafts take accepted server state. Legacy comparisons use `last_modified_at`. Postgres constraints and configured upsert policies still decide which writes succeed. There is no conflict arbiter or guarantee that a stale edit cannot recreate a row.

## Error Handling

On a failed upload keep the local work and inspect the error. An interrupted download leaves the checkpoint behind. A later regular sync reads current state again. There is no per-key rejection recovery protocol.

## Debugging

Use the [SQLite queries above](#incremental-delivery) on the affected device. Set `VITE_SYNC_DIAGNOSTICS=true` in a local build for transport diagnostics. A manual full download uses `forceSyncDown({full: true})` and preserves the outbox.

For high-level architecture, see [development/architecture.md](../development/architecture.md).
