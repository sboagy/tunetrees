/**
 * TuneStackedList
 *
 * Mobile-optimised stacked list view for tune data.
 * Rendered instead of the full TanStack table on viewports narrower than the
 * Tailwind `md` breakpoint (< 768 px).
 *
 * Each item shows a prioritised subset of fields stacked vertically (title,
 * type badges, mode text, and purpose-specific secondary info) with a minimum 44 px
 * touch target, dark-mode support, and current-row highlight.
 *
 * This is intentionally NOT a card grid – items are full-width single-column
 * list rows that maintain the "list" mental model of the desktop table while
 * fitting narrow viewports without horizontal scrolling.
 */

import { ChevronDown, ChevronRight } from "lucide-solid";
import { For, type JSX, Show } from "solid-js";
import { getRecallEvalDisplay } from "./evaluation-display";
import { GoalBadge } from "./GoalBadge";
import { PracticeEvaluationCell } from "./PracticeEvaluationCell";
import { ScheduledOverridePicker } from "./ScheduledOverridePicker";
import { TuneTitle } from "./TuneTitle";
import type { ICellEditorCallbacks, TablePurpose } from "./types";

// ── Helpers ──────────────────────────────────────────────────────────────────

const DEFAULT_GOAL = "recall";

function formatJustDate(dateStr: string | null | undefined): string {
  if (!dateStr) return "—";
  const date = new Date(dateStr);
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  });
}

function getRelativeLabel(value: string | null | undefined): {
  label: string;
  colorClass: string;
} {
  if (!value) return { label: "—", colorClass: "text-gray-400" };
  const date = new Date(value);
  const now = new Date();
  const dateOnly = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate()
  );
  const nowOnly = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.round(
    (dateOnly.getTime() - nowOnly.getTime()) / (1000 * 60 * 60 * 24)
  );
  let colorClass: string;
  if (diffDays < 0) colorClass = "text-red-600 dark:text-red-400";
  else if (diffDays === 0) colorClass = "text-orange-600 dark:text-orange-400";
  else if (diffDays <= 7) colorClass = "text-yellow-600 dark:text-yellow-400";
  else colorClass = "text-green-600 dark:text-green-400";

  let label: string;
  if (diffDays === 0) {
    label = "Today";
  } else if (diffDays === -1) {
    label = "Yesterday";
  } else if (diffDays < 0) {
    label = `${Math.abs(diffDays)}d overdue`;
  } else if (diffDays === 1) {
    label = "Tomorrow";
  } else {
    label = `In ${diffDays}d`;
  }

  return { label, colorClass };
}

// ── Sub-components ────────────────────────────────────────────────────────────

const TypeBadge = (props: {
  value: string | null | undefined;
  onClick?: () => void;
}) => (
  <Show when={props.value}>
    {/* Render as an interactive button only when a click handler is wired;
        otherwise fall back to a plain span to avoid a misleading affordance. */}
    <Show
      when={props.onClick}
      fallback={
        <span class="inline-flex items-center px-1.5 py-0.5 rounded text-xs bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200">
          {props.value}
        </span>
      }
    >
      <button
        type="button"
        class="pointer-events-auto relative z-20 inline-flex items-center px-1.5 py-0.5 rounded text-xs bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 hover:bg-blue-200 dark:hover:bg-blue-800 cursor-pointer transition-colors"
        onClick={(e) => {
          e.stopPropagation();
          props.onClick?.();
        }}
        aria-label={
          props.value ? `Open rhythm player for ${props.value}` : undefined
        }
        title={props.value ? `Click to play ${props.value} rhythm` : undefined}
      >
        {props.value}
      </button>
    </Show>
  </Show>
);

const ModeText = (props: { value: string | null | undefined }) => (
  <Show when={props.value}>
    <span class="text-xs text-muted-foreground">{props.value}</span>
  </Show>
);

