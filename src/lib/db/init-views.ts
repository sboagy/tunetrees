/**
 * SQLite Database Views Initialization
 *
 * Creates essential database views in the local SQLite WASM database.
 * These views aggregate data from multiple tables for efficient querying.
 *
 * Views created:
 * 1. view_repertoire_joined - Repertoires with instrument info
 * 2. practice_list_joined - Tunes with practice records and metadata
 * 3. practice_list_staged - Extended practice view with transient data
 *
 * Note: SQLite syntax differs from PostgreSQL:
 * - No STRING_AGG() - use GROUP_CONCAT() instead
 * - No DISTINCT ON() - use window functions for latest-row selection
 * - Boolean as INTEGER (0/1)
 *
 * @module lib/db/init-views
 */

import type { BrowserSqliteDatabase as SqliteDatabase } from "oosync/runtime/browser-sqlite";
import {
  latestPracticeRecordsSql,
  practiceHistoryOrderSql,
  practiceTimestampSql,
} from "./practice-history-sql";
import { sqliteResult } from "./sqlite-result";

/**
 * View 1: Repertoire with Instrument Information
 *
 * Joins repertoires with their instrument details.
 * Used for repertoire selection and display.
 */
const VIEW_REPERTOIRE_JOINED = /* sql */ `
CREATE VIEW IF NOT EXISTS view_repertoire_joined AS
SELECT
  p.repertoire_id AS repertoire_id,
  p.user_ref,
  p.deleted AS repertoire_deleted,
  p.instrument_ref,
  p.genre_default AS repertoire_genre_default,
  i.private_to_user,
  i.instrument,
  i.description,
  i.genre_default AS instrument_genre_default,
  COALESCE(p.genre_default, i.genre_default) AS genre_default,
  i.deleted AS instrument_deleted
FROM
  repertoire p
  JOIN instrument i ON p.instrument_ref = i.id
`;

// Older databases can contain several active overrides for a user and tune.
// Pick one whole record so a metadata join cannot multiply a queue entry.
const activeTuneOverrideJoin = `LEFT JOIN (
    SELECT o.*, ROW_NUMBER() OVER (
      PARTITION BY o.user_ref, o.tune_ref
      ORDER BY ${practiceTimestampSql("o.last_modified_at")} DESC, o.id DESC
    ) AS override_rank
    FROM tune_override o WHERE o.deleted = 0
  ) tune_override ON tune_override.tune_ref = tune.id
    AND tune_override.user_ref = repertoire.user_ref AND tune_override.override_rank = 1`;

/**
 * View 2: Practice List with Latest Practice Record
 *
 * Aggregates tunes with their latest practice records, tags, notes, and references.
 * This is the main view for practice queue and tune grids.
 *
 * SQLite differences from PostgreSQL version:
 * - Uses GROUP_CONCAT(tag.tag_text, ' ') instead of STRING_AGG()
 * - Uses ROW_NUMBER() windowing instead of DISTINCT ON() for latest record selection
 * - Boolean fields as INTEGER (0/1)
 */
const PRACTICE_LIST_JOINED = /* sql */ `
CREATE VIEW IF NOT EXISTS practice_list_joined AS
SELECT
  tune.id AS id,
  COALESCE(tune_override.title, tune.title) AS title,
  COALESCE(tune_override.type, tune.type) AS type,
  COALESCE(tune_override.structure, tune.structure) AS structure,
  COALESCE(tune_override.mode, tune.mode) AS mode,
  COALESCE(tune_override.incipit, tune.incipit) AS incipit,
  COALESCE(tune_override.genre, tune.genre) AS genre,
  tune.deleted,
  tune.private_for,
  repertoire_tune.learned AS learned,
  repertoire_tune.goal,
  repertoire_tune.scheduled,
  repertoire_tune.current,
  practice_record.state AS latest_state,
  practice_record.practiced AS latest_practiced,
  practice_record.quality AS latest_quality,
  practice_record.easiness AS latest_easiness,
  practice_record.difficulty AS latest_difficulty,
  practice_record.interval AS latest_interval,
  practice_record.stability AS latest_stability,
  practice_record.step AS latest_step,
  practice_record.repetitions AS latest_repetitions,
  practice_record.due AS latest_due,
  practice_record.goal AS latest_goal,
  practice_record.technique AS latest_technique,
  (
    SELECT GROUP_CONCAT(tag.tag_text, ' ')
    FROM tag
    WHERE tag.tune_ref = tune.id
      AND tag.user_ref = repertoire.user_ref
  ) AS tags,
  repertoire_tune.repertoire_ref,
  repertoire.user_ref,
  repertoire_tune.deleted AS repertoire_deleted,
  (
    SELECT GROUP_CONCAT(note.note_text, ' ')
    FROM note
    WHERE note.tune_ref = tune.id
      AND note.user_ref = repertoire.user_ref
  ) AS notes,
  (
    SELECT ref.url
    FROM reference ref
    WHERE ref.tune_ref = tune.id
      AND ref.user_ref = repertoire.user_ref
      AND ref.favorite = 1
    LIMIT 1
  ) AS favorite_url,
  CASE
    WHEN tune_override.user_ref = repertoire.user_ref THEN 1
    ELSE 0
  END AS has_override
FROM
  tune
  LEFT JOIN repertoire_tune ON repertoire_tune.tune_ref = tune.id
  LEFT JOIN repertoire ON repertoire.repertoire_id = repertoire_tune.repertoire_ref
  ${activeTuneOverrideJoin}
  LEFT JOIN (
${latestPracticeRecordsSql}
  ) practice_record ON practice_record.tune_ref = tune.id
    AND practice_record.repertoire_ref = repertoire_tune.repertoire_ref
`;

