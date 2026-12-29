-- Deployment gate following the TuneTrees migrations. Any failure rolls back the grant.
DO $gate$
DECLARE
  app_schema CONSTANT regnamespace := 'public';
  usage_priv CONSTANT text := 'USAGE';
  delete_priv CONSTANT text := 'DELETE';
  change_log CONSTANT regclass := 'public.sync_change_log';
  insert_priv CONSTANT text := 'INSERT';
  queue_table CONSTANT text := 'daily_practice_queue';
  draft_table CONSTANT text := 'table_transient_data';
  schema_prefix CONSTANT text := 'public.';
  login_oid oid := 'tunetrees_worker'::regrole;
  sync_oid oid := 'tunetrees_sync'::regrole;
  item text;
  relation regclass;
  actor oid;
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE oid IN (login_oid, sync_oid)
             AND (rolcanlogin <> (oid = login_oid) OR rolinherit OR rolsuper
                  OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication))
     OR EXISTS (SELECT FROM pg_auth_members WHERE member IN (login_oid, sync_oid)
                AND (member <> login_oid OR roleid <> sync_oid OR admin_option OR inherit_option OR NOT set_option))
     OR EXISTS (SELECT FROM pg_class WHERE relowner IN (login_oid, sync_oid))
     OR EXISTS (SELECT FROM pg_namespace WHERE nspowner IN (login_oid, sync_oid))
     OR EXISTS (SELECT FROM pg_proc WHERE proowner IN (login_oid, sync_oid))
  THEN RAISE EXCEPTION 'worker role attributes or ownership'; END IF;

  FOREACH actor IN ARRAY ARRAY[login_oid, sync_oid] LOOP
    IF has_schema_privilege(actor, app_schema, 'CREATE')
       OR EXISTS (SELECT FROM pg_namespace WHERE nspname IN ('auth','cubefsrs')
                  AND has_schema_privilege(actor, oid, usage_priv))
       OR EXISTS (SELECT FROM pg_class WHERE relnamespace=app_schema
                  AND relkind IN ('r','p') AND has_table_privilege(actor,oid,'TRUNCATE'))
       OR EXISTS (SELECT FROM pg_proc WHERE pronamespace=app_schema
                  AND proname IN ('e2e_clear_practice_record','e2e_delete_practice_record_by_tunes','sync_profile_projection')
                  AND has_function_privilege(actor,oid,'EXECUTE'))
       OR has_table_privilege(actor,'public.practice_record',delete_priv)
    THEN RAISE EXCEPTION 'worker excessive privileges'; END IF;
  END LOOP;

  IF NOT has_schema_privilege(sync_oid,app_schema,usage_priv)
     OR NOT has_table_privilege(sync_oid,change_log,'SELECT')
     OR NOT has_column_privilege(sync_oid,change_log,'table_name',insert_priv)
     OR NOT has_column_privilege(sync_oid,change_log,'changed_at',insert_priv)
     OR NOT has_column_privilege(sync_oid,change_log,'changed_at','UPDATE')
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid=change_log)
  THEN RAISE EXCEPTION 'worker change log'; END IF;

  FOREACH item IN ARRAY ARRAY[
    'genre','genre_tune_type','tune_type','practice_record','user_profile','goal_user_settings',
    queue_table,'event','goal','group_member','instrument','media_asset','note',
    'plugin','prefs_scheduling_options','prefs_spaced_repetition','reference','repertoire',
    'repertoire_tune','rhythm_patterns','setlist','setlist_item','tab_group_main_state',
    'table_state',draft_table,'tag','tune','tune_override','tune_set','tune_set_item',
    'user_genre_selection','user_group'
  ] LOOP
    relation := (schema_prefix || item)::regclass;
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=relation)
       OR NOT has_table_privilege(sync_oid,relation,'SELECT')
       OR has_any_column_privilege(login_oid,relation,'SELECT,INSERT,UPDATE,REFERENCES')
       OR has_table_privilege(login_oid,relation,delete_priv)
       OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=relation AND tgenabled IN ('O','A')
                      AND tgfoid='public.sync_change_log_update()'::regprocedure)
    THEN RAISE EXCEPTION 'worker table isolation or trigger'; END IF;
    IF item NOT IN ('genre','genre_tune_type','tune_type') AND
      (NOT has_table_privilege(sync_oid,relation,insert_priv) OR NOT has_table_privilege(sync_oid,relation,'UPDATE')
       OR (item NOT IN ('practice_record','user_profile','goal_user_settings')
           AND NOT has_table_privilege(sync_oid,relation,delete_priv)))
    THEN RAISE EXCEPTION 'worker upload permissions'; END IF;
  END LOOP;

  IF EXISTS (
    SELECT FROM (VALUES
      (queue_table,'zz_oosync_stamp'),
      (queue_table,'oosync_removed'),
      (queue_table,'oosync_reset'),
      (draft_table,'oosync_snapshot'),
      (draft_table,'oosync_reset')
    ) AS expected(tbl, trigger_name)
    WHERE NOT EXISTS (
      SELECT FROM pg_trigger WHERE tgrelid=(schema_prefix || tbl)::regclass
        AND tgname=trigger_name AND tgenabled IN ('O','A')
        AND tgfoid=('public.oosync_track_' || tbl || '()')::regprocedure
    )
  ) THEN RAISE EXCEPTION 'worker incremental triggers'; END IF;

  FOREACH item IN ARRAY ARRAY[
    'sync_get_user_notes','sync_get_user_media_assets','sync_get_user_profiles',
    'sync_get_user_references','sync_get_setlist_items','sync_get_tune_set_items',
    'sync_get_rhythm_patterns','sync_get_user_groups','sync_get_group_members',
    'sync_get_setlists','sync_get_tune_sets','sync_worker_profiles'
  ] LOOP
    IF NOT has_function_privilege(sync_oid, schema_prefix || item ||
      CASE WHEN item = 'sync_worker_profiles' THEN '(text[],timestamptz,int,int)'
           WHEN item IN ('sync_get_user_groups','sync_get_group_members','sync_get_setlists','sync_get_tune_sets')
             THEN '(uuid,timestamptz,int,int)'
           ELSE '(uuid,text[],timestamptz,int,int)' END, 'EXECUTE')
    THEN RAISE EXCEPTION 'worker sync function'; END IF;
  END LOOP;

  IF NOT EXISTS (SELECT FROM pg_auth_members WHERE member=login_oid AND roleid=sync_oid) THEN
    GRANT tunetrees_sync TO tunetrees_worker WITH INHERIT FALSE, SET TRUE;
  END IF;
  IF NOT pg_has_role(login_oid,sync_oid,'SET') OR pg_has_role(login_oid,sync_oid,usage_priv)
     OR NOT EXISTS (SELECT FROM pg_auth_members WHERE member=login_oid AND roleid=sync_oid
                    AND set_option AND NOT inherit_option AND NOT admin_option)
  THEN RAISE EXCEPTION 'worker membership'; END IF;
END
$gate$;
