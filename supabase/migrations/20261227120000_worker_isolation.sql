-- Effective role only. Provision the separate login and migrate Hyperdrive independently.
-- A local reset can leave the cluster role behind after dropping the schema.
DO $$
DECLARE
  sync_role CONSTANT name := 'tunetrees_sync';
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = sync_role) THEN
    CREATE ROLE tunetrees_sync NOLOGIN NOINHERIT;
  END IF;
  IF EXISTS (
    SELECT FROM pg_roles r WHERE rolname = sync_role
      AND (rolsuper OR rolbypassrls OR rolcanlogin OR rolcreaterole OR rolcreatedb
           OR rolreplication OR rolinherit
           OR EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
           OR EXISTS (SELECT FROM pg_class WHERE relowner = r.oid))
  ) THEN
    RAISE EXCEPTION 'Unexpected privileges on tunetrees_sync';
  END IF;
END $$;

-- Supabase owns auth. Policy expressions already bind auth.uid() at creation.
-- The Worker needs no direct access to that schema.
GRANT USAGE ON SCHEMA public TO tunetrees_sync;
GRANT SELECT ON public.genre, public.genre_tune_type, public.tune_type TO tunetrees_sync;
GRANT SELECT, INSERT, UPDATE ON public.practice_record, public.user_profile,
  public.goal_user_settings TO tunetrees_sync;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.daily_practice_queue, public.event, public.goal, public.group_member,
  public.instrument, public.media_asset, public.note, public.plugin,
  public.prefs_scheduling_options, public.prefs_spaced_repetition, public.reference,
  public.repertoire, public.repertoire_tune, public.rhythm_patterns, public.setlist,
  public.setlist_item, public.tab_group_main_state, public.table_state,
  public.table_transient_data, public.tag, public.tune, public.tune_override,
  public.tune_set, public.tune_set_item, public.user_genre_selection, public.user_group
TO tunetrees_sync;
GRANT SELECT, INSERT (table_name, changed_at), UPDATE (changed_at)
  ON public.sync_change_log TO tunetrees_sync;

-- Retain the existing predicates and direct API access without inheriting authenticated.
ALTER POLICY "Users can view rhythm_patterns" ON public.rhythm_patterns TO authenticated, tunetrees_sync;
ALTER POLICY "Users can insert their own rhythm_patterns" ON public.rhythm_patterns TO authenticated, tunetrees_sync;
ALTER POLICY "Users can update their own rhythm_patterns" ON public.rhythm_patterns TO authenticated, tunetrees_sync;
ALTER POLICY "Users can delete their own rhythm_patterns" ON public.rhythm_patterns TO authenticated, tunetrees_sync;
ALTER POLICY goal_settings_select ON public.goal_user_settings TO authenticated, tunetrees_sync;
ALTER POLICY goal_settings_insert ON public.goal_user_settings TO authenticated, tunetrees_sync;
ALTER POLICY goal_settings_update ON public.goal_user_settings TO authenticated, tunetrees_sync;
CREATE POLICY worker_change_log ON public.sync_change_log TO tunetrees_sync
  USING (auth.uid() IS NOT NULL) WITH CHECK (auth.uid() IS NOT NULL);

-- Keep the profile shape for old clients. Only the owner receives a whole row.
-- The legacy service_role caller cannot read auth.users directly.
CREATE FUNCTION public.sync_profile_projection(
  subject uuid, genres text[], since_at timestamptz, page_size integer, page_start integer
) RETURNS SETOF public.user_profile LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH active_groups AS (
    SELECT g.id FROM public.user_group g
    WHERE NOT g.deleted AND public.is_group_member(g.id, subject)
      AND NOT EXISTS (SELECT FROM auth.users u WHERE u.id = subject AND u.is_anonymous)
  ), contacts AS (
    SELECT g.owner_user_ref AS id FROM public.user_group g JOIN active_groups a USING (id)
    UNION
    SELECT m.user_ref FROM public.group_member m JOIN active_groups a ON m.group_ref = a.id
    WHERE NOT m.deleted
  ), authors AS (
    SELECT n.user_ref AS id, n.tune_ref, n.last_modified_at FROM public.note n WHERE n.public
    UNION ALL
    SELECT r.user_ref, r.tune_ref, r.last_modified_at FROM public.reference r WHERE r.public
  ), visible AS (
    SELECT subject AS id
    UNION SELECT id FROM contacts
    UNION SELECT a.id FROM authors a JOIN public.tune t ON t.id = a.tune_ref
      WHERE NOT t.deleted AND ((t.private_for IS NULL AND t.genre = ANY(genres)) OR t.private_for = subject)
    UNION SELECT ts.owner_user_ref FROM public.setlist_item i
      JOIN public.setlist s ON s.id = i.setlist_ref
      JOIN public.tune_set ts ON ts.id = i.tune_set_ref
      WHERE s.user_ref = subject OR s.group_ref IN (SELECT id FROM active_groups)
  )
  SELECT (CASE WHEN p.id = subject THEN p ELSE
    jsonb_populate_record(NULL::public.user_profile, jsonb_build_object(
      'id', p.id, 'name', p.name, 'deleted', p.deleted,
      'sync_version', p.sync_version, 'last_modified_at', p.last_modified_at,
      'avatar_url', CASE WHEN c.id IS NOT NULL THEN p.avatar_url END,
      'email', CASE WHEN c.id IS NOT NULL THEN p.email END,
      'phone', CASE WHEN c.id IS NOT NULL THEN p.phone END))
    END).*
  FROM public.user_profile p JOIN visible v ON v.id = p.id
  LEFT JOIN contacts c ON c.id = p.id AND NOT p.deleted
    AND NOT EXISTS (SELECT FROM auth.users u WHERE u.id = p.id AND u.is_anonymous)
  -- Revisit shared parents even when only a child or a membership changed.
  WHERE p.id <> subject OR since_at IS NULL OR p.last_modified_at > since_at
  ORDER BY p.last_modified_at, p.id LIMIT page_size OFFSET page_start
