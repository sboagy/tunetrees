/**
 * Grid Types for TuneTrees
 *
 * Shared types and interfaces for the tune grid components.
 * Based on the practice_list_staged view and legacy implementation.
 */

import type { JSX } from "solid-js";
import type { ITuneOverview } from "../../lib/db/view-types";
import type { PracticeEvaluationModel } from "../../lib/goals/practice-session";

/**
 * Table purpose identifier - determines which grid variant to use
 */
export type TablePurpose = "scheduled" | "repertoire" | "catalog" | "setlists";

/**
 * Supported layout modes for tune collections
 */
export type TableViewMode = "grid" | "list";

/**
 * Tune overview data structure from practice_list_staged view
 * Combines tune data with practice records and transient staging data
 */
export type { ITuneOverview };

/**
 * Column sizing state
 */
export interface IColumnSizing {
  [key: string]: number;
}

/**
 * Column order state
 */
export type IColumnOrder = string[];

/**
 * Column visibility state
 */
export interface IColumnVisibility {
  [key: string]: boolean;
}

/**
 * Column pinning state
 */
export interface IColumnPinning {
  /** v8 persisted physical pinning keys, retained only for migration. */
  left?: string[];
  right?: string[];
  /** v9 logical pinning keys. */
  start?: string[];
  end?: string[];
}

/**
 * Extended table state with persistence
 */
export interface ITableStateExtended {
  columnSizing?: IColumnSizing;
  columnOrder?: IColumnOrder;
  columnVisibility?: IColumnVisibility;
  columnPinning?: IColumnPinning;
  viewMode?: TableViewMode;
  scrollTop?: number;
  sorting?: Array<{ id: string; desc: boolean }>;
  globalFilter?: string;
  rowSelection?: { [key: string]: boolean };
}

/**
 * Optional TanStack table meta used by shared display-option controls
 */
export interface ITableDisplayOptionsMeta {
  getViewMode?: () => TableViewMode;
  setViewMode?: (mode: TableViewMode) => void;
}

/**
 * Table state persistence key
 */
export interface ITableStateKey {
  userId: string;
  tablePurpose: TablePurpose;
  repertoireId: string;
}

/**
 * Props for grid components
 */
export interface IGridBaseProps {
  userId: string;
  repertoireId?: string;
  tablePurpose: TablePurpose;
  onTuneSelect?: (tune: ITuneOverview) => void;
  getEvaluationModel?: (tuneId: string) => PracticeEvaluationModel;
  onPracticeAgain?: (tuneId: string) => void;
  onRetryEvaluation?: (tuneId: string) => void;
  onRecallEvalChange?: (tuneId: string, newValue: string) => void;
  onGoalChange?: (tuneId: string, newValue: string | null) => void;
  onScheduledChange?: (tuneId: string, newValue: string | null) => void;
  onSelectionChange?: (selectedCount: number) => void;
  // Practice toolbar callbacks
  onEvaluationsCountChange?: (count: number) => void;
  onTableInstanceChange?: (table: any) => void;
  // Deprecated: onClearEvaluationsReady removed in favor of parent-managed clearing
  // onClearEvaluationsReady?: (callback: () => void) => void;
  // Flashcard mode callback
  onTunesChange?: (tunes: ITuneOverview[]) => void;
  // Table instance callback
  onTableReady?: (table: any) => void;
  // Column visibility
  columnVisibility?: IColumnVisibility;
  onColumnVisibilityChange?: (visibility: IColumnVisibility) => void;
  // Search and filter props
  searchQuery?: string;
  selectedTypes?: string[];
  selectedModes?: string[];
  selectedGenres?: string[];
  selectedGenreNames?: string[];
  selectedTuneIds?: string[];
  allGenres?: Array<{
    id: string;
    name: string | null;
    region: string | null;
    description: string | null;
  }>;
  selectedRepertoireIds?: string[];
  // Loading/error state for grid data
  isLoading?: boolean;
  loadError?: unknown;
  // Practice-specific props
  practiceListData?: any[]; // Pre-fetched practice list data (required for TunesGridScheduled)
  // Evaluation state management (for flashcard/grid coordination)
  evaluations?: Record<string, string>; // External evaluation state (keyed by tune ID string)
}

/**
 * Footer statistics
 */
export interface IFooterStats {
  lapsedCount?: number | null;
  currentCount?: number | null;
  futureCount?: number | null;
  newCount?: number | null;
  reviewedTodayCount?: number | null;
  toBePracticedCount?: number | null;
  reviewedCount?: number | null;
}

/**
 * Scheduling state for styling rows
 */
export type SchedulingState =
  | "lapsed"
  | "current"
  | "future"
  | "new"
  | "reviewed";

/**
 * Minimal goal descriptor used in grid dropdowns.
 * Matches the shape returned by getGoals() but avoids a direct DB type import.
 */
export interface IGoalOption {
  displayName?: string | null;
  description?: string | null;
  id: string;
  name: string;
}

/**
 * Cell editor callback signatures
 */
export interface ICellEditorCallbacks {
  renderPin?: (tuneId: string, title: string) => JSX.Element;
  renderInstruments?: (tuneId: string) => JSX.Element;
  getEvaluationModel?: (tuneId: string) => PracticeEvaluationModel;
  onPracticeAgain?: (tuneId: string) => void;
  onRetryEvaluation?: (tuneId: string) => void;
  onRecallEvalChange?: (tuneId: string, newValue: string) => void;
  getRecallEvalOpen?: (tuneId: string) => boolean;
  setRecallEvalOpen?: (tuneId: string, open: boolean) => void;
  onGoalChange?: (tuneId: string, newValue: string | null) => void;
  onNotePrivateChange?: (tuneId: string, newValue: string) => void;
  onNotePublicChange?: (tuneId: string, newValue: string) => void;
  /** Called when the user sets or clears a schedule override from the grid cell. */
  onScheduledChange?: (tuneId: string, newValue: string | null) => void;
  /** Reactive accessor for the list of available goals (for the GoalBadge dropdown). */
  goals?: () => IGoalOption[];
  /**
   * Called when the user clicks a type badge (e.g. "Reel") in a tune row.
   * Receives the tune id, type name, genre, and structure so the consumer
   * can open a RhythmPlayer dialog scoped to that tune.
   */
  onTypeBadgeClick?: (params: {
    tuneId: string;
    tuneTypeName: string;
    genreId: string | null;
    genreName: string | null;
    structure: string | null;
  }) => void;
}
