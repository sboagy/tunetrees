/**
 * ReferenceList Component
 *
 * Display references as clickable links with icons based on type.
 * Includes personal favorites, copying shared links, owner actions and reordering.
 *
 * @module components/references/ReferenceList
 */

import { CopyPlus, GripVertical, SquarePen, Star, Trash2 } from "lucide-solid";
import {
  type Component,
  createSignal,
  createUniqueId,
  For,
  Show,
} from "solid-js";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { Reference } from "@/lib/db/queries/references";
import { hasHttpProtocol } from "@/lib/utils/url";

interface ReferenceListProps {
  references: Reference[];
  favoriteId?: string;
  defaultId?: string;
  savingFavorite?: boolean;
  onToggleFavorite?: (reference: Reference) => Promise<void>;
  onEditCopy?: (reference: Reference) => void;
  onEdit?: (reference: Reference) => void;
  onDelete?: (referenceId: string) => void;
  onReorder?: (referenceIds: string[]) => void;
  audioSaveState?: (id: string) => "failed" | "retrying" | undefined;
  onOpenReference?: (reference: Reference, invoker: HTMLButtonElement) => void;
  urlLabelByReferenceId?: ReadonlyMap<string, string>;
  showActions?: boolean;
  groupByType?: boolean;
  canEditReference?: (reference: Reference) => boolean;
  canReorder?: boolean;
}

/**
 * Get icon for reference type
 */
function getTypeIcon(refType: string | null): string {
  switch (refType) {
    case "video":
      return "🎥";
    case "audio":
      return "🎵";
    case "sheet-music":
      return "🎼";
    case "article":
      return "📄";
    case "social":
      return "👥";
    default:
      return "🔗";
  }
}

/**
 * Get human-readable type label
 */
function getTypeLabel(refType: string | null): string {
  switch (refType) {
    case "video":
      return "Video";
    case "audio":
      return "Audio";
    case "sheet-music":
      return "Sheet Music";
    case "article":
      return "Article";
    case "social":
      return "Social Media";
    default:
      return "Link";
  }
}

/**
 * Group references by type
 */
function groupReferencesByType(
  references: Reference[]
): Map<string, Reference[]> {
  const groups = new Map<string, Reference[]>();

  for (const ref of references) {
    const type = ref.refType || "other";
    if (!groups.has(type)) {
      groups.set(type, []);
    }
    groups.get(type)!.push(ref);
  }

  return groups;
}

