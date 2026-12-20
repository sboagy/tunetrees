/**
 * Repertoire Toolbar Component
 *
 * Toolbar for the Repertoire tab with complete controls.
 * Layout: Add To Review | Filter textbox | Filters | Add Tune | Remove From Repertoire | Columns
 *
 * @module components/repertoire/RepertoireToolbar
 */

import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  EllipsisVertical,
  Minus,
  Plus,
  Search,
} from "lucide-solid";
import type { Component } from "solid-js";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js";
import { toast } from "solid-sonner";
import { createIsMobile } from "@/lib/hooks/useIsMobile";
import { buildDefaultTuneSetName } from "@/lib/tune-sets/name";
import { useAuth } from "../../lib/auth/AuthContext";
import { useCurrentTuneSet } from "../../lib/context/CurrentTuneSetContext";
import { getDb, persistDb } from "../../lib/db/client-sqlite";
import {
  addTunesToRepertoireBulk,
  getUserRepertoires,
  removeTuneFromRepertoire,
} from "../../lib/db/queries/repertoires";
import {
  addTunesToTuneSet,
  createTuneSetFromTunes,
  getPersonalTuneSets,
} from "../../lib/db/queries/tune-sets";
import { practiceInstruments } from "../../lib/goals/combined-queue";
import { runGoalQueueCommand } from "../../lib/goals/queue-commands";
import {
  offerGoalQueueSaveRecovery,
  reportGoalQueueNotices,
} from "../../lib/goals/queue-feedback";
import {
  readPreferredQueue,
  sameQueueDestination,
} from "../../lib/services/practice-queue";
import { getPracticeDate } from "../../lib/utils/practice-date";
import { queueSelectionKey } from "../../lib/utils/queue-date-storage";
import { ColumnVisibilityMenu } from "../catalog/ColumnVisibilityMenu";
import { FilterPanel } from "../catalog/FilterPanel";
import {
  TOOLBAR_BUTTON_BASE,
  TOOLBAR_BUTTON_GROUP_CLASSES,
  TOOLBAR_BUTTON_NEUTRAL_ALT,
  TOOLBAR_BUTTON_PRIMARY,
  TOOLBAR_BUTTON_SUCCESS,
  TOOLBAR_BUTTON_WARNING,
  TOOLBAR_CONTAINER_CLASSES,
  TOOLBAR_ICON_SIZE,
  TOOLBAR_INNER_CLASSES,
  TOOLBAR_SEARCH_CONTAINER,
  TOOLBAR_SEARCH_ICON,
  TOOLBAR_SEARCH_INPUT,
  TOOLBAR_SPACER,
} from "../grids/shared-toolbar-styles";
import type { Table } from "../grids/tanstack-table";
import type { ITuneOverview } from "../grids/types";
import { AddTuneDialog } from "../import/AddTuneDialog";
import { useRegisterMobileControlBar } from "../layout/MobileControlBarContext";
import { GroupAsSetPopover } from "../tune-sets/GroupAsSetPopover";
import { TuneSetManagerDialog } from "../tune-sets/TuneSetManagerDialog";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Switch, SwitchControl, SwitchLabel, SwitchThumb } from "../ui/switch";

export interface RepertoireToolbarProps {
  searchQuery: string;
  onSearchChange: (query: string) => void;
  groupTuneSets: boolean;
  onGroupTuneSetsChange: (groupTuneSets: boolean) => void;
  selectedTypes: string[];
  onTypesChange: (types: string[]) => void;
  selectedModes: string[];
  onModesChange: (modes: string[]) => void;
  selectedGenres: string[];
  onGenresChange: (genres: string[]) => void;
  availableTypes: string[];
  availableModes: string[];
  availableGenres: string[];
  loading?: {
    genres?: boolean;
  };
  selectedRowsCount?: number;
  table?: Table<ITuneOverview>;
  repertoireId?: string;
  filterAnyTuneSet: boolean;
  onAnyTuneSetFilterChange: (enabled: boolean) => void;
  selectedTuneSetIds: string[];
  onTuneSetFilterChange: (tuneSetIds: string[]) => void;
  filterPanelExpanded?: boolean;
  onFilterPanelExpandedChange?: (expanded: boolean) => void;
}

