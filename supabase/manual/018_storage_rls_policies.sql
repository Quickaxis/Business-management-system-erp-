-- =============================================================================
-- MANUAL PRIVILEGED SETUP STEP (Post-Migration 018):
-- Strict RLS Policies for Supabase Storage (`business-erp-vault`)
-- =============================================================================
-- WHY THIS FILE IS SEPARATE FROM `supabase/migrations/20261128000018_...`:
-- Hosted Supabase assigns table ownership of `storage.buckets` and `storage.objects`
-- to `supabase_storage_admin`, and `postgres` is not a superuser or member of
-- `supabase_storage_admin`. Attempting `CREATE POLICY` on `storage.objects` via
-- CLI `supabase db push` or ordinary `postgres` SQL fails with:
--   ERROR: must be owner of table objects (SQLSTATE 42501).
--
-- HOW TO PROVISION (Supported Methods — NEVER weaken RLS or make bucket public):
-- Method A (Recommended — Supabase Dashboard -> Storage -> Policies):
--   1. In Storage -> Policies on `storage.buckets`, create a `SELECT` policy for role `authenticated`:
--      USING: `id = 'business-erp-vault'`
--   2. In Storage -> Policies on `storage.objects` (bucket `business-erp-vault`), create ONLY these
--      3 policies (`INSERT`, `SELECT`, `DELETE` — do NOT add any `UPDATE` policy) using the exact
--      expressions below (referencing `private.extract_storage_workspace_id` and
--      `private.is_active_storage_workspace` already installed by migration 018).
--
-- Method B (Privileged Owner Session):
--   Run this file verbatim as `supabase_admin` (superuser) or `supabase_storage_admin`.
-- =============================================================================

drop policy if exists "storage_buckets_select_erp_vault" on storage.buckets;
create policy "storage_buckets_select_erp_vault"
  on storage.buckets
  for select
  to authenticated
  using (id = 'business-erp-vault');

drop policy if exists "erp_vault_objects_insert_member" on storage.objects;
create policy "erp_vault_objects_insert_member"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'business-erp-vault'
    and private.is_active_storage_workspace(private.extract_storage_workspace_id(name))
    and (owner is null or owner = auth.uid())
    and (owner_id is null or owner_id = auth.uid()::text)
  );

drop policy if exists "erp_vault_objects_select_authorized" on storage.objects;
create policy "erp_vault_objects_select_authorized"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'business-erp-vault'
    and private.is_active_storage_workspace(private.extract_storage_workspace_id(name))
    and (
      -- Active non-recycled document metadata belonging to this exact workspace
      exists (
        select 1
        from public.document_metadata dm
        where coalesce(dm.storage_object_key, dm.r2_object_key) = name
          and dm.storage_provider = 'supabase'
          and dm.workspace_id = private.extract_storage_workspace_id(name)
          and dm.deleted_at is null
      )
      -- Or unrecorded upload during pre-metadata signature inspection by the uploader,
      -- or permanent-delete cleanup by the workspace owner immediately after DB deletion.
      or (
        not exists (
          select 1
          from public.document_metadata dm_any
          where coalesce(dm_any.storage_object_key, dm_any.r2_object_key) = name
        )
        and (
          (
            (owner = auth.uid() or owner_id = auth.uid()::text)
            and created_at > now() - interval '15 minutes'
          )
          or private.is_workspace_owner(private.extract_storage_workspace_id(name))
        )
      )
    )
  );

drop policy if exists "erp_vault_objects_delete_owner_or_rollback" on storage.objects;
create policy "erp_vault_objects_delete_owner_or_rollback"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'business-erp-vault'
    and private.is_active_storage_workspace(private.extract_storage_workspace_id(name))
    and not exists (
      select 1
      from public.document_metadata dm
      where coalesce(dm.storage_object_key, dm.r2_object_key) = name
    )
    and (
      private.is_workspace_owner(private.extract_storage_workspace_id(name))
      or (
        (owner = auth.uid() or owner_id = auth.uid()::text)
        and created_at > now() - interval '15 minutes'
      )
    )
  );

