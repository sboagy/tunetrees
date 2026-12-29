-- The old service_role caller bypasses profile RLS but cannot read auth.users.
-- Keep the anonymous-account check inside the database. Never grant the Worker
-- or API clients direct access to this helper that accepts an arbitrary subject.
REVOKE ALL ON FUNCTION public.sync_profile_projection FROM PUBLIC, anon, authenticated, tunetrees_sync;
GRANT EXECUTE ON FUNCTION public.sync_profile_projection TO service_role;
ALTER FUNCTION public.sync_profile_projection(uuid, text[], timestamptz, integer, integer)
  SECURITY DEFINER;