$$;
REVOKE ALL ON FUNCTION public.sync_profile_projection FROM PUBLIC, anon, authenticated, tunetrees_sync, service_role;
GRANT EXECUTE ON FUNCTION public.sync_profile_projection TO service_role;

-- The restricted Worker can only request its authenticated subject's projection.
CREATE FUNCTION public.sync_worker_profiles(
  genres text[], since_at timestamptz, page_size integer, page_start integer
) RETURNS SETOF public.user_profile LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT * FROM public.sync_profile_projection(auth.uid(), genres, since_at, page_size, page_start)
  WHERE auth.uid() IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.sync_worker_profiles FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_worker_profiles TO tunetrees_sync;

CREATE OR REPLACE FUNCTION public.sync_get_user_profiles(
  p_user_id uuid, p_genre_ids text[], p_after_timestamp timestamptz DEFAULT NULL,
  p_limit integer DEFAULT 1000, p_offset integer DEFAULT 0
) RETURNS SETOF public.user_profile LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF current_user = 'tunetrees_sync' THEN
    IF p_user_id IS NULL OR p_user_id::text IS DISTINCT FROM current_setting('request.jwt.claim.sub', true) THEN
      RAISE EXCEPTION 'Invalid sync subject' USING ERRCODE = '42501';
    END IF;
    RETURN QUERY SELECT * FROM public.sync_worker_profiles(p_genre_ids, p_after_timestamp, p_limit, p_offset);
  ELSIF current_user IN ('postgres', 'service_role') THEN
    RETURN QUERY SELECT * FROM public.sync_profile_projection(p_user_id, p_genre_ids, p_after_timestamp, p_limit, p_offset);
  ELSE
    RETURN QUERY SELECT p.* FROM public.user_profile p
      WHERE p.id = auth.uid() AND p.id = p_user_id
        AND (p_after_timestamp IS NULL OR p.last_modified_at > p_after_timestamp)
      LIMIT p_limit OFFSET p_offset;
  END IF;
END $$;

-- Keep the old return type, but neither match on nor return candidate email.
CREATE OR REPLACE FUNCTION public.search_group_member_profiles(
  p_group_id uuid, p_search_term text, p_limit integer DEFAULT 8
) RETURNS TABLE(id uuid, name text, email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.name, NULL::text
  FROM public.user_profile p JOIN auth.users u ON u.id = p.id
  WHERE public.is_group_owner(p_group_id, auth.uid())
    AND auth.jwt()->>'is_anonymous' = 'false' AND NOT u.is_anonymous
    AND NOT p.deleted AND length(trim(p_search_term)) >= 2
    AND (strpos(lower(p.name), lower(trim(p_search_term))) > 0 OR p.id::text = trim(p_search_term))
  ORDER BY lower(p.name), p.id LIMIT LEAST(GREATEST(COALESCE(p_limit, 8), 1), 20)
$$;

-- A single scalar result avoids mistaking a truncated page for a complete roster.
-- Only IDs needed to reconcile this caller's SQLite cache leave the database.
CREATE FUNCTION public.current_group_access() RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH groups AS (
    SELECT g.id, g.owner_user_ref FROM public.user_group g
    WHERE NOT g.deleted AND public.is_group_member(g.id, auth.uid())
  ), contacts AS (
    SELECT owner_user_ref AS id FROM groups
    UNION SELECT m.user_ref FROM public.group_member m JOIN groups g ON g.id = m.group_ref
      WHERE NOT m.deleted
  )
  SELECT jsonb_build_object(
    'subject', auth.uid(),
    'groups', ARRAY(SELECT id FROM groups),
    'contacts', ARRAY(SELECT id FROM contacts)
  ) WHERE auth.uid() IS NOT NULL
    AND (auth.jwt() #>> '{is_anonymous}') = false::text
$$;
REVOKE ALL ON FUNCTION public.current_group_access FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_group_access TO authenticated;

-- A guest has a UUID and uses the authenticated API role. A known UUID must
-- not allow the directory check to be bypassed by a direct membership insert.
CREATE FUNCTION public.check_group_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  account_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'user_group' THEN
    account_id := NEW.owner_user_ref;
  ELSE
    account_id := NEW.user_ref;
  END IF;
  IF NOT NEW.deleted AND EXISTS (SELECT FROM auth.users WHERE id = account_id AND is_anonymous) THEN
    RAISE EXCEPTION 'Groups require registered accounts' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.check_group_account FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER registered_group_owner BEFORE INSERT OR UPDATE OF owner_user_ref, deleted
  ON public.user_group FOR EACH ROW EXECUTE FUNCTION public.check_group_account();
CREATE TRIGGER registered_group_member BEFORE INSERT OR UPDATE OF user_ref, deleted
  ON public.group_member FOR EACH ROW EXECUTE FUNCTION public.check_group_account();

CREATE OR REPLACE FUNCTION public.get_group_member_profiles(p_group_id uuid)
RETURNS TABLE(id uuid, name text, email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.name, p.email FROM public.user_profile p
  WHERE auth.jwt()->>'is_anonymous' = 'false'
    AND public.is_group_member(p_group_id, auth.uid())
    AND EXISTS (SELECT FROM public.user_group g WHERE g.id = p_group_id AND NOT g.deleted)
    AND public.is_group_member(p_group_id, p.id) AND NOT p.deleted
    AND NOT EXISTS (SELECT FROM auth.users u WHERE u.id = p.id AND u.is_anonymous)
$$;