/**
 * The two grid views share tune metadata and the latest submitted event.
 * Practice joins the queue entry before calculating overrides. Repertoire
 * always projects saved values, including when several entries have drafts.
 */
function practiceListView(queue: boolean) {
  const override = (field: string, saved = "NULL") =>
    queue ? `COALESCE(td.${field}, ${saved})` : saved;
  return /* sql */ `
CREATE VIEW IF NOT EXISTS ${queue ? "practice_queue_staged" : "practice_list_staged"} AS
SELECT
  ${queue ? "entry.id AS queue_entry_id," : ""}
  tune.id,
  COALESCE(tune_override.title, tune.title) AS title,
  COALESCE(tune_override.type, tune.type) AS type,
  COALESCE(tune_override.structure, tune.structure) AS structure,
  COALESCE(tune_override.mode, tune.mode) AS mode,
  COALESCE(tune_override.incipit, tune.incipit) AS incipit,
  COALESCE(tune_override.genre, tune.genre) AS genre,
  COALESCE(tune_override.composer, tune.composer) AS composer,
  COALESCE(tune_override.artist, tune.artist) AS artist,
  COALESCE(tune_override.id_foreign, tune.id_foreign) AS id_foreign,
  tune.primary_origin AS primary_origin,
  COALESCE(tune_override.release_year, tune.release_year) AS release_year,
  tune.private_for,
  tune.deleted,
  repertoire_tune.learned,
  ${override("goal", "repertoire_tune.goal")} AS goal,
  repertoire_tune.scheduled,
  repertoire_tune.current,
  repertoire.user_ref,
  repertoire.repertoire_id,
  instrument.instrument,
  repertoire_tune.deleted AS repertoire_deleted,
  ${override("state", "pr.state")} AS latest_state,
  ${override("practiced", "pr.practiced")} AS latest_practiced,
  ${override("quality", "pr.quality")} AS latest_quality,
  ${override("easiness", "pr.easiness")} AS latest_easiness,
  ${override("difficulty", "pr.difficulty")} AS latest_difficulty,
  ${override("stability", "pr.stability")} AS latest_stability,
  ${override("interval", "pr.interval")} AS latest_interval,
  ${override("step", "pr.step")} AS latest_step,
  ${override("repetitions", "pr.repetitions")} AS latest_repetitions,
  ${override("due", "pr.due")} AS latest_due,
  ${override("backup_practiced", "pr.backup_practiced")} AS latest_backup_practiced,
  ${override("goal", "pr.goal")} AS latest_goal,
  ${override("technique", "pr.technique")} AS latest_technique,
  (
    SELECT GROUP_CONCAT(tag.tag_text, ' ')
    FROM tag
    WHERE tag.tune_ref = tune.id
      AND tag.user_ref = repertoire.user_ref
  ) AS tags,
  ${override("purpose")} AS purpose,
  ${override("note_private")} AS note_private,
  ${override("note_public")} AS note_public,
  ${override("recall_eval")} AS recall_eval,
  (
    SELECT GROUP_CONCAT(note.note_text, ' ')
    FROM note
    WHERE note.tune_ref = tune.id
      AND note.user_ref = repertoire.user_ref
  ) AS notes,
  (
    SELECT ref.url
    FROM reference ref
    WHERE ref.tune_ref = tune.id
      AND ref.user_ref = repertoire.user_ref
      AND ref.favorite = 1
    LIMIT 1
  ) AS favorite_url,
  CASE
    WHEN tune_override.user_ref = repertoire.user_ref THEN 1
    ELSE 0
  END AS has_override,
  ${
    queue
      ? `CASE
    WHEN td.practiced IS NOT NULL
      OR td.quality IS NOT NULL
      OR td.easiness IS NOT NULL
      OR td.difficulty IS NOT NULL
      OR td.interval IS NOT NULL
      OR td.step IS NOT NULL
      OR td.repetitions IS NOT NULL
      OR td.due IS NOT NULL
      OR td.backup_practiced IS NOT NULL
      OR td.goal IS NOT NULL
      OR td.technique IS NOT NULL
      OR td.stability IS NOT NULL THEN 1
    ELSE 0
  END`
      : "0"
  } AS has_staged
FROM
  tune
  LEFT JOIN repertoire_tune ON repertoire_tune.tune_ref = tune.id
  LEFT JOIN repertoire ON repertoire.repertoire_id = repertoire_tune.repertoire_ref
  ${activeTuneOverrideJoin}
  LEFT JOIN instrument ON instrument.id = repertoire.instrument_ref
  LEFT JOIN (
${latestPracticeRecordsSql}
  ) pr ON pr.tune_ref = tune.id
    AND pr.repertoire_ref = repertoire_tune.repertoire_ref
  ${
    queue
      ? `JOIN daily_practice_queue entry ON entry.user_ref = repertoire.user_ref
    AND entry.repertoire_ref = repertoire_tune.repertoire_ref AND entry.tune_ref = tune.id
  LEFT JOIN table_transient_data td ON td.queue_entry_id = entry.id`
      : ""
  }
`;
}

