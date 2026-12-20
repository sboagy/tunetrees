/**
 * Tunes Grid Repertoire Component (wrapper)
 *
 * Refactored to use the shared <TunesGrid> component for table, virtualization,
 * scroll persistence, resizing, and column reordering. Wrapper handles data
 * fetching, client-side filtering, selection summary, and row click behavior.
 */

import {
  type Component,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  Show,
} from "solid-js";
import { useAuth } from "../../lib/auth/AuthContext";
import { useCurrentRepertoire } from "../../lib/context/CurrentRepertoireContext";
import { useCurrentTune } from "../../lib/context/CurrentTuneContext";
import { useCurrentTuneSet } from "../../lib/context/CurrentTuneSetContext";
import { getRepertoireTunesStaged } from "../../lib/db/queries/repertoires";
import {
  getBatchedTuneSetItemRefs,
  getVisibleTuneSets,
} from "../../lib/db/queries/tune-sets";
import { getGoals } from "../../lib/db/queries/user-settings";
import { getViewColumnDescriptions } from "../../lib/db/queries/view-column-meta";
import * as schema from "../../lib/db/schema";
import { filterRowsBySelectedTuneIds } from "../../lib/tune-sets/filter";
import { PracticePin } from "../practice/PracticePin";
import { RhythmDialog } from "../rhythm/RhythmDialog";
import { GridStatusMessage } from "./GridStatusMessage";
import {
  buildMixedTuneGridRows,
  canSelectMixedTuneGridRow,
  getMixedTuneGridRowId,
  getMixedTuneGridSubRows,
  type IMixedTuneGridRow,
  type ITuneSetGridSource,
  isTuneSetGridRow,
} from "./grouped-grid-rows";
import { TunesGrid } from "./TunesGrid";
import type { Table, VisibilityState } from "./tanstack-table";
import type { IGridBaseProps, ITuneOverview } from "./types";

interface ITunesGridRepertoireProps extends IGridBaseProps {
  groupTuneSets?: boolean;
}

