-- Migration Proposal (DO NOT APPLY WITHOUT REVIEW/APPROVAL)
-- 1. Allow workspace owners to INSERT their own workspace_settings row if missing
--    (fixes PostgREST upsert 42501 permission denied when only SELECT/UPDATE were granted).
grant insert on public.workspace_settings to authenticated;

drop policy if exists "workspace_settings_insert_owner" on public.workspace_settings;
create policy "workspace_settings_insert_owner"
  on public.workspace_settings
  for insert
  to authenticated
  with check (private.is_workspace_owner(workspace_id));

-- 2. Raise private storage bucket `business-erp-vault` file_size_limit from 15 MB
--    to 50 MB (52,428,800 bytes — standard Supabase Storage max object size on Free tier;
--    Pro/Enterprise or R2 deployments can configure higher limits).
update storage.buckets
set file_size_limit = 52428800
where id = 'business-erp-vault';

