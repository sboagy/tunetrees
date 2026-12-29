-- #334. History cleanup is E2E-only, performed in Node on the local fixture DB.
-- Retain the signatures through this release for schema compatibility. Even
-- a future grant must not let an app session bypass the deletion trigger.
CREATE OR REPLACE FUNCTION public.e2e_clear_practice_record(target_repertoire uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RAISE insufficient_privilege USING MESSAGE = 'Practice cleanup RPC disabled';
END;
$$;

CREATE OR REPLACE FUNCTION public.e2e_delete_practice_record_by_tunes(
  target_repertoire uuid, tune_ids uuid[]
)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RAISE insufficient_privilege USING MESSAGE = 'Practice cleanup RPC disabled';
END;
$$;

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
