-- Guest sessions also use authenticated. Require a registered account for
-- Storage operations in the user's own avatar folder. Public URLs are unchanged.
DO $avatars$
DECLARE
  owner_check CONSTANT text := $condition$
    bucket_id = 'avatars'
    AND (SELECT auth.jwt() ->> 'is_anonymous') = 'false'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  $condition$;
BEGIN
  EXECUTE format(
    'ALTER POLICY "Owners can list their own avatars" ON storage.objects USING (%s)',
    owner_check
  );
  EXECUTE format(
    'ALTER POLICY "Users can upload their own avatar" ON storage.objects WITH CHECK (%s)',
    owner_check
  );
  EXECUTE format(
    'ALTER POLICY "Users can update their own avatar" ON storage.objects USING (%1$s) WITH CHECK (%1$s)',
    owner_check
  );
  EXECUTE format(
    'ALTER POLICY "Users can delete their own avatar" ON storage.objects USING (%s)',
    owner_check
  );
END $avatars$;
