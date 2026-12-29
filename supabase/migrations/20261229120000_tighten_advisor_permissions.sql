-- TuneTrees Security Advisor follow-up. Keep the deployed RPC signatures,
-- signed-out catalog reads, authenticated ownership checks and Worker sync.

-- Fixed resolution for trigger bodies and already schema-qualified sync RPCs.
ALTER FUNCTION public.prevent_practice_record_delete() SET search_path = '';
ALTER FUNCTION public.touch_last_modified_at() SET search_path = '';
ALTER FUNCTION public.sync_get_group_members(uuid, timestamptz, integer, integer) SET search_path = '';
ALTER FUNCTION public.sync_get_user_groups(uuid, timestamptz, integer, integer) SET search_path = '';
ALTER FUNCTION public.sync_get_setlists(uuid, timestamptz, integer, integer) SET search_path = '';
ALTER FUNCTION public.sync_get_tune_sets(uuid, timestamptz, integer, integer) SET search_path = '';
ALTER FUNCTION public.sync_get_rhythm_patterns(uuid, text[], timestamptz, integer, integer) SET search_path = '';
ALTER FUNCTION public.sync_get_setlist_items(uuid, text[], timestamptz, integer, integer) SET search_path = '';
ALTER FUNCTION public.sync_get_tune_set_items(uuid, text[], timestamptz, integer, integer) SET search_path = '';

-- These three previously relied on the caller's path to find the tables.
CREATE OR REPLACE FUNCTION public.sync_get_user_notes(
  p_user_id uuid,
  p_genre_ids text[],
  p_after_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_limit integer DEFAULT 1000,
  p_offset integer DEFAULT 0
) RETURNS SETOF public.note
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT n.*
  FROM public.note n
  JOIN public.tune t ON n.tune_ref = t.id
  WHERE (
    (t.genre = ANY(p_genre_ids) AND t.private_for IS NULL)
    OR t.private_for = p_user_id
  )
  AND (
    n.user_ref IS NULL
    OR n.user_ref = p_user_id
    OR COALESCE(n.public, false)
  )
  AND (
    p_after_timestamp IS NULL OR n.last_modified_at > p_after_timestamp
  )
  AND t.deleted = FALSE
  ORDER BY n.last_modified_at ASC, n.id ASC
  LIMIT p_limit
  OFFSET p_offset;
$$;

CREATE OR REPLACE FUNCTION public.sync_get_user_references(
  p_user_id uuid,
  p_genre_ids text[],
  p_after_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_limit integer DEFAULT 1000,
  p_offset integer DEFAULT 0
) RETURNS SETOF public.reference
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT r.*
  FROM public.reference r
  JOIN public.tune t ON r.tune_ref = t.id
  WHERE (
    (t.genre = ANY(p_genre_ids) AND t.private_for IS NULL)
    OR t.private_for = p_user_id
  )
  AND (
    r.user_ref IS NULL
    OR r.user_ref = p_user_id
    OR COALESCE(r.public, false)
  )
  AND (
    p_after_timestamp IS NULL OR r.last_modified_at > p_after_timestamp
  )
  AND t.deleted = FALSE
  ORDER BY r.last_modified_at ASC, r.id ASC
  LIMIT p_limit
  OFFSET p_offset;
$$;

CREATE OR REPLACE FUNCTION public.sync_get_user_media_assets(
  p_user_id uuid,
  p_genre_ids text[],
  p_after_timestamp timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_limit integer DEFAULT 1000,
  p_offset integer DEFAULT 0
) RETURNS SETOF public.media_asset
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT m.*
  FROM public.media_asset m
  JOIN public.reference r ON m.reference_ref = r.id
  JOIN public.tune t ON r.tune_ref = t.id
  WHERE (
    (t.genre = ANY(p_genre_ids) AND t.private_for IS NULL)
    OR t.private_for = p_user_id
  )
  AND m.user_ref = p_user_id
  AND r.user_ref = p_user_id
  AND m.deleted = FALSE
  AND r.deleted = FALSE
  AND (
    p_after_timestamp IS NULL OR m.last_modified_at > p_after_timestamp
  )
  AND t.deleted = FALSE
  ORDER BY m.last_modified_at ASC, m.id ASC
  LIMIT p_limit
  OFFSET p_offset;
