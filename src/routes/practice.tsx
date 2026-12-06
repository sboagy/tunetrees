/**
 * Practice Page (Index)
 *
 * Protected route - main practice interface with grid view.
 * Clean layout with sticky control banner and practice queue grid.
 *
 * @module routes/practice
 */

import { useLocation, useNavigate } from "@solidjs/router";
import type { Component } from "solid-js";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  Match,
  onMount,
  Show,
  Switch,
} from "solid-js";
import { toast } from "solid-sonner";
import { AIChatDrawer } from "../components/ai/AIChatDrawer";
import { TunesGridScheduled } from "../components/grids";
import { GRID_CONTENT_CONTAINER } from "../components/grids/shared-toolbar-styles";
import type { ITuneOverview } from "../components/grids/types";
import { FlashcardView, PracticeControlBanner } from "../components/practice";
import { PracticeSubmitRecovery } from "../components/practice/PracticeSubmitRecovery";
import { RepertoireEditorDialog } from "../components/repertoires/RepertoireEditorDialog";
import { Button } from "../components/ui/button";
import { useAuth } from "../lib/auth/AuthContext";
import { useCurrentRepertoire } from "../lib/context/CurrentRepertoireContext";
import { useCurrentTuneSet } from "../lib/context/CurrentTuneSetContext";
import { useOnboarding } from "../lib/context/OnboardingContext";
import { getUserRepertoires } from "../lib/db/queries/repertoires";
import { getTuneIdsForTuneSet } from "../lib/db/queries/tune-sets";
import { updateRepertoireTuneFields } from "../lib/db/queries/tune-user-data";
import type { RepertoireWithSummary } from "../lib/db/types";
import { runGoalQueueCommand } from "../lib/goals/queue-commands";
import {
  offerGoalQueueSaveRecovery,
  reportGoalQueueNotices,
} from "../lib/goals/queue-feedback";
import { useStarterRepertoire } from "../lib/hooks/useStarterRepertoire";
import { getPracticeDate } from "../lib/utils/practice-date";
import { dayLabel, deviceTimeZone } from "../lib/utils/practice-day";
import { normalizePracticeTimestamp } from "../lib/utils/practice-history";
import { useFlashcardPersistence } from "./practice/useFlashcardPersistence";
import { usePracticeEvaluations } from "./practice/usePracticeEvaluations";
import { usePracticeListData } from "./practice/usePracticeListData";
import { usePracticePageGate } from "./practice/usePracticePageGate";
import { usePracticeQueueDate } from "./practice/usePracticeQueueDate";
import { usePracticeSubmit } from "./practice/usePracticeSubmit";
import { useRolloverStateMachine } from "./practice/useRolloverStateMachine";

