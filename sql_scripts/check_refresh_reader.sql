
-- Run as the export login only. No row data or credentials are returned.
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;
DO $reader_check$
DECLARE
  reader_id CONSTANT oid := current_user::regrole;
  app_schema CONSTANT name := 'public';
  usage_privilege CONSTANT text := 'USAGE';
  select_privilege CONSTANT text := 'SELECT';
BEGIN
  IF current_user <> 'tt_refresh_reader'
     OR current_user <> session_user
     OR NOT (SELECT rolcanlogin AND rolbypassrls AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication)
             FROM pg_roles WHERE oid = reader_id)
     OR EXISTS (SELECT FROM pg_auth_members WHERE member = reader_id)
     OR has_schema_privilege(reader_id, 'auth', usage_privilege)
     OR has_schema_privilege(reader_id, app_schema, 'CREATE')
     OR has_database_privilege(reader_id, current_database(), 'CREATE')
     OR NOT has_database_privilege(reader_id, current_database(), 'CONNECT')
     OR NOT has_schema_privilege(reader_id, app_schema, usage_privilege)
  THEN
    RAISE EXCEPTION 'Unexpected refresh reader privileges';
  END IF;

  IF EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog','information_schema')
      AND n.nspname !~ '^pg_(toast|temp)'
      AND c.relkind IN ('r','p','v','m','f')
      AND (
        c.relowner = reader_id
        OR has_table_privilege(reader_id, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,MAINTAIN')
        OR has_any_column_privilege(reader_id, c.oid, 'INSERT,UPDATE,REFERENCES,SELECT WITH GRANT OPTION')
        OR ((n.nspname <> app_schema OR c.relkind NOT IN ('r','p') OR c.relname = 'sync_change_log')
            AND has_schema_privilege(reader_id, n.oid, usage_privilege)
            AND has_any_column_privilege(reader_id, c.oid, select_privilege))
        OR (n.nspname = app_schema AND c.relkind IN ('r','p')
            AND c.relname <> 'sync_change_log' AND NOT has_table_privilege(reader_id, c.oid, select_privilege))
      )
  ) OR EXISTS (
    SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog','information_schema')
      AND n.nspname !~ '^pg_(toast|temp)' AND c.relkind = 'S'
      AND (c.relowner = reader_id
           OR has_sequence_privilege(reader_id, c.oid, 'USAGE,UPDATE,SELECT WITH GRANT OPTION')
           OR (n.nspname = app_schema AND NOT has_sequence_privilege(reader_id, c.oid, select_privilege))
           OR (n.nspname <> app_schema AND has_schema_privilege(reader_id, n.oid, usage_privilege)
               AND has_sequence_privilege(reader_id, c.oid, select_privilege)))
  ) THEN
    RAISE EXCEPTION 'Review refresh reader table and sequence permissions';
  END IF;
END;
$reader_check$;
ROLLBACK;