const BucketBadge = (props: { value: string | null | undefined }) => {
  const colors: Record<string, string> = {
    "Due Today":
      "bg-green-100 dark:bg-green-900/30 text-green-800 dark:text-green-200",
    Lapsed:
      "bg-orange-100 dark:bg-orange-900/30 text-orange-800 dark:text-orange-200",
    New: "bg-blue-100 dark:bg-blue-900/30 text-blue-800 dark:text-blue-200",
    "Old Lapsed":
      "bg-purple-100 dark:bg-purple-900/30 text-purple-800 dark:text-purple-200",
  };
  const label = props.value ?? "Due Today";
  const colorClass =
    colors[label] ??
    "bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-400";
  return (
    <span
      class={`inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium ${colorClass}`}
    >
      {label}
    </span>
  );
};

const StateBadge = (props: { value: number | null | undefined }) => {
  const statuses: Record<number, { label: string; class: string }> = {
    0: {
      label: "New",
      class:
        "bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-400 text-xs px-1.5 py-0.5 rounded",
    },
    1: {
      label: "Learning",
      class:
        "bg-yellow-100 dark:bg-yellow-900 text-yellow-800 dark:text-yellow-200 text-xs px-1.5 py-0.5 rounded",
    },
    2: {
      label: "Review",
      class:
        "bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200 text-xs px-1.5 py-0.5 rounded",
    },
    3: {
      label: "Relearning",
      class:
        "bg-orange-100 dark:bg-orange-900 text-orange-800 dark:text-orange-200 text-xs px-1.5 py-0.5 rounded",
    },
  };
  const status =
    props.value == null ? null : (statuses[props.value] ?? statuses[0]);
  return (
    <Show when={status}>
      <span class={status!.class}>{status!.label}</span>
    </Show>
  );
};

const OwnershipBadge = (props: { value: string | null | undefined }) => {
  const isPrivate = Boolean(props.value);
  const label = isPrivate ? "Private" : "Public";
  const colorClass = isPrivate
    ? "bg-purple-100 dark:bg-purple-900 text-purple-800 dark:text-purple-200"
    : "bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-400";

  return (
    <span
      class={`inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium ${colorClass}`}
    >
      {label}
    </span>
  );
};

// ── Types ─────────────────────────────────────────────────────────────────────

/**
 * Minimum data shape expected by TuneStackedList.
 * The component accesses these fields from tune rows across all three grid
 * purposes (scheduled / repertoire / catalog).  Fields beyond `id` are
 * optional because not all purposes populate every column.
 */
export interface IStackedListRow {
  id: string | number;
  stacked_row_id?: string;
  stacked_depth?: number;
  stacked_can_expand?: boolean;
  stacked_is_expanded?: boolean;
  stacked_kind?: "tune" | "tune_set";
  tuneSetRef?: string | null;
  /** Aliased tune id used in scheduled rows (from daily_practice_queue join) */
  tune_id?: string | number;
  title?: string | null;
  type?: string | null;
  mode?: string | null;
  structure?: string | null;
  incipit?: string | null;
  artist?: string | null;
  release_year?: string | number | null;
  composer?: string | null;
  genre?: string | null;
  favorite_url?: string | null;
  favoriteUrl?: string | null;
  primary_origin?: string | null;
  primaryOrigin?: string | null;
  id_foreign?: string | null;
  idForeign?: string | null;
  private_for?: string | null;
  privateFor?: string | null;
  // Scheduled-specific
  bucket?: string | null;
  recall_eval?: string | null;
  completed_at?: string | null; // Timestamp when evaluation was submitted
  learned?: string | null;
  latest_practiced?: string | null;
  latest_quality?: number | null;
  latest_easiness?: number | null;
  latest_stability?: number | null;
  latest_interval?: number | null;
  latest_technique?: string | null;
  // latest_due is used in both scheduled (FSRS next-review date) and repertoire (due date display)
  latest_due?: string | null;
  // Repertoire-specific
  latest_state?: number | null;
  goal?: string | null;
  latest_goal?: string | null;
  tags?: string | null;
  purpose?: string | null;
  note_private?: string | null;
  note_public?: string | null;
  has_override?: number | null;
  has_staged?: number | null;
  // scheduled is used in both scheduled and repertoire (manual override date)
  scheduled?: string | null;
}

