/** Submit staged practice and handle recovery, adding tunes and refreshing a reviewed queue. */
import { type Accessor, createSignal, onCleanup } from "solid-js";
import { toast } from "solid-sonner";
import type { SqliteDatabase } from "../../lib/db/client-sqlite";
import {
  commitGoalPracticeEvaluations,
  type GoalCommitItem,
  GoalPracticePersistenceError,
  GoalPracticeRecoveryError,
  isGoalDraftCurrent,
  readGoalCommitItems,
} from "../../lib/goals/commit";
import { runGoalQueueCommand } from "../../lib/goals/queue-commands";
import {
  offerGoalQueueSaveRecovery,
  queueNoticeText,
  reportGoalQueueNotices,
} from "../../lib/goals/queue-feedback";
import {
  clearReviewedDraftNotes,
  stageGoalPracticeEvaluation,
} from "../../lib/goals/staging";
import {
  defaultQueueForDate,
  readQueueWindows,
  sameQueueDestination,
} from "../../lib/services/practice-queue";
import { getPracticeDate } from "../../lib/utils/practice-date";
import { deviceTimeZone, type QueueWindow } from "../../lib/utils/practice-day";
import { runInOrder } from "../../lib/utils/run-in-order";

export interface PracticeSubmitProps {
  localDb: Accessor<SqliteDatabase | null>;
  getUserId: () => Promise<string | null>;
  userId: Accessor<string | null>;
  currentRepertoireId: Accessor<string | null>;
  selectedWindow: Accessor<QueueWindow | null>;
  destination: Accessor<QueueWindow | undefined>;
  captureQueueSelection: () => () => boolean;
  evaluationsCount: Accessor<number>;
  isStaging: Accessor<boolean>;
  hasEvaluationErrors: Accessor<boolean>;
  onSubmittingChange: (pending: boolean) => void;
  prepareClearEvaluations: () => () => void;
  incrementPracticeListStagedChanged: () => void;
  syncPracticeScope: () => Promise<void> | void;
}

export interface PracticeSubmitState {
  hasUnsavedSubmission: Accessor<boolean>;
  submitError: Accessor<string>;
  againNotice: Accessor<string>;
  recovery: Accessor<GoalPracticeRecoveryError | null>;
  clearReviewedNotes: () => Promise<void>;
  handleSubmitEvaluations: () => Promise<void>;
  handleAddTunes: (count: number, window: QueueWindow) => Promise<void>;
  handleQueueReset: () => Promise<string | undefined>;
}

async function refreshStaleEvaluations(
  db: SqliteDatabase,
  userId: string,
  repertoireId: string,
  windowStart: string,
  items: GoalCommitItem[],
  current: () => boolean
) {
  await runInOrder(items, async ({ draft, queueRowId }) => {
    if (!current()) return;
    // Check this first: nothing may be awaited between the replaced-draft check
    // below and staging, which captures the draft it is allowed to overwrite.
    const unaffected = await isGoalDraftCurrent(db, draft);
    if (!current()) return;
    // A stale configuration may be recalculated, but a replaced or cleared
    // draft belongs to newer work and must never be resurrected here.
    const latest = readGoalCommitItems(db, {
      userId,
      repertoireId,
      windowStart,
    }).find((item) => item.queueRowId === queueRowId);
    if (!latest || JSON.stringify(latest.draft) !== JSON.stringify(draft))
      throw new Error(
        "An evaluation changed during Submit. Review the current choices and submit again."
      );
    if (unaffected) return;
    if (!draft.evaluationId || !draft.practiced)
      throw new Error(
        "Choose the evaluation again to replace an incomplete preview."
      );
    const refreshed = await stageGoalPracticeEvaluation(
      db,
      {
        userId,
        repertoireId,
        tuneId: draft.tuneId,
        queueEntryId: queueRowId,
        evaluationId: draft.evaluationId,
        practiced: new Date(draft.practiced),
      },
      current
    );
    if (refreshed.status !== "staged")
      throw new Error(
        "Practice changed again. Choose the evaluations again before submitting."
      );
  });
}

