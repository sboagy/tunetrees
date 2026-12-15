/**
 * Build SQL for a staging refresh. Start new replication histories before
 * loading rows, then verify revision stamps and active triggers before commit.
 */

// Caller owns the transaction covering cleanup, COPY and verification.
export function preRestoreSql() {
  return `
CREATE TEMP TABLE public_tables_to_truncate AS
SELECT format('%I.%I', schemaname, tablename) AS table_name
FROM pg_tables
WHERE schemaname = 'public';

DO $$
DECLARE
  table_list text;
BEGIN
  SELECT string_agg(table_name, ', ')
  INTO table_list
  FROM public_tables_to_truncate;

  IF table_list IS NOT NULL THEN
    EXECUTE 'TRUNCATE TABLE ' || table_list || ' RESTART IDENTITY CASCADE';
  END IF;
END $$;

TRUNCATE TABLE auth.users CASCADE;
-- Truncating the log can leave the data-table triggers with no log rows.
-- Rotate both histories even for an empty source. COPY fires live capture.
INSERT INTO public.sync_change_log(table_name,changed_at,revision,last_removal_revision,history_id)
SELECT name,public.sync_now_iso(),1,0,gen_random_uuid()
FROM (VALUES ('daily_practice_queue'),('table_transient_data')) t(name)
ON CONFLICT(table_name) DO UPDATE SET revision=1,last_removal_revision=0,
 history_id=excluded.history_id,changed_at=excluded.changed_at;
`;
}

export function verifyRestoredSyncSql() {
  return `DO $$ BEGIN
 IF (SELECT count(*) FROM public.sync_change_log WHERE table_name IN ('daily_practice_queue','table_transient_data')
     AND history_id IS NOT NULL AND revision>0 AND last_removal_revision BETWEEN 0 AND revision)<>2
 OR EXISTS (SELECT FROM public.daily_practice_queue q,public.sync_change_log l WHERE l.table_name='daily_practice_queue'
     AND (q.oosync_revision<=1 OR q.oosync_revision>l.revision))
 OR (SELECT count(*) FROM pg_trigger WHERE tgenabled IN ('O','A') AND (
    (tgrelid='public.daily_practice_queue'::regclass AND tgname IN ('zz_oosync_stamp','oosync_removed','oosync_reset','trg_daily_practice_queue_sync'))
    OR (tgrelid='public.table_transient_data'::regclass AND tgname IN ('oosync_snapshot','oosync_reset','trg_table_transient_data_sync'))))<>7
 THEN RAISE EXCEPTION 'Invalid incremental delivery state after restore'; END IF;
 END $$;`;
}
