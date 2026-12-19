/** Phase 3. A combined sync can confirm a write but reject the saved download checkpoint. */
import { afterEach, expect, it } from "vitest";
import {
  nextPracticeSync,
  nextSyncProblem,
  practiceInterrupted,
  type SyncCompletion,
} from "@/lib/sync/practice-sync-status";

const rowSync = { held: [], legacyComplete: true };
const complete: SyncCompletion = { success: true, rowSync, errors: [] };
const mismatch: SyncCompletion = {
  success: false,
  rowSync,
  errors: [
    "daily_practice_queue: dependency_blocked",
    "table_transient_data: reconcile_required",
  ],
};

it("suspends an already open queue even when the practice failure is not the first error", () => {
  expect(nextPracticeSync("ready", mismatch, false)).toBe("interrupted");
  expect(
    nextPracticeSync(
      "pending",
      {
        ...mismatch,
        scoped: true,
        errors: ["daily_practice_queue: reconcile_required"],
      },
      false
    )
  ).toBe("interrupted");
});

it.each([
  { ...complete, scoped: true },
  { ...complete, rowSync: { ...rowSync, held: ["daily_practice_queue"] } },
  { ...complete, rowSync: { ...rowSync, incompleteBaseline: true } },
  { ...complete, rowSync: { ...rowSync, legacyComplete: false } },
  { success: true },
  { success: false, errors: ["Failed to fetch"] },
])("keeps the pause through an unrelated or incomplete result %j", (result) => {
  expect(nextPracticeSync("interrupted", result, false)).toBe("interrupted");
});

it("resumes after complete tracked sync", () => {
  expect(nextPracticeSync("interrupted", complete, false)).toBe("ready");
});

it("keeps upload and read problems distinct, including mixed failures", () => {
  const upload = {
    ...mismatch,
    errors: [
      ...(mismatch.errors ?? []),
      "daily_practice_queue: unconfirmed_push",
    ],
  };
  expect(nextSyncProblem(undefined, upload)).toBe("upload");
  expect(nextPracticeSync("ready", upload, false)).toBe("interrupted");
  expect(nextSyncProblem("upload", { ...complete, scoped: true })).toBe(
    "upload"
  );
  expect(nextSyncProblem("upload", complete)).toBeUndefined();
  const download = {
    ...mismatch,
    errors: ["table_transient_data: incomplete_page"],
  };
  expect(nextSyncProblem(undefined, download)).toBe("download");
  expect(nextPracticeSync("ready", download, false)).toBe("ready");
});

it("does not pause normal offline work, anonymous sessions or unrelated errors", () => {
  expect(
    nextPracticeSync(
      "ready",
      { success: false, errors: ["Failed to fetch"] },
      false
    )
  ).toBe("ready");
  expect(nextPracticeSync("ready", mismatch, true)).toBe("ready");
  expect(
    nextPracticeSync(
      "ready",
      { ...mismatch, errors: ["other: reconcile_required"] },
      false
    )
  ).toBe("ready");
});

afterEach(() => {
  practiceInterrupted("test-a", false);
});
it("restores an interruption for only the affected account on offline restart", () => {
  practiceInterrupted("test-a", true);
  expect(practiceInterrupted("test-b")).toBe(false);
  expect(practiceInterrupted("test-a")).toBe(true);
  practiceInterrupted("test-a", false);
  expect(practiceInterrupted("test-a")).toBe(false);
});
