import { expect, it } from "vitest";
import {
  firstRejectedUploadTitle,
  nextSyncProblem,
} from "@/lib/sync/practice-sync-status";

const rejection =
  'Sync failed: 500 {"error":"[PUSH] Failed applying table_transient_data rowId=example: missing parent"}';
const notification = (attempt: number, error: string) =>
  `Sync upload failed (attempt ${attempt}). Your data is still saved locally. ${error}`;

it("warns once about a rejected write and keeps the status until complete sync", () => {
  expect(firstRejectedUploadTitle(notification(1, rejection))).toBe(
    "Sync upload failed (attempt 1)"
  );
  expect(firstRejectedUploadTitle(notification(5, rejection))).toBeUndefined();
  expect(firstRejectedUploadTitle(notification(10, rejection))).toBeUndefined();
  const status = nextSyncProblem(undefined, {
    success: false,
    errors: [rejection],
  });
  expect(status).toBe("upload");
  expect(nextSyncProblem(status, { success: true, scoped: true })).toBe(
    "upload"
  );
  expect(nextSyncProblem(status, { success: true })).toBeUndefined();
});

it.each([
  "daily_practice_queue: reconcile_required",
  "table_transient_data: incomplete_page",
  "Failed to fetch",
  'Sync failed: 500 {"error":"Failed to read queues"}',
])("does not label %s as a rejected upload", (error) => {
  expect(firstRejectedUploadTitle(notification(1, error))).toBeUndefined();
  expect(
    nextSyncProblem(undefined, { success: false, errors: [error] })
  ).not.toBe("upload");
});