// ── Props ─────────────────────────────────────────────────────────────────────

export interface ITuneStackedListProps {
  data: IStackedListRow[];
  tablePurpose: TablePurpose;
  currentRowId?: string | number;
  onRowClick?: (row: IStackedListRow) => void;
  onRowDoubleClick?: (row: IStackedListRow) => void;
  enableRowSelection?: boolean;
  canSelectRow?: (row: IStackedListRow) => boolean;
  selectedRowIds?: Record<string, boolean>;
  onRowSelectionChange?: (row: IStackedListRow, checked: boolean) => void;
  onRowToggleExpanded?: (row: IStackedListRow) => void;
  cellCallbacks?: ICellEditorCallbacks;
  /**
   * Column visibility state from the TanStack table instance.
   * Controls which fields are rendered in each stacked list item.
   * A column is visible when its value is `true` or not present in the map.
   * Mirrors the same visibility object used by the desktop table.
   */
  columnVisibility?: Record<string, boolean>;
}

// ── Component ─────────────────────────────────────────────────────────────────

export const TuneStackedList = (props: ITuneStackedListProps) => {
  /**
   * Returns true when the given column should be rendered.
   * A column is considered visible unless it is explicitly set to `false` in
   * the `columnVisibility` map.  When the map is absent or empty every field
   * defaults to visible (backward-compatible behaviour).
   */
  const isColVisible = (columnId: string): boolean => {
    const vis = props.columnVisibility;
    if (!vis || Object.keys(vis).length === 0) return true;
    return vis[columnId] !== false;
  };

  const renderLabeledValue = (
    label: string,
    value: string | number,
    valueClass = "text-gray-700 dark:text-gray-300"
  ): JSX.Element => (
    <span>
      {label}: <span class={valueClass}>{String(value)}</span>
    </span>
  );

  const renderRelativeValue = (
    label: string,
    value: string | null | undefined
  ): JSX.Element => {
    const rel = getRelativeLabel(value);
    return renderLabeledValue(label, rel.label, rel.colorClass);
  };

  return (
    <div
      class="flex-1 overflow-y-auto"
      data-testid={`tunes-grid-${props.tablePurpose}`}
    >
      <ul
        class="divide-y divide-gray-200 dark:divide-gray-700"
        aria-label="Tunes list"
      >
        <For each={props.data}>
          {(item) => {
            const itemId = item.tune_id ?? item.id;
            const rowId = String(item.stacked_row_id ?? item.id);
            const checkboxIdentifier = String(item.id);
            const rowDepth = item.stacked_depth ?? 0;
            const canExpand = item.stacked_can_expand === true;
            const isExpanded = item.stacked_is_expanded === true;
            const isTuneSet = item.stacked_kind === "tune_set";
            const belongsToSet =
              isTuneSet ||
              (typeof item.tuneSetRef === "string" &&
                item.tuneSetRef.length > 0);
            const isSelected = () =>
              props.currentRowId != null &&
              String(props.currentRowId) === String(itemId);
            const isRowChecked = () => props.selectedRowIds?.[rowId] === true;
            const showsRowSelection = () =>
              props.enableRowSelection === true &&
              (props.canSelectRow?.(item) ?? true);

            const title = item.title ?? "(Untitled)";
            const primaryOrigin =
              item.primary_origin ?? item.primaryOrigin ?? null;
            const idForeign = item.id_foreign ?? item.idForeign ?? null;
            const privateFor = item.private_for ?? item.privateFor ?? null;
            const titleVisible = () => isColVisible("title");
            const idVisible = () => isColVisible("id") && item.id != null;
            const showIdInMetadata = () => titleVisible() && idVisible();
            const goalValue = item.goal ?? item.latest_goal;
            const goalDisplayValue = goalValue || DEFAULT_GOAL;
            const onGoalChange = props.cellCallbacks?.onGoalChange;
            const recallEval = getRecallEvalDisplay(item.recall_eval);
            const displayedScheduled =
              item.scheduled ?? item.latest_due ?? null;
            const scheduledDisplay = displayedScheduled
              ? getRelativeLabel(displayedScheduled)
              : null;
            const rowStateClass = () => {
              if (isSelected()) {
                return "bg-blue-50 dark:bg-blue-900/25 border-l-2 border-blue-400 dark:border-blue-500";
              }
              if (belongsToSet) {
                return "bg-emerald-100/80 hover:bg-emerald-100 border-l-2 border-emerald-300/80 dark:bg-emerald-950/45 dark:hover:bg-emerald-900/40 dark:border-emerald-800/80";
              }
              return "hover:bg-gray-50 dark:hover:bg-gray-800/50";
            };

            const tuneMetadata = (): JSX.Element[] => [
              ...(isColVisible("structure") && item.structure
                ? [
                    renderLabeledValue(
                      "Structure",
                      item.structure,
                      "font-mono text-gray-700 dark:text-gray-300"
                    ),
                  ]
                : []),
              ...(isColVisible("incipit") && item.incipit
                ? [
                    renderLabeledValue(
                      "Incipit",
                      item.incipit,
                      "font-mono text-gray-700 dark:text-gray-300"
                    ),
                  ]
                : []),
              ...(isColVisible("genre") && item.genre
                ? [renderLabeledValue("Genre", item.genre)]
                : []),
              ...(isColVisible("composer") && item.composer
                ? [renderLabeledValue("Composer", item.composer)]
                : []),
              ...(isColVisible("artist") && item.artist
                ? [renderLabeledValue("Artist", item.artist)]
                : []),
              ...(isColVisible("release_year") && item.release_year != null
                ? [renderLabeledValue("Year", item.release_year)]
                : []),
            ];

            const practiceMetadata = (): JSX.Element[] =>
              props.tablePurpose === "catalog"
                ? []
                : [
                    ...(isColVisible("learned") && item.learned
                      ? [
                          renderLabeledValue(
                            "Learned",
                            formatJustDate(item.learned)
                          ),
                        ]
                      : []),
                    ...(isColVisible("latest_due") && item.latest_due
                      ? [renderRelativeValue("Due", item.latest_due)]
                      : []),
                    ...(isColVisible("latest_practiced") &&
                    item.latest_practiced
                      ? [
                          renderLabeledValue(
                            "Practiced",
                            formatJustDate(item.latest_practiced)
                          ),
                        ]
                      : []),
                    ...(isColVisible("recall_eval") && recallEval
                      ? [
                          renderLabeledValue(
                            "Recall Eval",
                            recallEval.label,
                            recallEval.colorClass
                          ),
                        ]
                      : []),
                    ...(isColVisible("latest_quality") &&
                    item.latest_quality != null
                      ? [renderLabeledValue("Quality", item.latest_quality)]
                      : []),
                    ...(isColVisible("latest_easiness") &&
                    item.latest_easiness != null
                      ? [
                          renderLabeledValue(
                            "Easiness",
                            item.latest_easiness.toFixed(2)
                          ),
                        ]
                      : []),
                    ...(isColVisible("latest_stability") &&
                    item.latest_stability != null
                      ? [
                          renderLabeledValue(
                            "Stability",
                            item.latest_stability.toFixed(1)
                          ),
                        ]
                      : []),
                    ...(isColVisible("latest_interval") &&
                    item.latest_interval != null
                      ? [
                          renderLabeledValue(
                            "Interval",
                            `${item.latest_interval}d`
                          ),
                        ]
                      : []),
                  ];

            const auxiliaryMetadata = (): JSX.Element[] => {
              const entries: JSX.Element[] = [];

              if (isColVisible("tags") && item.tags) {
                entries.push(renderLabeledValue("Tags", item.tags));
              }
              if (isColVisible("purpose") && item.purpose) {
                entries.push(renderLabeledValue("Purpose", item.purpose));
              }
              if (isColVisible("note_private") && item.note_private) {
                entries.push(
                  renderLabeledValue("Private Note", item.note_private)
                );
              }
              if (isColVisible("note_public") && item.note_public) {
                entries.push(
                  renderLabeledValue("Public Note", item.note_public)
                );
              }
              if (isColVisible("has_override") && item.has_override === 1) {
                entries.push(
                  <span class="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-purple-100 dark:bg-purple-900 text-purple-800 dark:text-purple-200">
                    Override
                  </span>
                );
              }
              if (isColVisible("has_staged") && item.has_staged === 1) {
                entries.push(
                  <span class="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-yellow-100 dark:bg-yellow-900 text-yellow-800 dark:text-yellow-200">
                    Staged
                  </span>
                );
              }
              if (isColVisible("private_for")) {
                entries.push(
                  <span>
                    Ownership: <OwnershipBadge value={privateFor} />
                  </span>
                );
              }
              if (isColVisible("id_foreign") && idForeign) {
                entries.push(
                  renderLabeledValue(
                    "External ID",
                    idForeign,
                    "font-mono text-gray-700 dark:text-gray-300"
                  )
                );
              }
              if (showIdInMetadata()) {
                entries.push(
                  renderLabeledValue(
                    "ID",
                    checkboxIdentifier,
                    "font-mono text-gray-700 dark:text-gray-300"
                  )
                );
              }

              return entries;
            };

            const metadataEntries = (): JSX.Element[] => [
              ...tuneMetadata(),
              ...practiceMetadata(),
              ...auxiliaryMetadata(),
            ];

            const activateRow = () => {
              props.onRowClick?.(item);
            };

            const openRow = () => {
              props.onRowDoubleClick?.(item);
            };

            const bindRowDoubleClick = (element: HTMLLIElement) => {
              element.addEventListener("dblclick", openRow);
            };

            const rowTestId = `stacked-item-${rowId}`;
            const rowActivatorTestId = `stacked-row-activate-${rowId}`;
            const rowAriaLabel = `Select tune ${title}`;
            const rowPressed = isSelected();
            const rowSelectedAttr = rowPressed ? "true" : undefined;

            return (
              <li
                ref={bindRowDoubleClick}
                class={`relative ${rowStateClass()}`}
                data-testid={rowTestId}
                data-selected={rowSelectedAttr}
              >
                <button
                  type="button"
                  class="absolute inset-0 z-10 w-full text-left"
                  data-testid={rowActivatorTestId}
                  aria-label={rowAriaLabel}
                  aria-pressed={rowPressed}
                  onClick={activateRow}
                />
                <div class="relative flex min-h-[44px] items-start gap-2.5 px-4 py-3 pointer-events-none">
                  <Show when={showsRowSelection()}>
                    <div class="pointer-events-auto relative z-20 flex h-10 w-10 flex-shrink-0 items-start justify-center pt-1">
                      <input
                        type="checkbox"
                        checked={isRowChecked()}
                        onClick={(event) => event.stopPropagation()}
                        onChange={(e) =>
                          props.onRowSelectionChange?.(
                            item,
                            e.currentTarget.checked
                          )
                        }
                        class="h-4 w-4 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label={`Select row ${checkboxIdentifier}`}
                        data-testid={`stacked-row-checkbox-${rowId}`}
                      />
                    </div>
                  </Show>

                  <div class="min-w-0 flex-1">
                    {/* Row 1: Title + primary badge (always shown) */}
                    <div class="flex items-start justify-between gap-2 min-h-[24px]">
                      <div
                        class="flex items-start gap-1.5 flex-1 min-w-0"
                        style={{ "padding-left": `${rowDepth * 1.25}rem` }}
                      >
                        <Show
                          when={canExpand}
                          fallback={
                            <span
                              class="w-5 flex-shrink-0"
                              aria-hidden="true"
                            />
                          }
                        >
                          <button
                            type="button"
                            class="pointer-events-auto relative z-20 mt-0.5 inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded border-0 bg-transparent text-gray-500 hover:text-blue-600 dark:text-gray-400 dark:hover:text-blue-400"
                            aria-label={
                              isExpanded ? "Collapse row" : "Expand row"
                            }
                            aria-expanded={isExpanded}
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onRowToggleExpanded?.(item);
                            }}
                          >
                            <Show
                              when={isExpanded}
                              fallback={
                                <ChevronRight size={14} aria-hidden="true" />
                              }
                            >
                              <ChevronDown size={14} aria-hidden="true" />
                            </Show>
                          </button>
                        </Show>
                        <div
                          class={`font-medium text-sm text-gray-900 dark:text-gray-100 leading-snug flex-1 min-w-0 ${isTuneSet ? "font-semibold" : ""}`}
                        >
                          <Show
                            when={titleVisible()}
                            fallback={
                              <Show
                                when={idVisible()}
                                fallback={
                                  <span class="text-gray-400 dark:text-gray-500 italic">
                                    Title hidden
                                  </span>
                                }
                              >
                                <span class="font-mono text-xs text-gray-600 dark:text-gray-400">
                                  {String(item.id)}
                                </span>
                              </Show>
                            }
                          >
                            <TuneTitle
                              tuneId={String(itemId)}
                              title={title}
                              primaryOrigin={primaryOrigin}
                              idForeign={idForeign}
                              stacked
                            />
                          </Show>
                        </div>
                      </div>
                      {/* Purpose-specific right badge, controlled by column visibility */}
                      <Show
                        when={
                          props.tablePurpose === "scheduled" &&
                          isColVisible("bucket")
                        }
                      >
                        <BucketBadge value={item.bucket} />
                      </Show>
                      <Show
                        when={
                          props.tablePurpose === "repertoire" &&
                          isColVisible("latest_state")
                        }
                      >
                        <StateBadge value={item.latest_state} />
                      </Show>
                    </div>

                    {/* Row 2: Type + Mode badges + purpose-specific interactive control */}
                    <div class="mt-1 flex flex-wrap items-center gap-1.5">
                      <Show
                        when={
                          !isTuneSet &&
                          (props.cellCallbacks?.renderPin ||
                            props.cellCallbacks?.renderInstruments)
                        }
                      >
                        <div class="pointer-events-auto relative z-20 flex items-center gap-1">
                          {isColVisible("practicePin") &&
                            props.cellCallbacks?.renderPin?.(
                              String(itemId),
                              title
                            )}
                          {isColVisible("instruments") &&
                            props.cellCallbacks?.renderInstruments?.(
                              String(itemId)
                            )}
                        </div>
                      </Show>
                      <Show when={isColVisible("type")}>
                        <div class="pointer-events-auto relative z-20">
                          <TypeBadge
                            value={item.type}
                            onClick={() => {
                              const tuneId = item.tune_id ?? item.id;
                              props.cellCallbacks?.onTypeBadgeClick?.({
                                tuneId: String(tuneId),
                                tuneTypeName: item.type ?? "",
                                genreId: item.genre ?? null,
                                genreName: null,
                                structure: item.structure ?? null,
                              });
                            }}
                          />
                        </div>
                      </Show>
                      <Show when={isColVisible("mode")}>
                        <ModeText value={item.mode} />
                      </Show>
                      <Show
                        when={
                          props.tablePurpose === "scheduled" &&
                          isColVisible("latest_state")
                        }
                      >
                        <StateBadge value={item.latest_state} />
                      </Show>

                      {/* Goal control (controlled by the "goal" column) */}
                      <Show
                        when={
                          props.tablePurpose !== "catalog" &&
                          isColVisible("goal")
                        }
                      >
                        <div class="pointer-events-auto relative z-20 flex-shrink-0">
                          <GoalBadge
                            value={goalDisplayValue}
                            goals={props.cellCallbacks?.goals}
                            onGoalChange={
                              onGoalChange
                                ? (newGoal) =>
                                    onGoalChange(String(itemId), newGoal)
                                : undefined
                            }
                          />
                        </div>
                      </Show>

                      <Show
                        when={
                          props.tablePurpose !== "catalog" &&
                          isColVisible("scheduled")
                        }
                      >
                        <div class="pointer-events-auto relative z-20 min-w-0 flex-shrink-0">
                          <Show
                            when={props.cellCallbacks?.onScheduledChange}
                            fallback={
                              <Show
                                when={scheduledDisplay}
                                fallback={
                                  <span class="text-gray-400 dark:text-gray-500">
                                    —
                                  </span>
                                }
                              >
                                <span
                                  class={`text-sm font-medium ${scheduledDisplay?.colorClass ?? ""}`}
                                >
                                  {scheduledDisplay?.label}
                                </span>
                              </Show>
                            }
                          >
                            <ScheduledOverridePicker
                              tuneId={String(itemId)}
                              value={item.scheduled ?? ""}
                              triggerLabel={scheduledDisplay?.label}
                              triggerTextClass={
                                scheduledDisplay
                                  ? `text-sm font-medium ${scheduledDisplay.colorClass}`
                                  : undefined
                              }
                              onChange={(newValue) => {
                                props.cellCallbacks?.onScheduledChange?.(
                                  String(itemId),
                                  newValue
                                );
                              }}
                            />
                          </Show>
                        </div>
                      </Show>

                      <Show
                        when={
                          props.tablePurpose === "scheduled" &&
                          isColVisible("evaluation")
                        }
                      >
                        <div class="pointer-events-auto relative z-20 ml-auto w-40 flex-shrink-0">
                          <PracticeEvaluationCell
                            tuneId={String(itemId)}
                            value={item.recall_eval ?? ""}
                            completed={!!item.completed_at}
                            model={props.cellCallbacks?.getEvaluationModel?.(
                              String(itemId)
                            )}
                            legacy={{
                              latestQuality: item.latest_quality,
                              latestTechnique: item.latest_technique,
                              recallEval: item.recall_eval,
                            }}
                            open={props.cellCallbacks?.getRecallEvalOpen?.(
                              String(itemId)
                            )}
                            onOpenChange={(open) =>
                              props.cellCallbacks?.setRecallEvalOpen?.(
                                String(itemId),
                                open
                              )
                            }
                            onChange={(value) =>
                              props.cellCallbacks?.onRecallEvalChange?.(
                                String(itemId),
                                value
                              )
                            }
                            onPracticeAgain={() =>
                              props.cellCallbacks?.onPracticeAgain?.(
                                String(itemId)
                              )
                            }
                            onRetry={() =>
                              props.cellCallbacks?.onRetryEvaluation?.(
                                String(itemId)
                              )
                            }
                          />
                        </div>
                      </Show>
                    </div>

                    {/* Row 3: Purpose-specific secondary info */}
                    <Show when={metadataEntries().length > 0}>
                      <div class="mt-1 text-xs text-gray-500 dark:text-gray-400 flex flex-wrap gap-x-3 gap-y-0.5">
                        <For each={metadataEntries()}>{(entry) => entry}</For>
                      </div>
                    </Show>
                  </div>
                </div>
              </li>
            );
          }}
        </For>
      </ul>
    </div>
  );
};
