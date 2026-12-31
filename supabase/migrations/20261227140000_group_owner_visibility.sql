-- An upsert with RETURNING checks SELECT visibility before is_group_member
-- can look up the newly inserted group. Check ownership on the row itself.
ALTER POLICY "Users can view groups they belong to" ON public.user_group
  USING (owner_user_ref = auth.uid() OR public.is_group_member(id, auth.uid()));
