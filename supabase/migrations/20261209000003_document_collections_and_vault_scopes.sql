-- BizFlow: User-created Document Collections, Extended Vault Scopes, & Safe Payment Screenshot Classification
-- Additive, idempotent, non-destructive migration.

-- 1. Workspace-scoped user-created Document Collections
create table if not exists public.document_collections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 120),
  description text check (description is null or char_length(description) <= 500),
  icon text check (icon is null or char_length(trim(icon)) <= 40),
  color text check (color is null or char_length(trim(color)) <= 40),
  created_by uuid references auth.users(id) on delete set null,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists document_collections_workspace_idx
  on public.document_collections (workspace_id, created_at desc)
  where archived_at is null;

create unique index if not exists document_collections_unique_name_idx
  on public.document_collections (workspace_id, lower(trim(name)))
  where archived_at is null;

drop trigger if exists document_collections_set_updated_at on public.document_collections;
create trigger document_collections_set_updated_at
  before update on public.document_collections
  for each row
  execute function private.set_updated_at();

alter table public.document_collections enable row level security;
revoke all on public.document_collections from public, anon, authenticated;
grant select, insert, update, delete on public.document_collections to authenticated;

drop policy if exists "document_collections_member_all" on public.document_collections;
create policy "document_collections_member_all"
  on public.document_collections for all to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));

-- 2. Extend document_folders to support audio, payment_proof, other, and custom collections
alter table public.document_folders
  add column if not exists collection_id uuid references public.document_collections(id) on delete cascade;

do $$
declare
  con_name text;
begin
  select c.conname into con_name
  from pg_constraint c
  where c.conrelid = 'public.document_folders'::regclass
    and c.contype = 'c'
    and pg_get_constraintdef(c.oid) like '%scope_type%';
  if con_name is not null then
    execute format('alter table public.document_folders drop constraint %I', con_name);
  end if;
end $$;

alter table public.document_folders
  add constraint document_folders_scope_type_check check (
    scope_type in (
      'personal',
      'company',
      'project',
      'property',
      'audio',
      'payment_proof',
      'other',
      'collection'
    )
  );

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
  );

create index if not exists document_folders_collection_idx
  on public.document_folders (collection_id, parent_folder_id)
  where collection_id is not null;

-- Add collection_id to document_metadata
alter table public.document_metadata
  add column if not exists collection_id uuid references public.document_collections(id) on delete set null;

create index if not exists document_metadata_collection_idx
  on public.document_metadata (collection_id)
  where collection_id is not null;

-- Update hierarchy trigger guard to also enforce collection_id scope
create or replace function private.guard_document_folder_hierarchy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent_row record;
  ref_ws uuid;
  cur_id uuid;
  depth int := 0;
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'Folder workspace_id cannot be changed';
  end if;

  if new.scope_type = 'project' and new.project_id is null then
    raise exception 'Project folders require project_id';
  end if;

  if new.scope_type = 'property' and new.property_id is null then
    raise exception 'Property folders require property_id';
  end if;

  if new.scope_type = 'collection' and new.collection_id is null then
    raise exception 'Collection folders require collection_id';
  end if;

  if new.project_id is not null then
    select workspace_id into ref_ws from public.projects where id = new.project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Folder project does not belong to target workspace';
    end if;
  end if;

  if new.property_id is not null then
    select workspace_id into ref_ws from public.properties where id = new.property_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Folder property does not belong to target workspace';
    end if;
  end if;

  if new.collection_id is not null then
    select workspace_id into ref_ws from public.document_collections where id = new.collection_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Folder collection does not belong to target workspace';
    end if;
  end if;

  if new.parent_folder_id is not null then
    if tg_op = 'UPDATE' and new.parent_folder_id = new.id then
      raise exception 'A folder cannot be its own parent';
    end if;

    select id, workspace_id, scope_type, project_id, property_id, collection_id
      into parent_row
      from public.document_folders
      where id = new.parent_folder_id;

    if parent_row is null then
      raise exception 'Parent folder not found';
    end if;

    if parent_row.workspace_id <> new.workspace_id
       or parent_row.scope_type <> new.scope_type
       or parent_row.project_id is distinct from new.project_id
       or parent_row.property_id is distinct from new.property_id
       or parent_row.collection_id is distinct from new.collection_id then
      raise exception 'Parent folder must belong to the same workspace and entity scope';
    end if;

    if tg_op = 'UPDATE' then
      cur_id := new.parent_folder_id;
      while cur_id is not null loop
        if cur_id = new.id then
          raise exception 'Circular folder nesting is not allowed';
        end if;
        depth := depth + 1;
        if depth > 64 then
          raise exception 'Folder nesting depth limit exceeded';
        end if;
        select parent_folder_id into cur_id
          from public.document_folders
          where id = cur_id;
      end loop;
    end if;
  end if;

  return new;
