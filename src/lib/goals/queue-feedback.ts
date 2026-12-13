import { toast } from "solid-sonner";
import type { SqliteDatabase } from "../db/client-sqlite";
import type { GoalQueueResult } from "./queue";
import { hasPendingGoalQueueSave, retryGoalQueueSave } from "./queue-commands";

function allocationNotices(result: GoalQueueResult) {
  const warnings = [...new Set(result.notices.map((notice) => notice.message))];
  const missing = result.shortfalls.reduce(
    (sum, entry) => sum + entry.missing,
    0
  );
  const tuneCount = missing === 1 ? "tune is" : "tunes are";
  const shortfall =
    missing > 0
      ? `Daily goal minimums could not be filled: ${missing} more eligible ${tuneCount} needed.`
      : "";
  return { warning: warnings.join(" "), shortfall };
}

/** Keep feedback in the picker while the rest of Practice is inert. */
export function queueNoticeText(result: GoalQueueResult) {
  const { warning, shortfall } = allocationNotices(result);
  return [warning, shortfall].filter(Boolean).join(" ");
}

export function reportGoalQueueNotices(result: GoalQueueResult) {
  const { warning, shortfall } = allocationNotices(result);
  if (warning) toast.warning(warning, { duration: 10000 });
  if (shortfall) toast.info(shortfall, { duration: 8000 });
}

/** Keep a save-only recovery available even when the original action/date is gone. */
export function offerGoalQueueSaveRecovery(
  db: SqliteDatabase,
  userId: string,
  isCurrent: () => boolean,
  onRecovered: (
    saved: Awaited<ReturnType<typeof retryGoalQueueSave>>
  ) => unknown
) {
  if (!hasPendingGoalQueueSave(db, userId)) return;
  toast.error("Queue changes are not yet saved to this device.", {
    id: "goal-queue-save-recovery",
    duration: Number.POSITIVE_INFINITY,
    action: {
      label: "Retry saving",
      onClick: () => {
        void retryGoalQueueSave(db, userId, isCurrent)
          .then(async (saved) => {
            if (!isCurrent()) return;
            toast.success("Queue changes saved.");
            await onRecovered(saved);
          })
          .catch((error: unknown) => {
            if (!isCurrent()) return;
            toast.error(
              error instanceof Error ? error.message : "Queue save failed"
            );
            offerGoalQueueSaveRecovery(db, userId, isCurrent, onRecovered);
          });
      },
    },
  });
}