const PracticePage: Component = () => {
  const PRACTICE_GATE_DIAGNOSTICS =
    import.meta.env.VITE_PRACTICE_GATE_DIAGNOSTICS === "true";

  const navigate = useNavigate();
  const location = useLocation();
  const {
    user,
    userIdInt,
    localDb,
    incrementPracticeListStagedChanged,
    practiceListStagedChanged,
    remoteSyncDownCompletionVersion,
    initialSyncComplete,
    syncPracticeScope,
    repertoireListChanged,
    incrementRepertoireListChanged,
    suppressNextViewRefresh,
  } = useAuth();
  const { currentRepertoireId } = useCurrentRepertoire();
  const { tuneSetListChanged } = useCurrentTuneSet();
  const { isCreatingStarter, starterError, handleStarterChosen } =
    useStarterRepertoire();
  const { beginOnboardingAtGenreStep } = useOnboarding();
  const [showRepertoireDialog, setShowRepertoireDialog] = createSignal(false);
  // Track whether the dialog was opened from the empty-state onboarding panel
  // (i.e. the user has no repertoire yet) so we can trigger genre selection after save.
  const [openedFromOnboarding, setOpenedFromOnboarding] = createSignal(false);
  const [isChatOpen, setIsChatOpen] = createSignal(false);
  const [tableInstance, setTableInstance] = createSignal<any>(null);
  const [selectedTuneSetId, setSelectedTuneSetId] = createSignal<string | null>(
    null
  );
  const repertoiresVersion = createMemo(() => `${repertoireListChanged()}`);
  const [repertoiresLoadedVersion, setRepertoiresLoadedVersion] = createSignal<
    string | null
  >(null);

  const userId = createMemo(() => userIdInt() ?? user()?.id ?? null);

  const [repertoires] = createResource(
    () => {
      const db = localDb();
      const currentUser = user();
      const internalUserId = userId();
      const version = repertoiresVersion();

      return db && currentUser && internalUserId
        ? { db, userId: currentUser.id, version }
        : null;
    },
    async (params) => {
      if (!params) return [] as RepertoireWithSummary[];
      return getUserRepertoires(params.db, params.userId);
    }
  );

  const { isPracticeGateOpen, renderPracticeFallback } = usePracticePageGate({
    diagnosticsEnabled: PRACTICE_GATE_DIAGNOSTICS,
    user,
    localDb,
    currentRepertoireId,
    initialSyncComplete,
    userId,
    remoteSyncDownCompletionVersion,
    repertoires,
    repertoiresLoading: () => repertoires.loading,
    repertoiresVersion,
    repertoiresLoadedVersion,
    setRepertoiresLoadedVersion,
    onOpenAssistant: () => setIsChatOpen(true),
    onCreateRepertoire: () => {
      // If no repertoire exists yet, the dialog is being opened from the
      // onboarding empty-state panel — remember this so we can chain into
      // genre selection once the repertoire is saved.
      setOpenedFromOnboarding(!currentRepertoireId());
      setShowRepertoireDialog(true);
    },
    onStarterChosen: handleStarterChosen,
    isCreatingStarter,
    starterError,
  });

  const getUserId = async (): Promise<string | null> => {
    return userId() ?? user()?.id ?? null;
  };

  const SHOW_SUBMITTED_STORAGE_KEY = "TT_PRACTICE_SHOW_SUBMITTED";
  const [showSubmitted, setShowSubmitted] = createSignal(false);

  onMount(() => {
    const stored = localStorage.getItem(SHOW_SUBMITTED_STORAGE_KEY);
    if (stored !== null) {
      setShowSubmitted(stored === "true");
    }
  });

  createEffect(() => {
    localStorage.setItem(SHOW_SUBMITTED_STORAGE_KEY, String(showSubmitted()));
  });

  const {
    dateLabel,
    recentWindows,
    selection,
    selectedWindow,
    destination,
    hasMoreRecentQueueDates,
    isManual,
    queueReady,
    canStart,
    setManualDate,
    selectStarted,
    captureQueueSelection,
    selectLatestQueueDate,
    refetchQueueWindows,
    loadMoreRecentQueueDates,
  } = usePracticeQueueDate({
    localDb,
    userId,
    currentRepertoireId,
    initialSyncComplete,
    remoteSyncDownCompletionVersion,
  });

  const windowStart = createMemo(() => {
    const window = selectedWindow();
    return window ? normalizePracticeTimestamp(window.windowStartUtc) : null;
  });

  const {
    flashcardMode,
    setFlashcardMode,
    flashcardFieldVisibility,
    setFlashcardFieldVisibility,
  } = useFlashcardPersistence();

  const [selectedTuneSetTuneIds] = createResource(
    () => {
      const db = localDb();
      const userIdValue = userId();
      const tuneSetId = selectedTuneSetId();
      const version = tuneSetListChanged();
      return db && userIdValue && tuneSetId
        ? { db, userId: userIdValue, tuneSetId, version }
        : null;
    },
    async (params) => {
      if (!params) return undefined;
      return getTuneIdsForTuneSet(params.db, params.tuneSetId, params.userId);
    }
  );

  const {
    practiceRows,
    filteredPracticeList,
    practiceListLoading,
    practiceListError,
  } = usePracticeListData({
    localDb,
    userId,
    currentRepertoireId,
    practiceListStagedChanged,
    queueReady,
    windowStart,
    showSubmitted,
    selectedTuneIds: () =>
      selectedTuneSetId()
        ? (selectedTuneSetTuneIds.latest ?? selectedTuneSetTuneIds() ?? [])
        : undefined,
  });

  const [submissionPending, setSubmissionPending] = createSignal(false);
  const {
    getEvaluationModel,
    practiceAgain,
    retryEvaluation,
    hasEvaluationErrors,
    evaluations,
    isStaging,
    evaluationsCount,
    handleRecallEvalChange,
    handleGoalChange,
    prepareClearEvaluations,
  } = usePracticeEvaluations({
    localDb,
    getUserId,
    currentRepertoireId,
    practiceListData: practiceRows,
    filteredPracticeList,
    userId,
    windowStart: () => windowStart() ?? "",
    isSubmitting: submissionPending,
    settingsVersion: () =>
      `${repertoireListChanged()}:${remoteSyncDownCompletionVersion()}`,
    incrementPracticeListStagedChanged,
    suppressNextViewRefresh,
  });

  const {
    submitError,
    recovery,
    clearReviewedNotes,
    handleSubmitEvaluations,
    handleAddTunes,
    handleQueueReset,
  } = usePracticeSubmit({
    userId,
    localDb,
    getUserId,
    currentRepertoireId,
    selectedWindow,
    destination,
    captureQueueSelection,
    evaluationsCount,
    isStaging,
    hasEvaluationErrors,
    onSubmittingChange: setSubmissionPending,
    prepareClearEvaluations,
    incrementPracticeListStagedChanged: () => {
      incrementPracticeListStagedChanged();
      return refetchQueueWindows();
    },
    syncPracticeScope,
  });

  // Handle schedule override change from the in-grid date-time picker.
  const handleScheduledChange = async (
    tuneId: string,
    newValue: string | null
  ) => {
    const db = localDb();
    const repertoireId = currentRepertoireId();
    if (!db || !repertoireId) return;

    try {
      suppressNextViewRefresh("practice");
      await updateRepertoireTuneFields(db, repertoireId, tuneId, {
        scheduled: newValue,
      });
      incrementPracticeListStagedChanged();
    } catch (err) {
      console.error("[PracticePage] Failed to update schedule override:", err);
      toast.error(
        `Failed to update schedule override: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const handleQueueDateChange = async (date: Date, exact?: string) => {
    try {
      await setManualDate(date, exact);
      incrementPracticeListStagedChanged();
      toast.info(
        selectedWindow()
          ? `Opened practice queue for ${date.toLocaleDateString()}`
          : "No practice queue for this date."
      );
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Could not open the selected queue."
      );
    }
  };

  const [openingLatest, setOpeningLatest] = createSignal(false);
  const openLatestQueue = async () => {
    if (openingLatest()) return;
    setOpeningLatest(true);
    try {
      await selectLatestQueueDate();
      // The latest date can already be selected when its list read failed.
      incrementPracticeListStagedChanged();
    } catch (error) {
      console.error("[PracticePage] Failed to open most recent queue", error);
      toast.error("Could not open the most recent queue. Try again.");
    } finally {
      setOpeningLatest(false);
    }
  };

  const startUnavailableReason = () => {
    if (canStart()) return undefined;
    if (queueReady.error)
      return "Open Most Recent Queue to retry loading your saved queues.";
    return "Waiting for your saved queues to load.";
  };
  const handlePracticeDateRefresh = async () => {
    if (!canStart()) return;
    const isCurrentSelection = captureQueueSelection();
    const timeZone = deviceTimeZone();
    const practiceDate = getPracticeDate();
    const db = localDb();
    const repertoireId = currentRepertoireId();
    const userIdValue = await getUserId();

    if (!isCurrentSelection() || !canStart()) return;

    if (!db || !repertoireId || !userIdValue) {
      console.warn(
        "[PracticePage] Skipping refresh: missing db/repertoire/userId",
        {
          hasDb: !!db,
          repertoireId,
          userIdValue,
        }
      );
      return;
    }

    try {
      const result = await runGoalQueueCommand(
        db,
        { userId: userIdValue, repertoireId, practiceDate, timeZone },
        { kind: "load" },
        () => canStart() && isCurrentSelection()
      );
      if (!isCurrentSelection()) return;
      selectStarted(result.window);
      reportGoalQueueNotices(result);
      incrementPracticeListStagedChanged();
    } catch (error) {
      offerGoalQueueSaveRecovery(
        db,
        userIdValue,
        () => localDb() === db && userId() === userIdValue,
        (saved) => {
          if (
            !isCurrentSelection() ||
            saved?.kind !== "load" ||
            saved.repertoireId !== repertoireId ||
            saved.result.window.queueDate !== dayLabel(practiceDate, timeZone)
          )
            return;
          selectStarted(saved.result.window);
          incrementPracticeListStagedChanged();
        }
      );
      console.warn(
        "[PracticePage] Failed to regenerate queue during refresh:",
        error
      );
      if (isCurrentSelection())
        toast.error(
          error instanceof Error
            ? error.message
            : "Could not refresh the practice queue. Please try again."
        );
      return;
    }
  };

  const { rolloverStatus, deviceZone } = useRolloverStateMachine({
    dateLabel,
    isManual,
    queueReady,
    hasWindow: () => !!selectedWindow(),
  });

  const handleTuneSelect = (tune: ITuneOverview) => {
    const fullPath = location.pathname + location.search;
    navigate(`/tunes/${tune.id}/edit`, { state: { from: fullPath } });
  };

  return (
    <div class="h-full flex flex-col">
      <PracticeControlBanner
        evaluationsCount={evaluationsCount()}
        isStaging={isStaging() || submissionPending()}
        onSubmitEvaluations={handleSubmitEvaluations}
        onAddTunes={handleAddTunes}
        captureQueueSelection={captureQueueSelection}
        startUnavailableReason={startUnavailableReason()}
        queueDate={new Date(`${dateLabel()}T12:00:00`)}
        recentWindows={recentWindows()}
        selectedWindow={selectedWindow()}
        destination={destination()}
        deviceZone={deviceZone()}
        hasMoreRecentQueues={hasMoreRecentQueueDates()}
        onQueueDateChange={handleQueueDateChange}
        onSelectLatestQueue={openLatestQueue}
        onLoadMoreRecentQueues={loadMoreRecentQueueDates}
        onQueueReset={handleQueueReset}
        showSubmitted={showSubmitted()}
        onShowSubmittedChange={setShowSubmitted}
        flashcardMode={flashcardMode()}
        onFlashcardModeChange={setFlashcardMode}
        table={tableInstance()}
        selectedTuneSetId={selectedTuneSetId()}
        onSelectedTuneSetChange={setSelectedTuneSetId}
        flashcardFieldVisibility={flashcardFieldVisibility()}
        onFlashcardFieldVisibilityChange={setFlashcardFieldVisibility}
        rolloverPending={rolloverStatus().showBanner}
        rolloverDate={rolloverStatus().wallClockDate}
        onPracticeDateRefresh={handlePracticeDateRefresh}
      />

      <Show when={submitError()}>
        <div
          role="alert"
          class="border-b border-border p-3 text-sm text-destructive"
          data-testid="practice-submit-error"
        >
          {submitError()}{" "}
          <Show when={recovery()} keyed>
            {(problem) => (
              <PracticeSubmitRecovery
                recovery={problem}
                pending={submissionPending() || isStaging()}
                onClearNotes={clearReviewedNotes}
              />
            )}
          </Show>
          <Button
            variant="outline"
            disabled={submissionPending() || isStaging()}
            onClick={handleSubmitEvaluations}
          >
            Retry Submit
          </Button>
        </div>
      </Show>
      <div class={GRID_CONTENT_CONTAINER}>
        <Show when={isPracticeGateOpen()} fallback={renderPracticeFallback()}>
          <Switch>
            <Match when={practiceListError()}>
              <div class="space-y-3 p-4">
                <p role="alert">Could not load the selected practice queue.</p>
                <Button
                  variant="outline"
                  disabled={openingLatest()}
                  onClick={openLatestQueue}
                  data-testid="practice-recover-latest-queue"
                >
                  Most Recent Queue
                </Button>
              </div>
            </Match>
            <Match when={queueReady.state === "ready" && !selectedWindow()}>
              <div class="space-y-3 p-4">
                <p>
                  {selection().kind === "preview"
                    ? "No practice queue for this date. Start today’s queue to add tunes."
                    : "Start a practice queue for today."}
                </p>
                <Button
                  disabled={!canStart()}
                  onClick={handlePracticeDateRefresh}
                  data-testid="practice-start-queue"
                >
                  New Practice Queue
                </Button>
              </div>
            </Match>
            <Match when={flashcardMode()}>
              <FlashcardView
                tunes={filteredPracticeList}
                fieldVisibility={flashcardFieldVisibility()}
                evaluations={evaluations()}
                onRecallEvalChange={handleRecallEvalChange}
                getEvaluationModel={getEvaluationModel}
                onPracticeAgain={practiceAgain}
                onRetryEvaluation={retryEvaluation}
                localDb={localDb}
                userId={userId()!}
                repertoireId={currentRepertoireId()!}
              />
            </Match>
            <Match when={!flashcardMode()}>
              <TunesGridScheduled
                userId={userId()!}
                repertoireId={currentRepertoireId()!}
                tablePurpose="scheduled"
                onRecallEvalChange={handleRecallEvalChange}
                getEvaluationModel={getEvaluationModel}
                onPracticeAgain={practiceAgain}
                onRetryEvaluation={retryEvaluation}
                onGoalChange={handleGoalChange}
                onScheduledChange={handleScheduledChange}
                onTuneSelect={handleTuneSelect}
                evaluations={evaluations()}
                onTableInstanceChange={setTableInstance}
                practiceListData={filteredPracticeList()}
                isLoading={practiceListLoading()}
              />
            </Match>
          </Switch>
        </Show>
      </div>

      <Show when={showRepertoireDialog()}>
        <RepertoireEditorDialog
          isOpen={showRepertoireDialog()}
          onClose={() => setShowRepertoireDialog(false)}
          onSaved={() => {
            incrementRepertoireListChanged();
            setShowRepertoireDialog(false);
            // If the dialog was opened from the onboarding empty-state panel,
            // chain directly into the genre-selection step so the catalog sync
            // and population happen without requiring manual navigation.
            if (openedFromOnboarding()) {
              setOpenedFromOnboarding(false);
              beginOnboardingAtGenreStep(user()?.id);
            }
          }}
        />
      </Show>

      <AIChatDrawer
        isOpen={isChatOpen()}
        onClose={() => setIsChatOpen(false)}
        currentRepertoireId={currentRepertoireId() || undefined}
      />
    </div>
  );
};

export default PracticePage;
