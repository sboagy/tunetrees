import type { SqliteDatabase } from "@/lib/db/client-sqlite";

type Save = () => Promise<void>;
export type RegisterAudioSave = (
  db: SqliteDatabase,
  listenerId: string,
  referenceId: string,
  freeze: () => Save
) => { canWrite: () => boolean; finish: Save } | null;

// Only a missing row or a verified rollback of a position-only edit may use
// this exception. Disk persistence and uncertain transaction outcomes propagate.
export class UnsavedAudioPosition extends Error {}
export class RemovedAudioRecording extends Error {}

export function isRemovedAudioRecording(error: unknown) {
  return (
    error instanceof RemovedAudioRecording ||
    (error instanceof UnsavedAudioPosition &&
      error.cause instanceof RemovedAudioRecording)
  );
}

export function createAudioSaveLifetime(
  db: SqliteDatabase,
  listenerId: string
) {
  const entries = new Set<{
    referenceId: string;
    detached: () => boolean;
    finish: Save;
  }>();
  let retiring = false;
  const register: RegisterAudioSave = (source, owner, referenceId, freeze) => {
    if (retiring || source !== db || owner !== listenerId) return null;
    let save: Save | undefined;
    let pending: Promise<void> | undefined;
    let detached = false;
    const entry = {
      referenceId,
      detached: () => detached,
      canWrite: () => entries.has(entry),
      finish(): Promise<void> {
        if (!entries.has(entry)) return Promise.resolve();
        if (!pending) {
          // Publish the shared completion before freezing can unmount the player.
          // Start the snapshot and queue its write before returning to the caller.
          detached = true;
          let attempt: Promise<void>;
          pending = Promise.resolve()
            .then(() => attempt)
            .then(() => {
              entries.delete(entry);
            })
            .finally(() => {
              pending = undefined;
            });
          try {
            save ??= freeze();
            attempt = save();
          } catch (error) {
            attempt = Promise.reject(error);
          }
        }
        return pending;
      },
    };
    entries.add(entry);
    return entry;
  };
  return {
    register,
    async retryDetached(referenceId: string) {
      for (const entry of entries) {
        if (entry.referenceId !== referenceId || !entry.detached()) continue;
        try {
          await entry.finish();
        } catch (error) {
          // Report the removed target on this open. The next explicit Retry
          // may read the reference again without ever writing a replacement row.
          if (isRemovedAudioRecording(error)) entries.delete(entry);
          throw error;
        }
      }
    },
    resumeAdmission() {
      retiring = false;
    },
    invalidate() {
      retiring = true;
      entries.clear();
    },
    async drain(onPositionLoss?: () => Promise<void>) {
      retiring = true;
      // Capture every mounted player synchronously, even when an older mount
      // still has disk persistence in flight.
      const captured = [...entries];
      const results = await Promise.allSettled(
        captured.map((entry) => entry.finish())
      );
      const lost = [];
      for (const [index, result] of results.entries()) {
        if (result.status === "fulfilled") continue;
        if (!(result.reason instanceof UnsavedAudioPosition) || !onPositionLoss)
          throw result.reason;
        lost.push(captured[index]);
      }
      if (lost.length && onPositionLoss) {
        await onPositionLoss();
        for (const entry of lost) entries.delete(entry);
      }
    },
  };
}
