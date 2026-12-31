/**
 * Queue Date Selector Component
 *
 * Modal for selecting practice queue date with options:
 * - Most recent queue
 * - Recent single-repertoire queues and device-local combined lists
 * - Custom Date picker
 * - Start or open today's queue
 * - Preview and delete an exact saved queue
 * - Refresh the selected date's default queue
 *
 * @module components/practice/QueueDateSelector
 */

import { Dialog } from "@kobalte/core/dialog";
import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import {
  CircleHelp,
  Grip,
  MoreVertical,
  RefreshCw,
  Trash2,
  X,
} from "lucide-solid";
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  lazy,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import {
  defaultCombinedLimit,
  type Instrument,
} from "../../lib/goals/combined-queue";
import {
  type ActiveQueueWindowSummary,
  defaultQueueForDate,
  sameQueueDestination,
} from "../../lib/services/practice-queue";
import { getPracticeDate } from "../../lib/utils/practice-date";
import { normalizePracticeTimestamp } from "../../lib/utils/practice-history";

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { QueuePreview, type QueuePreviewData } from "./QueuePreview";
import { ambiguousCreation, creationTime } from "./queue-label";

const PracticeHelpDialog = lazy(() => import("./PracticeHelpDialog"));

type QueueAction = () => void | Promise<void> | Promise<string | undefined>;

interface StartReview {
  unrated: number;
  ratings: number;
  proceed: QueueAction;
}

function formatQueueDate(label: string) {
  return new Date(`${label}T12:00:00`).toLocaleDateString(undefined, {
    dateStyle: "medium",
  });
}

function queueDescription(window: ActiveQueueWindowSummary) {
  const date = formatQueueDate(window.queueDate);
  return `${date} · ${window.queueTimeZone ?? "creation timezone unknown"} · created ${creationTime(window)}`;
}

export interface QueueDateSelectorProps {
  preview?: QueuePreviewData;
  isOpen: boolean;
  recentWindows: ActiveQueueWindowSummary[];
  selectedWindow?: ActiveQueueWindowSummary | null;
  destination?: ActiveQueueWindowSummary;
  captureQueueSelection?: () => () => boolean;
  today?: Date;
  deviceZone?: string;
  todayWindow?: ActiveQueueWindowSummary;
  getSaveRecovery?: () => (() => Promise<void>) | undefined;
  prepareDelete?: (target: ActiveQueueWindowSummary) => {
    ratings: number;
    hasText: boolean;
    localOnly: boolean;
    proceed: QueueAction;
  };
  retryLoad?: QueueAction;
  queuesLoading?: boolean;
  instruments?: Instrument[];
  currentRepertoire?: string;
  combinedLimit?: number;
  combinedHistory?: {
    current?: string;
    entries: { key: string; date: string; label: string; count: number }[];
    onSelect: (key: string) => void;
    onSingle?: () => void;
  };
  prepareStart?: (instruments?: Instrument[], limit?: number) => StartReview;
  startUnavailableReason?: string;
  hasMoreRecentQueues: boolean;
  onSelectDate: (date: Date, exact?: string) => void | Promise<void>;
  onSelectLatestQueue?: (start: string) => void | Promise<void>;
  onLoadMoreRecentQueues?: () => void | Promise<void>;
  onReset: QueueAction;
  onRefreshCombined?: QueueAction;
  onClose: () => void;
}

