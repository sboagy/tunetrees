import type { SqliteDatabase } from "@/lib/db/client-sqlite";

// Multiple mounts of the same reference share ordering until local durability.
const pending = new WeakMap<SqliteDatabase, Map<string, Promise<void>>>();

export function drainAudioSave(db: SqliteDatabase, referenceId: string) {
  return pending.get(db)?.get(referenceId);
}

export function queueAudioSave(
  db: SqliteDatabase,
  referenceId: string,
  save: () => Promise<void>
) {
  let saves = pending.get(db);
  if (!saves) {
    saves = new Map();
    pending.set(db, saves);
  }
  const previous = saves.get(referenceId) ?? Promise.resolve();
  const operation = previous.then(save, save);
  saves.set(referenceId, operation);
  const release = () => {
    if (saves.get(referenceId) === operation) saves.delete(referenceId);
  };
  void operation.then(release, release);
  return operation;
}
