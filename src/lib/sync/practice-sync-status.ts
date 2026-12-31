/** Interpret the pinned oosync combined upload/download result for Practice and Database Status. */
import type { SyncResult } from "./index";

export type PracticeStartupSync =
  | "pending"
  | "ready"
  | "failed"
  | "interrupted";
export type SyncProblem = "upload" | "download" | "delayed";
export type SyncCompletion = Partial<
  Pick<
    SyncResult,
    "success" | "timestamp" | "affectedTables" | "scoped" | "rowSync"
  >
> & {
  errors?: unknown[];
};

// RowCycle reports one exact table/code pair per error. Never infer a history
// mismatch from the service's notification text, a timeout or an empty outbox.
function hasPracticeError(result: SyncCompletion, code: string) {
  return (
    !!result.rowSync &&
    !!result.errors?.some(
      (error) =>
        error === `daily_practice_queue: ${code}` ||
        error === `table_transient_data: ${code}`
    )
  );
}

export function completeSync(result: SyncCompletion) {
  return (
    !!result.success &&
    !result.scoped &&
    !result.errors?.length &&
    result.rowSync?.legacyComplete !== false &&
    !result.rowSync?.incompleteBaseline &&
    !result.rowSync?.held.length
  );
}

export function nextPracticeSync(
  previous: PracticeStartupSync,
  result: SyncCompletion,
  anonymous: boolean
): PracticeStartupSync {
  if (!anonymous && hasPracticeError(result, "reconcile_required"))
    return "interrupted";
  if (previous === "interrupted") {
    // Only a new, complete tracked exchange can verify that history again.
    return completeSync(result) && result.rowSync?.legacyComplete
      ? "ready"
      : previous;
  }
  if (result.scoped || previous === "ready") return previous;
  if (anonymous)
    return result.success && !result.errors?.length ? "ready" : "failed";
  return completeSync(result) ? "ready" : "failed";
}

// The pinned Worker tags errors thrown while applying writes. Its client
// includes that response body in the error string, without a rowSync result.
// A bare HTTP 500 or the service's generic upload heading proves nothing.
function rejectedWrite(error: unknown) {
  return (
    typeof error === "string" &&
    error.startsWith('Sync failed: 500 {"error":"[PUSH] Failed applying ')
  );
}

export function firstRejectedUploadTitle(message: string) {
  const title = /^Sync upload failed \(attempt 1\)/.exec(message)?.[0];
  const start = message.indexOf("Sync failed: ");
  if (title && start >= 0 && rejectedWrite(message.slice(start))) return title;
  return undefined;
}

export function nextSyncProblem(
  previous: SyncProblem | undefined,
  result: SyncCompletion
): SyncProblem | undefined {
  if (completeSync(result)) return undefined;
  if (
    result.errors?.some(rejectedWrite) ||
    hasPracticeError(result, "unconfirmed_push")
  )
    return "upload";
  if (previous === "upload") return previous;
  if (hasPracticeError(result, "incomplete_page")) return "download";
  if (result.success && result.scoped && !result.errors?.length)
    return previous;
  return "delayed";
}

// Keep a known interruption through an offline reload. Never store queue
// contents or change the checkpoint. Ordinary offline starts have no marker.
export function practiceInterrupted(
  owner: string,
  interrupted?: boolean
): boolean {
  const key = `tunetrees:practice-interrupted:${owner}`;
  try {
    if (interrupted === undefined) return localStorage.getItem(key) === "1";
    if (interrupted) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch (error) {
    console.warn("Could not access practice sync status", error);
  }
  return interrupted ?? false;
}
