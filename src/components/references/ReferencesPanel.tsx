/**
 * ReferencesPanel Component
 *
 * Sidebar panel for managing tune references.
 * Displays references for the current tune, allows add/edit/delete operations.
 * Saves favorite changes directly, protects unsaved edits and handles file and link drops.
 *
 * @module components/references/ReferencesPanel
 */

import { Link, Plus } from "lucide-solid";
import {
  type Component,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js";
import { toast } from "solid-sonner";
import { Button } from "@/components/ui/button";
import { createDraftExitGuard } from "@/components/ui/createDraftExitGuard";
import { useUserSettingsDialog } from "@/contexts/UserSettingsDialogContext";
import { useAuth } from "@/lib/auth/AuthContext";
import { validateByosAudioFile } from "@/lib/byos/audio-validation";
import {
  deleteAudioDraft,
  getAudioDraft,
  listAudioDrafts,
  putAudioDraft,
  registerReferenceDraftCapture,
} from "@/lib/byos/draft-store";
import { getStorageConfig } from "@/lib/byos/provider-selection";
import {
  cancelAudioUpload,
  isAudioUploadActive,
} from "@/lib/byos/upload-queue";
import { useCurrentTune } from "@/lib/context/CurrentTuneContext";
import {
  getSidebarFontClasses,
  useUIPreferences,
} from "@/lib/context/UIPreferencesContext";
import { getDb } from "@/lib/db/client-sqlite";
import { getMediaAssetsByTune } from "@/lib/db/queries/media-assets";
import {
  type CreateReferenceData,
  clearReferenceFavorites,
  createReference,
  deleteReference,
  getReferencesByTune,
  type Reference,
  updateReference,
  updateReferenceOrder,
} from "@/lib/db/queries/references";
import { droppedYouTubeTitle } from "@/lib/media/youtube-title";
import { generateId } from "@/lib/utils/uuid";
import { defaultAudioTitle, useReferences } from "./ReferenceContext";
import {
  ReferenceForm,
  type ReferenceFormData,
  type ReferenceFormSeed,
} from "./ReferenceForm";
import { ReferenceList } from "./ReferenceList";

export const ReferencesPanel: Component = () => {
  const { currentTuneId, setCurrentTuneId } = useCurrentTune();
  const { openUserSettings } = useUserSettingsDialog();
  const { openReference, audioSaveState, favoriteFor, refreshFavorites } =
    useReferences();
  const { user, localDb, remoteSyncDownCompletionVersion } = useAuth();
  const { sidebarFontSize } = useUIPreferences();
  const currentUserId = () => user()?.id ?? null;

  // Get dynamic font classes
  const fontClasses = () => getSidebarFontClasses(sidebarFontSize());

  const [isAdding, setIsAdding] = createSignal(false);
  const [editingReference, setEditingReference] =
    createSignal<Reference | null>(null);
  const [isPanelDragActive, setIsPanelDragActive] = createSignal(false);
  const [addDraft, setAddDraft] = createSignal<ReferenceFormSeed | undefined>();
  let liveDraft: ReferenceFormData | undefined;
  let initialDraft: ReferenceFormData | undefined;
  const trackDraft = (data: ReferenceFormData) => {
    initialDraft ??= data;
    liveDraft = data;
  };
  const clearDraft = () => {
    initialDraft = undefined;
    liveDraft = undefined;
  };
  let draftTuneId: string | null = null;
  const [isSaving, setIsSaving] = createSignal(false);
  const { requestExit, Confirmation } = createDraftExitGuard({
    dirty: () => {
      const baseline = initialDraft;
      const draft = liveDraft;
      if (!baseline || !draft || (!isAdding() && !editingReference()))
        return false;
      return (Object.keys(baseline) as (keyof ReferenceFormData)[]).some(
        (key) => baseline[key] !== draft[key]
      );
    },
    pending: isSaving,
    discard: clearDraft,
    description: "Unsaved changes to this reference will be lost.",
  });
  const [revision, setRevision] = createSignal(0);
  const refresh = () => setRevision((n) => n + 1);
  for (const event of [
    "byos-settings-changed",
    "byos-drafts-changed",
    "byos-upload-complete",
  ])
    globalThis.addEventListener(event, refresh);
  onCleanup(() => {
    for (const event of [
      "byos-settings-changed",
      "byos-drafts-changed",
      "byos-upload-complete",
    ])
      globalThis.removeEventListener(event, refresh);
  });
  const storageConfig = createMemo(() => {
    revision();
    remoteSyncDownCompletionVersion();
    const db = localDb();
    const userId = user()?.id;
    return db && userId ? getStorageConfig(db, userId) : null;
  });
  const [queued] = createResource(
    () => ({ userId: user()?.id, revision: revision() }),
    async ({ userId }) =>
      userId
        ? (await listAudioDrafts(userId)).filter((d) => d.id !== "oauth")
        : []
  );
  onCleanup(
    registerReferenceDraftCapture(async () => {
      const userId = user()?.id;
      const tuneId = draftTuneId;
      if (isAdding() && liveDraft && userId && tuneId) {
        const fields = liveDraft;
        await putAudioDraft({ id: "oauth", userId, tuneId, fields });
        // The OAuth redirect preserves this snapshot, so it can safely leave the page.
        initialDraft = fields;
      }
    })
  );
  createEffect(() => {
    const userId = user()?.id;
    if (!userId || !localDb()) return;
    let current = true;
    onCleanup(() => {
      current = false;
    });
    void getAudioDraft(userId, "oauth")
      .then((draft) => {
        if (
          !current ||
          !draft ||
          sessionStorage.getItem("byos-restore-draft") !== userId
        )
          return;
        setCurrentTuneId(draft.tuneId);
        draftTuneId = draft.tuneId;
        setAddDraft(draft.fields);
        setIsAdding(true);
        sessionStorage.removeItem("byos-restore-draft");
        void deleteAudioDraft(userId, "oauth");
      })
      .catch(() => toast.error("Could not restore the audio draft."));
  });
  const INTERNAL_REFERENCE_DRAG_TYPE = "application/x-tunetrees-reference-id";

  const openAddForm = (initialData?: ReferenceFormSeed) => {
    draftTuneId = currentTuneId();
    clearDraft();
    setAddDraft(initialData);
    setEditingReference(null);
    setIsAdding(true);
  };

  const getDataTransferTypes = (
    dataTransfer: DataTransfer | null | undefined
  ) => (dataTransfer?.types ? Array.from(dataTransfer.types) : []);

  const hasFileDrop = (dataTransfer: DataTransfer | null | undefined) =>
    getDataTransferTypes(dataTransfer).includes("Files");

  const hasInternalReferenceDrag = (
    dataTransfer: DataTransfer | null | undefined
  ) =>
    getDataTransferTypes(dataTransfer).includes(INTERNAL_REFERENCE_DRAG_TYPE);

  const hasUrlDrop = (dataTransfer: DataTransfer | null | undefined) => {
    if (!dataTransfer) {
      return false;
    }

    const types = getDataTransferTypes(dataTransfer);
    if (types.includes("text/uri-list")) {
      return true;
    }

    const plainText = dataTransfer.getData("text/plain").trim();
    return plainText.startsWith("http://") || plainText.startsWith("https://");
  };

  const getDroppedUrl = (dataTransfer: DataTransfer | null | undefined) => {
    if (!dataTransfer) {
      return null;
    }

    const uriList = dataTransfer
      .getData("text/uri-list")
      .split(/\r?\n/)
      .map((value) => value.trim())
      .find((value) => value && !value.startsWith("#"));
    if (uriList) {
      return uriList;
    }

    const plainText = dataTransfer.getData("text/plain").trim();
    if (plainText.startsWith("http://") || plainText.startsWith("https://")) {
      return plainText;
    }

    return null;
  };

  const hasCreateReferenceDrop = (
    dataTransfer: DataTransfer | null | undefined
  ) => {
    if (hasInternalReferenceDrag(dataTransfer)) {
      return false;
    }

    return hasFileDrop(dataTransfer) || hasUrlDrop(dataTransfer);
  };

  const isAudioFile = (file: File) => {
    if (file.type.startsWith("audio/")) {
      return true;
    }

    return /\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(file.name);
  };

  // A restored tune can arrive before SQLite. Read from the account's published
  // database as soon as it exists, even if sync is interrupted or BYOS is unset.
  const referenceSource = createMemo(() => ({
    db: localDb(),
    tuneId: currentTuneId(),
    userId: user()?.id,
    revision: revision(),
    sync: remoteSyncDownCompletionVersion(),
  }));
  const [references, { refetch }] = createResource(
    referenceSource,
    ({ db, tuneId, userId }) =>
      db && tuneId && userId ? getReferencesByTune(db, tuneId, userId) : null
  );
  const [mediaAssets, { refetch: refetchMediaAssets }] = createResource(
    referenceSource,
    ({ db, tuneId, userId }) =>
      db && tuneId && userId ? getMediaAssetsByTune(db, tuneId, userId) : null
  );

  const reloadReferences = async () => {
    setFavoriteFailure(undefined);
    refreshFavorites();
    await Promise.all([refetch(), refetchMediaAssets()]);
  };

  const mediaAssetsByReferenceId = createMemo(() => {
    return new Map(
      (mediaAssets() || []).map((asset) => [asset.referenceRef, asset])
    );
  });
  const canManageReference = (reference: Reference) =>
    !!reference.userRef && reference.userRef === currentUserId();
  const canReorderReferences = createMemo(() =>
    (references() ?? []).every((reference) => canManageReference(reference))
  );

  // Use the grid's winner even for older databases with duplicate favorites.
  // Refreshing only that selection keeps the focused list button mounted.
  const defaultId = createMemo(
    () => references()?.find((row) => row.isTitleDefault)?.id
  );
  const favoriteId = () => {
    const tune = currentTuneId();
    return tune ? (favoriteFor(tune)?.id ?? defaultId()) : undefined;
  };
  const [savingFavorite, setSavingFavorite] = createSignal(false);
  const [favoriteFailure, setFavoriteFailure] = createSignal<{
    owner: string;
    reference: Reference;
    favorite: boolean;
  }>();
  const currentFavoriteFailure = () => {
    const failure = favoriteFailure();
    return failure?.reference.tuneRef === currentTuneId() &&
      failure.owner === currentUserId()
      ? failure
      : undefined;
  };

  const saveFavorite = async (reference: Reference, favorite: boolean) => {
    const owner = currentUserId();
    const db = localDb();
    const useDefault = reference.id === defaultId();
    if (
      !owner ||
      !db ||
      (!canManageReference(reference) && !(useDefault && favorite)) ||
      reference.tuneRef !== currentTuneId() ||
      savingFavorite()
    )
      return;

    setSavingFavorite(true);
    setFavoriteFailure(undefined);
    try {
      // Clearing the displayed winner must also clear any older hidden favorites.
      if (useDefault || !favorite) {
        await clearReferenceFavorites(db, reference.tuneRef, owner);
        return;
      }
      const saved = await updateReference(
        db,
        reference.id,
        { favorite },
        owner
      );
      if (!saved) {
        toast.error("This reference is no longer available.");
        await refetch();
      }
    } catch {
      // Persistence can fail after SQLite committed. Retry the requested value
      // explicitly so a second attempt never toggles a committed change back.
      setFavoriteFailure({ owner, reference, favorite });
    } finally {
      refreshFavorites();
      setSavingFavorite(false);
    }
  };

  const mediaUrlLabelsByReferenceId = createMemo(() => {
    return new Map(
      (mediaAssets() || []).map((asset) => [
        asset.referenceRef,
        asset.originalFilename,
      ])
    );
  });

  // Handle creating a new reference
  const handleCreateReference = async (data: ReferenceFormData) => {
    const tuneId = draftTuneId;
    const currentUser = user();

    if (!tuneId || !currentUser?.id || isSaving()) return;
    setIsSaving(true);

    try {
      const db = getDb();

      if (data.sourceMode === "upload" && data.uploadFile) {
        const validationError = validateByosAudioFile(data.uploadFile);
        if (validationError) {
          throw new Error(validationError);
        }
        const destination = getStorageConfig(db, currentUser.id);
        if (!destination)
          throw new Error("Configure storage before saving an audio file.");
        await putAudioDraft({
          id: generateId(),
          userId: currentUser.id,
          tuneId,
          fields: data,
          destination,
        });
        globalThis.dispatchEvent(new Event("byos-retry-uploads"));
        toast.success("Audio saved locally and queued for upload.");
      } else {
        const createData: CreateReferenceData = {
          url: data.url,
          tuneRef: tuneId,
          title: data.title || undefined,
          refType: data.refType,
          comment: data.comment || undefined,
          favorite: data.favorite,
          public: data.public,
        };

        await createReference(db, createData, currentUser.id);
      }

      // Reset form
      setAddDraft(undefined);
      setIsAdding(false);

      await reloadReferences();
    } catch (error) {
      console.error("Failed to create reference:", error);
      toast.error(
        error instanceof Error ? error.message : "Failed to create reference."
      );
    } finally {
      setIsSaving(false);
    }
  };

  // Handle updating a reference
  const handleUpdateReference = async (data: ReferenceFormData) => {
    const refToEdit = editingReference();
    const owner = currentUserId();
    if (!refToEdit || !owner || owner !== refToEdit.userRef || isSaving())
      return;

    setIsSaving(true);
    try {
      const db = getDb();
      const saved = await updateReference(
        db,
        refToEdit.id,
        {
          url: data.url,
          title: data.title || undefined,
          refType: data.refType,
          comment: data.comment || undefined,
          favorite: data.favorite,
          public: data.public,
        },
        owner
      );
      if (!saved) throw new Error("This reference is no longer available.");

      // Reset form
      setAddDraft(undefined);
      setEditingReference(null);

      await reloadReferences();
    } catch (error) {
      console.error("Failed to update reference:", error);
      toast.error(
        error instanceof Error ? error.message : "Failed to update reference."
      );
    } finally {
      setIsSaving(false);
    }
  };

  // Handle deleting a reference
  const handleDeleteReference = async (referenceId: string) => {
    if (!confirm("Delete this reference?")) return;

    try {
      const db = getDb();
      await deleteReference(db, referenceId);

      await reloadReferences();
    } catch (error) {
      console.error("Failed to delete reference:", error);
      toast.error(
        error instanceof Error ? error.message : "Failed to delete reference."
      );
    }
  };

  // Handle reordering references
  const handleReorderReferences = async (referenceIds: string[]) => {
    try {
      const db = getDb();
      await updateReferenceOrder(db, referenceIds);

      await reloadReferences();
    } catch (error) {
      console.error("Failed to reorder references:", error);
      toast.error(
        error instanceof Error ? error.message : "Failed to reorder references."
      );
    }
  };

  // Handle edit button click
  const handleEditClick = (reference: Reference) => {
    clearDraft();
    setEditingReference({
      ...reference,
      favorite: reference.id === favoriteId() ? 1 : 0,
    });
    setAddDraft(undefined);
    setIsAdding(false); // Close add form if open
  };

  // Handle cancel
  const handleCancel = () =>
    requestExit(() => {
      setAddDraft(undefined);
      setIsAdding(false);
      setEditingReference(null);
    });

  const handlePanelDragOver = (event: DragEvent) => {
    if (!hasCreateReferenceDrop(event.dataTransfer)) {
      return;
    }

    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = "copy";
    }
    setIsPanelDragActive(true);
  };

  const handlePanelDragLeave = (event: DragEvent) => {
    if (!hasCreateReferenceDrop(event.dataTransfer)) {
      return;
    }

    event.preventDefault();
    const currentTarget = event.currentTarget;
    const relatedTarget = event.relatedTarget;
    if (
      currentTarget instanceof Node &&
      relatedTarget instanceof Node &&
      currentTarget.contains(relatedTarget)
    ) {
      return;
    }

    setIsPanelDragActive(false);
  };

  const handlePanelDrop = (event: DragEvent) => {
    if (!hasCreateReferenceDrop(event.dataTransfer)) {
      return;
    }

    event.preventDefault();
    setIsPanelDragActive(false);

    if (!currentTuneId()) {
      toast.error("Select a tune before dropping a reference.");
      return;
    }

    const droppedUrl = getDroppedUrl(event.dataTransfer);
    if (droppedUrl && event.dataTransfer) {
      // Drag data is only readable during the drop, before any discard prompt.
      const droppedTitle = droppedYouTubeTitle(droppedUrl, event.dataTransfer);
      requestExit(() =>
        openAddForm({
          url: droppedUrl,
          droppedTitle,
          sourceMode: "url",
        })
      );
      return;
    }

    const droppedFile = event.dataTransfer?.files?.[0] || null;
    if (!droppedFile) {
      return;
    }

    if (!isAudioFile(droppedFile)) {
      toast.error("Drop a web link or an audio file to create a reference.");
      return;
    }

    requestExit(() =>
      openAddForm({
        refType: "audio",
        sourceMode: "upload",
        uploadFile: droppedFile,
        title: defaultAudioTitle(droppedFile.name),
      })
    );
  };

  return (
    <section
      class="references-panel rounded-lg border border-transparent transition-colors"
      classList={{
        "bg-blue-50/30 dark:bg-blue-950/15 border-blue-400 dark:border-blue-500 ring-2 ring-blue-300/60 dark:ring-blue-700/60":
          isPanelDragActive(),
      }}
      onDragOver={(event) => handlePanelDragOver(event)}
      onDragLeave={(event) => handlePanelDragLeave(event)}
      onDrop={(event) => handlePanelDrop(event)}
      aria-label="References drag and drop area"
      data-testid="references-panel"
    >
      <Confirmation />
      {/* Header with icon and Add Reference button */}
      <div class="flex items-center justify-between mb-2">
        <div class="flex items-center gap-1.5">
          <Link
            class={`${fontClasses().iconSmall} text-gray-600 dark:text-gray-400`}
          />
          <h4
            class={`${fontClasses().text} font-medium text-gray-700 dark:text-gray-300`}
            data-testid="references-count"
          >
            <Show when={references()} fallback="References">
              {(rows) => (
                <>
                  {rows().length}{" "}
                  {rows().length === 1 ? "reference" : "references"}
                </>
              )}
            </Show>
          </h4>
        </div>
        <Show when={savingFavorite()}>
          <output class="text-sm text-muted-foreground">Saving…</output>
        </Show>
        <Show
          when={
            currentTuneId() &&
            localDb() &&
            !isAdding() &&
            !editingReference() &&
            !savingFavorite()
          }
        >
          <button
            type="button"
            onClick={() => openAddForm()}
            class={`inline-flex items-center gap-1 ${fontClasses().textSmall} px-1.5 py-0.5 text-green-600 dark:text-green-400 bg-gray-50 dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-sm transition-colors border border-gray-200/50 dark:border-gray-700/50`}
            title="Add new reference"
            data-testid="references-add-button"
          >
            Add
            <Plus class={fontClasses().iconSmall} />
          </button>
        </Show>
      </div>

      {/* Add reference form */}
      <Show when={isAdding()}>
        <div
          class="mb-3 p-2 bg-gray-50/50 dark:bg-gray-800/50 rounded border border-gray-200/30 dark:border-gray-700/30"
          data-testid="references-add-form"
        >
          <button
            type="button"
            class="min-h-11 text-sm underline text-muted-foreground"
            data-testid="byos-configure-storage"
            onClick={() => openUserSettings("storage-provider")}
          >
            Configure storage
          </button>
          <Show when={localDb() && !storageConfig()}>
            <output
              class="mb-2 block text-sm text-muted-foreground"
              data-testid="byos-storage-warning"
            >
              Storage is not configured. Configure storage to save audio files.
            </output>
          </Show>
          <ReferenceForm
            storageConfigured={!!storageConfig()}
            saving={isSaving()}
            onDraftChange={trackDraft}
            initialData={addDraft()}
            autoOpenTypeSelect={!addDraft()}
            onSubmit={handleCreateReference}
            onCancel={handleCancel}
          />
        </div>
      </Show>

      {/* Edit reference form */}
      <For each={queued()?.filter((d) => d.tuneId === currentTuneId())}>
        {(draft) => (
          <div class="my-2 text-sm" data-testid="byos-queued-upload">
            <p>
              {draft.fields.title || draft.fields.uploadFile?.name}:{" "}
              {isAudioUploadActive(draft.userId, draft.id)
                ? "Uploading…"
                : draft.error || "Queued for upload"}
            </p>
            <button
              type="button"
              class="min-h-11 underline mr-3"
              onClick={() =>
                globalThis.dispatchEvent(new Event("byos-retry-uploads"))
              }
            >
              Retry upload
            </button>
            <button
              type="button"
              class="min-h-11 underline"
              onClick={() => {
                const id = user()?.id;
                if (id)
                  void cancelAudioUpload(id, draft.id).catch(() =>
                    toast.error("Could not cancel the draft.")
                  );
              }}
            >
              Cancel upload
            </button>
          </div>
        )}
      </For>
      <Show when={editingReference()}>
        {(ref) => (
          <div
            class="mb-3 p-2 bg-gray-50/50 dark:bg-gray-800/50 rounded border border-gray-200/30 dark:border-gray-700/30"
            data-testid="references-edit-form"
          >
            <ReferenceForm
              reference={ref()}
              saving={isSaving()}
              onDraftChange={trackDraft}
              onSubmit={handleUpdateReference}
              onCancel={handleCancel}
            />
          </div>
        )}
      </Show>

      {/* No tune selected */}
      <Show when={!currentTuneId()}>
        <p
          class={`${fontClasses().text} italic text-gray-500 dark:text-gray-400`}
          data-testid="references-no-tune-message"
        >
          Select a tune to view references
        </p>
      </Show>

      {/* Loading state */}
      <Show when={currentTuneId() && !references()}>
        <p
          class={`${fontClasses().text} text-gray-500 dark:text-gray-400`}
          data-testid="references-loading"
        >
          Loading references...
        </p>
      </Show>

      {/* References list */}
      <Show when={!isAdding() && !editingReference() && references()}>
        <div data-testid="references-list-drop-target">
          <Show when={currentFavoriteFailure()}>
            {(failure) => (
              <div role="alert" class="mb-2 text-sm text-destructive">
                Couldn’t confirm the favorite was saved.{" "}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    saveFavorite(failure().reference, failure().favorite)
                  }
                >
                  Retry
                </Button>
              </div>
            )}
          </Show>
          <ReferenceList
            references={references() || []}
            favoriteId={favoriteId()}
            defaultId={defaultId()}
            savingFavorite={savingFavorite()}
            onToggleFavorite={(ref) =>
              saveFavorite(ref, ref.id !== favoriteId())
            }
            onEditCopy={(ref) =>
              openAddForm({
                sourceMode: "url",
                url: ref.url,
                title: ref.title ?? "",
                comment: ref.comment ?? "",
                refType: ref.refType ?? "website",
                public: false,
                favorite: false,
              })
            }
            onEdit={handleEditClick}
            onDelete={handleDeleteReference}
            onOpenReference={(ref, invoker) =>
              openReference(ref, invoker, {
                asset: mediaAssetsByReferenceId().get(ref.id),
              })
            }
            audioSaveState={audioSaveState}
            onReorder={
              canReorderReferences() ? handleReorderReferences : undefined
            }
            urlLabelByReferenceId={mediaUrlLabelsByReferenceId()}
            showActions={true}
            groupByType={false}
            canEditReference={canManageReference}
            canReorder={canReorderReferences()}
          />
        </div>
      </Show>
    </section>
  );
};