/**
 * View 4: Daily Practice Queue with Human-Readable Names
 *
 * Joins daily_practice_queue with user, repertoire, and tune information
 * to show readable names instead of UUIDs. Useful for debugging in SQLite browser.
 *
 * Columns:
 * - queue_id: Queue row UUID
 * - user_name: User email/name
 * - repertoire_instrument: Instrument name
 * - tune_title: Tune title
 * - queue_date: Practice date (YYYY-MM-DD)
 * - window_start_utc: Queue window start timestamp
 * - bucket: Queue bucket (1=Due Today, 2=Lapsed, 3=New, 4=Old Lapsed)
 * - order_index: Order within queue
 * - completed_at: When submitted (NULL if not submitted)
 * - active: Whether queue row is active
 */
const VIEW_DAILY_PRACTICE_QUEUE_READABLE = /* sql */ `
CREATE VIEW IF NOT EXISTS view_daily_practice_queue_readable AS
SELECT
  dpq.id AS queue_id,
  COALESCE(up.name, up.email) AS user_name,
  i.instrument AS repertoire_instrument,
  COALESCE(tune_override.title, tune.title) AS tune_title,
  dpq.queue_date,
  dpq.window_start_utc,
  dpq.window_end_utc,
  dpq.bucket,
  dpq.order_index,
  dpq.completed_at,
  dpq.active,
  dpq.mode,
  dpq.snapshot_coalesced_ts,
  dpq.scheduled_snapshot,
  dpq.generated_at,
  dpq.user_ref,
  dpq.repertoire_ref,
  dpq.tune_ref,
  dpq.queue_time_zone
FROM
  daily_practice_queue dpq
  LEFT JOIN user_profile up ON up.id = dpq.user_ref
  LEFT JOIN repertoire p ON p.repertoire_id = dpq.repertoire_ref
  LEFT JOIN instrument i ON i.id = p.instrument_ref
  LEFT JOIN tune ON tune.id = dpq.tune_ref
  LEFT JOIN tune_override ON tune_override.tune_ref = tune.id
    AND tune_override.user_ref = dpq.user_ref
ORDER BY
  dpq.queue_date DESC,
  dpq.bucket ASC,
  dpq.order_index ASC
`;

