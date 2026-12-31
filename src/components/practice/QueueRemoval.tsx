/** Review exact displayed queue entries and discard only confirmed performance drafts. */
import { Minus, X } from "lucide-solid";
import { createMemo, createSignal, For, Show } from "solid-js";
import { toast } from "solid-sonner";
import { useAuth } from "../../lib/auth/AuthContext";
import { GoalQueuePersistenceError } from "../../lib/goals/queue";
import {
  hasPendingGoalQueueSave,
  retryGoalQueueSave,
  runGoalQueueCommand,
} from "../../lib/goals/queue-commands";
import { reviewEntryRemoval } from "../../lib/goals/queue-deletion";
import type { QueueWindow } from "../../lib/utils/practice-day";
import type { ITuneOverview } from "../grids/types";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";

export interface RemovalQueue {
  repertoireId: string;
  label: string;
  window: QueueWindow;
  rows: ITuneOverview[];
  removed: (ids: string[]) => void;
}
export interface RemovalScope {
  queues: RemovalQueue[];
  blocked?: string;
  capture: () => () => boolean;
  pending: (busy: boolean) => void;
  refresh: () => void;
}
export function QueueRemoval(props: {
  scope: RemovalScope;
  userId: string;
  selected: ITuneOverview[];
  clear: () => void;
}) {
  const { localDb } = useAuth();
  const [target, setTarget] = createSignal("");
  const [problem, setProblem] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  let cancelButton: HTMLButtonElement | undefined;
  const [confirmation, setConfirmation] = createSignal<{
    message: string;
    proceed: () => Promise<void>;
  }>();
  const selection = createMemo(
    () => new Map(props.selected.map((row) => [row.id, row]))
  );
  const groups = createMemo(() =>
    props.scope.queues
      .map((queue) => {
        const rows = queue.rows.filter((row) => {
          const active = selection().get(row.id);
          if (!active) return false;
          return target()
            ? target() === "all" || target() === queue.repertoireId
            : active.repertoire_id === queue.repertoireId;
        });
        return { queue, rows };
      })
      .filter((group) => group.rows.length)
  );
  const count = () => groups().reduce((n, g) => n + g.rows.length, 0);
  function review() {
    const db = localDb(),
      userId = props.userId;
    if (!db || busy() || props.scope.blocked || !count()) return;
    setProblem("");
    const owns = props.scope.capture();
    const current = () => owns() && db === localDb() && userId === props.userId;
    try {
      const reviews = groups().map(({ queue, rows }) => {
        const ids = rows.map((row) => {
          if (!row.queue_entry_id)
            throw new Error("Reload the queue before removing these tunes.");
          return row.queue_entry_id;
        });
        const { action, ratings } = reviewEntryRemoval(
          db,
          userId,
          queue.repertoireId,
          queue.window,
          ids
        );
        return { queue, rows, action, ratings };
      });
      const lost = reviews.flatMap(({ queue, rows, ratings }) =>
        rows
          .filter((r) => ratings.includes(r.queue_entry_id ?? ""))
          .map((r) => `${r.title} (${queue.label})`)
      );
      const total = count();
      const proceed = async () => {
        if (!current()) {
          setConfirmation(undefined);
          setProblem(
            "The selection changed. Review the queue before removing tunes."
          );
          return;
        }
        if (busy() || props.scope.blocked) return;
        setConfirmation(undefined);
        setBusy(true);
        props.scope.pending(true);
        let done = 0;
        try {
          for (const { queue, rows, action } of reviews) {
            try {
              await runGoalQueueCommand(
                db,
                {
                  userId,
                  repertoireId: queue.repertoireId,
                  window: queue.window,
                  practiceDate: new Date(),
                },
                action,
                current
              );
            } catch (error) {
              // The SQLite transaction already ran. Drop its optimistic choices
              // even when the pending receipt still needs to reach IndexedDB.
              if (error instanceof GoalQueuePersistenceError && current())
                queue.removed(rows.map((row) => row.id));
              throw error;
            }
            if (!current()) return;
            queue.removed(rows.map((row) => row.id));
            done += rows.length;
          }
          props.clear();
          toast.success(
            `Removed ${done} ${done === 1 ? "entry" : "entries"}. Repertoire, pins and history kept.`
          );
        } catch (error) {
          if (current())
            setProblem(
              `${done} of ${total} removed. ${error instanceof Error ? error.message : "Review the queue and retry."}`
            );
        } finally {
          setBusy(false);
          props.scope.pending(false);
          if (current() && !needsSave()) props.scope.refresh();
        }
      };
      if (lost.length || props.scope.queues.length > 1) {
        const summary = reviews
          .map(({ queue, rows }) => `${queue.label} (${rows.length})`)
          .join(", ");
        const warning = lost.length
          ? `Discard unsubmitted ratings for ${lost.join(", ")}? `
          : "";
        setConfirmation({
          message: `${summary}. ${warning}Repertoire membership, pins, notes, history and schedules stay unchanged.`,
          proceed,
        });
      } else void proceed();
    } catch (error) {
      setProblem(
        error instanceof Error ? error.message : "Review the queue and retry."
      );
    }
  }
  function needsSave() {
    const db = localDb();
    return db && hasPendingGoalQueueSave(db, props.userId);
  }
  async function retry() {
    const db = localDb(),
      owner = props.userId;
    if (!db) return;
    setBusy(true);
    try {
      await retryGoalQueueSave(
        db,
        owner,
        () => db === localDb() && owner === props.userId
      );
      setProblem("");
      props.scope.refresh();
    } catch {
      setProblem("Could not save to this device. Retry saving.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Show when={props.selected.length}>
        <div class="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1 text-sm">
          <output>{props.selected.length} selected</output>
          <Show when={props.scope.queues.length > 1}>
            <label>
              Remove From{" "}
              <select
                class="min-h-11 rounded-md border bg-background"
                value={target()}
                onChange={(e) => setTarget(e.currentTarget.value)}
              >
                <option value="">Active instrument per row</option>
                <option value="all">All selected queues</option>
                <For each={props.scope.queues}>
                  {(q) => <option value={q.repertoireId}>{q.label}</option>}
                </For>
              </select>
            </label>
          </Show>
          <Button
            variant="ghost"
            class="min-h-11"
            data-testid="practice-remove"
            disabled={busy() || !!props.scope.blocked || !count()}
            onClick={review}
          >
            <Minus class="size-4" />
            Remove from Practice Queue ({count()})
          </Button>
          <Button
            variant="ghost"
            class="min-h-11"
            disabled={busy()}
            onClick={props.clear}
          >
            Clear Selection
          </Button>
          <span>
            {props.scope.blocked ||
              (!count() && "No selected entries in this queue.")}
          </span>
        </div>
      </Show>
      <Show when={problem()}>
        <div role="alert" class="px-3 text-sm">
          {problem()}{" "}
          <Show when={needsSave()}>
            <Button variant="outline" disabled={busy()} onClick={retry}>
              Retry Saving
            </Button>
          </Show>
        </div>
      </Show>
      <AlertDialog
        open={!!confirmation()}
        onOpenChange={(open) => {
          if (!open) setConfirmation(undefined);
        }}
      >
        <AlertDialogContent
          role="alertdialog"
          class="max-w-[min(28rem,calc(100vw-2rem))] gap-3 p-4"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancelButton?.focus({ preventScroll: true });
          }}
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <div class="flex items-start justify-between gap-2">
            <AlertDialogTitle class="pt-2">
              Remove from Practice Queue?
            </AlertDialogTitle>
            <Button
              variant="ghost"
              size="icon"
              class="size-11 shrink-0"
              aria-label="Close Confirmation"
              onClick={() => setConfirmation(undefined)}
            >
              <X size={18} aria-hidden="true" />
            </Button>
          </div>
          <AlertDialogDescription>
            {confirmation()?.message}
          </AlertDialogDescription>
          <div class="flex flex-wrap justify-end gap-2">
            <Button
              ref={cancelButton}
              class="min-h-11"
              variant="outline"
              onClick={() => setConfirmation(undefined)}
            >
              Cancel
            </Button>
            <Button
              class="min-h-11"
              variant="destructive-ghost"
              disabled={!!props.scope.blocked}
              onClick={() => void confirmation()?.proceed()}
            >
              Remove from Practice Queue
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
