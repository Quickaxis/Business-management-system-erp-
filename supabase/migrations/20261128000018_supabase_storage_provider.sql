-- Migration 018: Switch Primary Document Storage to Private Supabase Storage Bucket
-- Compatible with migrations 001-007 and 009-017 (no dependency on excluded 008).
-- Preserves all legacy Cloudflare R2 document metadata and relationships.

-- 1. Create or enforce private bucket `business-erp-vault` (15 MB cap, strict MIME allowlist)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'business-erp-vault',
  'business-erp-vault',
  false,
  15728640,
  array[
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/heic',
    'audio/mpeg',
    'audio/mp4',
    'audio/webm',
    'audio/ogg',
    'audio/wav',
    'text/csv'
  ]
)
on conflict (id) do update
set
  name = excluded.name,
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- 2. Provider-neutral columns on public.document_metadata while preserving r2_object_key
alter table public.document_metadata
  add column if not exists storage_provider text not null default 'r2'
    check (storage_provider in ('supabase', 'r2')),
  add column if not exists storage_object_key text;

-- Backfill existing records transparently (all prior rows remain classified as 'r2')
update public.document_metadata
set storage_object_key = r2_object_key
where storage_object_key is null;

alter table public.document_metadata
  alter column storage_object_key set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'document_metadata_storage_object_key_unique'
  ) then
    alter table public.document_metadata
      add constraint document_metadata_storage_object_key_unique
      unique (storage_object_key);
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'document_metadata_storage_object_key_check'
  ) then
    alter table public.document_metadata
      add constraint document_metadata_storage_object_key_check
      check (
        char_length(trim(storage_object_key)) >= 16
        and storage_object_key like ('workspaces/' || workspace_id::text || '/%')
        and position('..' in storage_object_key) = 0
      );
  end if;
end $$;

create index if not exists document_metadata_provider_idx
  on public.document_metadata (storage_provider, workspace_id, created_at desc);

-- Keep storage_object_key and r2_object_key synchronized and immutable after insert
create or replace function private.sync_document_storage_columns()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.storage_object_key := coalesce(nullif(trim(new.storage_object_key), ''), nullif(trim(new.r2_object_key), ''));
    new.r2_object_key := coalesce(nullif(trim(new.r2_object_key), ''), new.storage_object_key);
    new.storage_provider := coalesce(nullif(trim(new.storage_provider), ''), 'supabase');
  else
    if new.storage_provider is distinct from old.storage_provider
      or new.storage_object_key is distinct from old.storage_object_key
      or new.r2_object_key is distinct from old.r2_object_key then
      raise exception 'Document storage provider and object key cannot be modified after creation';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists document_metadata_sync_storage_columns on public.document_metadata;
create trigger document_metadata_sync_storage_columns
  before insert or update on public.document_metadata
  for each row execute function private.sync_document_storage_columns();

revoke all on function private.sync_document_storage_columns() from public, anon, authenticated;

-- 3. Extend durable cleanup queue table from migration 017 with storage_provider if present
do $$
begin
  if to_regclass('public.r2_cleanup_queue') is not null then
    alter table public.r2_cleanup_queue
      add column if not exists storage_provider text not null default 'r2'
      check (storage_provider in ('supabase', 'r2'));
  end if;
end $$;

-- 4. Path & workspace validation helpers for strict storage.objects RLS
-- Uses actual storage.foldername(name) returning text[]:
--   [1] = 'workspaces', [2] = workspace UUID, [3] = category
create or replace function private.extract_storage_workspace_id(object_name text)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  folders text[];
  ws_segment text;
  cat_segment text;
  leaf_segment text;
