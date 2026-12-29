-- oosync consults the table log before calling incremental RPCs. A change
-- in visibility can require an old parent even when its own row is unchanged.
CREATE OR REPLACE FUNCTION public.sync_change_log_update()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  INSERT INTO public.sync_change_log (table_name, changed_at)
    SELECT name, public.sync_now_iso() FROM (
      SELECT TG_TABLE_NAME AS name
      UNION ALL SELECT 'user_group' WHERE TG_TABLE_NAME = 'group_member'
      UNION ALL SELECT 'user_profile' WHERE TG_TABLE_NAME IN
        ('group_member', 'user_group', 'plugin', 'note', 'reference', 'tune', 'setlist', 'setlist_item', 'tune_set')
    ) AS affected ORDER BY name
  ON CONFLICT (table_name) DO UPDATE SET changed_at = EXCLUDED.changed_at;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

-- Public plugin owners and deleted roster entries need a SQLite parent.
-- Supply only ID and sync fields unless another rule permits attribution.
CREATE OR REPLACE FUNCTION public.sync_profile_projection(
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
  ), required_ids AS (
    SELECT id FROM visible
    UNION SELECT user_ref FROM public.plugin WHERE is_public
    UNION SELECT m.user_ref FROM public.group_member m
      JOIN active_groups a ON m.group_ref = a.id WHERE m.deleted
  )
  SELECT (CASE WHEN p.id = subject THEN p ELSE
    jsonb_populate_record(NULL::public.user_profile, jsonb_build_object(
      'id', p.id, 'name', CASE WHEN v.id IS NOT NULL THEN p.name END, 'deleted', p.deleted,
      'sync_version', p.sync_version, 'last_modified_at', p.last_modified_at,
      'avatar_url', CASE WHEN c.id IS NOT NULL THEN p.avatar_url END,
      'email', CASE WHEN c.id IS NOT NULL THEN p.email END,
      'phone', CASE WHEN c.id IS NOT NULL THEN p.phone END))
    END).*
  FROM public.user_profile p JOIN required_ids r ON r.id = p.id
  LEFT JOIN visible v ON v.id = p.id
  LEFT JOIN contacts c ON c.id = p.id AND NOT p.deleted
    AND NOT EXISTS (SELECT FROM auth.users u WHERE u.id = p.id AND u.is_anonymous)
  -- Revisit shared parents even when only a child or a membership changed.
  WHERE p.id <> subject OR since_at IS NULL OR p.last_modified_at > since_at
  ORDER BY p.last_modified_at, p.id LIMIT page_size OFFSET page_start
$$;