$$;

-- Triggers run without granting clients permission to call trigger functions.
-- Neither legacy helper is referenced by the current policies or API.
REVOKE EXECUTE ON FUNCTION public.oosync_track_daily_practice_queue(),
  public.oosync_track_table_transient_data(), public.auth_internal_user_id(),
  public.can_manage_group_programs(uuid, uuid)
FROM PUBLIC, anon, authenticated, tunetrees_sync;
ALTER FUNCTION public.auth_internal_user_id() SECURITY INVOKER;
ALTER FUNCTION public.auth_internal_user_id() SET search_path = '';
ALTER FUNCTION public.can_manage_group_programs(uuid, uuid) SECURITY INVOKER;
ALTER FUNCTION public.can_manage_group_programs(uuid, uuid) SET search_path = '';

-- Storage serves public URLs without a listing policy. SELECT is also
-- required for an owner to replace or remove an existing object.
DROP POLICY "Anyone can view avatars" ON storage.objects;
CREATE POLICY "Owners can list their own avatars" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'avatars' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

-- Direct API writes fire invoker triggers that upsert the change watermark.
-- Restrict this policy to trigger execution. The separate Worker and service
-- policies and the incremental counters' column-level privileges stay intact.
ALTER POLICY "Allow authenticated users full access to sync_change_log"
  ON public.sync_change_log TO authenticated
  USING (pg_trigger_depth() > 0 AND (SELECT auth.uid()) IS NOT NULL)
  WITH CHECK (pg_trigger_depth() > 0 AND (SELECT auth.uid()) IS NOT NULL);
ALTER POLICY "Allow authenticated users full access to sync_change_log"
  ON public.sync_change_log RENAME TO authenticated_change_triggers;

-- Match policies to the roles that actually consume them. Keep existing
-- ownership / sharing predicates intact. anon is the signed-out API role.
-- Guests with a session use authenticated and get read-only access through
-- the same SELECT predicates. The Worker separately rejects guest uploads.
DO $policies$
DECLARE
  item record;
  target_schema CONSTANT name := 'public';
  public_roles CONSTANT name[] := ARRAY['public']::name[];
  registered_predicate CONSTANT text := $expr$(SELECT auth.jwt()->>'is_anonymous') = 'false'$expr$;
  readers CONSTANT text[] := ARRAY[
    'genre','genre_tune_type','goal','instrument','note','plugin',
    'reference','tune','tune_type'
  ];
  owned CONSTANT text[] := ARRAY[
    'daily_practice_queue','event','group_member','media_asset','practice_record',
    'prefs_scheduling_options','prefs_spaced_repetition','repertoire','repertoire_tune',
    'setlist','setlist_item','tab_group_main_state','table_state','table_transient_data',
    'tag','tune_override','tune_set','tune_set_item','user_genre_selection','user_group','user_profile'
  ];
