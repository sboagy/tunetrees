/**
 * Queue Date Selector Component
 *
 * Modal for selecting practice queue date with options:
 * - Most recent queue
 * - Recent queue history
 * - Custom Date picker
 * - Reset today's queue
 *
 * @module components/practice/QueueDateSelector
 */

import { Dialog } from "@kobalte/core/dialog";
import { Grip, X } from "lucide-solid";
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
} from "../../lib/services/practice-queue";
import { getPracticeDate } from "../../lib/utils/practice-date";
import { normalizePracticeTimestamp } from "../../lib/utils/practice-history";

export interface QueueDateSelectorProps {
  isOpen: boolean;
  recentWindows: ActiveQueueWindowSummary[];
  selectedWindow?: ActiveQueueWindowSummary | null;
  destination?: ActiveQueueWindowSummary;
  today?: Date;
  deviceZone?: string;
  onStart: () => Promise<void>;
  starting?: boolean;
  startUnavailableReason?: string;
  hasMoreRecentQueues: boolean;
  onSelectDate: (date: Date, exact?: string) => void;
  onSelectLatestQueue?: () => void | Promise<void>;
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
      props.onSelectDate(date);
      props.onClose();
    }
  };

  const handleReset = async () => {
    if (
      confirm(
        `Refresh the ${props.destination?.queueDate} queue (${props.destination?.queueTimeZone ?? "timezone unknown"})? Completed practice and drafts will be preserved.`
      )
    ) {
      await props.onReset();
      props.onClose();
    }
  };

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
      onOpenChange={(open) => !open && props.onClose()}
    >
      <Dialog.Portal>
        <div class="fixed inset-0 flex items-center justify-center z-[100] pointer-events-none">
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
            class="relative mx-4 flex flex-col overflow-hidden rounded-lg bg-white shadow-xl dark:bg-gray-800 pointer-events-auto"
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
                onClick={props.onClose}
                onPointerDown={(e) => e.stopPropagation()}
                class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
                aria-label="Close dialog"
              >
                <X size={20} />
              </button>
            </div>

            {/* Content */}
            <div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
              <Dialog.Description class="text-sm text-gray-600 dark:text-gray-400 mb-4">
                Open a saved queue by its practice date. New Practice Queue
                reopens today’s saved queue in its original timezone. A new
                queue uses your device’s timezone.
              </Dialog.Description>

              <Show
                when={props.recentWindows.length > 0}
                fallback={
                  <div class="rounded-md border border-dashed border-gray-300 px-4 py-3 text-sm text-gray-500 dark:border-gray-600 dark:text-gray-400">
                    No recent queues available yet.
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
                          props.selectedWindow?.windowStartUtc ===
                          window.windowStartUtc;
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
                            onClick={() => {
                              if (isLatestQueue() && props.onSelectLatestQueue)
                                void props.onSelectLatestQueue();
                              else
                                props.onSelectDate(date, window.windowStartUtc);
                              props.onClose();
                            }}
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
                                  Selected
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
                              <Show when={duplicates().length > 1}>
                                {" "}
                                ·{" "}
                                {defaultQueueForDate(
                                  duplicates(),
                                  window.queueDate
                                ) === window
                                  ? "Default · "
                                  : ""}
                                {new Date(
                                  normalizePracticeTimestamp(window.createdAt)
                                ).toLocaleString()}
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
                      class="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={handleCustomDate}
                    disabled={!customDate()}
                    class="px-4 py-2 bg-blue-600 text-white rounded-md text-sm hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed dark:disabled:bg-gray-600"
                  >
                    Go
                  </button>
                </div>
              </div>

              <Show when={props.selectedWindow}>
                {(w) => (
                  <p class="text-sm">
                    This queue was created in{" "}
                    {w().queueTimeZone ?? "an unknown timezone"}.
                  </p>
                )}
              </Show>
              <button
                type="button"
                disabled={!!props.startUnavailableReason || props.starting}
                aria-busy={props.starting}
                class="rounded-md border px-4 py-2 text-sm"
                onClick={async () => {
                  if (props.startUnavailableReason || props.starting) return;
                  await props.onStart();
                  props.onClose();
                }}
              >
                New Practice Queue
              </button>
              <Show when={!props.starting && props.startUnavailableReason}>
                <p class="text-sm text-muted-foreground">
                  {props.startUnavailableReason}
                </p>
              </Show>
              <div class="pt-2 border-t border-gray-200 dark:border-gray-700">
                <button
                  type="button"
                  onClick={() => void handleReset()}
                  disabled={!props.destination}
                  data-testid="queue-refresh-today"
                  class="w-full text-left px-4 py-2 rounded-md text-sm text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 disabled:text-gray-400 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                >
                  <div class="font-medium">Refresh Queue</div>
                  <div class="text-xs opacity-75">
                    <Show
                      when={
                        props.destination &&
                        props.destination.windowStartUtc !==
                          props.selectedWindow?.windowStartUtc
                      }
                    >
                      Refresh the default queue (
                      {props.destination?.queueTimeZone ?? "timezone unknown"}).{" "}
                    </Show>
                    Keep completed practice and drafts.
                  </div>
                </button>
              </div>
            </div>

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