export const ReferenceList: Component<ReferenceListProps> = (props) => {
  const listId = createUniqueId();
  const showActions = () => props.showActions ?? true;
  const canReorder = () => props.canReorder ?? true;
  const canEditReference = (reference: Reference) =>
    props.canEditReference ? props.canEditReference(reference) : true;
  const INTERNAL_REFERENCE_DRAG_TYPE = "application/x-tunetrees-reference-id";
  const hasInternalReferenceDrag = (
    dataTransfer: DataTransfer | null | undefined
  ) =>
    dataTransfer?.types
      ? Array.from(dataTransfer.types).includes(INTERNAL_REFERENCE_DRAG_TYPE)
      : false;
  const getReferenceUrlLabel = (reference: Reference) =>
    props.urlLabelByReferenceId?.get(reference.id) || reference.url;
  const getReferencePrimaryLabel = (reference: Reference) =>
    reference.title || getReferenceUrlLabel(reference);

  // Drag-and-drop state
  const [draggedRefId, setDraggedRefId] = createSignal<string | null>(null);
  const [dragOverRefId, setDragOverRefId] = createSignal<string | null>(null);

  // Handle opening link in new tab
  const handleOpenReference = (
    reference: Reference,
    invoker: HTMLButtonElement
  ) => {
    if (props.onOpenReference) {
      props.onOpenReference(reference, invoker);
      return;
    }

    window.open(reference.url, "_blank", "noopener,noreferrer");
  };

  // Drag-and-drop handlers
  const handleDragStart = (e: DragEvent, refId: string) => {
    setDraggedRefId(refId);
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData(INTERNAL_REFERENCE_DRAG_TYPE, refId);
      e.dataTransfer.setData("text/plain", refId);
    }
  };

  const handleDragEnd = () => {
    setDraggedRefId(null);
    setDragOverRefId(null);
  };

  const handleDragOver = (e: DragEvent, refId: string) => {
    if (!hasInternalReferenceDrag(e.dataTransfer)) {
      return;
    }

    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = "move";
    }
    if (draggedRefId() !== refId) {
      setDragOverRefId(refId);
    }
  };

  const handleDragLeave = () => {
    setDragOverRefId(null);
  };

  const handleDrop = (e: DragEvent, targetRefId: string) => {
    if (!hasInternalReferenceDrag(e.dataTransfer)) {
      return;
    }

    e.preventDefault();
    const sourceRefId = draggedRefId();

    if (
      !sourceRefId ||
      sourceRefId === targetRefId ||
      !props.onReorder ||
      !canReorder()
    ) {
      setDraggedRefId(null);
      setDragOverRefId(null);
      return;
    }

    const currentRefs = props.references;

    // Calculate new order
    const sourceIndex = currentRefs.findIndex((r) => r.id === sourceRefId);
    const targetIndex = currentRefs.findIndex((r) => r.id === targetRefId);

    if (sourceIndex === -1 || targetIndex === -1) {
      setDraggedRefId(null);
      setDragOverRefId(null);
      return;
    }

    // Create new order array
    const newOrder = [...currentRefs];
    const [movedRef] = newOrder.splice(sourceIndex, 1);
    newOrder.splice(targetIndex, 0, movedRef);

    // Call the reorder callback
    props.onReorder(newOrder.map((r) => r.id));

    setDraggedRefId(null);
    setDragOverRefId(null);
  };

  // Render a single reference item
  const ReferenceItem: Component<{ reference: Reference }> = (itemProps) => {
    let titleButton: HTMLButtonElement | undefined;
    const editable = () =>
      showActions() && canEditReference(itemProps.reference);
    const copyable = () =>
      showActions() && !editable() && hasHttpProtocol(itemProps.reference.url);
    const visibility = () => {
      const ref = itemProps.reference;
      if (!ref.userRef) return "Catalog · Read-only";
      if (!canEditReference(ref)) return ref.public ? "Public" : "Shared";
      return showActions() && ref.public ? "Shared with others" : undefined;
    };
    const isFavorite = () => props.favoriteId === itemProps.reference.id;
    const isDefault = () => props.defaultId === itemProps.reference.id;
    const favoriteHint = () => {
      if (isDefault())
        return isFavorite()
          ? "Default Tune Link"
          : "Clear Favorites and Use the Default Tune Link";
      return isFavorite() ? "Clear Favorite" : "Make Favorite";
    };
    const starDisabled = () =>
      props.savingFavorite || (isDefault() && isFavorite());
    const audioSaveState = () =>
      itemProps.reference.refType === "audio"
        ? props.audioSaveState?.(itemProps.reference.id)
        : undefined;

    const referenceItemClasses = () => {
      if (draggedRefId() === itemProps.reference.id) {
        return "list-none flex items-start gap-1 p-2 bg-white dark:bg-gray-800 rounded-lg border transition-all group opacity-50 border-gray-400/50 dark:border-gray-500/50";
      }
      if (dragOverRefId() === itemProps.reference.id) {
        return "list-none flex items-start gap-1 p-2 bg-white dark:bg-gray-800 rounded-lg border transition-all group border-blue-400 dark:border-blue-500 bg-blue-50/30 dark:bg-blue-900/20";
      }
      return "list-none flex items-start gap-1 p-2 bg-white dark:bg-gray-800 rounded-lg border transition-all group border-gray-200 dark:border-gray-700 hover:border-blue-300 dark:hover:border-blue-600";
    };

    return (
      <li
        class={referenceItemClasses()}
        data-testid={`reference-item-${itemProps.reference.id}`}
        onDragOver={(e) => handleDragOver(e, itemProps.reference.id)}
        onDragLeave={handleDragLeave}
        onDrop={(e) => handleDrop(e, itemProps.reference.id)}
      >
        {/* Drag handle */}
        <Show when={props.onReorder && canReorder()}>
          <button
            type="button"
            draggable={true}
            onDragStart={(e) => handleDragStart(e, itemProps.reference.id)}
            onDragEnd={handleDragEnd}
            class="mt-0.5 flex-shrink-0 cursor-grab p-0.5 text-muted-foreground transition-colors hover:text-foreground active:cursor-grabbing"
            title="Drag to reorder"
            aria-label="Drag to reorder reference"
            data-testid={`reference-drag-handle-${itemProps.reference.id}`}
          >
            <GripVertical class="w-4 h-4" />
          </button>
        </Show>

        {/* Content */}
        <div class="flex-1 min-w-0">
          {/* Keep the star separate from the open action, even on narrow panels. */}
          <div class="flex items-center gap-1">
            <button
              type="button"
              onClick={(e) =>
                handleOpenReference(itemProps.reference, e.currentTarget)
              }
              class="min-w-0 flex-1 break-words text-left font-medium text-blue-600 dark:text-blue-400 hover:underline [@media(any-pointer:coarse)]:min-h-11"
              disabled={audioSaveState() === "retrying"}
              title="Open reference"
              aria-label="Open reference"
              ref={titleButton}
              id={`${listId}-title-${itemProps.reference.id}`}
              data-testid={`reference-link-${itemProps.reference.id}`}
            >
              {getReferencePrimaryLabel(itemProps.reference)}
            </button>

            <Show
              when={
                showActions() &&
                (editable() || isDefault()) &&
                props.onToggleFavorite
              }
            >
              <Tooltip>
                <TooltipTrigger
                  as={Button}
                  type="button"
                  variant="ghost"
                  size="icon"
                  class="size-8 shrink-0 text-muted-foreground aria-pressed:text-primary [@media(any-pointer:coarse)]:size-11"
                  aria-label={`Favorite ${getReferencePrimaryLabel(itemProps.reference)}`}
                  aria-pressed={isFavorite()}
                  aria-disabled={starDisabled()}
                  data-testid={`reference-favorite-button-${itemProps.reference.id}`}
                  onClick={() => {
                    if (!starDisabled())
                      return props.onToggleFavorite?.(itemProps.reference);
                  }}
                >
                  <Star
                    class="size-4"
                    fill={isFavorite() ? "currentColor" : "none"}
                    aria-hidden="true"
                  />
                </TooltipTrigger>
                <TooltipContent>{favoriteHint()}</TooltipContent>
              </Tooltip>
            </Show>
          </div>

          <div class="mt-1 flex flex-wrap items-center gap-1">
            <span class="mr-auto text-xs text-muted-foreground">
              <span aria-hidden="true">
                {getTypeIcon(itemProps.reference.refType)}
              </span>{" "}
              {getTypeLabel(itemProps.reference.refType)}
              <Show
                when={
                  !props.onToggleFavorite &&
                  canEditReference(itemProps.reference) &&
                  itemProps.reference.favorite === 1
                }
              >
                {" · Favorite"}
              </Show>
            </span>
            <Show when={audioSaveState()}>
              <Show
                when={audioSaveState() === "failed"}
                fallback={<output class="text-xs">Saving…</output>}
              >
                <span
                  role="alert"
                  class="text-xs text-red-700 dark:text-red-300"
                >
                  Couldn’t save this recording’s player changes.
                </span>
              </Show>
              <Button
                disabled={audioSaveState() === "retrying"}
                type="button"
                variant="outline"
                size="sm"
                onClick={(e) =>
                  handleOpenReference(
                    itemProps.reference,
                    titleButton ?? e.currentTarget
                  )
                }
              >
                Retry
              </Button>
            </Show>
            <Show when={editable() || (copyable() && props.onEditCopy)}>
              <div class="flex flex-wrap gap-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100 transition-opacity">
                <Show when={copyable() && props.onEditCopy}>
                  <Tooltip>
                    <TooltipTrigger
                      as={Button}
                      type="button"
                      disabled={props.savingFavorite}
                      onClick={() => props.onEditCopy?.(itemProps.reference)}
                      variant="ghost"
                      size="icon"
                      class="size-8 text-primary [@media(any-pointer:coarse)]:size-11"
                      aria-label="Edit a copy of this reference"
                      data-testid={`reference-edit-copy-${itemProps.reference.id}`}
                    >
                      <CopyPlus class="h-4 w-4" aria-hidden="true" />
                    </TooltipTrigger>
                    <TooltipContent class="max-w-60">
                      Edit a copy. Save creates your own reference and leaves
                      the original unchanged.
                    </TooltipContent>
                  </Tooltip>
                </Show>
                <Show when={editable() && props.onEdit}>
                  <Button
                    type="button"
                    onClick={() => props.onEdit!(itemProps.reference)}
                    disabled={props.savingFavorite}
                    variant="ghost"
                    size="icon"
                    class="size-8 text-primary [@media(any-pointer:coarse)]:size-11"
                    title="Edit reference"
                    aria-label="Edit reference"
                    data-testid={`reference-edit-button-${itemProps.reference.id}`}
                  >
                    <SquarePen class="h-4 w-4" />
                  </Button>
                </Show>

                <Show when={editable() && props.onDelete}>
                  <Button
                    type="button"
                    onClick={() => props.onDelete!(itemProps.reference.id)}
                    disabled={props.savingFavorite}
                    variant="destructive-ghost"
                    size="icon"
                    class="size-8 [@media(any-pointer:coarse)]:size-11"
                    title="Delete reference"
                    aria-label="Delete reference"
                    data-testid={`reference-delete-button-${itemProps.reference.id}`}
                  >
                    <Trash2 class="h-4 w-4" />
                  </Button>
                </Show>
              </div>
            </Show>
          </div>

          <Show when={visibility()}>
            <div
              class="mt-1 text-xs font-medium text-primary"
              data-testid={`reference-visibility-badge-${itemProps.reference.id}`}
            >
              {visibility()}
            </div>
          </Show>

          {/* Comment */}
          <Show when={itemProps.reference.comment}>
            <p class="text-sm text-gray-600 dark:text-gray-300 mt-2">
              {itemProps.reference.comment}
            </p>
          </Show>

          {/* URL (if title exists and is different) */}
          <Show
            when={
              itemProps.reference.title &&
              itemProps.reference.title !==
                getReferenceUrlLabel(itemProps.reference)
            }
          >
            <button
              type="button"
              onClick={(e) =>
                handleOpenReference(itemProps.reference, e.currentTarget)
              }
              id={`${listId}-url-${itemProps.reference.id}`}
              class="mt-1 block break-all text-left text-xs text-gray-400 hover:text-blue-500 dark:text-gray-500 dark:hover:text-blue-400"
            >
              {getReferenceUrlLabel(itemProps.reference)}
            </button>
          </Show>
        </div>
      </li>
    );
  };

  return (
    <ul class="space-y-3 list-none" data-testid="references-list">
      {/* Empty state */}
      <Show when={props.references.length === 0}>
        <div class="py-8 text-center text-muted-foreground">
          <p class="text-sm italic">No references yet</p>
          <p class="text-xs mt-1">
            Add links to videos, sheet music, or articles
          </p>
        </div>
      </Show>

      {/* Grouped by type */}
      <Show when={props.groupByType && props.references.length > 0}>
        <For
          each={Array.from(groupReferencesByType(props.references).entries())}
        >
          {([type, refs]) => (
            <div>
              <h4 class="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-2 flex items-center gap-2">
                <span>{getTypeIcon(type)}</span>
                <span>{getTypeLabel(type)}</span>
                <span class="text-xs font-normal text-gray-500">
                  ({refs.length})
                </span>
              </h4>
              <div class="space-y-2">
                <For each={refs}>
                  {(ref) => <ReferenceItem reference={ref} />}
                </For>
              </div>
            </div>
          )}
        </For>
      </Show>

      {/* Sync returns new row objects. Keep the audio player's focus target
          mounted by ID while reading the latest row at its current position. */}
      <Show when={!props.groupByType && props.references.length > 0}>
        <For each={props.references.map((ref) => ref.id)}>
          {(_, index) => (
            <ReferenceItem reference={props.references[index()]} />
          )}
        </For>
      </Show>
    </ul>
  );
};