export const RepertoireToolbar: Component<RepertoireToolbarProps> = (props) => {
  const isMobile = createIsMobile();
  const {
    incrementPracticeListStagedChanged,
    practiceListStagedChanged,
    remoteSyncDownCompletionVersion,
    incrementRepertoireListChanged,
    forceSyncUp,
    localDb,
    user,
  } = useAuth();
  const { incrementTuneSetListChanged, tuneSetListChanged } =
    useCurrentTuneSet();
  const [showColumnsDropdown, setShowColumnsDropdown] = createSignal(false);
  const [showAddTuneDialog, setShowAddTuneDialog] = createSignal(false);
  const [showGroupAsSetPopover, setShowGroupAsSetPopover] = createSignal(false);
  const [showTuneSetManagerDialog, setShowTuneSetManagerDialog] =
    createSignal(false);
  const [groupAsSetError, setGroupAsSetError] = createSignal<string | null>(
    null
  );
  const [addingToSetId, setAddingToSetId] = createSignal<string | null>(null);
  const [isSavingGroupAsSet, setIsSavingGroupAsSet] = createSignal(false);
  const [showRemoveConfirm, setShowRemoveConfirm] = createSignal(false);
  const [isAddingToReview, setIsAddingToReview] = createSignal(false);
  const [isRemoving, setIsRemoving] = createSignal(false);
  const [showOverflowMenu, setShowOverflowMenu] = createSignal(false);
  const [pendingDisplayOptionsOpen, setPendingDisplayOptionsOpen] =
    createSignal(false);
  let columnsButtonRef: HTMLButtonElement | undefined;
  let mobileOverflowButtonRef: HTMLButtonElement | undefined;
  createEffect(() => {
    if (!pendingDisplayOptionsOpen() || showOverflowMenu()) {
      return;
    }

    setPendingDisplayOptionsOpen(false);
    queueMicrotask(() => {
      setShowColumnsDropdown(true);
    });
  });
  const hasSelectedRows = () =>
    Boolean(
      props.table && props.selectedRowsCount && props.selectedRowsCount > 0
    );

  const getSelectedFlatRows = () =>
    props.table ? props.table.getSelectedRowModel().flatRows : [];

  const getSelectedTuneIds = () => {
    const seen = new Set<string>();
    const tuneIds: string[] = [];

    for (const row of getSelectedFlatRows()) {
      const tuneId = String(
        (row.original as { tune_id?: string | number; id?: string | number })
          .tune_id ??
          (row.original as { id?: string | number }).id ??
          ""
      );
      if (!tuneId || seen.has(tuneId)) continue;
      seen.add(tuneId);
      tuneIds.push(tuneId);
    }

    return tuneIds;
  };

  const selectedRows = createMemo(() => getSelectedFlatRows());

  const selectedTuneIds = createMemo(() => getSelectedTuneIds());

  const selectedTuneTitles = createMemo(() =>
    selectedRows().map((row) => row.original.title ?? "")
  );

  const [copy, setCopy] = createSignal<{ ids: string[]; owner: string }>();
  const [copyProblem, setCopyProblem] = createSignal("");
  const [copying, setCopying] = createSignal(false);
  const [targets] = createResource(copy, async (selection) => {
    const db = localDb();
    if (!db) return [];
    return practiceInstruments(
      await getUserRepertoires(db, selection.owner)
    ).filter((r) => r.repertoireId !== props.repertoireId);
  });
  function chooseRepertoire() {
    const owner = user()?.id;
    if (!owner) return;
    setShowOverflowMenu(false);
    setCopyProblem("");
    setCopy({ ids: getSelectedTuneIds(), owner });
  }
  async function copyTo(repertoireId: string) {
    const selection = copy(),
      db = localDb();
    if (!selection || copying() || !db || selection.owner !== user()?.id)
      return;
    setCopying(true);
    try {
      const result = await addTunesToRepertoireBulk(
        db,
        repertoireId,
        selection.ids,
        selection.owner
      );
      // Bulk addition persists changes itself. A retry after a disk error
      // may find every tune already present in the in-memory database.
      if (!result.added) await persistDb();
      if (selection.owner !== user()?.id || localDb() !== db) return;
      incrementRepertoireListChanged();
      setCopy(undefined);
      props.table?.resetRowSelection();
      toast.success(
        `${result.added} added. ${result.skipped} already in the repertoire.`
      );
    } catch {
      setCopyProblem(
        "Could not save to the repertoire. Retry the same destination."
      );
    } finally {
      setCopying(false);
    }
  }
  const defaultTuneSetName = createMemo(() =>
    buildDefaultTuneSetName(selectedTuneTitles())
  );

  const [personalTuneSets] = createResource(
    () => {
      const db = localDb();
      const userId = user()?.id;
      const version = tuneSetListChanged();
      return db && userId ? { db, userId, version } : null;
    },
    async (params) => {
      if (!params) return [];
      return getPersonalTuneSets(params.db, params.userId);
    }
  );

  const [selectionVersion, setSelectionVersion] = createSignal(0);
  const invalidateSelection = () =>
    setSelectionVersion((version) => version + 1);
  const onStorage = (event: StorageEvent) => {
    if (
      !event.key ||
      event.key ===
        queueSelectionKey(user()?.id ?? "", props.repertoireId ?? "")
    )
      invalidateSelection();
  };
  globalThis.addEventListener("storage", onStorage);
  onCleanup(() => globalThis.removeEventListener("storage", onStorage));
  const reviewTarget = createMemo(() => {
    const db = localDb(),
      owner = user()?.id,
      rep = props.repertoireId;
    if (!hasSelectedRows() || !db || !owner || !rep) return null;
    practiceListStagedChanged();
    remoteSyncDownCompletionVersion();
    selectionVersion();
    return readPreferredQueue(db, owner, rep);
  });
  const reviewLabel = () => {
    const target = reviewTarget();
    if (!target) return "Add To Review";
    if (!target.destination) return "Start New Queue and Add to Review";
    return `Add to Review · ${target.destination.queueDate} (${target.destination.queueTimeZone ?? "timezone unknown"})`;
  };

  const handleAddToReview = async () => {
    if (isAddingToReview()) return;
    const currentUserId = user()?.id;
    const repertoireId = props.repertoireId;
    const table = props.table;
    if (!table || !repertoireId || !currentUserId) {
      toast.error("No active repertoire selected");
      return;
    }
    const tuneIds = getSelectedTuneIds();
    if (tuneIds.length === 0) return;

    setIsAddingToReview(true);
    try {
      const db = getDb();
      const isCurrent = () =>
        localDb() === db &&
        user()?.id === currentUserId &&
        props.repertoireId === repertoireId;
      if (!isCurrent()) return;
      const { destination: window } = readPreferredQueue(
        db,
        currentUserId,
        repertoireId
      );
      if (!sameQueueDestination(reviewTarget()?.destination, window)) {
        invalidateSelection();
        toast.info(
          "The practice queue changed. Check the destination and select Add to Review again."
        );
        return;
      }
      const result = await runGoalQueueCommand(
        db,
        {
          userId: currentUserId,
          repertoireId,
          practiceDate: getPracticeDate(),
          window,
        },
        { kind: "manual", tuneIds },
        isCurrent
      );
      if (!isCurrent()) return;
      reportGoalQueueNotices(result);
      const added = result.addedTuneIds;
      const alreadyPresent = new Set(tuneIds).size - added.length;
      const messages: string[] = [];
      if (added.length > 0)
        messages.push(
          `Added ${added.length} tune${added.length === 1 ? "" : "s"} to the ${result.window.queueDate} practice queue (${result.window.queueTimeZone ?? "timezone unknown"}).`
        );
      if (alreadyPresent > 0)
        messages.push(
          `${alreadyPresent} tune${alreadyPresent === 1 ? " is" : "s are"} already in this date’s queues.`
        );
      // Local durability and UI updates must not depend on network availability.
      incrementPracticeListStagedChanged();
      table.resetRowSelection();
      toast.success(messages.join(" "));
      if (navigator.onLine) {
        void forceSyncUp().catch((error: unknown) => {
          console.warn("Add to review saved locally; sync will retry", error);
        });
      }
    } catch (error) {
      const db = localDb();
      if (db && user()?.id === currentUserId)
        offerGoalQueueSaveRecovery(
          db,
          currentUserId,
          () => localDb() === db && user()?.id === currentUserId,
          incrementPracticeListStagedChanged
        );
      console.error("Error adding tunes to practice queue:", error);
      toast.error(
        error instanceof Error
          ? error.message
          : "Failed to add tunes to practice queue"
      );
    } finally {
      setIsAddingToReview(false);
    }
  };

  const handleAddTune = () => {
    setShowAddTuneDialog(true);
  };

  const handleOpenGroupAsSet = () => {
    if (!props.table) {
      alert("Table not initialized");
      return;
    }

    const selectedRows = getSelectedFlatRows();
    if (selectedRows.length === 0) {
      alert("No tunes selected. Please select tunes to group as a tune set.");
      return;
    }

    setGroupAsSetError(null);
    setShowGroupAsSetPopover(true);
  };

  const handleCreateGroupAsSet = async (data: {
    name: string;
    description: string;
  }) => {
    if (!props.table) return;

    const currentUserId = user()?.id;
    if (!currentUserId) return;

    try {
      setIsSavingGroupAsSet(true);
      setGroupAsSetError(null);

      const createdSet = await createTuneSetFromTunes(getDb(), currentUserId, {
        name: data.name,
        description: data.description,
        tuneIds: selectedTuneIds(),
      });

      incrementTuneSetListChanged();
      setShowGroupAsSetPopover(false);
      props.table.resetRowSelection();
      await forceSyncUp();
      toast.success(`Created tune set "${createdSet.name}".`, {
        duration: 3000,
      });
    } catch (error) {
      console.error("Error creating grouped tune set:", error);
      setGroupAsSetError(
        error instanceof Error ? error.message : "Failed to create tune set"
      );
    } finally {
      setIsSavingGroupAsSet(false);
    }
  };

  const handleAddSelectionToTuneSet = async (tuneSetId: string) => {
    const db = localDb();
    const currentUserId = user()?.id;
    if (!db || !currentUserId) return;

    try {
      setAddingToSetId(tuneSetId);
      const result = await addTunesToTuneSet(
        db,
        tuneSetId,
        selectedTuneIds(),
        currentUserId
      );

      incrementTuneSetListChanged();
      await forceSyncUp();
      setShowGroupAsSetPopover(false);

      if (result.added > 0 && result.skipped > 0) {
        toast.success(
          `Added ${result.added} tune${result.added === 1 ? "" : "s"}; ${result.skipped} already belonged to that set.`,
          { duration: 3000 }
        );
        return;
      }

      if (result.added > 0) {
        toast.success(
          `Added ${result.added} tune${result.added === 1 ? "" : "s"} to the selected set.`,
          { duration: 3000 }
        );
        return;
      }

      toast("Those tunes are already in that set.", { duration: 2500 });
    } catch (error) {
      console.error("Error adding tunes to existing tune set:", error);
      toast.error(
        error instanceof Error
          ? error.message
          : "Failed to add tunes to existing tune set"
      );
    } finally {
      setAddingToSetId(null);
    }
  };

  const removeSelectedFromRepertoire = async (): Promise<void> => {
    if (!props.table || !props.repertoireId) return;

    const currentUserId = user()?.id;
    if (!currentUserId) return;

    const selectedRows = getSelectedFlatRows();
    if (selectedRows.length === 0) return;

    const tuneIds = getSelectedTuneIds();
    const db = getDb();

    setIsRemoving(true);
    try {
      await Promise.all(
        tuneIds.map((tuneId) =>
          removeTuneFromRepertoire(
            db,
            props.repertoireId!,
            tuneId,
            currentUserId
          )
        )
      );

      await persistDb();
      props.table.resetRowSelection();
      incrementRepertoireListChanged();

      if (navigator.onLine) {
        await forceSyncUp();
      }
    } finally {
      setIsRemoving(false);
    }
  };

  const handleRemoveFromRepertoire = async () => {
    setShowRemoveConfirm(true);
  };

  const handleColumnsToggle = () => {
    setShowColumnsDropdown(!showColumnsDropdown());
  };

  const openDisplayOptions = () => {
    setPendingDisplayOptionsOpen(true);
    setShowOverflowMenu(false);
  };

  const displayOptionsTriggerRef = () =>
    isMobile() ? mobileOverflowButtonRef : columnsButtonRef;

  const mobileMenuItemClasses =
    "flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-sm text-left text-gray-700 transition-colors hover:bg-gray-100 disabled:cursor-not-allowed disabled:opacity-50 dark:text-gray-200 dark:hover:bg-gray-800";

  useRegisterMobileControlBar(() => {
    if (!isMobile()) return undefined;

    return (
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <div class="relative min-w-0 flex-1">
          <Search class={TOOLBAR_SEARCH_ICON} aria-hidden="true" />
          <input
            type="text"
            placeholder="Search tunes..."
            value={props.searchQuery}
            onInput={(e) => props.onSearchChange(e.currentTarget.value)}
            class={`${TOOLBAR_SEARCH_INPUT} h-10 pr-3`}
            data-testid="search-box-panel"
          />
        </div>

        <FilterPanel
          availableTypes={props.availableTypes}
          selectedTypes={props.selectedTypes}
          onTypesChange={props.onTypesChange}
          availableModes={props.availableModes}
          selectedModes={props.selectedModes}
          onModesChange={props.onModesChange}
          availableGenres={props.availableGenres}
          selectedGenres={props.selectedGenres}
          onGenresChange={props.onGenresChange}
          availableRepertoires={[]}
          selectedRepertoireIds={[]}
          onRepertoireIdsChange={() => {}}
          availableTuneSets={(personalTuneSets() ?? []).map((tuneSet) => ({
            id: tuneSet.id,
            name: tuneSet.name,
            tuneCount: tuneSet.tuneCount,
          }))}
          filterAnyTuneSet={props.filterAnyTuneSet}
          onAnyTuneSetChange={props.onAnyTuneSetFilterChange}
          selectedTuneSetIds={props.selectedTuneSetIds}
          onTuneSetChange={props.onTuneSetFilterChange}
          loading={{ ...props.loading, tuneSets: personalTuneSets.loading }}
          hideRepertoireFilter={true}
          isExpanded={props.filterPanelExpanded}
          onExpandedChange={props.onFilterPanelExpandedChange}
        />

        <DropdownMenu
          open={showOverflowMenu()}
          onOpenChange={setShowOverflowMenu}
        >
          <DropdownMenu.Trigger
            ref={mobileOverflowButtonRef}
            type="button"
            data-testid="repertoire-columns-button"
            aria-label="More options"
            class="flex h-10 w-10 flex-none items-center justify-center rounded-md border border-gray-300 bg-white text-gray-700 transition-colors hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
          >
            <EllipsisVertical class="h-4 w-4" />
            <span class="sr-only">More options</span>
          </DropdownMenu.Trigger>

          <DropdownMenu.Portal>
            <DropdownMenu.Content class="z-50 min-w-[16rem] rounded-xl border border-gray-200 bg-white p-1 shadow-lg dark:border-gray-700 dark:bg-gray-900">
              <button
                type="button"
                data-testid="add-to-review-button"
                class={mobileMenuItemClasses}
                disabled={!hasSelectedRows() || isAddingToReview()}
                aria-busy={isAddingToReview()}
                onClick={() => {
                  setShowOverflowMenu(false);
                  void handleAddToReview();
                }}
              >
                <span>{reviewLabel()}</span>
              </button>

              <button
                class={mobileMenuItemClasses}
                type="button"
                disabled={!hasSelectedRows()}
                onClick={chooseRepertoire}
              >
                Add to Another Repertoire
              </button>
              <button
                type="button"
                data-testid="repertoire-add-to-tune-set-button"
                class={mobileMenuItemClasses}
                disabled={!hasSelectedRows()}
                onClick={() => {
                  setShowOverflowMenu(false);
                  handleOpenGroupAsSet();
                }}
              >
                <span>Add to Set</span>
              </button>

              <button
                type="button"
                data-testid="open-tune-set-manager-from-toolbar"
                class={mobileMenuItemClasses}
                onClick={() => {
                  setShowOverflowMenu(false);
                  setShowTuneSetManagerDialog(true);
                }}
              >
                <span>Manage Sets</span>
              </button>

              <button
                type="button"
                data-testid="repertoire-add-tune-button"
                class={mobileMenuItemClasses}
                onClick={() => {
                  setShowOverflowMenu(false);
                  handleAddTune();
                }}
              >
                <span class="flex items-center gap-2">
                  <Plus class="h-4 w-4" />
                  Add Tune
                </span>
              </button>

              <button
                type="button"
                data-testid="repertoire-remove-button"
                class={mobileMenuItemClasses}
                disabled={
                  !props.selectedRowsCount || props.selectedRowsCount === 0
                }
                onClick={() => {
                  setShowOverflowMenu(false);
                  void handleRemoveFromRepertoire();
                }}
              >
                <span>Remove From Repertoire</span>
              </button>

              <div class="my-1 h-px bg-gray-200 dark:bg-gray-700" />

              <div class="rounded-md px-3 py-2">
                <Switch
                  checked={props.groupTuneSets}
                  onChange={props.onGroupTuneSetsChange}
                  data-testid="repertoire-group-sets-switch"
                  class="flex w-full items-center gap-3 text-left text-sm text-gray-700 dark:text-gray-200"
                >
                  <SwitchLabel class="flex-1 cursor-pointer select-none">
                    Show Sets
                  </SwitchLabel>
                  <SwitchControl class="ml-1">
                    <SwitchThumb />
                  </SwitchControl>
                </Switch>
              </div>

              <button
                type="button"
                data-testid="display-options-entry-button"
                class={mobileMenuItemClasses}
                onClick={openDisplayOptions}
              >
                <span>Display Options</span>
                <ChevronRight class="h-4 w-4 text-gray-400 dark:text-gray-500" />
              </button>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu>
      </div>
    );
  });

  return (
    <>
      <Show when={!isMobile()}>
        <div class={TOOLBAR_CONTAINER_CLASSES}>
          <div class={TOOLBAR_INNER_CLASSES}>
            <div class={TOOLBAR_BUTTON_GROUP_CLASSES}>
              <button
                type="button"
                onClick={handleAddToReview}
                title="Add selected tunes to practice review queue"
                class={`${TOOLBAR_BUTTON_BASE} ${TOOLBAR_BUTTON_PRIMARY}`}
                data-testid="add-to-review-button"
                disabled={!hasSelectedRows() || isAddingToReview()}
                aria-busy={isAddingToReview()}
              >
                <Plus class={TOOLBAR_ICON_SIZE} aria-hidden="true" />
                <span>{reviewLabel()}</span>
              </button>

              <Show when={hasSelectedRows()}>
                <Button variant="outline" onClick={chooseRepertoire}>
                  Add to Another Repertoire ({selectedTuneIds().length})
                </Button>
              </Show>
              <div class={TOOLBAR_SEARCH_CONTAINER}>
                <Search class={TOOLBAR_SEARCH_ICON} aria-hidden="true" />
                <input
                  type="text"
                  placeholder="Search tunes..."
                  value={props.searchQuery}
                  onInput={(e) => props.onSearchChange(e.currentTarget.value)}
                  class={TOOLBAR_SEARCH_INPUT}
                  data-testid="search-box-panel"
                />
              </div>

              <FilterPanel
                availableTypes={props.availableTypes}
                selectedTypes={props.selectedTypes}
                onTypesChange={props.onTypesChange}
                availableModes={props.availableModes}
                selectedModes={props.selectedModes}
                onModesChange={props.onModesChange}
                availableGenres={props.availableGenres}
                selectedGenres={props.selectedGenres}
                onGenresChange={props.onGenresChange}
                availableRepertoires={[]}
                selectedRepertoireIds={[]}
                onRepertoireIdsChange={() => {}}
                availableTuneSets={(personalTuneSets() ?? []).map(
                  (tuneSet) => ({
                    id: tuneSet.id,
                    name: tuneSet.name,
                    tuneCount: tuneSet.tuneCount,
                  })
                )}
                filterAnyTuneSet={props.filterAnyTuneSet}
                onAnyTuneSetChange={props.onAnyTuneSetFilterChange}
                selectedTuneSetIds={props.selectedTuneSetIds}
                onTuneSetChange={props.onTuneSetFilterChange}
                loading={{
                  ...props.loading,
                  tuneSets: personalTuneSets.loading,
                }}
                hideRepertoireFilter={true}
                isExpanded={props.filterPanelExpanded}
                onExpandedChange={props.onFilterPanelExpandedChange}
              />

              <button
                type="button"
                onClick={handleOpenGroupAsSet}
                title="Open set actions for the selected tunes"
                data-testid="repertoire-group-as-set-button"
                disabled={!hasSelectedRows()}
                class={`${TOOLBAR_BUTTON_BASE} ${TOOLBAR_BUTTON_SUCCESS}`}
              >
                <Plus class={TOOLBAR_ICON_SIZE} aria-hidden="true" />
                <span>Add to Set</span>
              </button>

              <button
                type="button"
                onClick={handleAddTune}
                title="Add a new tune"
                data-testid="repertoire-add-tune-button"
                class={`${TOOLBAR_BUTTON_BASE} ${TOOLBAR_BUTTON_SUCCESS}`}
              >
                <Plus class={TOOLBAR_ICON_SIZE} aria-hidden="true" />
                <span>Add Tune</span>
              </button>

              <button
                type="button"
                onClick={handleRemoveFromRepertoire}
                title="Remove selected tunes from repertoire"
                data-testid="repertoire-remove-button"
                disabled={
                  !props.selectedRowsCount || props.selectedRowsCount === 0
                }
                class={`${TOOLBAR_BUTTON_BASE} ${TOOLBAR_BUTTON_WARNING}`}
              >
                <Minus class={TOOLBAR_ICON_SIZE} aria-hidden="true" />
                <span>Remove From Repertoire</span>
              </button>
            </div>

            <div class={TOOLBAR_SPACER} />

            <div class="flex items-center gap-2">
              <Switch
                checked={props.groupTuneSets}
                onChange={props.onGroupTuneSetsChange}
                data-testid="repertoire-group-sets-switch"
                class="flex items-center gap-2 rounded-md border border-gray-200 px-2.5 py-2 text-sm text-gray-700 transition-colors hover:bg-gray-50 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-800"
              >
                <SwitchLabel class="cursor-pointer select-none">
                  Show Sets
                </SwitchLabel>
                <SwitchControl>
                  <SwitchThumb />
                </SwitchControl>
              </Switch>

              <button
                type="button"
                onClick={() => setShowTuneSetManagerDialog(true)}
                title="Manage personal tune sets"
                data-testid="open-tune-set-manager-from-toolbar"
                class={`${TOOLBAR_BUTTON_BASE} ${TOOLBAR_BUTTON_NEUTRAL_ALT}`}
              >
                <span>Manage Sets</span>
              </button>

              <div class="relative">
                <button
                  ref={columnsButtonRef!}
                  type="button"
                  onClick={handleColumnsToggle}
                  title="Display options"
                  data-testid="repertoire-columns-button"
                  aria-expanded={showColumnsDropdown()}
                  class={`${TOOLBAR_BUTTON_BASE} ${TOOLBAR_BUTTON_NEUTRAL_ALT}`}
                >
                  <Columns2 size={14} />
                  <span>Display Options</span>
                  <ChevronDown class="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </Show>

      <Show when={props.table}>
        <ColumnVisibilityMenu
          table={props.table!}
          isOpen={showColumnsDropdown()}
          onClose={() => setShowColumnsDropdown(false)}
          triggerRef={displayOptionsTriggerRef()}
          closeGuardRef={isMobile() ? null : undefined}
          title="Display Options"
        />
      </Show>

      <Show when={copy()} keyed>
        {(selection) => (
          <AlertDialog
            open
            onOpenChange={(open) => {
              if (!open && !copying()) setCopy(undefined);
            }}
          >
            <AlertDialogContent
              class="w-[calc(100vw-2rem)] max-w-md"
              onPointerDownOutside={(e) => e.preventDefault()}
            >
              <AlertDialogTitle>Add to Another Repertoire</AlertDialogTitle>
              <AlertDialogDescription>
                Choose where to add {selection.ids.length} selected tunes. The
                originals stay in this repertoire.
              </AlertDialogDescription>
              <Button
                variant="outline"
                disabled={copying()}
                onClick={() => setCopy(undefined)}
              >
                Cancel
              </Button>
              <Show when={targets.error || copyProblem()}>
                <p role="alert">
                  {copyProblem() ||
                    "Could not load repertoires. Close and retry."}
                </p>
              </Show>
              <Show
                when={!targets.error && !targets.loading}
                fallback={
                  <Show when={targets.loading}>Loading repertoires…</Show>
                }
              >
                <For
                  each={targets()}
                  fallback={<p>Create another repertoire first.</p>}
                >
                  {(item) => (
                    <Button
                      variant="outline"
                      disabled={copying()}
                      onClick={() => void copyTo(item.repertoireId)}
                    >
                      Add to {item.label}
                    </Button>
                  )}
                </For>
              </Show>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </Show>
      <AddTuneDialog
        open={showAddTuneDialog()}
        onOpenChange={setShowAddTuneDialog}
      />

      <AlertDialog
        open={showRemoveConfirm()}
        onOpenChange={setShowRemoveConfirm}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove selected tunes?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the selected tunes from your repertoire.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowRemoveConfirm(false)}
              disabled={isRemoving()}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                await removeSelectedFromRepertoire();
                setShowRemoveConfirm(false);
              }}
              disabled={isRemoving()}
            >
              Remove
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <GroupAsSetPopover
        isOpen={showGroupAsSetPopover()}
        tuneTitles={selectedTuneTitles()}
        initialName={defaultTuneSetName()}
        isSaving={isSavingGroupAsSet()}
        availableTuneSets={personalTuneSets() ?? []}
        loadingTuneSets={personalTuneSets.loading}
        addingToSetId={addingToSetId()}
        error={groupAsSetError()}
        onSave={(data) => void handleCreateGroupAsSet(data)}
        onAddToExistingSet={(tuneSetId) =>
          void handleAddSelectionToTuneSet(tuneSetId)
        }
        onClose={() => setShowGroupAsSetPopover(false)}
      />

      <TuneSetManagerDialog
        isOpen={showTuneSetManagerDialog()}
        onClose={() => setShowTuneSetManagerDialog(false)}
      />
    </>
  );
};
