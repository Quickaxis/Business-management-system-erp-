-- BizFlow: True Persistent Nested Folder Hierarchy for Documents Explorer
-- Additive, idempotent, non-destructive migration.

create table if not exists public.document_folders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  parent_folder_id uuid references public.document_folders(id) on delete restrict,
  scope_type text not null check (
    scope_type in ('personal', 'company', 'project', 'property')
  ),
  project_id uuid references public.projects(id) on delete cascade,
  property_id uuid references public.properties(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 120),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists document_folders_workspace_scope_idx
  on public.document_folders (workspace_id, scope_type, parent_folder_id);

create index if not exists document_folders_project_idx
  on public.document_folders (project_id, parent_folder_id)
  where project_id is not null;

create index if not exists document_folders_property_idx
  on public.document_folders (property_id, parent_folder_id)
  where property_id is not null;

-- Prevent duplicate sibling folder names (case-insensitive) within the same parent & scope
create unique index if not exists document_folders_unique_sibling_idx
  on public.document_folders (
    workspace_id,
    scope_type,
    coalesce(project_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(property_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(parent_folder_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(trim(name))
  );

drop trigger if exists document_folders_set_updated_at on public.document_folders;
create trigger document_folders_set_updated_at
  before update on public.document_folders
  for each row
  execute function private.set_updated_at();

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

  if new.parent_folder_id is not null then
    if tg_op = 'UPDATE' and new.parent_folder_id = new.id then
      raise exception 'A folder cannot be its own parent';
    end if;

    select id, workspace_id, scope_type, project_id, property_id
      into parent_row
      from public.document_folders
      where id = new.parent_folder_id;

    if parent_row is null then
      raise exception 'Parent folder not found';
    end if;

    if parent_row.workspace_id <> new.workspace_id
       or parent_row.scope_type <> new.scope_type
       or parent_row.project_id is distinct from new.project_id
       or parent_row.property_id is distinct from new.property_id then
      raise exception 'Parent folder must belong to the same workspace and entity scope';
    end if;

    -- Walk ancestors to prevent circular nesting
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

drop trigger if exists trg_document_folders_hierarchy on public.document_folders;
create trigger trg_document_folders_hierarchy
  before insert or update on public.document_folders
  for each row
  execute function private.guard_document_folder_hierarchy();

-- Prevent deleting non-empty folders (must be empty of child folders and documents)
create or replace function private.guard_document_folder_delete_empty()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.document_folders where parent_folder_id = old.id) then
    raise exception 'Folder contains subfolders. Move or delete subfolders first.';
  end if;
  if exists (select 1 from public.document_metadata where folder_id = old.id and deleted_at is null) then
    raise exception 'Folder contains files. Move or remove files first.';
  end if;
  return old;
end;
$$;

-- Add folder_id to document_metadata (preserving all existing columns and files)
alter table public.document_metadata
  add column if not exists folder_id uuid references public.document_folders(id) on delete set null;

create index if not exists document_metadata_folder_idx
  on public.document_metadata (folder_id)
  where folder_id is not null;

drop trigger if exists trg_document_folders_delete_empty on public.document_folders;
create trigger trg_document_folders_delete_empty
  before delete on public.document_folders
  for each row
  execute function private.guard_document_folder_delete_empty();

-- Ensure document_metadata.folder_id stays within the same workspace & entity scope
create or replace function private.guard_document_folder_assignment()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  folder_row record;
begin
  if new.folder_id is not null then
    select id, workspace_id, scope_type, project_id, property_id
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
  end if;

  return new;
end;
$$;

drop trigger if exists trg_document_metadata_folder_assignment on public.document_metadata;
create trigger trg_document_metadata_folder_assignment
  before insert or update on public.document_metadata
  for each row
  execute function private.guard_document_folder_assignment();

alter table public.document_folders enable row level security;
revoke all on public.document_folders from public, anon, authenticated;
grant select, insert, update, delete on public.document_folders to authenticated;

drop policy if exists "document_folders_member_all" on public.document_folders;
create policy "document_folders_member_all"
  on public.document_folders for all to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));

