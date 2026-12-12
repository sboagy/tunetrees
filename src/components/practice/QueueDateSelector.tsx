/**
 * Queue Date Selector Component
 *
 * Modal for selecting practice queue date with options:
 * - Most recent queue
 * - Recent queue history
 * - Custom Date picker
 * - Start or open today's queue
 * - Refresh the selected date's default queue
 *
 * @module components/practice/QueueDateSelector
 */

import { Dialog } from "@kobalte/core/dialog";
import { Grip, RefreshCw, X } from "lucide-solid";
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js";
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

interface StartReview {
  unrated: number;
  ratings: number;
  proceed: () => Promise<void>;
}

function creationTime(window: ActiveQueueWindowSummary) {
  return new Date(normalizePracticeTimestamp(window.createdAt)).toLocaleString(
    undefined,
    {
      timeZone: window.queueTimeZone ?? "UTC",
      timeZoneName: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }
  );
}
function queueDescription(window: ActiveQueueWindowSummary) {
  const date = new Date(`${window.queueDate}T12:00:00`).toLocaleDateString(
    undefined,
    { dateStyle: "medium" }
  );
  return `${date} · ${window.queueTimeZone ?? "creation timezone unknown"} · created ${creationTime(window)}`;
}

export interface QueueDateSelectorProps {
  isOpen: boolean;
  recentWindows: ActiveQueueWindowSummary[];
  selectedWindow?: ActiveQueueWindowSummary | null;
  destination?: ActiveQueueWindowSummary;
  captureQueueSelection?: () => () => boolean;
  today?: Date;
  deviceZone?: string;
  todayWindow?: ActiveQueueWindowSummary;
  getSaveRecovery?: () => (() => Promise<void>) | undefined;
  prepareStart?: () => StartReview;
  startUnavailableReason?: string;
  hasMoreRecentQueues: boolean;
  onSelectDate: (date: Date, exact?: string) => void | Promise<void>;
  onSelectLatestQueue?: (start: string) => void | Promise<void>;
  onLoadMoreRecentQueues?: () => void | Promise<void>;
  onReset: () => void | Promise<void>;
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
  const ambiguousCreation = (window: ActiveQueueWindowSummary) =>
    windowsByDate()
      .get(window.queueDate)
      ?.some(
        (other) =>
          !sameQueueDestination(window, other) &&
          window.queueTimeZone === other.queueTimeZone &&
          creationTime(window) === creationTime(other)
      );
  function describeQueue(window: ActiveQueueWindowSummary) {
    const description = queueDescription(window);
    return ambiguousCreation(window)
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
    keepPickerOpen?: boolean;
    title: string;
    message: string;
    label: string;
    proceed: () => Promise<void>;
  }>();
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  const todayOpen = () =>
    !!props.todayWindow &&
    sameQueueDestination(props.todayWindow, props.selectedWindow ?? undefined);
  const startLabel = () =>
    props.todayWindow ? "Open Today’s Queue" : "Start Today’s Queue";
  let actionOpener: HTMLElement | undefined;
  let keepOpenOnSaveRetry = false;
  async function execute(
    action: () => void | Promise<void>,
    keepPickerOpen = false
  ) {
    if (busy()) return;
    setBusy(true);
    keepOpenOnSaveRetry = keepPickerOpen;
    setError("");
    try {
      await action();
      setConfirmation(undefined);
      if (!keepPickerOpen) props.onClose();
    } catch (err) {
      setConfirmation(undefined);
      setError(
        err instanceof Error
          ? err.message
          : "Could not change queues. Try again."
      );
    } finally {
      setBusy(false);
    }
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
      const review = props.prepareStart();
      const source = props.selectedWindow;
      if (!source || !(review.ratings || review.unrated)) {
        void execute(review.proceed);
        return;
      }
      const counts = [
        review.unrated &&
          `${review.unrated} ${review.unrated === 1 ? "tune is" : "tunes are"} still to practice.`,
        review.ratings &&
          `${review.ratings} ${review.ratings === 1 ? "rating is" : "ratings are"} waiting for Submit.`,
      ]
        .filter(Boolean)
        .join(" ");
      const destination = props.todayWindow
        ? `Open the saved queue for ${describeQueue(props.todayWindow)}?`
        : `Start a queue for ${today().toLocaleDateString(undefined, { dateStyle: "medium" })} in ${props.deviceZone}?`;
      actionOpener = opener;
      setConfirmation({
        title: "Leave This Practice Queue?",
        label: startLabel(),
        message: `${describeQueue(source)}. ${counts} You can return to this queue to continue. ${destination}`,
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
  function requestRefresh(opener: HTMLElement) {
    const destination = props.destination;
    if (!destination || busy()) return;
    actionOpener = opener;
    const owns = props.captureQueueSelection?.();
    setConfirmation({
      title: "Refresh Queue?",
      keepPickerOpen: true,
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
        await props.onReset();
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
      setError("");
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
    <Dialog
      open={props.isOpen}
      onOpenChange={(open) =>
        !open && !busy() && !confirmation() && props.onClose()
      }
    >
      <Dialog.Portal>
        <div class="fixed inset-0 flex items-center justify-center z-40 pointer-events-none">
          <Dialog.Overlay
            class="absolute inset-0 bg-black/50 pointer-events-auto"
            data-testid="queue-date-selector-backdrop"
          />
          <Dialog.Content
            ref={dialogRef}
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
            class="practice-queue-dialog relative mx-4 max-sm:!h-[calc(100dvh-2rem)] max-sm:!w-[calc(100vw-2rem)] flex flex-col overflow-hidden rounded-lg bg-white shadow-xl dark:bg-gray-800 pointer-events-auto"
            style={{
              width:
                dialogSize().width === null
                  ? "min(28rem, calc(100vw - 2rem))"
                  : `${dialogSize().width}px`,
              height:
                dialogSize().height === null
                  ? undefined
                  : `${dialogSize().height}px`,
              "max-width": "calc(100% - 2rem)",
              "max-height": "calc(100% - 2rem)",
              transform: `translate(${dragOffset().x}px, ${dragOffset().y}px)`,
            }}
          >
            {/* Header */}
            <div
              class="flex touch-none items-center justify-between border-b border-gray-200 p-4 select-none dark:border-gray-700 cursor-grab active:cursor-grabbing"
              onPointerDown={handleHeaderPointerDown}
              title="Drag to move dialog"
            >
              <Dialog.Title class="text-lg font-semibold text-gray-900 dark:text-gray-100">
                Select Practice Queue
              </Dialog.Title>
              <button
                type="button"
                class="ml-auto flex min-h-11 min-w-11 items-center justify-center rounded-md text-muted-foreground hover:text-foreground disabled:opacity-50"
                onClick={(event) => requestRefresh(event.currentTarget)}
                disabled={!props.destination || busy()}
                data-testid="queue-refresh-today"
                aria-label="Refresh Queue"
                title="Rebuild this date’s default practice queue using your current goals"
              >
                <RefreshCw size={18} aria-hidden="true" />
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

            {/* Content */}
            <fieldset
              disabled={busy()}
              class="min-w-0 min-h-0 flex-1 space-y-3 overflow-y-auto p-4"
            >
              <Dialog.Description class="text-sm text-gray-600 dark:text-gray-400 mb-4">
                <Show
                  when={props.selectedWindow}
                  fallback="Choose a saved queue or start one for today."
                >
                  {(current) => <>Current queue: {describeQueue(current())}.</>}
                </Show>
              </Dialog.Description>
              <Show
                when={props.recentWindows.length > 0}
                fallback={
                  <div class="rounded-md border border-dashed border-gray-300 px-4 py-3 text-sm text-gray-500 dark:border-gray-600 dark:text-gray-400">
                    No saved queues on this device.
                  </div>
                }
              >
                <div class="space-y-2">
                  <div class="text-sm font-medium text-gray-700 dark:text-gray-300">
                    Recent Queues
                  </div>
                  <div class="max-h-[22rem] space-y-2 overflow-y-auto pr-1">
                    <For each={props.recentWindows}>
                      {(window, index) => {
                        const date = new Date(`${window.queueDate}T12:00:00`);
                        const isLatestQueue = () => index() === 0;
                        const isSelected = () =>
                          sameQueueDestination(
                            props.selectedWindow ?? undefined,
                            window
                          );
                        const duplicates = () =>
                          windowsByDate().get(window.queueDate) ?? [];
                        return (
                          <button
                            type="button"
                            data-testid={
                              isLatestQueue()
                                ? "queue-latest-option"
                                : undefined
                            }
                            aria-current={isSelected() ? "true" : undefined}
                            onClick={() =>
                              void execute(() =>
                                isLatestQueue() && props.onSelectLatestQueue
                                  ? props.onSelectLatestQueue(
                                      window.windowStartUtc
                                    )
                                  : props.onSelectDate(
                                      date,
                                      window.windowStartUtc
                                    )
                              )
                            }
                            class="w-full text-left px-4 py-3 rounded-md border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700 text-sm"
                            classList={{
                              "bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-700":
                                isSelected(),
                            }}
                          >
                            <div class="flex items-center justify-between gap-3">
                              <div class="font-medium text-gray-900 dark:text-gray-100">
                                {isLatestQueue()
                                  ? "Most Recent Queue"
                                  : formatQueueHeading(date)}
                              </div>
                              <Show when={isSelected()}>
                                <span class="text-[11px] font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-300">
                                  Current Queue
                                </span>
                              </Show>
                            </div>
                            <div class="text-xs text-gray-500 dark:text-gray-400">
                              {date.toLocaleDateString(undefined, {
                                dateStyle: "long",
                              })}
                              <Show
                                when={
                                  duplicates().length > 1 ||
                                  window.queueTimeZone !== props.deviceZone
                                }
                              >
                                {" "}
                                · {window.queueTimeZone ?? "timezone unknown"}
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
                                <Show when={ambiguousCreation(window)}>
                                  {" "}
                                  ·{" "}
                                  {normalizePracticeTimestamp(
                                    window.windowStartUtc
                                  )}
                                </Show>
                              </Show>
                            </div>
                          </button>
                        );
                      }}
                    </For>

                    <Show when={props.hasMoreRecentQueues}>
                      <button
                        type="button"
                        data-testid="queue-history-load-more"
                        onClick={() => void handleLoadMoreRecentQueues()}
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

              <section class="space-y-2 border-t border-border pt-3">
                <p class="text-sm">
                  Today is{" "}
                  {today().toLocaleDateString(undefined, { dateStyle: "full" })}{" "}
                  ({props.deviceZone}).
                </p>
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
                    {props.todayWindow
                      ? `Open the saved queue for ${describeQueue(props.todayWindow)} with its existing tunes.`
                      : "A new queue selects tunes using their schedules and your practice goals."}
                  </p>
                  <Button
                    variant="outline"
                    class="min-h-11"
                    data-testid="practice-start-queue"
                    disabled={busy() || !!props.startUnavailableReason}
                    aria-busy={busy()}
                    onClick={(e) => start(e.currentTarget)}
                  >
                    {startLabel()}
                  </Button>
                </Show>
                <Show when={props.startUnavailableReason}>
                  <p class="text-sm">{props.startUnavailableReason}</p>
                </Show>
                <details class="text-sm">
                  <summary class="min-h-11 cursor-pointer content-center">
                    Looking for a Tune You Rated Again?
                  </summary>
                  <p>
                    A tune rated Again may come due later. To play it now, open
                    its original queue, turn on Show Submitted and choose
                    Practice Again on the tune.
                  </p>
                </details>
                <Show when={!busy() && props.getSaveRecovery?.()}>
                  {(retry) => (
                    <div>
                      <p class="text-sm">
                        Queue changes are waiting to be saved to this device.
                      </p>
                      <Button
                        variant="outline"
                        class="min-h-11"
                        onClick={() =>
                          void execute(retry(), keepOpenOnSaveRetry)
                        }
                      >
                        Retry Saving
                      </Button>
                    </div>
                  )}
                </Show>
                <Show when={error()}>
                  <p role="alert" class="text-sm text-destructive">
                    {error()}
                  </p>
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

            <AlertDialog
              open={!!confirmation()}
              onOpenChange={(open) => {
                if (!open && !busy()) setConfirmation(undefined);
              }}
            >
              <AlertDialogContent
                role="alertdialog"
                class="max-w-[min(28rem,calc(100vw-2rem))]"
                onPointerDownOutside={(e) => e.preventDefault()}
                onCloseAutoFocus={(e) => {
                  e.preventDefault();
                  if (props.isOpen) actionOpener?.focus();
                }}
              >
                <AlertDialogTitle>{confirmation()?.title}</AlertDialogTitle>
                <AlertDialogDescription>
                  {confirmation()?.message}
                </AlertDialogDescription>
                <div class="flex flex-wrap justify-end gap-2">
                  <Button
                    variant="outline"
                    class="min-h-11"
                    disabled={busy()}
                    onClick={() => setConfirmation(undefined)}
                  >
                    Cancel
                  </Button>
                  <Button
                    class="min-h-11"
                    disabled={busy()}
                    onClick={() => {
                      const action = confirmation();
                      if (action)
                        void execute(action.proceed, action.keepPickerOpen);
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
              class="absolute bottom-0 right-0 z-10 flex h-12 w-12 touch-none items-end justify-end rounded-tl-md pr-2 pb-2 text-gray-400 transition-colors hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300 sm:h-8 sm:w-8 sm:pr-1.5 sm:pb-1.5"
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
