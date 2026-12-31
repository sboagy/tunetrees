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
  untrack,
} from "solid-js";
import { toast } from "solid-sonner";
import { AIChatDrawer } from "../components/ai/AIChatDrawer";
import { SyncRecoveryDialog } from "../components/auth/SyncRecoveryDialog";
import { TunesGridScheduled } from "../components/grids";
import { GRID_CONTENT_CONTAINER } from "../components/grids/shared-toolbar-styles";
import type { ITuneOverview } from "../components/grids/types";
import { FlashcardView } from "../components/practice";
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
import {
  defaultCombinedLimit,
  type Instrument,
  openInstrumentQueues,
  practiceInstruments,
  resolveCombinedWindow,
} from "../lib/goals/combined-queue";
import {
  hasPendingGoalQueueSave,
  retryGoalQueueSave,
  runGoalQueueCommand,
} from "../lib/goals/queue-commands";
import { reviewQueueDeletion } from "../lib/goals/queue-deletion";
import { queueNoticeText } from "../lib/goals/queue-feedback";
import { useStarterRepertoire } from "../lib/hooks/useStarterRepertoire";
import {
  type ActiveQueueWindowSummary,
  defaultQueueForDate,
  readQueueWindows,
  readUnfinishedPractice,
  sameQueueDestination,
} from "../lib/services/practice-queue";
import {
  type CombinedSession,
  combinedHistory,
  combinedKey,
  leaveCombinedSession,
  saveCombinedSession,
} from "../lib/utils/combined-queue-storage";
import { getPracticeDate } from "../lib/utils/practice-date";
import {
  createQueueWindow,
  dayLabel,
  deviceTimeZone,
} from "../lib/utils/practice-day";
import { normalizePracticeTimestamp } from "../lib/utils/practice-history";
import { PracticeWorkspace } from "./practice/CombinedPractice";
import { useFlashcardPersistence } from "./practice/useFlashcardPersistence";
import { usePracticeClock } from "./practice/usePracticeClock";
import { usePracticeEvaluations } from "./practice/usePracticeEvaluations";
import { usePracticeListData } from "./practice/usePracticeListData";
import { usePracticePageGate } from "./practice/usePracticePageGate";
import { usePracticeQueueDate } from "./practice/usePracticeQueueDate";
import { usePracticeSubmit } from "./practice/usePracticeSubmit";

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
    practiceStartupSync,
    forceSyncDown,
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

  const {
    recentWindows,
    selection,
    selectedWindow,
    destination,
    hasMoreRecentQueueDates,
    windowForDate,
    queueReady,
    canStart,
    waitingForSync,
    setManualDate,
    guardPreviewStart,
    selectStarted,
    leavePreviewForCombined,
    captureQueueSelection,
    selectLatestQueueDate,
    refetchQueueWindows,
    loadMoreRecentQueueDates,
  } = usePracticeQueueDate({
    localDb,
    userId,
    currentRepertoireId,
    initialSyncComplete,
    practiceStartupSync,
    remoteSyncDownCompletionVersion,
  });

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
    waitingForSync,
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

  const [removing, setRemoving] = createSignal(false);
  const [submissionPending, setSubmissionPending] = createSignal(false);
  const {
    forgetRemoved,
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
    isSubmitting: () => removing() || submissionPending() || waitingForSync(),
    settingsVersion: () =>
      `${repertoireListChanged()}:${remoteSyncDownCompletionVersion()}`,
    incrementPracticeListStagedChanged,
    suppressNextViewRefresh,
  });

  const {
    submitError,
    againNotice,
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
    isStaging: () => removing() || isStaging() || waitingForSync(),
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
    if (!db || !repertoireId || waitingForSync()) return;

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
    await setManualDate(date, exact);
    incrementPracticeListStagedChanged();
  };

  const [openingLatest, setOpeningLatest] = createSignal(false);
  const openLatestQueue = async (reviewedStart?: string) => {
    if (openingLatest()) return;
    setOpeningLatest(true);
    try {
      await selectLatestQueueDate(reviewedStart);
      // The latest date can already be selected when its list read failed.
      incrementPracticeListStagedChanged();
    } catch (error) {
      if (reviewedStart) throw error;
      console.error("[PracticePage] Failed to open most recent queue", error);
      toast.error("Could not open the most recent queue. Try again.");
    } finally {
      setOpeningLatest(false);
    }
  };

  const { wallClockDate, deviceZone, checkClock } = usePracticeClock();
  const todayWindow = () =>
    windowForDate(dayLabel(wallClockDate(), deviceZone()));
  const [showSyncHelp, setShowSyncHelp] = createSignal(false);
  const interrupted = () => practiceStartupSync() === "interrupted";
  const syncFailed = () =>
    waitingForSync() && practiceStartupSync() === "failed";
  function getQueueLoadRetry() {
    if (queueReady.error) return () => selectLatestQueueDate();
    if (syncFailed()) return () => forceSyncDown();
    return undefined;
  }
  const queueLoadMessage = () => {
    if (interrupted())
      return "Practice changes are paused. Close the picker for sync help.";
    if (queueReady.error) return "Could not load your saved queues.";
    if (syncFailed()) return "Could not sync practice queues.";
    if (waitingForSync() && selectedWindow())
      return "Syncing practice queues. You can browse now and make changes when sync finishes.";
    if (!canStart()) return "Loading saved queues…";
    return undefined;
  };
  const startUnavailableReason = () => {
    if (removing() || submissionPending() || isStaging())
      return "Finishing your practice changes…";
    if (hasEvaluationErrors())
      return "Retry the failed rating before changing queues.";
    return queueLoadMessage();
  };

  let onRecoveredStart:
    | ((saved: Awaited<ReturnType<typeof retryGoalQueueSave>>) => void)
    | undefined;

  function getSaveRecovery() {
    const db = localDb(),
      owner = userId();
    if (!db || !owner || !hasPendingGoalQueueSave(db, owner)) return;
    const current = () => localDb() === db && userId() === owner;
    return async () => {
      const saved = await retryGoalQueueSave(db, owner, current);
      if (!current()) return;
      onRecoveredStart?.(saved);
      onRecoveredStart = undefined;
      incrementPracticeListStagedChanged();
      await refetchQueueWindows();
    };
  }

  function refreshSavedQueues() {
    Promise.resolve(refetchQueueWindows()).catch((error: unknown) => {
      console.error("[PracticePage] Failed to refresh saved queues", error);
    });
  }

  function refreshAfterStartError() {
    checkClock();
    // Keep the original Start error visible while refreshing the picker.
    refreshSavedQueues();
  }

  function prepareDelete(window: ActiveQueueWindowSummary) {
    const owns = captureQueueSelection();
    const db = localDb(),
      owner = userId(),
      repertoire = currentRepertoireId();
    const current = () => owns() && !startUnavailableReason();
    if (!db || !owner || !repertoire || !current())
      throw new Error("Practice data is not ready.");
    if (
      session()?.session.queues.some(
        (q) =>
          q.repertoireId === repertoire &&
          sameQueueDestination(q.window, window)
      )
    )
      throw new Error(
        "This queue is part of the open combined list. Select a single queue before deleting it."
      );
    const { action, ratings, hasText, ids } = reviewQueueDeletion(
      db,
      owner,
      repertoire,
      window
    );
    return {
      ratings,
      hasText,
      localOnly: ids.length === 0,
      proceed: async () => {
        try {
          await runGoalQueueCommand(
            db,
            {
              userId: owner,
              repertoireId: repertoire,
              window,
              practiceDate: new Date(),
            },
            action,
            current
          );
        } finally {
          if (owns()) {
            incrementPracticeListStagedChanged();
            await refetchQueueWindows();
          }
        }
      },
    };
  }

  const instruments = createMemo(() =>
    practiceInstruments(repertoires.error ? [] : (repertoires() ?? []))
  );
  const [combined, setCombined] = createSignal<{
    owner: string;
    db: ReturnType<typeof localDb>;
    session: CombinedSession;
  }>();
  const session = () => {
    const value = combined();
    return value?.owner === userId() && value.db === localDb()
      ? value
      : undefined;
  };
  const [historyVersion, bumpHistory] = createSignal(0);
  const history = createMemo(() => {
    historyVersion();
    const owner = userId();
    return owner
      ? combinedHistory(owner, instruments())
      : { active: undefined, entries: [] };
  });
  function remember(owner: string, opened: CombinedSession) {
    saveCombinedSession(owner, opened);
    bumpHistory((n) => n + 1);
  }
  function reopen(key: string) {
    const owner = userId(),
      db = localDb();
    const saved = history().entries.find((entry) => entry.key === key)?.session;
    if (
      !db ||
      !owner ||
      !saved ||
      queueReady.state !== "ready" ||
      isStaging() ||
      submissionPending() ||
      removing() ||
      hasEvaluationErrors()
    )
      throw new Error(
        "Wait for practice changes to finish before switching queues."
      );
    const opened = {
      ...saved,
      queues: saved.queues.map((queue) =>
        resolveCombinedWindow(
          queue,
          readQueueWindows(db, owner, queue.repertoireId)
        )
      ),
    };
    prepareClearEvaluations()();
    setCombined({ owner, db, session: opened });
    remember(owner, opened);
    leavePreviewForCombined();
  }
  // Restore at most once per signed-in database. A change to Current Repertoire
  // must not replace the active combined view or reopen a view the user left.
  let restored: { owner: string; db: ReturnType<typeof localDb> } | undefined;
  createEffect(() => {
    const owner = userId(),
      db = localDb();
    if (!owner || !db) {
      restored = undefined;
      setCombined(undefined);
      return;
    }
    if (restored?.owner === owner && restored.db === db) return;
    if (
      queueReady.state !== "ready" ||
      repertoires.state !== "ready" ||
      waitingForSync()
    )
      return;
    restored = { owner, db };
    untrack(() => {
      const key = history().active;
      if (!key || session()) return;
      try {
        reopen(key);
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : "Could not reopen the saved combined queue."
        );
      }
    });
  });
  function historyOptions() {
    const view = session();
    return {
      entries: history().entries,
      current: view ? combinedKey(view.session) : undefined,
      onSelect: reopen,
    };
  }
  // A missing date temporarily hides the combined list. Keep its reload
  // preference until the musician opens a real queue or sync promotes the date.
  let previewOwner: string | undefined;
  createEffect(() => {
    const current = selection();
    if (!previewOwner || current.kind === "preview") return;
    if ("window" in current && previewOwner === userId() && !session()) {
      leaveCombinedSession(previewOwner);
      bumpHistory((n) => n + 1);
    }
    previewOwner = undefined;
  });
  function closeCombined() {
    const view = session();
    if (!view) return;
    if (selection().kind === "preview") previewOwner = view.owner;
    else {
      leaveCombinedSession(view.owner);
      bumpHistory((n) => n + 1);
    }
    setCombined(undefined);
    incrementPracticeListStagedChanged();
    refreshSavedQueues();
  }
  function savedLimit() {
    try {
      const n = Number(localStorage.getItem(`TT_COMBINED_LIMIT:${userId()}`));
      if (Number.isSafeInteger(n) && n > 0) return n;
    } catch {
      /* An unavailable preference must not prevent practice. */
    }
    return defaultCombinedLimit;
  }
  function prepareStart(picked?: Instrument[], limit = defaultCombinedLimit) {
    const owns = captureQueueSelection();
    const db = localDb(),
      owner = userId(),
      repertoire = currentRepertoireId();
    if (!db || !owner || !repertoire || startUnavailableReason())
      throw new Error("Practice data is not ready.");
    const date = wallClockDate(),
      zone = deviceZone(),
      label = dayLabel(date, zone);
    const source = selectedWindow(),
      target = todayWindow();
    const expectedStart = normalizePracticeTimestamp(
      (target ?? createQueueWindow(label, zone, date)).windowStartUtc
    );
    const readWork = () =>
      source
        ? readUnfinishedPractice(db, owner, repertoire, source.windowStartUtc)
        : { unrated: 0, ratings: 0 };
    const work = readWork();
    const sameDay = () =>
      deviceTimeZone() === zone && dayLabel(getPracticeDate(), zone) === label;
    const matchesReview = () => {
      if (
        !owns() ||
        startUnavailableReason() ||
        !sameDay() ||
        !sameQueueDestination(
          source ?? undefined,
          selectedWindow() ?? undefined
        )
      )
        return false;
      const windows = readQueueWindows(db, owner, repertoire);
      if (!sameQueueDestination(defaultQueueForDate(windows, label), target))
        return false;
      if (source && !windows.some((w) => sameQueueDestination(w, source)))
        return false;
      const now = readWork();
      return now.ratings === work.ratings && now.unrated === work.unrated;
    };
    const changed = () => {
      refreshAfterStartError();
      return new Error(
        "The queue changed. Review today’s destination and try again."
      );
    };
    if (!matchesReview()) throw changed();
    return {
      ...work,
      proceed: guardPreviewStart(label, async () => {
        if (!matchesReview()) throw changed();
        if (picked) {
          const valid = () =>
            owns() &&
            sameDay() &&
            !waitingForSync() &&
            !isStaging() &&
            !submissionPending();
          try {
            const opened = await openInstrumentQueues(db, {
              userId: owner,
              instruments: picked,
              date,
              zone,
              current: valid,
              limit,
              preferred: repertoire,
            });
            if (!valid()) throw changed();
            // The original single-queue controller remains mounted. Its optimistic
            // overrides must not mask new ratings when returning from combined practice.
            prepareClearEvaluations()();
            try {
              localStorage.setItem(`TT_COMBINED_LIMIT:${owner}`, String(limit));
            } catch {
              /* The current session still uses the chosen limit. */
            }
            setCombined({ db, owner, session: opened });
            remember(owner, opened);
            leavePreviewForCombined(
              opened.queues.find(
                (q) => q.repertoireId === repertoire && !q.unstarted
              )?.window
            );
            refreshSavedQueues();
          } catch (error) {
            refreshAfterStartError();
            throw new Error(
              `Some queues may already be saved. Retry to reopen them. ${error instanceof Error ? error.message : ""}`
            );
          }
          return;
        }
        if (target && sameQueueDestination(source ?? undefined, target)) return;
        try {
          const result = await runGoalQueueCommand(
            db,
            {
              userId: owner,
              repertoireId: repertoire,
              practiceDate: date,
              timeZone: zone,
            },
            { kind: "load" },
            matchesReview
          );
          if (!owns() || !sameDay()) throw changed();
          selectStarted(result.window);
          incrementPracticeListStagedChanged();
          return queueNoticeText(result);
        } catch (error) {
          onRecoveredStart = (saved) => {
            if (
              owns() &&
              sameDay() &&
              saved?.kind === "load" &&
              saved.repertoireId === repertoire &&
              normalizePracticeTimestamp(saved.result.window.windowStartUtc) ===
                expectedStart
            )
              selectStarted(saved.result.window);
          };
          refreshAfterStartError();
          throw error;
        }
      }),
    };
  }

  const handleTuneSelect = (tune: ITuneOverview) => {
    const fullPath = location.pathname + location.search;
    navigate(`/tunes/${tune.id}/edit`, { state: { from: fullPath } });
  };

  return (
    <div class="h-full flex flex-col">
      <PracticeWorkspace
        session={session()?.session}
        userId={userId() ?? ""}
        queueReady={queueReady}
        paused={waitingForSync()}
        onSave={(snapshot) => {
          const view = session();
          if (view) remember(view.owner, snapshot);
        }}
        onTuneSelect={handleTuneSelect}
        onTableReady={setTableInstance}
        selectedTuneIds={
          selectedTuneSetId()
            ? (selectedTuneSetTuneIds.latest ?? selectedTuneSetTuneIds() ?? [])
            : undefined
        }
        combinedHistory={{
          ...historyOptions(),
          onSingle: session() ? closeCombined : undefined,
        }}
        instruments={instruments()}
        combinedLimit={savedLimit()}
        currentRepertoire={currentRepertoireId() ?? undefined}
        preview={{
          rows: practiceRows(),
          loading: practiceListLoading(),
          failed: !!practiceListError(),
          missing: selection().kind === "preview",
        }}
        evaluationsCount={evaluationsCount()}
        isStaging={removing() || isStaging() || submissionPending()}
        onSubmitEvaluations={handleSubmitEvaluations}
        onAddTunes={handleAddTunes}
        captureQueueSelection={captureQueueSelection}
        queuesLoading={!!queueLoadMessage()}
        startUnavailableReason={startUnavailableReason()}
        todayWindow={todayWindow()}
        recentWindows={recentWindows()}
        selectedWindow={selectedWindow()}
        destination={destination()}
        deviceZone={deviceZone()}
        hasMoreRecentQueues={hasMoreRecentQueueDates()}
        onQueueDateChange={async (date, exact) => {
          const view = session();
          await handleQueueDateChange(date, exact);
          if (view && session() === view) closeCombined();
        }}
        onSelectLatestQueue={async (start) => {
          const view = session();
          await openLatestQueue(start);
          if (view && session() === view) closeCombined();
        }}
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
        today={wallClockDate()}
        getSaveRecovery={getSaveRecovery}
        retryLoad={getQueueLoadRetry()}
        prepareDelete={prepareDelete}
        prepareStart={(picked, limit) => {
          const view = session();
          const review = prepareStart(picked, limit);
          if (!view || picked) return review;
          return {
            ...review,
            proceed: async () => {
              const notice = await review.proceed();
              if (session() === view) closeCombined();
              return notice;
            },
          };
        }}
      />
      <Show when={!session()}>
        <Show when={interrupted()}>
          <div class="flex flex-wrap items-center gap-x-3 px-4 py-2 text-sm">
            <output data-testid="practice-sync-interrupted">
              <strong>Practice sync interrupted.</strong> You can browse saved
              queues. Practice changes are paused on this device.
            </output>
            <Button
              variant="outline"
              data-testid="practice-sync-help"
              onClick={() => setShowSyncHelp(true)}
            >
              How to fix this
            </Button>
          </div>
        </Show>
        <Show when={showSyncHelp()}>
          <SyncRecoveryDialog
            initial="help"
            onClose={() => setShowSyncHelp(false)}
          />
        </Show>
        <Show
          when={
            !interrupted() &&
            waitingForSync() &&
            (selectedWindow() || syncFailed()) &&
            !queueReady.error
          }
        >
          <output class="px-4 py-2 text-sm">
            {queueLoadMessage()}{" "}
            {syncFailed() && "Open Select Practice Queue to retry."}
          </output>
        </Show>
        <Show when={againNotice()}>
          <output class="border-b border-border px-4 py-2 text-sm">
            {againNotice()}{" "}
            {showSubmitted()
              ? "To repeat a tune you rated Again, choose Practice Again on its row."
              : "To repeat a tune you rated Again, turn on Show Submitted and choose Practice Again on its row."}
          </output>
        </Show>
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
                  pending={
                    submissionPending() || isStaging() || waitingForSync()
                  }
                  onClearNotes={clearReviewedNotes}
                />
              )}
            </Show>
            <Button
              variant="outline"
              disabled={submissionPending() || isStaging() || waitingForSync()}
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
                  <p role="alert">
                    Could not load the selected practice queue.
                  </p>
                  <Button
                    variant="outline"
                    disabled={openingLatest()}
                    onClick={() => void openLatestQueue()}
                    data-testid="practice-recover-latest-queue"
                  >
                    Most Recent Queue
                  </Button>
                </div>
              </Match>
              <Match when={!selectedWindow() && queueLoadMessage()}>
                <Show when={!syncFailed() && !interrupted()}>
                  <output class="block p-4 text-sm">
                    {queueLoadMessage()}
                  </output>
                </Show>
              </Match>
              <Match when={queueReady.state === "ready" && !selectedWindow()}>
                <p class="p-4 text-sm" data-testid="practice-no-queue">
                  {selection().kind === "preview"
                    ? "No practice queue for this date."
                    : "No practice queues yet."}{" "}
                  Choose Select Practice Queue to open or start a queue.
                </p>
              </Match>
              <Match when={flashcardMode()}>
                <FlashcardView
                  fullQueue={practiceRows}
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
                  selectionScope={JSON.stringify([
                    userId(),
                    currentRepertoireId(),
                    windowStart(),
                    selectedTuneSetId(),
                    showSubmitted(),
                  ])}
                  removal={{
                    queues: [
                      {
                        repertoireId: currentRepertoireId()!,
                        label:
                          repertoires()?.find(
                            (r) => r.repertoireId === currentRepertoireId()
                          )?.name || "Current repertoire",
                        window: selectedWindow()!,
                        rows: practiceRows(),
                        removed: forgetRemoved,
                      },
                    ],
                    capture: captureQueueSelection,
                    pending: setRemoving,
                    blocked: startUnavailableReason(),
                    refresh: () => {
                      incrementPracticeListStagedChanged();
                      refreshSavedQueues();
                    },
                  }}
                  onRecallEvalChange={handleRecallEvalChange}
                  getEvaluationModel={getEvaluationModel}
                  onPracticeAgain={practiceAgain}
                  onRetryEvaluation={retryEvaluation}
                  onGoalChange={waitingForSync() ? undefined : handleGoalChange}
                  onScheduledChange={
                    waitingForSync() ? undefined : handleScheduledChange
                  }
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
      </Show>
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
