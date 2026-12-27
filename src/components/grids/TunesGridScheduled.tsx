/**
 * Tunes Grid Scheduled Component (wrapper)
 *
 * Receives pre-fetched and filtered practice list data from parent.
 * Wrapper handles:
 * - Evaluation state staging and callbacks
 * - Data transformation for grid display
 * - Selection, removal, pins, instrument controls and the stats footer
 */

import {
  type Component,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  Show,
} from "solid-js";
import { toast } from "solid-sonner";
import { useAuth } from "../../lib/auth/AuthContext";
import { useCurrentTune } from "../../lib/context/CurrentTuneContext";
import { getGoals } from "../../lib/db/queries/user-settings";
import { getViewColumnDescriptions } from "../../lib/db/queries/view-column-meta";
import { useSidebarResize } from "../layout/SidebarResizeContext";
import { PracticePin } from "../practice/PracticePin";
import { QueueRemoval, type RemovalScope } from "../practice/QueueRemoval";
import { RhythmDialog } from "../rhythm/RhythmDialog";
import { GridStatusMessage } from "./GridStatusMessage";
import { TunesGrid } from "./TunesGrid";
import type { Table, VisibilityState } from "./tanstack-table";
import type {
  ICellEditorCallbacks,
  IGridBaseProps,
  ITuneOverview,
} from "./types";

// Sync re-reads the flat SQLite view even when none of these rows changed.
// Replacing TanStack's data in that case remounts focused cells and their menus.
function samePracticeRows<T extends object>(previous: T[], next: T[]) {
  return (
    previous.length === next.length &&
    previous.every((row, index) => {
      const other = next[index];
      const keys = Object.keys(row) as (keyof T)[];
      return (
        keys.length === Object.keys(other).length &&
        keys.every(
          (key) => Object.hasOwn(other, key) && Object.is(row[key], other[key])
        )
      );
    })
  );
}

export const TunesGridScheduled: Component<
  IGridBaseProps &
    Pick<ICellEditorCallbacks, "renderInstruments"> & {
      removal?: RemovalScope;
      selectionScope?: string;
      progress?: string;
      activeRepertoire?: (id: string) => string;
    } & Required<Pick<IGridBaseProps, "getEvaluationModel">>
