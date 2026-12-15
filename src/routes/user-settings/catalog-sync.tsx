/**
 * Catalog & Sync Settings Page
 *
 * Allows users to manage which genres are downloaded/synced.
 *
 * @module routes/user-settings/catalog-sync
 */

import { type Component, createEffect, createSignal, Show } from "solid-js";
import { type Genre, GenreMultiSelect } from "@/components/genre-selection";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth/AuthContext";
import {
  getGenresWithSelection,
  getRequiredGenreIdsForUser,
  purgeLocalCatalogForGenres,
  upsertUserGenreSelection,
} from "@/lib/db/queries/user-genre-selection";
import { catalogTables } from "@/lib/sync/catalog-scope";

// Genre with selection status (returned by getGenresWithSelection)
type GenreWithSelection = Genre & { selected: boolean };

const CatalogSyncPage: Component = () => {
  const {
    user,
    localDb,
    forceSyncDown,
    forceSyncUp,
    incrementCatalogListChanged,
  } = useAuth();

  // State
  const [genres, setGenres] = createSignal<GenreWithSelection[]>([]);
  const [selectedGenreIds, setSelectedGenreIds] = createSignal<string[]>([]);
  const [originalSelectedIds, setOriginalSelectedIds] = createSignal<string[]>(
    []
  );
  const [requiredGenreIds, setRequiredGenreIds] = createSignal<string[]>([]);

  // UI state
  const [isLoading, setIsLoading] = createSignal(true);
  const [isSubmitting, setIsSubmitting] = createSignal(false);
  const [isDirty, setIsDirty] = createSignal(false);
  const [successMessage, setSuccessMessage] = createSignal<string | null>(null);
  const [errorMessage, setErrorMessage] = createSignal<string | null>(null);

  const normalizeIds = (ids: string[]) =>
    [...ids].sort((a, b) => a.localeCompare(b));
  const idsEqual = (a: string[], b: string[]) => {
    if (a.length !== b.length) return false;
    const aSorted = normalizeIds(a);
    const bSorted = normalizeIds(b);
    return aSorted.every((id, index) => id === bSorted[index]);
  };

  // Load genres and current selection
  createEffect(() => {
    const currentUserId = user()?.id;
    const db = localDb();
    if (currentUserId && db) {
      setIsLoading(true);
      Promise.all([
        getGenresWithSelection(db, currentUserId),
        getRequiredGenreIdsForUser(db, currentUserId),
      ])
        .then(([genreList, requiredIds]) => {
          // Sort by name using simple comparison
          genreList.sort((a, b) => {
            const aName = a.name ?? "";
            const bName = b.name ?? "";
            if (aName < bName) return -1;
            if (aName > bName) return 1;
            return 0;
          });
          setGenres(genreList);

          const selectedIds = genreList
            .filter((g) => g.selected)
            .map((g) => g.id);
          const combined = Array.from(
            new Set([...selectedIds, ...requiredIds])
          );

          setRequiredGenreIds(requiredIds);
          setSelectedGenreIds(combined);
          setOriginalSelectedIds([...combined]);
        })
        .catch((error) => {
          console.error("Failed to load genres:", error);
          setErrorMessage("Failed to load genres");
        })
        .finally(() => {
          setIsLoading(false);
        });
    }
  });

  // Track changes
  const handleSelectionChange = (newIds: string[]) => {
    const locked = requiredGenreIds();
    const combined = Array.from(new Set([...newIds, ...locked]));
    setSelectedGenreIds(combined);
    setIsDirty(!idsEqual(combined, originalSelectedIds()));
    setSuccessMessage(null);
    setErrorMessage(null);
  };

  // Save changes
  const handleSave = async () => {
    const currentUserId = user()?.id;
    const db = localDb();
    if (!currentUserId || !db) {
      setErrorMessage("User not authenticated");
      return;
    }

    const locked = requiredGenreIds();
    const nextSelected = Array.from(
      new Set([...selectedGenreIds(), ...locked])
    );
    if (nextSelected.length === 0) {
      setErrorMessage("Please select at least one genre");
      return;
    }

    const removed = originalSelectedIds().filter(
      (id) => !nextSelected.includes(id)
    );
    const added = nextSelected.filter(
      (id) => !originalSelectedIds().includes(id)
    );

    setIsSubmitting(true);
    try {
      await upsertUserGenreSelection(db, currentUserId, nextSelected);

      // Upload pending annotations before the local purge tries to delete them.
      // An empty pull scope leaves the catalog refresh until after cleanup.
      await forceSyncUp({ allowDeletes: true, tables: [] });
      const isCurrent = () => user()?.id === currentUserId && localDb() === db;
      if (!isCurrent()) return;
      if (removed.length > 0) {
        const { tuneIds } = await purgeLocalCatalogForGenres(
          db,
          currentUserId,
          removed,
          isCurrent
        );
        if (!isCurrent()) return;
        if (tuneIds.length > 0) {
          incrementCatalogListChanged();
        }
      }

      if (added.length > 0 || removed.length > 0) {
        await forceSyncDown({ full: true, tables: catalogTables() });

        // Purge orphaned annotations AFTER sync completes (only when genres removed)
        if (removed.length > 0) {
          const { purgeOrphanedAnnotations } = await import(
            "@/lib/sync/genre-filter"
          );
          const { deletedCounts } = await purgeOrphanedAnnotations(db);
          const total = Object.values(deletedCounts).reduce(
            (sum, count) => sum + count,
            0
          );
          if (total > 0) {
            console.log(
              `[CatalogSync] Purged ${total} orphaned annotation records`,
              deletedCounts
            );
          }
        }
      }

      setSelectedGenreIds([...nextSelected]);
      setOriginalSelectedIds([...nextSelected]);
      setIsDirty(false);
      setSuccessMessage("Catalog selection saved successfully");
      setTimeout(() => setSuccessMessage(null), 3000);
    } catch (error) {
      console.error("Failed to save selection:", error);
      setErrorMessage("Failed to save genre selection");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div class="space-y-6">
      {/* Header */}
      <div>
        <h3 class="text-lg font-medium text-gray-900 dark:text-gray-100">
          Catalog & Sync
        </h3>
        <p class="text-sm text-gray-500 dark:text-gray-400 mt-1">
          Choose which genres are stored offline and synced. Your selected
          genres will be downloaded and synced when you connect to the internet.
          Unselected genres will not be stored locally, reducing data usage.
        </p>
      </div>

      {/* Messages */}
      <Show when={successMessage()}>
        <div class="p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-md">
          <p class="text-sm text-green-800 dark:text-green-200">
            {successMessage()}
          </p>
        </div>
      </Show>

      <Show when={errorMessage()}>
        <div class="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md">
          <p class="text-sm text-red-800 dark:text-red-200">{errorMessage()}</p>
        </div>
      </Show>

      {/* Loading state */}
      <Show
        when={!isLoading()}
        fallback={
          <div class="flex items-center justify-center py-12">
            <div class="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600"></div>
          </div>
        }
      >
        {/* Genre selection */}
        <GenreMultiSelect
          genres={genres()}
          selectedGenreIds={selectedGenreIds()}
          onChange={handleSelectionChange}
          searchable={true}
          disabled={isSubmitting()}
          testIdPrefix="settings-genre"
          listContainerClass="h-40"
          density="compact"
          lockedGenreIds={requiredGenreIds()}
          lockedLabel="In repertoire"
        />

        {/* Save button */}
        <Button
          type="button"
          onClick={handleSave}
          disabled={!isDirty() || isSubmitting()}
          class="w-full"
          data-testid="settings-genre-save"
        >
          {isSubmitting() ? "Saving..." : "Save Changes"}
        </Button>

        {/* Info box */}
      </Show>
    </div>
  );
};

export default CatalogSyncPage;
