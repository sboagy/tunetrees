/** Resolve saved queue selection, paged history and navigation ownership as practice data changes. */
import {
  type Accessor,
  batch,
  createMemo,
  createResource,
  createSignal,
  onCleanup,
} from "solid-js";
import { toast } from "solid-sonner";
import type { PracticeStartupSync } from "../../lib/auth/TTAuthProvider";
import type { SqliteDatabase } from "../../lib/db/client-sqlite";
import {
  type ActiveQueueWindowSummary,
  defaultQueueForDate,
  readQueueWindows,
} from "../../lib/services/practice-queue";
import { getPracticeDate } from "../../lib/utils/practice-date";
import { dayLabel, type QueueWindow } from "../../lib/utils/practice-day";
import { normalizePracticeTimestamp as utc } from "../../lib/utils/practice-history";
import {
  readSelection,
  saveSelection,
} from "../../lib/utils/queue-date-storage";

export interface PracticeQueueDateProps {
  localDb: Accessor<SqliteDatabase | null>;
  userId: Accessor<string | null>;
  currentRepertoireId: Accessor<string | null>;
  initialSyncComplete: Accessor<boolean>;
  practiceStartupSync: Accessor<PracticeStartupSync>;
  remoteSyncDownCompletionVersion: Accessor<number>;
}

type Selection =
  | { kind: "saved" | "empty"; window: ActiveQueueWindowSummary }
  | { kind: "preview"; date: string }
  | { kind: "none" };