> = (props) => {
  // No direct staging here; parent handles DB side-effects.
  const { localDb, repertoireListChanged, remoteSyncDownCompletionVersion } =
    useAuth();
  const [grid, setGrid] = createSignal<Table<ITuneOverview>>();
  const selected = createMemo(
    () =>
      grid()
        ?.getSelectedRowModel()
        .flatRows.map((r) => r.original) ?? []
  );
  let lastScope: string | undefined;
  createEffect(() => {
    const scope = props.selectionScope;
    if (scope !== lastScope) {
      lastScope = scope;
      if (selected().length)
        toast.info("Selection cleared for the new queue or filter.");
      grid()?.resetRowSelection();
    }
  });
  const { currentTuneId, setCurrentTuneId } = useCurrentTune();

  // When the sidebar is bottom-docked, use the sticky footer as the resize
  // handle so it is easy to find and tap on mobile.
  const { handlers: resizeHandlers } = useSidebarResize();

  // Goals: reload after local settings changes or synchronized updates, used by GoalBadge dropdown in the grid.
  const [goalsData] = createResource(
    () => {
      repertoireListChanged?.();
      remoteSyncDownCompletionVersion?.();
      const db = localDb();
      const uid = props.userId;
      return db && uid ? { db, uid } : null;
    },
    async (params) => {
      if (!params) return [];
      return getGoals(params.db, params.uid);
    }
  );

  // Keep the checkbox column visible for queue membership actions.
  const [columnVisibility, setColumnVisibility] = createSignal<VisibilityState>(
    { select: !!props.removal }
  );
  createEffect(() => {
    props.onColumnVisibilityChange?.(columnVisibility());
  });

  // Use shared evaluations from parent - single source of truth
  const evaluations = () => props.evaluations ?? {};

  // No local evaluation initialization/clear callbacks; parent owns shared state

  // Transform PracticeListStagedWithQueue to match grid expectations
  // Queue provides bucket, order_index, and completed_at
  // NOTE: Filtering by showSubmitted is now done in parent (Index.tsx)
  const tunes = createMemo(
    () => {
      const data = props.practiceListData ?? []; // Pre-filtered and fetched by parent
      const evals = evaluations();

      console.log(
        `[TunesGridScheduled] Transforming ${data.length} tunes for display`
      );

      // Map bucket integer to string for display
      const bucketNames: Record<
        number,
        "Due Today" | "Lapsed" | "New" | "Old Lapsed"
      > = {
        1: "Due Today",
        2: "Lapsed",
        3: "New",
        4: "Old Lapsed",
      };

      const mappedData = data.map((entry) => {
        return {
          ...entry,
          tune_id: entry.id, // PracticeListStagedRow uses 'id' field
          bucket:
            props.renderInstruments && !entry.queue_entry_id
              ? ""
              : bucketNames[entry.bucket] || "Due Today",
          // Override recall_eval with local state if user has made a selection.
          // Otherwise, fall back to DB-staged value from the joined VIEW (table_transient_data).
          recall_eval:
            entry.id in evals ? evals[entry.id] : entry.recall_eval || "",
          // All latest_* fields already provided by VIEW via COALESCE
        };
      });

      return mappedData;
    },
    undefined,
    { equals: samePracticeRows }
  );

  // Preserve recall-eval menu open state across reactive grid refreshes.
  const [openMenus, setOpenMenus] = createSignal<Record<string, boolean>>({});
  const getRecallEvalOpen = (tuneId: string) => !!openMenus()[tuneId];
  const setRecallEvalOpen = (tuneId: string, isOpen: boolean) =>
    setOpenMenus((prev) => ({ ...prev, [tuneId]: isOpen }));

  // Rhythm dialog state
  const [rhythmDialog, setRhythmDialog] = createSignal<{
    tuneId: string;
    tuneTypeName: string;
    genreId: string | null;
    genreName: string | null;
    structure: string | null;
  } | null>(null);

  // Notify parent when tunes change (for flashcard view)
  createEffect(() => {
    if (props.onTunesChange) {
      props.onTunesChange(tunes() as ITuneOverview[]);
    }
  });

  // Callback for recall evaluation changes
  const handleRecallEvalChange = (tuneId: string, evaluation: string) => {
    console.log(`Tune ${tuneId} recall eval changed to: ${evaluation}`);
    // Delegate to parent (centralized logic for optimistic update + staging)
    props.onRecallEvalChange?.(tuneId, evaluation);
  };

  // Parent computes evaluationsCount; no per-child count needed

  // Row click sets current tune and bubbles selection
  const handleRowClick = (row: ReturnType<typeof tunes>[0]) => {
    setCurrentTuneId(row.tune_id);
  };

  const handleRowDoubleClick = (row: ReturnType<typeof tunes>[0]) => {
    // Double click: open tune editor via callback
    props.onTuneSelect?.(row);
  };

  const isLoading = createMemo(() => props.isLoading ?? false);
  const hasTunes = createMemo(() => tunes().length > 0);

  const [columnDescriptions] = createResource(
    () => {
      const db = localDb();
      return db ? { db } : null;
    },
    async (params) => {
      if (!params) return {};
      return await getViewColumnDescriptions(
        params.db,
        "practice_queue_staged"
      );
    }
  );

  // Extract grid status values to avoid nested ternaries (S3358)
  const gridStatusVariant = () => {
    if (isLoading()) return "loading" as const;
    return "success" as const;
  };
  const progress = () =>
    props.progress ??
    `${tunes().length} tune${tunes().length === 1 ? "" : "s"} due`;
  const gridStatusTitle = () => {
    if (isLoading()) return "Loading practice queue...";
    if (props.renderInstruments) return "No Tunes in These Queues";
    return "All Caught Up!";
  };
  const gridStatusDescription = () => {
    if (isLoading()) return "Syncing your scheduled tunes.";
    if (props.renderInstruments)
      return "Choose Add More to include extra tunes.";
    return "No tunes are due for practice right now.";
  };
  // Positive-named computed to avoid negated condition in Show's when prop
  const gridReady = () => !isLoading() && hasTunes();

  return (
    <div class="h-full flex flex-col">
      <Show when={props.removal}>
        {(scope) => (
          <QueueRemoval
            scope={scope()}
            userId={props.userId}
            selected={gridReady() ? selected() : []}
            clear={() => grid()?.resetRowSelection()}
          />
        )}
      </Show>
      {/* Keep positioned row controls below both sticky footer variants. */}
      <div class="isolate min-h-0 flex-1">
        <Show
          when={gridReady()}
          fallback={
            <GridStatusMessage
              variant={gridStatusVariant()}
              title={gridStatusTitle()}
              description={gridStatusDescription()}
            />
          }
        >
          <TunesGrid
            tablePurpose="scheduled"
            userId={props.userId}
            repertoireId={props.repertoireId}
            data={tunes()}
            columnDescriptions={columnDescriptions()}
            currentRowId={currentTuneId() || undefined}
            enableColumnReorder={true}
            enableRowSelection={!!props.removal}
            onRowClick={(row) => handleRowClick(row)}
            onRowDoubleClick={(row) => handleRowDoubleClick(row)}
            columnVisibility={columnVisibility()}
            onColumnVisibilityChange={setColumnVisibility}
            cellCallbacks={{
              renderInstruments: props.renderInstruments,
              renderPin: (id, title) => (
                <PracticePin
                  userId={props.userId}
                  repertoireId={
                    props.activeRepertoire?.(id) ?? props.repertoireId!
                  }
                  title={title}
                  tuneId={id}
                  disabled={!!props.removal?.blocked}
                />
              ),
              onRecallEvalChange: handleRecallEvalChange,
              getEvaluationModel: props.getEvaluationModel,
              onPracticeAgain: props.onPracticeAgain,
              onRetryEvaluation: props.onRetryEvaluation,
              getRecallEvalOpen,
              setRecallEvalOpen,
              onGoalChange: props.onGoalChange,
              onScheduledChange: props.onScheduledChange,
              goals: () => goalsData() ?? [],
              onTypeBadgeClick: (params) => setRhythmDialog(params),
            }}
            onTableReady={(tbl) => {
              setGrid(tbl as unknown as Table<ITuneOverview>);
              props.onTableReady?.(tbl as any);
              props.onTableInstanceChange?.(tbl as any);
            }}
          />
        </Show>
      </div>
      {/* Sticky Footer with Stats.
          When the sidebar is bottom-docked, resizeHandlers() is non-null and
          the entire footer bar doubles as the resize drag handle. A centered
          pill indicator provides a visual affordance. We conditionally render
          a <button> (interactive) vs <div> (static) to satisfy a11y rules. */}
      <Show
        when={resizeHandlers()}
        fallback={
          <div class="sticky bottom-0 z-10 bg-gray-100 dark:bg-gray-800 border-t border-gray-300 dark:border-gray-600 px-4 py-2">
            <div class="flex items-center justify-between text-xs text-gray-600 dark:text-gray-400">
              <span>{progress()}</span>
            </div>
          </div>
        }
      >
        {(handlers) => (
          <button
            type="button"
            class="sticky bottom-0 z-10 w-full text-left bg-gray-100 dark:bg-gray-800 border-t border-gray-300 dark:border-gray-600 px-4 py-2 select-none cursor-row-resize touch-none"
            onMouseDown={(e) => handlers().onMouseDown(e)}
            onTouchStart={(e) => handlers().onTouchStart(e)}
            title="Drag to resize sidebar"
            aria-label="Drag to resize sidebar"
          >
            <div class="flex items-center justify-between text-xs text-gray-600 dark:text-gray-400">
              <span>{progress()}</span>
            </div>
          </button>
        )}
      </Show>
      <RhythmDialog
        open={rhythmDialog() !== null}
        onOpenChange={(open) => {
          if (!open) setRhythmDialog(null);
        }}
        tuneTypeName={rhythmDialog()?.tuneTypeName ?? null}
        tuneId={rhythmDialog()?.tuneId ?? null}
        structure={rhythmDialog()?.structure ?? null}
        genreId={rhythmDialog()?.genreId ?? null}
        genreName={rhythmDialog()?.genreName ?? null}
      />
    </div>
  );
};