BEGIN
  -- Expand ALL into its write commands and deduplicate before changing roles.
  -- Each restriction intersects with existing checks and grants no access.
  FOR item IN
    SELECT DISTINCT p.tablename, w.cmd
    FROM pg_policies p
    JOIN (VALUES ('INSERT'), ('UPDATE'), ('DELETE')) AS w(cmd)
      ON p.cmd IN ('ALL', w.cmd)
    WHERE p.schemaname = target_schema AND p.roles = public_roles
      AND p.tablename = ANY(readers || owned)
    ORDER BY p.tablename, w.cmd
  LOOP
    IF item.cmd = 'INSERT' THEN
      EXECUTE format($sql$CREATE POLICY registered_insert ON public.%I
        AS RESTRICTIVE FOR INSERT TO authenticated
        WITH CHECK (%s)$sql$, item.tablename, registered_predicate);
    ELSIF item.cmd = 'UPDATE' THEN
      EXECUTE format($sql$CREATE POLICY registered_update ON public.%I
        AS RESTRICTIVE FOR UPDATE TO authenticated
        USING (%s)$sql$, item.tablename, registered_predicate);
    ELSIF item.cmd = 'DELETE' THEN
      EXECUTE format($sql$CREATE POLICY registered_delete ON public.%I
        AS RESTRICTIVE FOR DELETE TO authenticated
        USING (%s)$sql$, item.tablename, registered_predicate);
    END IF;
  END LOOP;

  FOR item IN SELECT tablename, policyname, cmd FROM pg_policies
    WHERE schemaname = target_schema AND roles = public_roles
      AND tablename = ANY(readers || owned)
    ORDER BY tablename, policyname
  LOOP
    IF item.cmd = 'SELECT' AND item.tablename = ANY(readers) THEN
      EXECUTE format('ALTER POLICY %I ON public.%I TO anon, authenticated, tunetrees_sync',
        item.policyname, item.tablename);
    ELSE
      EXECUTE format('ALTER POLICY %I ON public.%I TO authenticated, tunetrees_sync',
        item.policyname, item.tablename);
    END IF;
  END LOOP;
END $policies$;

-- Only membership needs to bypass recursive user_group / group_member RLS.
-- Keep that primitive outside exposed schemas. The SQL-standard wrapper
-- binds its references at creation, so neither auth nor this schema needs
-- to grant USAGE to the Worker. Definer profile projections evaluate other
-- members as postgres. Ordinary callers may only ask about themselves.
CREATE SCHEMA IF NOT EXISTS tunetrees_private;
REVOKE ALL ON SCHEMA tunetrees_private FROM PUBLIC, anon, authenticated, tunetrees_sync;
CREATE OR REPLACE FUNCTION tunetrees_private.is_group_member(p_group_id uuid, p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.user_group g WHERE g.id = p_group_id
    AND (g.owner_user_ref = p_user_id OR EXISTS (
      SELECT FROM public.group_member m
      WHERE m.group_ref = p_group_id AND m.user_ref = p_user_id AND NOT m.deleted
    ))
  );
$$;
REVOKE ALL ON FUNCTION tunetrees_private.is_group_member(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION tunetrees_private.is_group_member(uuid,uuid)
  TO authenticated, tunetrees_sync, service_role;
CREATE OR REPLACE FUNCTION public.is_group_member(p_group_id uuid, p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
RETURN CASE WHEN current_user IN ('postgres','service_role') OR p_user_id = auth.uid()
  THEN tunetrees_private.is_group_member(p_group_id, p_user_id) ELSE false END;

-- These helpers read groups via the membership SELECT policy. They do not
-- need owner privileges. Keep explicit access for both RLS callers.
ALTER FUNCTION public.is_group_owner(uuid,uuid) SECURITY INVOKER;
ALTER FUNCTION public.is_group_owner(uuid,uuid) SET search_path = '';
ALTER FUNCTION public.can_manage_group_sets(uuid,uuid) SECURITY INVOKER;
ALTER FUNCTION public.can_manage_group_sets(uuid,uuid) SET search_path = '';
ALTER FUNCTION public.can_manage_group_setlists(uuid,uuid) SECURITY INVOKER;
ALTER FUNCTION public.can_manage_group_setlists(uuid,uuid) SET search_path = '';
REVOKE EXECUTE ON FUNCTION public.is_group_owner(uuid,uuid),
  public.is_group_member(uuid,uuid), public.can_manage_group_sets(uuid,uuid),
  public.can_manage_group_setlists(uuid,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_group_owner(uuid,uuid),
  public.is_group_member(uuid,uuid), public.can_manage_group_sets(uuid,uuid),
  public.can_manage_group_setlists(uuid,uuid) TO authenticated, tunetrees_sync;

-- Directory searches need access to auth.users to omit guest accounts.
REVOKE EXECUTE ON FUNCTION public.search_group_member_profiles(uuid,text,integer),
  public.get_group_member_profiles(uuid)
  FROM PUBLIC, anon;