export const TunesGridRepertoire: Component<ITunesGridRepertoireProps> = (
  props
) => {
  const {
    localDb,
    repertoireListChanged,
    remoteSyncDownCompletionVersion,
    catalogListChanged,
    initialSyncComplete,
    user,
  } = useAuth();
  const { currentRepertoireId } = useCurrentRepertoire();
  const { tuneSetListChanged } = useCurrentTuneSet();
  const { currentTuneId, setCurrentTuneId } = useCurrentTune();
  const groupTuneSetsEnabled = createMemo(() => props.groupTuneSets !== false);

  // Column visibility shared with parent; TunesGrid also persists internally
  const [columnVisibility, setColumnVisibility] = createSignal<VisibilityState>(
    props.columnVisibility || {}
  );

  createEffect(() => {
    props.onColumnVisibilityChange?.(columnVisibility());
  });

  // Fetch tunes for current repertoire (practice_list_staged view)
  const [repertoireTunesData] = createResource(
    () => {
      const db = localDb();
      const userId = user()?.id;
      const repertoireId = currentRepertoireId();
      const version = repertoireListChanged(); // Refetch when repertoire changes
      const syncComplete = initialSyncComplete();
      if (!syncComplete) return null;
      return db && userId && repertoireId
        ? { db, userId, repertoireId, version }
        : null;
    },
    async (params) => {
      if (!params) return [];
      return await getRepertoireTunesStaged(
        params.db,
        params.repertoireId,
        params.userId
      );
    }
  );

  // Fetch genres for name→id mapping
  const [allGenres] = createResource(
    () => {
      const db = localDb();
      const version = catalogListChanged(); // Refetch when catalog changes (genres are catalog data)
      return db ? { db, version } : null;
    },
    async (params) => {
      if (!params) return [];
      return params.db.select().from(schema.genre).all();
    }
  );

  // Goals: reload after local settings changes or synchronized updates for the GoalBadge dropdown.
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

  const [tuneSetGroupsData] = createResource(
    () => {
      if (!groupTuneSetsEnabled()) return null;

      const db = localDb();
      const userId = user()?.id;
      const version = tuneSetListChanged();
      const syncComplete = initialSyncComplete();
      if (!syncComplete) return null;
      return db && userId ? { db, userId, version } : null;
    },
    async (params): Promise<ITuneSetGridSource[]> => {
      if (!params) return [];

      const visibleSets = await getVisibleTuneSets(params.db, params.userId, {
        setKind: "practice_set",
      });

      if (visibleSets.length === 0) return [];

      // Fetch all items for visible sets in a single batched query (no per-set
      // access checks or per-item tune hydration — this grid only needs
      // tuneRef + position to build the hierarchy).
      const setIds = visibleSets.map((set) => set.id);
      const allItems = await getBatchedTuneSetItemRefs(params.db, setIds);

      const itemsBySetId = new Map<
        string,
        { tuneRef: string; position: number }[]
      >();
      for (const item of allItems) {
        const bucket = itemsBySetId.get(item.tuneSetRef) ?? [];
        bucket.push({ tuneRef: item.tuneRef, position: item.position });
        itemsBySetId.set(item.tuneSetRef, bucket);
      }

      return visibleSets.map((set) => ({
        id: set.id,
        name: set.name,
        description: set.description,
        items: itemsBySetId.get(set.id) ?? [],
      }));
    }
  );

  // The view already returns ITuneOverview rows
  const tunes = createMemo<ITuneOverview[]>(
    () => repertoireTunesData.latest ?? repertoireTunesData() ?? []
  );

  // Client-side filter for leaf tunes. Search is applied after grouping so a
  // matching child tune can keep its parent set visible and expanded.
  const candidateTunes = createMemo<ITuneOverview[]>(() => {
    const base = filterRowsBySelectedTuneIds(tunes(), props.selectedTuneIds);
    const types = props.selectedTypes || [];
    const modes = props.selectedModes || [];
    const genreNames = props.selectedGenreNames || [];
    const all = allGenres() || [];

    const genreById = new Map<string, string>();
    for (const g of all) {
      if (g.id && g.name) genreById.set(g.id, g.name);
    }

    return base.filter((t): boolean => {
      if (types.length > 0 && t.type && !types.includes(t.type)) return false;
      if (modes.length > 0 && t.mode && !modes.includes(t.mode)) return false;
      if (genreNames.length > 0 && t.genre) {
        const tuneGenreName = genreById.get(t.genre) ?? t.genre;
        if (!genreNames.includes(tuneGenreName)) return false;
      }
      return true;
    });
  });

  const mixedRowsResult = createMemo(() =>
    buildMixedTuneGridRows(
      candidateTunes(),
      groupTuneSetsEnabled()
        ? (tuneSetGroupsData.latest ?? tuneSetGroupsData() ?? [])
        : [],
      { searchQuery: props.searchQuery }
    )
  );

  const gridRows = createMemo<IMixedTuneGridRow[]>(
    () => mixedRowsResult().rows
  );

  const defaultExpandedRowIds = createMemo(() =>
    gridRows()
      .filter((row) => isTuneSetGridRow(row))
      .map((row) => row.rowId)
  );

  const visibleTuneCount = createMemo(() => {
    const tuneIds = new Set<string>();

    const collect = (rows: IMixedTuneGridRow[]) => {
      for (const row of rows) {
        if (isTuneSetGridRow(row)) {
          collect(row.subRows ?? []);
          continue;
        }
        tuneIds.add(String(row.id));
      }
    };

    collect(gridRows());
    return tuneIds.size;
  });

  // Row click: single selects, double opens editor
  const handleRowClick = (row: IMixedTuneGridRow): void => {
    if (isTuneSetGridRow(row)) return;
    setCurrentTuneId(String(row.id));
  };

  const handleRowDoubleClick = (row: IMixedTuneGridRow): void => {
    if (isTuneSetGridRow(row)) return;
    // Double click: open tune editor via callback
    props.onTuneSelect?.(row);
  };

  // Selection summary from inner grid
  const [selectedCount, setSelectedCount] = createSignal<number>(0);
  let innerTable: Pick<
    Table<IMixedTuneGridRow>,
    "toggleAllRowsSelected"
  > | null = null;

  // Rhythm dialog state
  const [rhythmDialog, setRhythmDialog] = createSignal<{
    tuneId: string;
    tuneTypeName: string;
    genreId: string | null;
    genreName: string | null;
    structure: string | null;
  } | null>(null);

  // Debug: Log selectedCount changes
  createEffect(() => {
    console.log(
      `[TunesGridRepertoire] selectedCount signal changed to: ${selectedCount()}`
    );
  });

  const loadError = createMemo(
    () =>
      repertoireTunesData.error ??
      (groupTuneSetsEnabled() ? tuneSetGroupsData.error : undefined)
  );
  const isInitialLoading = createMemo(
    () =>
      (repertoireTunesData.loading && repertoireTunesData.latest == null) ||
      (tuneSetGroupsData.loading && tuneSetGroupsData.latest == null)
  );
  const hasTunes = createMemo(() => gridRows().length > 0);

  const [columnDescriptions] = createResource(
    () => {
      const db = localDb();
      return db ? { db } : null;
    },
    async (params) => {
      if (!params) return {};
      return await getViewColumnDescriptions(params.db, "practice_list_staged");
    }
  );

  return (
    <div class="h-full flex flex-col">
      {/* Error */}
      <Show when={!!loadError()}>
        <GridStatusMessage
          variant="error"
          title="Unable to load repertoire"
          description="There was a problem loading your repertoire tunes."
          hint="Refresh the page. If this keeps happening, open the Sync menu and run Force Full Sync Down."
          error={loadError()}
        />
      </Show>

      {/* Loading */}
      <Show when={!loadError() && isInitialLoading()}>
        <GridStatusMessage
          variant="loading"
          title="Loading repertoire..."
          description="Syncing your repertoire tunes."
        />
      </Show>

      {/* Grid */}
      <Show when={!loadError() && !isInitialLoading() && hasTunes()}>
        <div class="flex-1 overflow-hidden">
          <TunesGrid
            tablePurpose="repertoire"
            userId={props.userId}
            repertoireId={currentRepertoireId() || undefined}
            isLoading={
              repertoireTunesData.loading ||
              (groupTuneSetsEnabled() && tuneSetGroupsData.loading)
            }
            data={gridRows()}
            columnDescriptions={columnDescriptions()}
            currentRowId={currentTuneId() || undefined}
            enableColumnReorder={true}
            onRowClick={handleRowClick}
            onRowDoubleClick={handleRowDoubleClick}
            canSelectRow={canSelectMixedTuneGridRow}
            getRowId={getMixedTuneGridRowId}
            getSubRows={getMixedTuneGridSubRows}
            defaultExpandedRowIds={defaultExpandedRowIds()}
            autoExpandedRowIds={
              props.searchQuery?.trim()
                ? mixedRowsResult().autoExpandedRowIds
                : undefined
            }
            hierarchyColumnId="title"
            columnVisibility={columnVisibility()}
            onColumnVisibilityChange={setColumnVisibility}
            cellCallbacks={{
              renderPin: (id, title) => (
                <PracticePin
                  userId={props.userId}
                  repertoireId={currentRepertoireId()!}
                  tuneId={id}
                  title={title}
                />
              ),
              onRecallEvalChange: props.onRecallEvalChange,
              onGoalChange: props.onGoalChange,
              onScheduledChange: props.onScheduledChange,
              goals: () => goalsData() ?? [],
              onTypeBadgeClick: (params) => setRhythmDialog(params),
            }}
            onSelectionChange={(count) => {
              console.log(
                `[TunesGridRepertoire] onSelectionChange called with count: ${count}`
              );
              setSelectedCount(count);
              props.onSelectionChange?.(count);
            }}
            onTableReady={(tbl) => {
              innerTable = tbl;
              props.onTableReady?.(tbl);
            }}
          />
        </div>
      </Show>

      {/* Empty state */}
      <Show when={!loadError() && !isInitialLoading() && !hasTunes()}>
        <GridStatusMessage
          variant="empty"
          title="No tunes in repertoire"
          description={
            tunes().length > 0
              ? "No tunes match your filters"
              : "Add tunes to your repertoire from the Catalog tab"
          }
        />
      </Show>

      {/* Footer with tune count and selection info - Always visible */}
      <div class="border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 px-4 py-2 flex-shrink-0">
        <div class="flex items-center justify-between text-sm text-gray-600 dark:text-gray-400">
          <span>
            {visibleTuneCount()} {visibleTuneCount() === 1 ? "tune" : "tunes"}{" "}
            in repertoire
          </span>
          <Show when={selectedCount() > 0}>
            <span class="text-blue-700 dark:text-blue-300">
              {selectedCount()} {selectedCount() === 1 ? "tune" : "tunes"}{" "}
              selected
              <button
                type="button"
                class="ml-2 text-blue-600 dark:text-blue-400 hover:underline"
                onClick={() => innerTable?.toggleAllRowsSelected(false)}
              >
                Clear selection
              </button>
            </span>
          </Show>
        </div>
      </div>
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