end;
$$;

-- Prevent deleting non-empty document_collections
create or replace function private.guard_document_collection_delete_empty()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.document_folders where collection_id = old.id) then
    raise exception 'Collection contains folders. Move or delete folders first.';
  end if;
  if exists (select 1 from public.document_metadata where collection_id = old.id and deleted_at is null) then
    raise exception 'Collection contains files. Move or remove files first.';
  end if;
  return old;
end;
$$;

drop trigger if exists trg_document_collections_delete_empty on public.document_collections;
create trigger trg_document_collections_delete_empty
  before delete on public.document_collections
  for each row
  execute function private.guard_document_collection_delete_empty();

-- Update document_metadata folder assignment guard for collection_id
create or replace function private.guard_document_folder_assignment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  folder_row record;
  col_ws uuid;
begin
  if new.collection_id is not null then
    select workspace_id into col_ws from public.document_collections where id = new.collection_id;
    if col_ws is null or col_ws <> new.workspace_id then
      raise exception 'Document target collection does not belong to workspace';
    end if;
  end if;

  if new.folder_id is not null then
    select id, workspace_id, scope_type, project_id, property_id, collection_id
      into folder_row
      from public.document_folders
      where id = new.folder_id;

    if folder_row is null or folder_row.workspace_id <> new.workspace_id then
      raise exception 'Document target folder does not belong to workspace';
    end if;

    if folder_row.scope_type = 'project' and new.project_id is distinct from folder_row.project_id then
      raise exception 'Document project must match target project folder';
    end if;

    if folder_row.scope_type = 'property' and new.property_id is distinct from folder_row.property_id then
      raise exception 'Document property must match target property folder';
    end if;

    if folder_row.scope_type = 'collection' and new.collection_id is distinct from folder_row.collection_id then
      raise exception 'Document collection must match target collection folder';
    end if;
  end if;

  return new;
end;
$$;

-- 3. Idempotent non-destructive backfill:
--    Ensure unlinked payment screenshots (including queued AI scan screenshots)
--    are placed in Payment Proofs -> "Other Payment Screenshots" and NEVER in My Personal.
do $$
declare
  ws_rec record;
  other_proofs_folder_id uuid;
begin
  for ws_rec in
    select distinct dm.workspace_id
    from public.document_metadata dm
    where dm.deleted_at is null
      and dm.transaction_id is null
      and (
        dm.category = 'payment_proofs'
        or exists (
          select 1 from public.payment_scan_jobs psj
          where psj.source_document_id = dm.id
        )
      )
  loop
    select id into other_proofs_folder_id
    from public.document_folders
    where workspace_id = ws_rec.workspace_id
      and scope_type = 'payment_proof'
      and parent_folder_id is null
      and lower(trim(name)) = 'other payment screenshots'
    limit 1;

    if other_proofs_folder_id is null then
      insert into public.document_folders (
        workspace_id, parent_folder_id, scope_type, name
      )
      values (
        ws_rec.workspace_id, null, 'payment_proof', 'Other Payment Screenshots'
      )
      returning id into other_proofs_folder_id;
    end if;

    update public.document_metadata dm
    set
      doc_section = 'financial_proof',
      is_personal_vault = false,
      folder_id = coalesce(dm.folder_id, other_proofs_folder_id)
    where dm.workspace_id = ws_rec.workspace_id
      and dm.deleted_at is null
      and dm.transaction_id is null
      and (
        dm.category = 'payment_proofs'
        or exists (
          select 1 from public.payment_scan_jobs psj
          where psj.source_document_id = dm.id
        )
      );
  end loop;
end $$;