export function usePracticeQueueDate(props: PracticeQueueDateProps) {
  let version = 0;
  let disposed = false;
  let navigation = 0;
  const [online, setOnline] = createSignal(navigator.onLine);
  const updateConnectivity = () => setOnline(navigator.onLine);
  globalThis.addEventListener("online", updateConnectivity);
  globalThis.addEventListener("offline", updateConnectivity);
  const identity = createMemo(() => ({
    db: props.localDb(),
    owner: props.userId(),
    repertoire: props.currentRepertoireId(),
  }));
  const [scope, setScope] = createSignal<ReturnType<typeof identity>>();
  const [currentSelection, setSelection] = createSignal<Selection>({
    kind: "none",
  });
  const [loadedWindows, setWindows] = createSignal<ActiveQueueWindowSummary[]>(
    []
  );
  const inScope = () => identity() === scope() && props.initialSyncComplete();
  const selection = (): Selection =>
    inScope() ? currentSelection() : { kind: "none" };
  const windows = () => (inScope() ? loadedWindows() : []);
  const [isManual, setManual] = createSignal(false);
  const [limit, setLimit] = createSignal(10);
  onCleanup(() => {
    disposed = true;
    globalThis.removeEventListener("online", updateConnectivity);
    globalThis.removeEventListener("offline", updateConnectivity);
  });
  function captureQueueSelection() {
    const captured = version;
    const owner = identity();
    return () => !disposed && captured === version && owner === identity();
  }
  function beginNavigation() {
    const context = identity();
    const intent = ++navigation;
    version++;
    return () => !disposed && navigation === intent && identity() === context;
  }
  const selectedWindow = () => {
    const current = selection();
    return "window" in current ? current.window : null;
  };
  const label = () => {
    const current = selection();
    if ("window" in current) return current.window.queueDate;
    if (current.kind === "preview") return current.date;
    return dayLabel(getPracticeDate());
  };
  function open(window: ActiveQueueWindowSummary, manual: boolean) {
    setManual(manual);
    setSelection({ kind: window.rowCount ? "saved" : "empty", window });
    const context = scope();
    if (context?.owner && context.repertoire)
      saveSelection(context.owner, context.repertoire, window, manual);
  }
  // SQLite exposes a new queue before its device save finishes. A sync refresh
  // in that gap must not promote the preview and invalidate the Start command.
  let startingPreview: Selection | undefined;
  function guardPreviewStart<T>(date: string, start: () => Promise<T>) {
    return async () => {
      const current = selection();
      if (current.kind !== "preview" || current.date !== date) return start();
      startingPreview = current;
      try {
        return await start();
      } finally {
        startingPreview = undefined;
      }
    };
  }
  function refreshQueueWindowState(announceArrival = true) {
    const db = props.localDb(),
      owner = props.userId(),
      repertoire = props.currentRepertoireId();
    if (!db || !owner || !repertoire) {
      setScope(undefined);
      setWindows([]);
      setSelection({ kind: "none" });
      return;
    }
    const context = identity();
    const changed = scope() !== context;
    const all = readQueueWindows(db, owner, repertoire);
    batch(() => {
      if (changed) {
        setSelection({ kind: "none" });
        setManual(false);
        setLimit(10);
        setScope(context);
      }
      setWindows(all);
      const s = selection();
      if (!changed && s.kind === "preview") {
        if (announceArrival && s === startingPreview) return;
        const arrived = defaultQueueForDate(all, s.date);
        if (arrived) {
          version++;
          open(arrived, true);
          if (announceArrival)
            toast.info("The practice queue for this date is now available.");
        }
        return;
      }
      // Local navigation owns the mounted view, including across storage writes by other tabs.
      const current = changed ? null : selectedWindow();
      const preference = current
        ? { start: utc(current.windowStartUtc), manual: isManual() }
        : readSelection(owner, repertoire);
      const resumed =
        preference &&
        all.find((w) => utc(w.windowStartUtc) === preference.start);
      const next = resumed || all[0];
      if (current && !resumed) version++;
      if (next) {
        open(next, resumed ? preference.manual : false);
      } else {
        setManual(false);
        setSelection({ kind: "none" });
      }
    });
  }
  // Read saved windows as soon as the local profile is available. Completion
  // events refresh this snapshot even when they cannot authorize new writes.
  const snapshotSource = createMemo(() => {
    const context = identity();
    return context.db &&
      context.owner &&
      context.repertoire &&
      props.initialSyncComplete()
      ? { context, version: props.remoteSyncDownCompletionVersion() }
      : null;
  });
  const waitingForSync = () =>
    props.practiceStartupSync() === "interrupted" ||
    (online() && props.practiceStartupSync() !== "ready");
  const [queueReady, { refetch }] = createResource(snapshotSource, async () => {
    refreshQueueWindowState();
    return true as const;
  });
  async function setManualDate(date: Date, exact?: string) {
    const owns = beginNavigation();
    if (queueReady.error) await refetch();
    if (!owns()) return;
    if (queueReady.error) throw queueReady.error;
    if (!inScope()) return;
    const dateLabel = dayLabel(date);
    const target = exact
      ? windows().find((w) => utc(w.windowStartUtc) === utc(exact))
      : defaultQueueForDate(windows(), dateLabel);
    if (exact && !target)
      throw new Error("This practice queue is no longer available.");
    if (target) open(target, true);
    else {
      setSelection({ kind: "preview", date: dateLabel });
      setManual(true);
    }
  }
  /** A combined view replaces the preview. Only a matching Start opens its date. */
  function leavePreviewForCombined(started?: QueueWindow) {
    const current = selection();
    if (current.kind !== "preview") return;
    beginNavigation();
    batch(() => {
      if (current.date !== started?.queueDate) setSelection({ kind: "none" });
      refreshQueueWindowState(false);
    });
  }
  function selectStarted(window: QueueWindow) {
    refreshQueueWindowState(false);
    const found = windows().find(
      (w) => utc(w.windowStartUtc) === utc(window.windowStartUtc)
    );
    if (found) {
      beginNavigation();
      open(found, false);
    }
  }
  async function selectLatestQueueDate(reviewedStart?: string) {
    const owns = beginNavigation();
    if (queueReady.error) {
      await refetch();
      if (!owns()) return;
      if (queueReady.error) throw queueReady.error;
    } else if (inScope()) {
      refreshQueueWindowState();
    }
    if (!inScope()) return;
    // A visible picker row names an exact window, even if sync has just added a newer one.
    const latest = reviewedStart
      ? windows().find((w) => utc(w.windowStartUtc) === utc(reviewedStart))
      : windows()[0];
    if (reviewedStart && !latest)
      throw new Error("This practice queue is no longer available.");
    if (latest) open(latest, false);
    else {
      setSelection({ kind: "none" });
      setManual(false);
    }
  }
  function visibleWindows() {
    const all = windows(),
      boundary = all[limit() - 1]?.queueDate;
    return all.filter(
      (window, index) =>
        index < limit() ||
        window.queueDate === boundary ||
        window.queueDate === selectedWindow()?.queueDate
    );
  }
  return {
    selection,
    selectedWindow,
    dateLabel: label,
    destination: () =>
      !waitingForSync() && !queueReady.error && selectedWindow()
        ? defaultQueueForDate(windows(), label())
        : undefined,
    windowForDate: (date: string) => defaultQueueForDate(windows(), date),
    recentWindows: visibleWindows,
    hasMoreRecentQueueDates: () => windows().length > visibleWindows().length,
    loadMoreRecentQueueDates: async () => {
      setLimit(visibleWindows().length + 10);
    },
    isManual,
    queueReady,
    waitingForSync,
    canStart: () =>
      !waitingForSync() && inScope() && queueReady.state === "ready",
    // The resource owns summary-read errors and exposes them to the Latest recovery UI.
    refetchQueueWindows: refetch,
    setManualDate,
    guardPreviewStart,
    selectStarted,
    leavePreviewForCombined,
    captureQueueSelection,
    selectLatestQueueDate,
    refreshQueueWindowState,
  };
}