const VIEW_TRANSIENT_DATA_READABLE = /* sql */ `
CREATE VIEW IF NOT EXISTS view_transient_data_readable AS
SELECT
  COALESCE(up.name, up.email) AS user_name,
  ttd.user_id,
  COALESCE(tune_override.title, tune.title) AS tune_title,
  ttd.tune_id,
  i.instrument AS repertoire_instrument,
  ttd.repertoire_id,
  ttd.purpose,
  ttd.note_private,
  ttd.note_public,
  ttd.recall_eval,
  ttd.practiced,
  ttd.quality,
  ttd.easiness,
  ttd.difficulty,
  ttd.interval,
  ttd.step,
  ttd.repetitions,
  ttd.due,
  ttd.backup_practiced,
  ttd.goal,
  ttd.technique,
  ttd.stability,
  ttd.state,
  ttd.sync_version,
  ttd.last_modified_at,
  ttd.device_id
FROM
  table_transient_data ttd
  LEFT JOIN user_profile up ON up.id = ttd.user_id
  LEFT JOIN tune ON tune.id = ttd.tune_id
  LEFT JOIN tune_override ON tune_override.tune_ref = tune.id
    AND tune_override.user_ref = ttd.user_id
  LEFT JOIN repertoire p ON p.repertoire_id = ttd.repertoire_id
  LEFT JOIN instrument i ON i.id = p.instrument_ref
ORDER BY
  ttd.last_modified_at DESC
`;

/**
 * View: view_practice_record_readable
 *
 * Human-readable practice records with resolved foreign keys.
 * Shows user names, tune titles, and repertoire instruments instead of UUIDs.
 * Useful for debugging and data inspection in SQLite WASM Browser.
 */
const VIEW_PRACTICE_RECORD_READABLE = /* sql */ `
CREATE VIEW IF NOT EXISTS view_practice_record_readable AS
SELECT
  COALESCE(up.name, up.email) AS user_name,
  COALESCE(tune_override.title, tune.title) AS tune_title,
  pr.tune_ref,
  i.instrument AS repertoire_instrument,
  pr.repertoire_ref,
  pr.practiced,
  pr.quality,
  CASE pr.quality
    WHEN 1 THEN 'Again'
    WHEN 2 THEN 'Hard'
    WHEN 3 THEN 'Good'
    WHEN 4 THEN 'Easy'
    ELSE 'Unknown'
  END AS quality_label,
  pr.easiness,
  pr.difficulty,
  pr.stability,
  pr.interval,
  pr.step,
  pr.repetitions,
  pr.lapses,
  pr.elapsed_days,
  pr.state,
  CASE pr.state
    WHEN 0 THEN 'New'
    WHEN 1 THEN 'Learning'
    WHEN 2 THEN 'Review'
    WHEN 3 THEN 'Relearning'
    ELSE 'Unknown'
  END AS state_label,
  pr.due,
  pr.backup_practiced,
  pr.goal,
  pr.technique,
  pr.sync_version,
  pr.last_modified_at,
  pr.device_id,
  pr.id
FROM
  practice_record pr
  LEFT JOIN repertoire p ON p.repertoire_id = pr.repertoire_ref
  LEFT JOIN user_profile up ON up.id = p.user_ref
  LEFT JOIN tune ON tune.id = pr.tune_ref
  LEFT JOIN tune_override ON tune_override.tune_ref = tune.id
    AND tune_override.user_ref = p.user_ref
  LEFT JOIN instrument i ON i.id = p.instrument_ref
ORDER BY
  ${practiceHistoryOrderSql()}
`;

/**
 * View: view_tune_override_readable
 *
 * Human-readable inspection view for per-user tune overrides.
 * Exposes both base tune values and override values side-by-side
 * with boolean flags indicating which fields are currently overridden.
 *
 * This supports debugging the field-level override indicator UI and
 * provides quick visibility in the /debug/db browser without having to
 * mentally diff COALESCE results.
 */
