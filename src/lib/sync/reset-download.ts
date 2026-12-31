/** Wait for the replacement worker's startup result, including its automatic retries. */
import type { SyncCompletion } from "./practice-sync-status";

export function createResetDownload() {
  let settled = false;
  return {
    onSyncComplete(result: SyncCompletion) {
      // Match the pinned worker's canStartPeriodicSync. A held stream can
      // end startup without making Practice ready. The provider verifies it.
      if (
        !result.scoped &&
        (result.success || result.rowSync?.legacyComplete)
      ) {
        settled = true;
      }
    },
    onStartupError() {
      // During startup, notifyError signals that the worker exhausted its retries.
      settled = true;
    },
    wait(isCurrent: () => boolean) {
      // service.syncing is false between attempts, even if a retry is pending.
      const deadline = Date.now() + 120_000;
      return new Promise<void>((resolve, reject) => {
        const timer = setInterval(() => {
          if (settled || !isCurrent() || !navigator.onLine) {
            clearInterval(timer);
            resolve();
          } else if (Date.now() >= deadline) {
            clearInterval(timer);
            reject(new Error("Timed out waiting for the replacement download"));
          }
        }, 200);
      });
    },
  };
}