begin
  if object_name is null or position('..' in object_name) > 0 or position('\' in object_name) > 0 then
    return null;
  end if;

  folders := storage.foldername(object_name);
  if array_length(folders, 1) <> 3 then
    return null;
  end if;

  if folders[1] <> 'workspaces' then
    return null;
  end if;

  ws_segment := folders[2];
  cat_segment := folders[3];

  if cat_segment not in (
    'bills',
    'invoices',
    'payment_proofs',
    'contracts',
    'agreements',
    'receipts',
    'property_documents',
    'gst_documents',
    'project_photos',
    'audio_notes',
    'other'
  ) then
    return null;
  end if;

  if ws_segment !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    return null;
  end if;

  leaf_segment := storage.filename(object_name);
  if leaf_segment is null or leaf_segment !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-[a-z0-9._-]+$' then
    return null;
  end if;

  return ws_segment::uuid;
end;
$$;

create or replace function private.is_active_storage_workspace(ws_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if ws_id is null or auth.uid() is null then
    return false;
  end if;

  if exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.account_status, 'active') = 'suspended'
  ) then
    return false;
  end if;

  return private.is_workspace_member(ws_id)
    and exists (
      select 1
      from public.workspaces w
      where w.id = ws_id
        and coalesce(w.status, 'active') = 'active'
    );
end;
$$;

revoke all on function private.extract_storage_workspace_id(text) from public, anon;
grant execute on function private.extract_storage_workspace_id(text) to authenticated;

revoke all on function private.is_active_storage_workspace(uuid) from public, anon;
grant execute on function private.is_active_storage_workspace(uuid) to authenticated;

-- 5. Privileged Storage RLS Policies Provisioning Notice
-- Remote catalog inspection confirmed that `storage.buckets` and `storage.objects`
-- are owned by `supabase_storage_admin` (not `postgres`), and RLS (`rowsecurity = true`)
-- is already enabled and fail-closed on both tables.
-- Therefore `CREATE POLICY` / `DROP POLICY` on `storage.buckets` and `storage.objects`
-- CANNOT run inside CLI `postgres` migrations (PostgreSQL raises SQLSTATE 42501:
-- must be owner of table objects/buckets).
--
-- After running `supabase db push`, apply the exact strict Storage policies in:
--   supabase/manual/018_storage_rls_policies.sql
-- via Supabase Dashboard -> Storage -> Policies UI (which runs under `supabase_storage_admin`),
-- or via a privileged `supabase_admin` / `supabase_storage_admin` connection.
-- Until those policies are provisioned, storage RLS remains default-deny (fail-closed).

-- 6. Provider-neutral aggregate cleanup backlog RPC for Platform Super Admin
create or replace function public.platform_get_storage_cleanup_metrics()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_pending_count bigint := 0;
  v_failed_permanent_count bigint := 0;
  v_supabase_docs bigint := 0;
  v_r2_docs bigint := 0;
  v_bucket_exists boolean := false;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  select exists (
    select 1
    from storage.buckets b
    where b.id = 'business-erp-vault'
      and b.public = false
  )
  into v_bucket_exists;

  select
    count(*) filter (where storage_provider = 'supabase' and deleted_at is null),
    count(*) filter (where storage_provider = 'r2' and deleted_at is null)
  into v_supabase_docs, v_r2_docs
  from public.document_metadata;

  if to_regclass('public.r2_cleanup_queue') is not null then
    execute $q$
      select
        count(*) filter (where status = 'pending'),
        count(*) filter (where status = 'failed_permanent')
      from public.r2_cleanup_queue
    $q$
    into v_pending_count, v_failed_permanent_count;
  end if;

  return jsonb_build_object(
    'pending_count', coalesce(v_pending_count, 0),
    'failed_permanent_count', coalesce(v_failed_permanent_count, 0),
    'supabase_active_docs', coalesce(v_supabase_docs, 0),
    'r2_active_docs', coalesce(v_r2_docs, 0),
    'supabase_private_bucket_ready', coalesce(v_bucket_exists, false)
  );
end;
$$;

revoke all on function public.platform_get_storage_cleanup_metrics() from public, anon;
grant execute on function public.platform_get_storage_cleanup_metrics() to authenticated;