const VIEW_TUNE_OVERRIDE_READABLE = /* sql */ `
CREATE VIEW IF NOT EXISTS view_tune_override_readable AS
SELECT
  tovr.id AS override_id,
  COALESCE(up.name, up.email) AS user_name,
  tovr.user_ref,
  tovr.tune_ref,
  t.private_for AS tune_private_for,
  t.deleted AS tune_deleted,
  tovr.deleted AS override_deleted,
  t.last_modified_at AS tune_last_modified_at,
  tovr.last_modified_at AS override_last_modified_at,
  t.title AS base_title,
  tovr.title AS override_title,
  t.type AS base_type,
  tovr.type AS override_type,
  t.structure AS base_structure,
  tovr.structure AS override_structure,
  t.mode AS base_mode,
  tovr.mode AS override_mode,
  t.incipit AS base_incipit,
  tovr.incipit AS override_incipit,
  t.genre AS base_genre,
  tovr.genre AS override_genre,
  CASE WHEN tovr.title IS NOT NULL THEN 1 ELSE 0 END AS has_title_override,
  CASE WHEN tovr.type IS NOT NULL THEN 1 ELSE 0 END AS has_type_override,
  CASE WHEN tovr.structure IS NOT NULL THEN 1 ELSE 0 END AS has_structure_override,
  CASE WHEN tovr.mode IS NOT NULL THEN 1 ELSE 0 END AS has_mode_override,
  CASE WHEN tovr.incipit IS NOT NULL THEN 1 ELSE 0 END AS has_incipit_override,
  CASE WHEN tovr.genre IS NOT NULL THEN 1 ELSE 0 END AS has_genre_override
FROM
  tune_override tovr
  LEFT JOIN tune t ON t.id = tovr.tune_ref
  LEFT JOIN user_profile up ON up.id = tovr.user_ref
ORDER BY
  tovr.last_modified_at DESC
`;

/**
 * Initialize database views in SQLite WASM
 *
 * Creates all essential views for the TuneTrees application.
 * This function should be called after database initialization
 * and after any schema migrations.
 *
 * @param db - SQLite database instance
 * @returns Promise that resolves when all views are created
 *
 * @example
 * ```typescript
 * const db = await initDatabase();
 * await initializeViews(db);
 * console.log('Views ready for querying');
 * ```
 */
export function initializeViews(db: SqliteDatabase): Promise<void> {
  return sqliteResult(() => {
    console.log("📊 Initializing SQLite database views...");

    try {
      // Create view_repertoire_joined
      db.run("DROP VIEW IF EXISTS view_repertoire_joined");
      db.run(VIEW_REPERTOIRE_JOINED);
      console.log("✅ Created view: view_repertoire_joined");

      // Create practice_list_joined
      db.run(PRACTICE_LIST_JOINED);
      console.log("✅ Created view: practice_list_joined");

      // Create practice_list_staged
      db.run(practiceListView(false));
      db.run(practiceListView(true));
      console.log("✅ Created view: practice_list_staged");

      // Create view_daily_practice_queue_readable
      db.run(VIEW_DAILY_PRACTICE_QUEUE_READABLE);
      console.log("✅ Created view: view_daily_practice_queue_readable");

      // Create view_transient_data_readable
      db.run(VIEW_TRANSIENT_DATA_READABLE);
      console.log("✅ Created view: view_transient_data_readable");

      // Create view_practice_record_readable
      db.run(VIEW_PRACTICE_RECORD_READABLE);
      console.log("✅ Created view: view_practice_record_readable");

      // Create view_tune_override_readable
      db.run(VIEW_TUNE_OVERRIDE_READABLE);
      console.log("✅ Created view: view_tune_override_readable");

      console.log("✅ All database views initialized successfully");
    } catch (error) {
      console.error("❌ Error initializing database views:", error);
      throw error;
    }
  });
}

/**
 * Drop all views (useful for testing or re-initialization)
 *
 * @param db - SQLite database instance
 */
export function dropViews(db: SqliteDatabase): Promise<void> {
  return sqliteResult(() => {
    console.log("🗑️  Dropping SQLite database views...");

    try {
      db.run("DROP VIEW IF EXISTS view_practice_record_readable");
      db.run("DROP VIEW IF EXISTS view_tune_override_readable");
      db.run("DROP VIEW IF EXISTS view_transient_data_readable");
      db.run("DROP VIEW IF EXISTS view_daily_practice_queue_readable");
      db.run("DROP VIEW IF EXISTS practice_queue_staged");
      db.run("DROP VIEW IF EXISTS practice_list_staged");
      db.run("DROP VIEW IF EXISTS practice_list_joined");
      db.run("DROP VIEW IF EXISTS view_repertoire_joined");

      console.log("✅ All views dropped");
    } catch (error) {
      console.error("❌ Error dropping views:", error);
      throw error;
    }
  });
}

/**
 * Recreate all views (drop and create)
 *
 * @param db - SQLite database instance
 */
export async function recreateViews(db: SqliteDatabase): Promise<void> {
  await dropViews(db);
  await initializeViews(db);
}