export const QueueDateSelector: Component<QueueDateSelectorProps> = (props) => {
  const [customDate, setCustomDate] = createSignal("");
  const [isLoadingMore, setIsLoadingMore] = createSignal(false);
  const [dragOffset, setDragOffset] = createSignal({ x: 0, y: 0 });
  const [dialogSize, setDialogSize] = createSignal<{
    width: number | null;
    height: number | null;
  }>({ width: null, height: null });

  let pointerId: number | null = null;
  let resizePointerId: number | null = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragOriginX = 0;
  let dragOriginY = 0;
  let resizeStartX = 0;
  let resizeStartY = 0;
  let resizeOriginWidth = 0;
  let resizeOriginHeight = 0;
  let resizeOriginOffsetX = 0;
  let resizeOriginOffsetY = 0;
  let measureFrame: number | undefined;
  let dialogRef: HTMLDivElement | undefined;
  let opener: HTMLElement | undefined;
  let resizeHandleRef: HTMLButtonElement | undefined;

  const windowsByDate = createMemo(() => {
    const groups = new Map<string, ActiveQueueWindowSummary[]>();
    for (const window of props.recentWindows) {
      const group = groups.get(window.queueDate);
      if (group) group.push(window);
      else groups.set(window.queueDate, [window]);
    }
    return groups;
  });
  const today = () => props.today ?? getPracticeDate();
  function describeQueue(window: ActiveQueueWindowSummary) {
    const description = queueDescription(window);
    return ambiguousCreation(
      window,
      windowsByDate().get(window.queueDate) ?? []
    )
      ? `${description} · ${normalizePracticeTimestamp(window.windowStartUtc)}`
      : description;
  }
  const parseInputDate = (dateStr: string): Date | null => {
    if (!dateStr) return null;
    const [year, month, day] = dateStr.split("-").map(Number);
    if (!year || !month || !day) return null;
    const date = new Date(year, month - 1, day, 12, 0, 0, 0);
    return date;
  };

  const isSameDay = (date1: Date, date2: Date): boolean => {
    return (
      date1.getFullYear() === date2.getFullYear() &&
      date1.getMonth() === date2.getMonth() &&
      date1.getDate() === date2.getDate()
    );
  };

  const formatQueueHeading = (date: Date): string => {
    if (isSameDay(date, today())) return "Today";

    const yesterday = new Date(today());
    yesterday.setDate(yesterday.getDate() - 1);
    if (isSameDay(date, yesterday)) return "Yesterday";

    return date.toLocaleDateString(undefined, {
      weekday: "long",
      month: "short",
      day: "numeric",
    });
  };

  const handleLoadMoreRecentQueues = async () => {
    if (isLoadingMore() || !props.onLoadMoreRecentQueues) return;

    setIsLoadingMore(true);
    try {
      await props.onLoadMoreRecentQueues();
    } finally {
      setIsLoadingMore(false);
    }
  };

  const handleCustomDate = async () => {
    const date = parseInputDate(customDate());
    if (date) {
      await execute(() => props.onSelectDate(date));
    }
  };

  const [confirmation, setConfirmation] = createSignal<{
    destructive?: boolean;
    title: string;
    message: string;
    label: string;
    proceed: QueueAction;
  }>();
  const [busy, setBusy] = createSignal(false);
  const [result, setResult] = createSignal("");
  const [error, setError] = createSignal("");
  const [tuneCount, setTuneCount] = createSignal(
    String(props.combinedLimit ?? defaultCombinedLimit)
  );
  const validLimit = () =>
    Number.isSafeInteger(Number(tuneCount())) && Number(tuneCount()) > 0;
  const [chosen, setChosen] = createSignal<string[]>();
  const picked = createMemo(
    () =>
      props.instruments?.filter(
        (item) =>
          chosen()?.includes(item.repertoireId) ??
          item.repertoireId === props.currentRepertoire
      ) ?? []
  );
  const combined = () =>
    picked().length > 1 ||
    (picked().length === 1 &&
      picked()[0].repertoireId !== props.currentRepertoire);
  const todayOpen = () =>
    !combined() &&
    !!props.todayWindow &&
    sameQueueDestination(props.todayWindow, props.selectedWindow ?? undefined);
  // Saving a selection updates the history. Keep each button and its position
  // stable while the picker is open, including after a keyboard selection.
  const combinedEntries = createMemo(
    () =>
      new Map(
        (props.combinedHistory?.entries ?? []).map((entry) => [
          entry.key,
          entry,
        ])
      )
  );
  const combinedKeys = createMemo(() =>
    [...combinedEntries().values()]
      .sort(
        (a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key)
      )
      .map((entry) => entry.key)
  );
  const currentList = () =>
    combinedEntries().get(props.combinedHistory?.current ?? "");
  function unselectedQueueMessage() {
    const list = currentList();
    if (list)
      return `Current queue: ${formatQueueDate(list.date)} · ${list.label}.`;
    if (props.queuesLoading) return null;
    if (props.preview?.missing) return "No practice queue for this date.";
    return "Choose a saved queue or start one for today.";
  }
  const startLabel = () =>
    !combined() && props.todayWindow ? "Open Today’s Queue" : "Start New Queue";
  let actionOpener: HTMLElement | undefined;
  const [helpOpen, setHelpOpen] = createSignal(false);
  let helpButton: HTMLButtonElement | undefined;
  let cancelButton: HTMLButtonElement | undefined;
  function restoreActionFocus(target?: HTMLElement) {
    if (!props.isOpen) return;
    const fallback = dialogRef?.querySelector<HTMLElement>(
      'button[aria-current="true"], [data-testid="practice-start-queue"]:enabled'
    );
    if (target?.isConnected && !target.matches(":disabled"))
      target.focus({ preventScroll: true });
    else (fallback ?? helpButton)?.focus();
  }
  async function execute(action: QueueAction) {
    const trigger = document.activeElement;
    const confirming = !!confirmation();
    if (busy()) return;
    setBusy(true);
    setResult("");
    setError("");
    try {
      const notice = await action();
      if (typeof notice === "string" && notice) setResult(notice);
      setConfirmation(undefined);
    } catch (err) {
      setConfirmation(undefined);
      setError(
        err instanceof Error
          ? err.message
          : "Could not change queues. Try again."
      );
    } finally {
      setBusy(false);
      if (!confirming && trigger instanceof HTMLElement)
        restoreActionFocus(trigger);
    }
  }
  function startQuestion() {
    if (combined()) {
      const names = picked()
        .map((item) => item.label)
        .join(", ");
      return `Plan up to ${tuneCount()} tunes today for ${names}?`;
    }
    if (props.todayWindow)
      return `Open the saved queue for ${describeQueue(props.todayWindow)}?`;
    const date = today().toLocaleDateString(undefined, { dateStyle: "medium" });
    return `Start a queue for ${date} in ${props.deviceZone}?`;
  }

  function startDescription() {
    if (combined())
      return "Each tune counts once. Play it on any selected instrument. Pending ratings stay visible even if they exceed the limit.";
    if (props.todayWindow)
      return `Open the saved queue for ${describeQueue(props.todayWindow)} with its existing tunes.`;
    return "A new queue selects tunes using their schedules and your practice goals.";
  }

  function start(opener: HTMLElement) {
    if (
      !props.prepareStart ||
      busy() ||
      props.startUnavailableReason ||
      todayOpen()
    )
      return;
    setError("");
    try {
      if (combined() && !validLimit()) return;
      const args: [Instrument[], number?] = [picked()];
      if (Number(tuneCount()) !== defaultCombinedLimit)
        args.push(Number(tuneCount()));
      const review = combined()
        ? props.prepareStart(...args)
        : props.prepareStart();
      const source = props.selectedWindow;
      if ((!source && !currentList()) || !(review.ratings || review.unrated)) {
        return execute(review.proceed);
      }
      const counts = [
        review.unrated &&
          `${review.unrated} ${review.unrated === 1 ? "tune is" : "tunes are"} still to practice.`,
        review.ratings &&
          `${review.ratings} ${review.ratings === 1 ? "rating is" : "ratings are"} waiting for Submit.`,
      ]
        .filter(Boolean)
        .join(" ");
      const destination = startQuestion();
      actionOpener = opener;
      setConfirmation({
        title: "Leave This Practice Queue?",
        label: startLabel(),
        message: `${source ? describeQueue(source) : currentList()?.label}. ${counts} You can return to this queue to continue. ${destination}`,
        proceed: review.proceed,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not read this queue. Try again."
      );
    }
  }
  function requestDelete(
    window: ActiveQueueWindowSummary,
    opener: HTMLElement
  ) {
    if (!props.prepareDelete || busy()) return;
    setError("");
    setResult("");
    try {
      const review = props.prepareDelete(window);
      const description = describeQueue(window);
      const drafts =
        review.ratings === 1
          ? "1 unsubmitted rating"
          : `${review.ratings} unsubmitted ratings`;
      const losses = [
        review.ratings ? drafts : "",
        review.hasText ? "unsaved notes or practice details" : "",
      ].filter(Boolean);
      const consequence = losses.length
        ? `This will discard ${losses.join(" and ")}.`
        : "There are no unsubmitted ratings.";
      const scope = review.localOnly
        ? " This empty queue is saved only on this device."
        : " If you practice on other devices, sync them before deleting.";
      actionOpener = opener;
      setConfirmation({
        title: "Delete Practice Queue?",
        label: "Delete Queue",
        destructive: true,
        message: `${description}. ${consequence} Your repertoire, saved notes, submitted practice, schedules and other queues will stay.${scope}`,
        proceed: async () => {
          await review.proceed();
          return `Deleted queue on this device: ${description}.`;
        },
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not read this queue. Try again."
      );
    }
  }
  function requestRefresh(opener: HTMLElement) {
    if (busy()) return;
    const list = currentList();
    if (list) {
      const refresh = props.onRefreshCombined;
      if (!refresh) return;
      actionOpener = opener;
      setConfirmation({
        title: "Refresh Queue?",
        label: "Refresh Queue",
        message: `Rebuild the combined list for ${list.date} · ${list.label}? Unplayed tunes may change. Completed practice and unsubmitted ratings are kept.`,
        proceed: () => {
          if (
            currentList()?.key !== list.key ||
            refresh !== props.onRefreshCombined
          )
            throw new Error("The queue changed. Review it before refreshing.");
          return refresh();
        },
      });
      return;
    }
    const destination = props.destination;
    if (!destination) return;
    actionOpener = opener;
    const owns = props.captureQueueSelection?.();
    setConfirmation({
      title: "Refresh Queue?",
      label: "Refresh Queue",
      message: `Rebuild the list of tunes for ${describeQueue(destination)} using your current goals? Unplayed tunes may change. Completed practice and unsubmitted ratings are kept.`,
      proceed: async () => {
        if (
          owns?.() === false ||
          !sameQueueDestination(destination, props.destination)
        )
          throw new Error(
            "The destination changed. Review the queue and try again."
          );
        const notice = await props.onReset();
        return notice || undefined;
      },
    });
  }

  const clampOffset = (x: number, y: number) => {
    if (!dialogRef) return { x, y };

    const rect = dialogRef.getBoundingClientRect();
    const minVisibleWidth = Math.min(96, Math.max(56, rect.width * 0.35));
    const minVisibleHeight = Math.min(96, Math.max(56, rect.height * 0.25));

    const minX = minVisibleWidth - rect.right;
    const maxX = globalThis.innerWidth - minVisibleWidth - rect.left;
    const minY = minVisibleHeight - rect.bottom;
    const maxY = globalThis.innerHeight - minVisibleHeight - rect.top;

    return {
      x: Math.min(Math.max(x, minX), maxX),
      y: Math.min(Math.max(y, minY), maxY),
    };
  };

  const clampSize = (width: number, height: number) => {
    const maxWidth = Math.max(280, globalThis.innerWidth - 32);
    const maxHeight = Math.max(320, globalThis.innerHeight - 32);
    const minWidth = Math.min(240, maxWidth);
    const minHeight = Math.min(280, maxHeight);

    return {
      width: Math.min(Math.max(width, minWidth), maxWidth),
      height: Math.min(Math.max(height, minHeight), maxHeight),
    };
  };

  const keepDialogInViewport = () => {
    if (measureFrame !== undefined) {
      cancelAnimationFrame(measureFrame);
    }

    measureFrame = globalThis.requestAnimationFrame(() => {
      measureFrame = undefined;
      const nextOffset = clampOffset(dragOffset().x, dragOffset().y);
      setDragOffset(nextOffset);
    });
  };

  const stopDrag = () => {
    pointerId = null;
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    globalThis.removeEventListener("pointermove", handlePointerMove);
    globalThis.removeEventListener("pointerup", handlePointerUp);
    globalThis.removeEventListener("pointercancel", handlePointerUp);
  };

  const stopResize = () => {
    if (resizePointerId !== null) {
      resizeHandleRef?.releasePointerCapture?.(resizePointerId);
    }
    resizePointerId = null;
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    globalThis.removeEventListener("pointermove", handleResizePointerMove);
    globalThis.removeEventListener("pointerup", handleResizePointerUp);
    globalThis.removeEventListener("pointercancel", handleResizePointerUp);
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (pointerId === null || event.pointerId !== pointerId) return;

    const nextOffset = clampOffset(
      dragOriginX + (event.clientX - dragStartX),
      dragOriginY + (event.clientY - dragStartY)
    );
    setDragOffset(nextOffset);
  };

  const handlePointerUp = (event: PointerEvent) => {
    if (pointerId === null || event.pointerId !== pointerId) return;
    stopDrag();
  };

  const handleResizePointerMove = (event: PointerEvent) => {
    if (resizePointerId === null || event.pointerId !== resizePointerId) {
      return;
    }

    const nextSize = clampSize(
      resizeOriginWidth + (event.clientX - resizeStartX),
      resizeOriginHeight + (event.clientY - resizeStartY)
    );

    const nextOffset = {
      x: resizeOriginOffsetX + (nextSize.width - resizeOriginWidth) / 2,
      y: resizeOriginOffsetY + (nextSize.height - resizeOriginHeight) / 2,
    };

    setDialogSize(nextSize);
    setDragOffset(nextOffset);
    keepDialogInViewport();
  };

  const handleResizePointerUp = (event: PointerEvent) => {
    if (resizePointerId === null || event.pointerId !== resizePointerId) {
      return;
    }
    stopResize();
  };

  const handleHeaderPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if ((event.target as HTMLElement).closest("button, input, label")) return;

    pointerId = event.pointerId;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    dragOriginX = dragOffset().x;
    dragOriginY = dragOffset().y;

    document.body.style.userSelect = "none";
    document.body.style.cursor = "grabbing";
    globalThis.addEventListener("pointermove", handlePointerMove);
    globalThis.addEventListener("pointerup", handlePointerUp);
    globalThis.addEventListener("pointercancel", handlePointerUp);
  };

  const handleResizePointerDown = (event: PointerEvent) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if (!dialogRef) return;

    event.preventDefault();
    event.stopPropagation();

    resizePointerId = event.pointerId;
    resizeHandleRef = event.currentTarget as HTMLButtonElement;
    resizeHandleRef.setPointerCapture?.(event.pointerId);
    resizeStartX = event.clientX;
    resizeStartY = event.clientY;

    const rect = dialogRef.getBoundingClientRect();
    const nextSize = clampSize(rect.width, rect.height);
    resizeOriginWidth = nextSize.width;
    resizeOriginHeight = nextSize.height;
    resizeOriginOffsetX = dragOffset().x;
    resizeOriginOffsetY = dragOffset().y;
    setDialogSize(nextSize);

    document.body.style.userSelect = "none";
    document.body.style.cursor = "nwse-resize";
    globalThis.addEventListener("pointermove", handleResizePointerMove);
    globalThis.addEventListener("pointerup", handleResizePointerUp);
    globalThis.addEventListener("pointercancel", handleResizePointerUp);
  };

  createEffect(() => {
    if (props.isOpen) {
      setChosen(undefined);
      setTuneCount(
        String(untrack(() => props.combinedLimit) ?? defaultCombinedLimit)
      );
      setError("");
      setResult("");
      setConfirmation(undefined);
      setDragOffset({ x: 0, y: 0 });
      setDialogSize({ width: null, height: null });
      if (measureFrame !== undefined) {
        cancelAnimationFrame(measureFrame);
      }
      measureFrame = globalThis.requestAnimationFrame(() => {
        measureFrame = undefined;
        if (!dialogRef) return;
        const rect = dialogRef.getBoundingClientRect();
        setDialogSize(clampSize(rect.width, rect.height));
      });
    } else {
      stopDrag();
      stopResize();
      if (measureFrame !== undefined) {
        cancelAnimationFrame(measureFrame);
        measureFrame = undefined;
      }
    }
  });

  onCleanup(() => {
    stopDrag();
    stopResize();
    if (measureFrame !== undefined) {
      cancelAnimationFrame(measureFrame);
    }
  });

  return (
    <Dialog open={props.isOpen}>
      <Dialog.Portal>
        <div class="fixed inset-0 flex items-center justify-center z-40 pointer-events-none">
          <Dialog.Overlay
            class="absolute inset-0 bg-black/50 pointer-events-auto"
            data-testid="queue-date-selector-backdrop"
          />
          <Dialog.Content
            ref={dialogRef}
            onPointerDownOutside={(event) => event.preventDefault()}
            onEscapeKeyDown={(event) => event.preventDefault()}
            onOpenAutoFocus={() => {
              // This dialog is opened externally, without a Dialog.Trigger.
              opener =
                document.activeElement instanceof HTMLElement
                  ? document.activeElement
                  : undefined;
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (opener?.isConnected) opener.focus();
            }}
            class="relative mx-4 max-sm:!h-[calc(100dvh-2rem)] max-sm:!w-[calc(100vw-2rem)] flex flex-col overflow-hidden rounded-lg bg-white shadow-xl dark:bg-gray-800 pointer-events-auto"
            style={{
              width:
                dialogSize().width === null
                  ? "min(52rem, calc(100vw - 2rem))"
                  : `${dialogSize().width}px`,
              height:
                dialogSize().height === null
                  ? "min(42rem, calc(100dvh - 2rem))"
                  : `${dialogSize().height}px`,
              "max-width": "calc(100% - 2rem)",
              "max-height": "calc(100% - 2rem)",
              transform: `translate(${dragOffset().x}px, ${dragOffset().y}px)`,
            }}
          >
            {/* Header */}
            <div
              class="flex touch-none items-center justify-between border-b border-gray-200 px-3 py-2 sm:px-4 select-none dark:border-gray-700 cursor-grab active:cursor-grabbing"
              onPointerDown={handleHeaderPointerDown}
              title="Drag to move dialog"
            >
              <Dialog.Title class="min-w-0 text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100">
                Select Practice Queue
              </Dialog.Title>
              <button
                type="button"
                class="ml-auto flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground hover:text-foreground disabled:opacity-50"
                onClick={(event) => requestRefresh(event.currentTarget)}
                disabled={
                  busy() ||
                  (currentList()
                    ? !props.onRefreshCombined
                    : !props.destination)
                }
                data-testid="queue-refresh-today"
                aria-label="Refresh Queue"
                aria-describedby={
                  props.preview?.missing ? "queue-refresh-reason" : undefined
                }
                title={
                  currentList()
                    ? "Refresh the selected combined queue"
                    : "Rebuild this date’s default practice queue using your current goals"
                }
              >
                <RefreshCw size={18} aria-hidden="true" />
              </button>
              <button
                type="button"
                ref={helpButton}
                class="flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                disabled={busy()}
                aria-label="Practice Queue Help"
                title="Practice Queue Help"
                aria-haspopup="dialog"
                aria-expanded={helpOpen()}
                aria-controls={helpOpen() ? "practice-queue-help" : undefined}
                onClick={() => setHelpOpen(true)}
              >
                <CircleHelp size={19} aria-hidden="true" />
              </button>
              <button
                type="button"
                disabled={busy()}
                onClick={props.onClose}
                onPointerDown={(e) => e.stopPropagation()}
                class="flex min-h-11 min-w-11 items-center justify-center text-muted-foreground hover:text-foreground"
                aria-label="Close dialog"
              >
                <X size={20} />
              </button>
            </div>

            <Show when={props.preview?.missing}>
              <p id="queue-refresh-reason" class="px-4 pt-2 text-sm">
                Open a queue to refresh it. There’s no queue for this date.
              </p>
            </Show>

            {/* Content */}
            <fieldset
              disabled={busy()}
              class="min-w-0 min-h-0 flex-1 space-y-3 overflow-y-auto p-4 pb-12 sm:pb-6"
            >
              <Dialog.Description class="sr-only">
                Select a queue to see its tunes. Use Close to practice the
                selected queue.
              </Dialog.Description>
              <Show when={result()}>
                <output class="block text-sm">{result()}</output>
              </Show>
              <Show when={error()}>
                <p role="alert" class="text-sm text-destructive">
                  {error()}
                </p>
              </Show>
              <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3">
                <div class="min-w-0 space-y-3">
                  <Show when={props.combinedHistory?.entries.length}>
                    <section
                      class="space-y-2 text-sm"
                      aria-label="Combined queues"
                    >
                      <h3 class="font-medium">Combined Queues · This device</h3>
                      <div class="max-h-36 space-y-1 overflow-y-auto pr-1">
                        <For each={combinedKeys()}>
                          {(key) => {
                            const entry = () => combinedEntries().get(key)!;
                            const selected = () =>
                              key === props.combinedHistory?.current;
                            return (
                              <button
                                type="button"
                                aria-current={selected() ? "true" : undefined}
                                class="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-2 rounded-md border px-3 py-3 text-left hover:bg-accent"
                                classList={{
                                  "border-primary bg-primary/10": selected(),
                                  "border-border": !selected(),
                                }}
                                onClick={() =>
                                  execute(() =>
                                    props.combinedHistory?.onSelect(key)
                                  )
                                }
                              >
                                <span class="font-medium">
                                  {formatQueueHeading(
                                    new Date(`${entry().date}T12:00:00`)
                                  )}{" "}
                                  · {entry().count}{" "}
                                  {entry().count === 1 ? "tune" : "tunes"}
                                </span>
                                <Show when={selected()}>
                                  <span class="text-xs font-semibold uppercase tracking-wide">
                                    Current Queue
                                  </span>
                                </Show>
                                <span class="w-full wrap-anywhere text-muted-foreground">
                                  {entry().label}
                                </span>
                              </button>
                            );
                          }}
                        </For>
                      </div>
                    </section>
                  </Show>
                  <Show
                    when={
                      !props.recentWindows.length &&
                      props.combinedHistory?.onSingle
                    }
                  >
                    {(single) => (
                      <Button
                        class="min-h-11"
                        variant="outline"
                        onClick={() => execute(single())}
                      >
                        Return to Current Repertoire
                      </Button>
                    )}
                  </Show>
                  <Show
                    when={props.recentWindows.length > 0}
                    fallback={
                      <Show when={!props.retryLoad && !props.queuesLoading}>
                        <p class="text-sm">
                          {props.combinedHistory?.entries.length
                            ? "No saved queues for the current repertoire."
                            : "No saved queues on this device."}
                        </p>
                      </Show>
                    }
                  >
                    <div class="space-y-2">
                      <h3 class="text-sm font-medium">
                        Recent Queues
                        <Show when={props.combinedHistory?.entries.length}>
                          {" "}
                          ·{" "}
                          {props.instruments?.find(
                            (i) => i.repertoireId === props.currentRepertoire
                          )?.label ?? "Current Repertoire"}
                        </Show>
                      </h3>
                      <div class="max-h-40 sm:max-h-72 space-y-2 overflow-y-auto pr-1">
                        <For each={props.recentWindows}>
                          {(window, index) => {
                            const date = new Date(
                              `${window.queueDate}T12:00:00`
                            );
                            const isLatestQueue = () => index() === 0;
                            const isSelected = () =>
                              sameQueueDestination(
                                props.selectedWindow ?? undefined,
                                window
                              );
                            const duplicates = () =>
                              windowsByDate().get(window.queueDate) ?? [];
                            let more!: HTMLButtonElement;
                            return (
                              <div class="flex items-center gap-1">
                                <button
                                  type="button"
                                  data-testid={
                                    isLatestQueue()
                                      ? "queue-latest-option"
                                      : undefined
                                  }
                                  aria-current={
                                    isSelected() ? "true" : undefined
                                  }
                                  onClick={() =>
                                    execute(() =>
                                      isLatestQueue() &&
                                      props.onSelectLatestQueue
                                        ? props.onSelectLatestQueue(
                                            window.windowStartUtc
                                          )
                                        : props.onSelectDate(
                                            date,
                                            window.windowStartUtc
                                          )
                                    )
                                  }
                                  class="min-w-0 flex-1 text-left px-3 py-3 wrap-anywhere rounded-md border text-sm text-foreground"
                                  classList={{
                                    "border-primary bg-primary/10 hover:bg-primary/10":
                                      isSelected(),
                                    "border-border hover:bg-accent":
                                      !isSelected(),
                                  }}
                                >
                                  <div class="flex flex-wrap items-center justify-between gap-x-3">
                                    <div class="font-medium text-foreground">
                                      {isLatestQueue()
                                        ? "Most Recent Queue"
                                        : formatQueueHeading(date)}
                                    </div>
                                    <Show when={isSelected()}>
                                      <span class="text-[11px] font-semibold uppercase tracking-wide text-foreground">
                                        Current Queue
                                      </span>
                                    </Show>
                                  </div>
                                  <div class="text-xs text-muted-foreground">
                                    {date.toLocaleDateString(undefined, {
                                      dateStyle: "long",
                                    })}
                                    <Show
                                      when={
                                        duplicates().length > 1 ||
                                        window.queueTimeZone !==
                                          props.deviceZone
                                      }
                                    >
                                      {" "}
                                      ·{" "}
                                      {window.queueTimeZone ??
                                        "timezone unknown"}
                                    </Show>
                                    <Show when={window.rowCount === 0}>
                                      {" "}
                                      · 0 tunes
                                    </Show>
                                    <Show when={duplicates().length > 1}>
                                      {" "}
                                      ·{" "}
                                      {defaultQueueForDate(
                                        duplicates(),
                                        window.queueDate
                                      ) === window
                                        ? "Default for This Date · "
                                        : ""}
                                      Created {creationTime(window)}
                                      <Show
                                        when={ambiguousCreation(
                                          window,
                                          windowsByDate().get(
                                            window.queueDate
                                          ) ?? []
                                        )}
                                      >
                                        {" "}
                                        ·{" "}
                                        {normalizePracticeTimestamp(
                                          window.windowStartUtc
                                        )}
                                      </Show>
                                    </Show>
                                  </div>
                                </button>
                                <Show when={props.prepareDelete}>
                                  <DropdownMenu placement="bottom-end">
                                    <DropdownMenu.Trigger
                                      ref={more}
                                      class="flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-accent"
                                      aria-label={`More Actions for ${describeQueue(window)}`}
                                      title="More Actions"
                                    >
                                      <MoreVertical
                                        size={18}
                                        aria-hidden="true"
                                      />
                                    </DropdownMenu.Trigger>
                                    <DropdownMenu.Portal>
                                      <DropdownMenu.Content
                                        class="z-50 rounded-md border bg-background p-1 shadow-lg"
                                        onCloseAutoFocus={(e) => {
                                          if (confirmation())
                                            e.preventDefault();
                                        }}
                                      >
                                        <DropdownMenu.Item
                                          class="flex min-h-11 cursor-pointer items-center gap-1 rounded-md px-3 text-sm text-destructive-ghost data-[highlighted]:bg-destructive/10"
                                          disabled={
                                            !!props.startUnavailableReason ||
                                            !!props.getSaveRecovery?.()
                                          }
                                          onSelect={() =>
                                            requestDelete(window, more)
                                          }
                                        >
                                          <Trash2
                                            size={16}
                                            aria-hidden="true"
                                          />{" "}
                                          Delete Queue
                                        </DropdownMenu.Item>
                                      </DropdownMenu.Content>
                                    </DropdownMenu.Portal>
                                  </DropdownMenu>
                                </Show>
                              </div>
                            );
                          }}
                        </For>

                        <Show when={props.hasMoreRecentQueues}>
                          <button
                            type="button"
                            data-testid="queue-history-load-more"
                            onClick={handleLoadMoreRecentQueues}
                            disabled={isLoadingMore()}
                            class="w-full rounded-md border border-dashed border-gray-300 px-4 py-3 text-center text-sm font-medium text-gray-600 transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700"
                          >
                            <div class="text-lg leading-none">...</div>
                            <div class="mt-1 text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400">
                              {isLoadingMore()
                                ? "Loading more queues"
                                : "Load 10 more"}
                            </div>
                          </button>
                        </Show>
                      </div>
                    </div>
                  </Show>
                </div>
                <section
                  class="min-w-0 space-y-2 text-sm sm:min-h-80"
                  aria-label="Current queue"
                >
                  <output class="block font-medium">
                    <Show
                      when={props.selectedWindow}
                      fallback={unselectedQueueMessage()}
                    >
                      {(current) => (
                        <>Current queue: {describeQueue(current())}.</>
                      )}
                    </Show>
                  </output>
                  <Show
                    when={
                      (props.selectedWindow || currentList()) && props.preview
                    }
                  >
                    {(preview) => <QueuePreview data={preview()} />}
                  </Show>
                </section>
              </div>
              <section class="space-y-2 border-t border-border pt-3">
                <p class="text-sm">
                  Today is{" "}
                  {today().toLocaleDateString(undefined, { dateStyle: "full" })}{" "}
                  ({props.deviceZone}).
                </p>
                <Show when={(props.instruments?.length ?? 0) > 1}>
                  <fieldset
                    disabled={busy()}
                    class="flex flex-wrap gap-x-3 text-sm"
                  >
                    <legend class="font-semibold">Repertoires for Today</legend>
                    <For each={props.instruments}>
                      {(item) => (
                        <label class="flex min-h-11 items-center gap-2">
                          <input
                            type="checkbox"
                            class="size-4"
                            checked={picked().includes(item)}
                            onChange={(e) => {
                              const next = new Set(
                                picked().map((i) => i.repertoireId)
                              );
                              if (e.currentTarget.checked)
                                next.add(item.repertoireId);
                              else next.delete(item.repertoireId);
                              setChosen([...next]);
                            }}
                          />
                          {item.label}
                        </label>
                      )}
                    </For>
                  </fieldset>
                  <Show when={combined()}>
                    <label class="flex items-center gap-3 text-sm font-medium">
                      <span>Tunes to practice</span>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        inputmode="numeric"
                        required
                        class="h-11 w-24 rounded-md border border-input bg-background px-3"
                        value={tuneCount()}
                        disabled={busy()}
                        aria-invalid={!validLimit()}
                        onInput={(e) => setTuneCount(e.currentTarget.value)}
                      />
                    </label>
                    <Show when={!validLimit()}>
                      <p role="alert">
                        Enter a positive whole number of tunes.
                      </p>
                    </Show>
                  </Show>
                  <Show when={!picked().length}>
                    <p class="text-sm">Select at least one repertoire.</p>
                  </Show>
                </Show>
                <Show
                  when={!todayOpen()}
                  fallback={
                    <p
                      class="text-sm font-medium"
                      data-testid="practice-today-open"
                    >
                      Today’s Queue Is Open
                    </p>
                  }
                >
                  <p class="text-sm text-muted-foreground">
                    {startDescription()}
                  </p>
                  <Button
                    variant="outline"
                    class="min-h-11"
                    data-testid="practice-start-queue"
                    disabled={
                      busy() ||
                      ((props.instruments?.length ?? 0) > 1 &&
                        !picked().length) ||
                      (combined() && !validLimit()) ||
                      !props.prepareStart ||
                      !!props.startUnavailableReason
                    }
                    aria-busy={busy()}
                    onClick={(e) => start(e.currentTarget)}
                  >
                    {startLabel()}
                  </Button>
                </Show>
                <Show when={props.startUnavailableReason}>
                  <p class="text-sm">{props.startUnavailableReason}</p>
                </Show>
                <Show when={props.retryLoad}>
                  {(retry) => (
                    <Button
                      variant="outline"
                      class="min-h-11"
                      disabled={busy()}
                      onClick={() => execute(retry())}
                    >
                      Retry Loading Queues
                    </Button>
                  )}
                </Show>
                <Show when={!busy() && props.getSaveRecovery?.()}>
                  {(retry) => (
                    <div>
                      <p class="text-sm">
                        Queue changes are waiting to be saved to this device.
                      </p>
                      <Button
                        variant="outline"
                        class="min-h-11"
                        onClick={() => execute(retry())}
                      >
                        Retry Saving
                      </Button>
                    </div>
                  )}
                </Show>
              </section>
              {/* Custom date picker */}
              <div class="pt-2 border-t border-gray-200 dark:border-gray-700">
                <div class="flex items-end gap-2">
                  <label class="min-w-0 flex-1">
                    <span class="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                      Custom Date
                    </span>
                    <input
                      id="custom-date-input"
                      type="date"
                      value={customDate()}
                      onInput={(e) => setCustomDate(e.currentTarget.value)}
                      class="min-h-11 w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={handleCustomDate}
                    disabled={!customDate()}
                    class="min-h-11 px-4 py-2 bg-blue-600 text-white rounded-md text-sm hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed dark:disabled:bg-gray-600"
                  >
                    Go
                  </button>
                </div>
              </div>
            </fieldset>

            <Show when={helpOpen()}>
              <PracticeHelpDialog
                contentId="practice-queue-help"
                onClose={() => setHelpOpen(false)}
                restoreFocus={() => helpButton?.focus()}
              />
            </Show>
            <AlertDialog
              open={!!confirmation()}
              onOpenChange={(open) => {
                if (!open && !busy()) setConfirmation(undefined);
              }}
            >
              <AlertDialogContent
                role="alertdialog"
                class="max-w-[min(28rem,calc(100vw-2rem))] gap-3 p-4"
                onOpenAutoFocus={(e) => {
                  e.preventDefault();
                  // Wait for the row menu and the initiating tap to release focus.
                  const opening = confirmation();
                  requestAnimationFrame(() => {
                    if (opening && confirmation() === opening)
                      cancelButton?.focus({ preventScroll: true });
                  });
                }}
                onPointerDownOutside={(e) => e.preventDefault()}
                onCloseAutoFocus={(e) => {
                  e.preventDefault();
                  restoreActionFocus(actionOpener);
                }}
              >
                <div class="flex items-start justify-between gap-2">
                  <AlertDialogTitle class="pt-2">
                    {confirmation()?.title}
                  </AlertDialogTitle>
                  <Button
                    variant="ghost"
                    size="icon"
                    class="size-11 shrink-0"
                    disabled={busy()}
                    aria-label="Close Confirmation"
                    onClick={() => setConfirmation(undefined)}
                  >
                    <X size={18} aria-hidden="true" />
                  </Button>
                </div>
                <AlertDialogDescription>
                  {confirmation()?.message}
                  <Show when={busy()}>
                    <output class="block mt-2">
                      {confirmation()?.label} in progress…
                    </output>
                  </Show>
                </AlertDialogDescription>
                <div class="flex flex-wrap justify-end gap-2">
                  <Button
                    ref={cancelButton}
                    variant="outline"
                    class="min-h-11"
                    disabled={busy()}
                    onClick={() => setConfirmation(undefined)}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant={
                      confirmation()?.destructive
                        ? "destructive-ghost"
                        : "default"
                    }
                    class="min-h-11"
                    disabled={busy()}
                    onClick={() => {
                      const action = confirmation();
                      if (action) return execute(action.proceed);
                    }}
                  >
                    {confirmation()?.label}
                  </Button>
                </div>
              </AlertDialogContent>
            </AlertDialog>
            <button
              type="button"
              ref={resizeHandleRef}
              onPointerDown={handleResizePointerDown}
              class="absolute bottom-0 right-0 z-10 hidden sm:flex h-12 w-12 touch-none items-end justify-end rounded-tl-md pr-2 pb-2 text-gray-400 transition-colors hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300 sm:h-8 sm:w-8 sm:pr-1.5 sm:pb-1.5"
              aria-label="Resize dialog"
              title="Resize dialog"
            >
              <Grip class="h-4 w-4" aria-hidden="true" />
            </button>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog>
  );
};
