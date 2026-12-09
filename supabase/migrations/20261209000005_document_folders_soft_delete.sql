-- BizFlow: Safe Soft-Delete & Recycle Bin Restoration for Nested Document Folders
-- Additive, non-destructive migration.

alter table public.document_folders
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references auth.users(id) on delete set null;

create index if not exists document_folders_deleted_idx
  on public.document_folders (workspace_id, deleted_at)
  where deleted_at is not null;

-- Only enforce sibling name uniqueness among active (non-deleted) folders
drop index if exists document_folders_unique_sibling_idx;
create unique index if not exists document_folders_unique_sibling_idx
  on public.document_folders (
    workspace_id,
    scope_type,
    coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(property_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(collection_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(parent_folder_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(trim(name))
  )
  where deleted_at is null;

-- Update empty-delete guard so soft-deleted folders can be permanently purged
-- from Recycle Bin once their children/files are handled, while active folders
-- still cannot be hard-deleted while non-empty.
create or replace function private.guard_document_folder_delete_empty()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.deleted_at is null then
    if exists (
      select 1 from public.document_folders
      where parent_folder_id = old.id and deleted_at is null
    ) then
      raise exception 'Folder contains subfolders. Move or recycle subfolders first.';
    end if;
    if exists (
      select 1 from public.document_metadata
      where folder_id = old.id and deleted_at is null
    ) then
      raise exception 'Folder contains files. Move or recycle files first.';
    end if;
  end if;
  return old;
end;
$$;

