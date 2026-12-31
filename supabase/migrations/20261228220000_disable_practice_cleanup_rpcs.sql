-- #334. History cleanup is E2E-only, performed in Node on the local fixture DB.
-- Retain the signatures through this release for schema compatibility. Even
-- a future grant must not let an app session bypass the deletion trigger.
-- Older databases still use target_playlist. CREATE OR REPLACE cannot
-- rename an input parameter (42P13). Resolve each exact overload separately
-- and use the baseline argument list only if the function is absent.
DO $disable$
DECLARE
  rpc record;
  arguments text;
BEGIN
  FOR rpc IN
    SELECT * FROM (VALUES
      ('e2e_clear_practice_record', 'uuid', 'target_repertoire uuid'),
      ('e2e_delete_practice_record_by_tunes', 'uuid, uuid[]', 'target_repertoire uuid, tune_ids uuid[]')
    ) AS routines(name, types, baseline_args)
  LOOP
    arguments := pg_get_function_identity_arguments(
      to_regprocedure(format('public.%I(%s)', rpc.name, rpc.types))
    );
    EXECUTE format($ddl$
      CREATE OR REPLACE FUNCTION public.%I(%s)
      RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
      AS $body$
      BEGIN
        RAISE insufficient_privilege USING MESSAGE = 'Practice cleanup RPC disabled';
      END;
      $body$
    $ddl$, rpc.name, COALESCE(arguments, rpc.baseline_args));
  END LOOP;
END;
$disable$;

REVOKE ALL ON FUNCTION public.e2e_clear_practice_record(uuid),
  public.e2e_delete_practice_record_by_tunes(uuid, uuid[])
FROM PUBLIC, anon, authenticated, service_role;

-- Catch unexpected inherited grants, including optional deployment roles.
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_roles r CROSS JOIN pg_proc p
    WHERE r.rolname IN ('anon','authenticated','service_role','tunetrees_worker','tunetrees_sync')
      AND p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('e2e_clear_practice_record','e2e_delete_practice_record_by_tunes')
      AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Unexpected practice cleanup execute privilege';
  END IF;
END;
$$;