export function usePracticeSubmit(
  props: PracticeSubmitProps
): PracticeSubmitState {
  type QueueMessage = {
    message: string;
    source: string;
    db: SqliteDatabase;
    owner: string;
    repertoire: string;
  };
  const [lastAgain, setLastAgain] = createSignal<QueueMessage>();
  const [failure, setFailure] = createSignal<QueueMessage>();
  function messageForSelection(saved?: QueueMessage) {
    return saved?.db === props.localDb() &&
      saved.owner === props.userId() &&
      saved.repertoire === props.currentRepertoireId() &&
      saved.source === props.selectedWindow()?.windowStartUtc
      ? saved.message
      : "";
  }
  const againNotice = () => messageForSelection(lastAgain());
  const submitError = () => messageForSelection(failure());
  function setSubmitError(message: string) {
    const db = props.localDb();
    const owner = props.userId();
    const repertoire = props.currentRepertoireId();
    const source = props.selectedWindow()?.windowStartUtc;
    setFailure(
      message && db && owner && repertoire && source
        ? { message, db, owner, repertoire, source }
        : undefined
    );
  }
  const [recoveryState, setRecoveryState] = createSignal<{
    error: GoalPracticeRecoveryError;
    current: () => boolean;
  } | null>(null);
  const recovery = () => {
    const state = recoveryState();
    return state?.current() ? state.error : null;
  };
  let pending = false;
  let disposed = false;
  let retry:
    | {
        db: SqliteDatabase;
        userId: string;
        repertoireId: string;
        windowStart: string;
        items: GoalCommitItem[];
      }
    | undefined;
  onCleanup(() => {
    disposed = true;
  });
  const captureItems = (
    db: SqliteDatabase,
    userId: string,
    repertoireId: string,
    windowStart: string
  ) => {
    const captured = readGoalCommitItems(db, {
      userId,
      repertoireId,
      windowStart,
    });
    if (captured.length) return captured;
    if (
      retry?.db === db &&
      retry.userId === userId &&
      retry.repertoireId === repertoireId &&
      retry.windowStart === windowStart
    )
      return retry.items;
    return [];
  };
  const reportFailure = (error: unknown, current: () => boolean) => {
    if (!current()) return;
    if (error instanceof GoalPracticeRecoveryError)
      setRecoveryState({ error, current });
    // Refresh even when a later calculation/save fails: earlier drafts in
    // the batch may already contain new previews that need user review.
    props.incrementPracticeListStagedChanged();
    setSubmitError(
      error instanceof Error
        ? error.message
        : "Could not submit practice. Retry."
    );
  };

  const handleSubmitEvaluations = async () => {
    if (pending) return;
    if (props.isStaging() || props.hasEvaluationErrors()) {
      setSubmitError(
        "Resolve pending or failed evaluations before submitting."
      );
      return;
    }
    const db = props.localDb(),
      repertoireId = props.currentRepertoireId(),
      userId = props.userId();
    if (!db || !repertoireId || !userId) {
      setSubmitError("Practice data is not ready.");
      return;
    }
    const selected = props.captureQueueSelection();
    const windowStart = props.selectedWindow()?.windowStartUtc;
    if (!windowStart) return;
    const current = () =>
      !disposed &&
      props.localDb() === db &&
      props.userId() === userId &&
      props.currentRepertoireId() === repertoireId &&
      selected();
    pending = true;
    props.onSubmittingChange(true);
    setSubmitError("");
    setRecoveryState(null);
    const clearSubmitted = props.prepareClearEvaluations();
    setLastAgain(undefined);
    let attemptedItems: GoalCommitItem[] = [];
    try {
      const items = captureItems(db, userId, repertoireId, windowStart);
      if (!items.length) {
        setSubmitError("No evaluations to submit.");
        return;
      }
      attemptedItems = items;
      retry = undefined;
      const result = await commitGoalPracticeEvaluations(
        db,
        { userId, repertoireId, items },
        current
      );
      if (!current()) return;
      if (result.status === "superseded") {
        retry = undefined;
        return;
      }
      if (result.status === "stale") {
        await refreshStaleEvaluations(
          db,
          userId,
          repertoireId,
          windowStart,
          items,
          current
        );
        if (!current()) return;
        retry = undefined;
        props.incrementPracticeListStagedChanged();
        setSubmitError(
          "Scheduling inputs changed. Updated results are shown in the queue; review them, then Submit again."
        );
        return;
      }
      retry = undefined;
      clearSubmitted();
      props.incrementPracticeListStagedChanged();
      const message = `Successfully submitted ${result.eventIds.length} evaluation${result.eventIds.length === 1 ? "" : "s"}.`;
      if (
        items.some(
          ({ draft }) =>
            draft.goal === "recall" && draft.evaluationId === "again"
        )
      )
        setLastAgain({
          message,
          source: windowStart,
          db,
          owner: userId,
          repertoire: repertoireId,
        });
      else toast.success(message);
      void Promise.resolve()
        .then(() => props.syncPracticeScope())
        .catch((error) => console.error("Practice sync failed", error));
    } catch (error) {
      if (error instanceof GoalPracticePersistenceError)
        retry = {
          db,
          userId,
          repertoireId,
          windowStart,
          items: attemptedItems,
        };
      reportFailure(error, current);
    } finally {
      pending = false;
      if (!disposed) props.onSubmittingChange(false);
    }
  };

  const clearReviewedNotes = async () => {
    const state = recoveryState(),
      db = props.localDb();
    if (
      pending ||
      props.isStaging() ||
      !db ||
      !state?.current() ||
      state.error.kind !== "notes"
    )
      return;
    pending = true;
    props.onSubmittingChange(true);
    try {
      await clearReviewedDraftNotes(db, state.error.draft, state.current);
      if (!state.current()) return;
      setRecoveryState(null);
      setSubmitError(
        "Draft notes cleared. Review your evaluations, then Submit again."
      );
      props.incrementPracticeListStagedChanged();
    } catch (error) {
      if (state.current())
        setSubmitError(
          error instanceof Error
            ? error.message
            : "Could not clear notes. Retry."
        );
    } finally {
      pending = false;
      if (!disposed) props.onSubmittingChange(false);
    }
  };

  const handleAddTunes = async (count: number, window: QueueWindow) => {
    const isCurrent = props.captureQueueSelection();
    // Capture the day and its zone together, before the first await.
    const practiceDate = getPracticeDate();
    const timeZone = deviceTimeZone();
    const db = props.localDb();
    const repertoireId = props.currentRepertoireId();

    if (!db || !repertoireId) {
      console.error("Missing required data for add tunes");
      toast.error("Cannot add tunes: Missing database or repertoire data");
      return;
    }

    const userId = await props.getUserId();
    if (!userId) {
      console.error("Could not determine user ID");
      toast.error("Cannot add tunes: User not found");
      return;
    }

    console.log(
      `Adding ${count} tunes to practice queue for repertoire ${repertoireId}`
    );

    try {
      const result = await runGoalQueueCommand(
        db,
        { userId, repertoireId, practiceDate, timeZone, window },
        {
          kind: "add-more",
          count,
        },
        isCurrent
      );
      if (!isCurrent()) return;
      reportGoalQueueNotices(result);
      const added = result.addedTuneIds;

      if (added.length > 0) {
        toast.success(
          `Added ${added.length} tune${added.length === 1 ? "" : "s"} to ${window.queueDate} (${window.queueTimeZone ?? "timezone unknown"})`,
          {
            duration: 3000,
          }
        );
        props.incrementPracticeListStagedChanged();
        console.log(
          `✅ Added ${added.length} tunes to ${window.queueDate} (${window.queueTimeZone ?? "timezone unknown"})`
        );
      } else {
        toast.warning("No additional tunes available to add");
        console.log("⚠️ No tunes added - backlog may be empty");
      }
    } catch (error) {
      offerGoalQueueSaveRecovery(
        db,
        userId,
        () => props.localDb() === db && props.userId() === userId,
        () => {
          if (isCurrent()) props.incrementPracticeListStagedChanged();
        }
      );
      if (!isCurrent()) return;
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error occurred";
      toast.error(`Error adding tunes: ${errorMessage}`, {
        duration: Number.POSITIVE_INFINITY,
      });
      console.error("Error adding tunes to queue:", error);
    }
  };

  const handleQueueReset = async () => {
    const isCurrent = props.captureQueueSelection();
    const window = props.destination();
    const practiceDate = getPracticeDate();
    const db = props.localDb(),
      repertoireId = props.currentRepertoireId(),
      userId = props.userId();
    if (!window || !db || !repertoireId || !userId)
      throw new Error(
        "The selected queue is unavailable. Reopen the picker and try again."
      );

    console.log(`Resetting active queue for repertoire ${repertoireId}`);

    const result = await runGoalQueueCommand(
      db,
      { userId, repertoireId, practiceDate, window },
      { kind: "refresh" },
      // Sync can change the default sibling while Refresh waits for an earlier command.
      () =>
        isCurrent() &&
        sameQueueDestination(
          window,
          defaultQueueForDate(
            readQueueWindows(db, userId, repertoireId),
            window.queueDate
          )
        )
    );
    if (!isCurrent()) return;
    props.incrementPracticeListStagedChanged();
    return [
      "Queue refreshed. Completed practice and drafts were preserved.",
      queueNoticeText(result),
    ]
      .filter(Boolean)
      .join(" ");
  };

  return {
    hasUnsavedSubmission: () => !!submitError() && !!retry,
    submitError,
    againNotice,
    recovery,
    clearReviewedNotes,
    handleSubmitEvaluations,
    handleAddTunes,
    handleQueueReset,
  };
}
