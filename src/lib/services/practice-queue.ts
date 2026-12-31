import { sql } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { SqliteDatabase } from "../db/client-sqlite";
import { practiceTimestampSql } from "../db/practice-history-sql";
import {
  dayLabel,
  type QueueWindow,
  storedDayLabel,
} from "../utils/practice-day";
import { normalizePracticeTimestamp as utc } from "../utils/practice-history";
import { readEmptyWindows, readSelection } from "../utils/queue-date-storage";

export interface ActiveQueueWindowSummary extends QueueWindow {
  hasIncompleteRows: boolean;
  rowCount: number;
  conflictingMetadata: boolean;
}
type Metadata = Omit<QueueWindow, "createdAt" | "queueDate"> & {
  id: string;
  queueDate: string | null;
  generatedAt: string;
  active: number | null;
  completedAt: string | null;
};
const compareWindows = (a: QueueWindow, b: QueueWindow) =>
  b.queueDate.localeCompare(a.queueDate) ||
  utc(b.createdAt).localeCompare(utc(a.createdAt)) ||
  utc(b.windowStartUtc).localeCompare(utc(a.windowStartUtc));

/** Group by instant before interpreting old-client labels. Inactive rows still
 * carry creation metadata when the original named entry has been retired. */
export function summarizeWindows(
  rows: readonly Metadata[],
  empty: readonly QueueWindow[] = []
) {
  const groups = new Map<string, Metadata[]>();
  for (const row of rows) {
    const key = utc(row.windowStartUtc);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const summaries = new Map<string, ActiveQueueWindowSummary>();
  for (const [key, group] of groups) {
    group.sort(
      (a, b) =>
        utc(a.generatedAt).localeCompare(utc(b.generatedAt)) ||
        a.id.localeCompare(b.id)
    );
    const named = group.filter((row) => row.queueTimeZone);
    const source = named[0] ?? group[0];
    const zone = source.queueTimeZone;
    let storedLabel: string | null = null;
    for (const row of zone ? named : group) {
      storedLabel = storedDayLabel(row.queueDate);
      if (storedLabel) break;
    }
    const label =
      storedLabel ?? (zone ? dayLabel(new Date(key), zone) : key.slice(0, 10));
    const active = group.filter((row) => row.active === 1);
    summaries.set(key, {
      queueDate: label,
      windowStartUtc: source.windowStartUtc,
      windowEndUtc: source.windowEndUtc,
      queueTimeZone: zone,
      tzOffsetMinutesSnapshot: source.tzOffsetMinutesSnapshot,
      createdAt: group[0].generatedAt,
      rowCount: active.length,
      hasIncompleteRows: active.some((row) => !row.completedAt),
      conflictingMetadata: group.some(
        (row) =>
          utc(row.windowEndUtc) !== utc(source.windowEndUtc) ||
          (row.queueTimeZone && row.queueTimeZone !== zone)
      ),
    });
  }
  for (const marker of empty) {
    const key = utc(marker.windowStartUtc);
    if (!summaries.has(key))
      summaries.set(key, {
        ...marker,
        rowCount: 0,
        hasIncompleteRows: false,
        conflictingMetadata: false,
      });
  }
  return [...summaries.values()].sort(compareWindows);
}

export function sameQueueDestination(a?: QueueWindow, b?: QueueWindow) {
  if (!a || !b) return a === b;
  return (
    a.queueDate === b.queueDate &&
    a.queueTimeZone === b.queueTimeZone &&
    utc(a.windowStartUtc) === utc(b.windowStartUtc) &&
    utc(a.windowEndUtc) === utc(b.windowEndUtc)
  );
}

/** Summaries arrive in canonical Latest order, including same-date tie breaks. */
export function defaultQueueForDate(
  windows: readonly ActiveQueueWindowSummary[],
  date: string
) {
  return windows.find((window) => window.queueDate === date);
}

export function visibleQueueWindows(
  summaries: readonly ActiveQueueWindowSummary[],
  markers: readonly QueueWindow[]
) {
  const marked = new Set(markers.map((w) => utc(w.windowStartUtc)));
  return summaries.filter(
    (w) => w.rowCount > 0 || marked.has(utc(w.windowStartUtc))
  );
}

type Database = SqliteDatabase | BetterSQLite3Database;
/** Count the exact window, including hidden rows and repeat ratings on completed entries. */
export function readUnfinishedPractice(
  db: Database,
  owner: string,
  repertoire: string,
  start: string
) {
  const timestamp = sql.raw(practiceTimestampSql("q.window_start_utc"));
  const [work] = db.all<{ unrated: number; ratings: number }>(sql`
    SELECT count(CASE WHEN q.completed_at IS NULL AND d.queue_entry_id IS NULL THEN 1 END) AS unrated,
           count(d.queue_entry_id) AS ratings
    FROM daily_practice_queue q LEFT JOIN table_transient_data d
      ON d.queue_entry_id=q.id AND d.user_id=q.user_ref AND d.repertoire_id=q.repertoire_ref
      AND d.tune_id=q.tune_ref AND coalesce(d.evaluation_id,d.recall_eval,d.practiced) IS NOT NULL
    WHERE q.active=1 AND q.user_ref=${owner} AND q.repertoire_ref=${repertoire}
      AND ${timestamp}=${utc(start)}`);
  return work;
}

export function readQueueInventory(
  db: Database,
  owner: string,
  repertoire: string
) {
  const rows =
    db.all<Metadata>(sql`SELECT id, queue_date AS queueDate, window_start_utc AS windowStartUtc,
    window_end_utc AS windowEndUtc, queue_time_zone AS queueTimeZone, generated_at AS generatedAt,
    tz_offset_minutes_snapshot AS tzOffsetMinutesSnapshot, active, completed_at AS completedAt
    FROM daily_practice_queue WHERE user_ref=${owner} AND repertoire_ref=${repertoire}`);
  const markers = readEmptyWindows(owner, repertoire);
  const summaries = summarizeWindows(rows, markers);
  return { summaries, visible: visibleQueueWindows(summaries, markers) };
}
export function readQueueWindows(
  db: Database,
  owner: string,
  repertoire: string
) {
  return readQueueInventory(db, owner, repertoire).visible;
}
/** Other tabs resume the same exact selection as Practice. Mutations use the default for that date. */
export function readPreferredQueue(
  db: Database,
  owner: string,
  repertoire: string
) {
  const windows = readQueueWindows(db, owner, repertoire);
  const preference = readSelection(owner, repertoire);
  const selected =
    windows.find((w) => utc(w.windowStartUtc) === preference?.start) ??
    windows[0];
  const destination =
    selected && defaultQueueForDate(windows, selected.queueDate);
  return { selected, destination };
}

export async function getRecentActiveQueueWindows(
  db: Database,
  owner: string,
  repertoire: string,
  limit = 5,
  offset = 0,
  maxDate?: string
) {
  return readQueueWindows(db, owner, repertoire)
    .filter((w) => !maxDate || w.queueDate <= maxDate)
    .slice(offset, offset + limit);
}
export async function getLatestActiveQueueWindow(
  db: Database,
  owner: string,
  repertoire: string
) {
  return (
    readQueueWindows(db, owner, repertoire)[0] ?? {
      windowStartUtc: null,
      hasIncompleteRows: false,
      rowCount: 0,
    }
  );
}
