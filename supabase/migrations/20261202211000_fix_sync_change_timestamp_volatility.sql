-- The change-log trigger needs the current transaction time on every write.
-- IMMUTABLE allows PostgreSQL to fold the timestamp into a cached plan.
ALTER FUNCTION public.sync_now_iso() STABLE;
