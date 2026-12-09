-- BizFlow: Documents DMS, Canonical Properties, Property Land Finance & Associations
-- Additive, idempotent, non-destructive migration. Preserves all existing files and records.

-- 1. Canonical Properties (Land Parcels & Real Estate Assets)
create table if not exists public.properties (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  name text not null check (char_length(trim(name)) between 1 and 160),
  property_type text not null default 'land' check (
    property_type in ('land', 'plot', 'residential', 'commercial', 'agricultural', 'mixed_use', 'other')
  ),
  status text not null default 'active' check (
    status in ('prospect', 'acquired', 'developing', 'ready_for_sale', 'partially_sold', 'sold', 'active', 'on_hold', 'archived')
  ),
  location text check (location is null or char_length(trim(location)) <= 240),
  address text check (address is null or char_length(trim(address)) <= 500),
  area_value numeric(14,4) check (area_value is null or area_value >= 0),
  area_unit text check (
    area_unit is null or area_unit in ('sqft', 'sqm', 'sqyd', 'katha', 'bigha', 'lecha', 'acre', 'hectare', 'decimal', 'other')
  ),
  ownership_status text check (ownership_status is null or char_length(trim(ownership_status)) <= 120),
  acquisition_date date,
  possession_date date,
  notes text check (notes is null or char_length(notes) <= 4000),
  created_by uuid references auth.users(id) on delete set null,
  deleted_at timestamptz,
  deleted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists properties_workspace_status_idx
  on public.properties (workspace_id, status)
  where deleted_at is null;

create index if not exists properties_project_idx
  on public.properties (project_id)
  where project_id is not null and deleted_at is null;

drop trigger if exists properties_set_updated_at on public.properties;
create trigger properties_set_updated_at
  before update on public.properties
  for each row
  execute function private.set_updated_at();

create or replace function private.guard_property_workspace_refs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'Property workspace_id cannot be changed';
  end if;

  if new.project_id is not null then
    select workspace_id into ref_ws from public.projects where id = new.project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Parent project does not belong to the target workspace';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_properties_workspace_guard on public.properties;
create trigger trg_properties_workspace_guard
  before insert or update on public.properties
  for each row
  execute function private.guard_property_workspace_refs();

alter table public.properties enable row level security;
revoke all on public.properties from public, anon, authenticated;
grant select, insert, update, delete on public.properties to authenticated;

drop policy if exists "properties_select_member" on public.properties;
create policy "properties_select_member"
  on public.properties for select to authenticated
  using (private.is_workspace_member(workspace_id));

drop policy if exists "properties_insert_member" on public.properties;
create policy "properties_insert_member"
  on public.properties for insert to authenticated
  with check (private.is_workspace_member(workspace_id) and (created_by is null or created_by = auth.uid()));

drop policy if exists "properties_update_member" on public.properties;
create policy "properties_update_member"
  on public.properties for update to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));

drop policy if exists "properties_delete_owner" on public.properties;
create policy "properties_delete_owner"
  on public.properties for delete to authenticated
  using (private.is_workspace_owner(workspace_id));

-- 2. Property Category-wise Budgets
create table if not exists public.property_budgets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  category text not null check (char_length(trim(category)) between 1 and 80),
  budget_amount numeric(14,2) not null check (budget_amount >= 0 and budget_amount <= 1000000000),
  notes text check (notes is null or char_length(notes) <= 1000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint property_budgets_unique unique (property_id, category)
);

create index if not exists property_budgets_property_idx
  on public.property_budgets (workspace_id, property_id);

drop trigger if exists property_budgets_set_updated_at on public.property_budgets;
create trigger property_budgets_set_updated_at
  before update on public.property_budgets
  for each row
  execute function private.set_updated_at();

create or replace function private.guard_property_budget_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
begin
  select workspace_id into ref_ws from public.properties where id = new.property_id;
  if ref_ws is null or ref_ws <> new.workspace_id then
    raise exception 'Property budget target does not belong to workspace';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_property_budgets_guard on public.property_budgets;
create trigger trg_property_budgets_guard
  before insert or update on public.property_budgets
  for each row
  execute function private.guard_property_budget_workspace();

alter table public.property_budgets enable row level security;
revoke all on public.property_budgets from public, anon, authenticated;
grant select, insert, update, delete on public.property_budgets to authenticated;

drop policy if exists "property_budgets_member_all" on public.property_budgets;
create policy "property_budgets_member_all"
  on public.property_budgets for all to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));

-- 3. Link existing Money In/Out transactions to optional Property (same-workspace enforced)
alter table public.transactions
  add column if not exists property_id uuid references public.properties(id) on delete set null;

create index if not exists transactions_property_idx
  on public.transactions (property_id, transaction_date desc)
  where property_id is not null;

create or replace function private.guard_transaction_property_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
begin
  if new.property_id is not null then
    select workspace_id into ref_ws from public.properties where id = new.property_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked property does not belong to the target workspace';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_transactions_property_guard on public.transactions;
create trigger trg_transactions_property_guard
  before insert or update on public.transactions
  for each row
  execute function private.guard_transaction_property_workspace();

-- 4. Custom Project Folders inside Projects Library
create table if not exists public.project_folders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 100),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint project_folders_unique unique (project_id, name)
);

create index if not exists project_folders_project_idx
  on public.project_folders (workspace_id, project_id);

drop trigger if exists project_folders_set_updated_at on public.project_folders;
create trigger project_folders_set_updated_at
  before update on public.project_folders
  for each row
  execute function private.set_updated_at();

create or replace function private.guard_project_folder_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
begin
  select workspace_id into ref_ws from public.projects where id = new.project_id;
  if ref_ws is null or ref_ws <> new.workspace_id then
    raise exception 'Project folder target does not belong to workspace';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_project_folders_guard on public.project_folders;
create trigger trg_project_folders_guard
  before insert or update on public.project_folders
  for each row
  execute function private.guard_project_folder_workspace();

alter table public.project_folders enable row level security;
revoke all on public.project_folders from public, anon, authenticated;
grant select, insert, update, delete on public.project_folders to authenticated;

drop policy if exists "project_folders_member_all" on public.project_folders;
create policy "project_folders_member_all"
  on public.project_folders for all to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));

-- 5. Extend document_metadata cleanly + Document Associations table (no duplicate storage)
alter table public.document_metadata
  add column if not exists property_id uuid references public.properties(id) on delete set null,
  add column if not exists project_folder_id uuid references public.project_folders(id) on delete set null,
  add column if not exists doc_section text check (
    doc_section is null or doc_section in (
      'personal', 'customer', 'lead', 'project', 'property', 'company', 'financial_proof', 'unsorted'
    )
  ),
  add column if not exists is_personal_vault boolean not null default false,
  add column if not exists last_accessed_at timestamptz;

create index if not exists document_metadata_property_idx
  on public.document_metadata (property_id)
  where property_id is not null;

create index if not exists document_metadata_project_idx
  on public.document_metadata (project_id)
  where project_id is not null;

create index if not exists document_metadata_section_idx
  on public.document_metadata (workspace_id, doc_section, created_at desc);

create or replace function private.guard_document_metadata_workspace_refs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
begin
  if new.property_id is not null then
    select workspace_id into ref_ws from public.properties where id = new.property_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Document property does not belong to workspace';
    end if;
  end if;

  if new.project_id is not null then
    select workspace_id into ref_ws from public.projects where id = new.project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Document project does not belong to workspace';
    end if;
  end if;

  if new.project_folder_id is not null then
    select workspace_id into ref_ws from public.project_folders where id = new.project_folder_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Document project folder does not belong to workspace';
    end if;
  end if;

  if new.lead_id is not null then
    select workspace_id into ref_ws from public.leads where id = new.lead_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Document lead does not belong to workspace';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_document_metadata_workspace_refs on public.document_metadata;
create trigger trg_document_metadata_workspace_refs
  before insert or update on public.document_metadata
  for each row
  execute function private.guard_document_metadata_workspace_refs();

-- Typed multi-context document associations (one stored file displayed in multiple contexts)
create table if not exists public.document_associations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  document_id uuid not null references public.document_metadata(id) on delete cascade,
  context_type text not null check (
    context_type in ('personal', 'customer', 'lead', 'project', 'property', 'company', 'financial_proof')
  ),
  person_id uuid references public.people(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete cascade,
  project_id uuid references public.projects(id) on delete cascade,
  property_id uuid references public.properties(id) on delete cascade,
  transaction_id uuid references public.transactions(id) on delete cascade,
  project_folder_id uuid references public.project_folders(id) on delete set null,
  doc_type text check (doc_type is null or char_length(trim(doc_type)) <= 60),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists document_associations_doc_idx
  on public.document_associations (document_id);

create index if not exists document_associations_ws_ctx_idx
  on public.document_associations (workspace_id, context_type);

create or replace function private.guard_document_association_workspace()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
begin
  select workspace_id into ref_ws from public.document_metadata where id = new.document_id;
  if ref_ws is null or ref_ws <> new.workspace_id then
    raise exception 'Associated document does not belong to workspace';
  end if;

  if new.person_id is not null then
    select workspace_id into ref_ws from public.people where id = new.person_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Associated person does not belong to workspace';
    end if;
  end if;

  if new.lead_id is not null then
    select workspace_id into ref_ws from public.leads where id = new.lead_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Associated lead does not belong to workspace';
    end if;
  end if;

  if new.project_id is not null then
    select workspace_id into ref_ws from public.projects where id = new.project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Associated project does not belong to workspace';
    end if;
  end if;

  if new.property_id is not null then
    select workspace_id into ref_ws from public.properties where id = new.property_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Associated property does not belong to workspace';
    end if;
  end if;

  if new.transaction_id is not null then
    select workspace_id into ref_ws from public.transactions where id = new.transaction_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Associated transaction does not belong to workspace';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_document_associations_workspace_guard on public.document_associations;
create trigger trg_document_associations_workspace_guard
  before insert or update on public.document_associations
  for each row
  execute function private.guard_document_association_workspace();

alter table public.document_associations enable row level security;
revoke all on public.document_associations from public, anon, authenticated;
grant select, insert, delete on public.document_associations to authenticated;

drop policy if exists "document_associations_member_all" on public.document_associations;
create policy "document_associations_member_all"
  on public.document_associations for all to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));

-- 6. Safe, idempotent, non-destructive backfill ONLY from verified foreign keys
-- 6a. Recover missing lead_id on voice recordings from lead_capture_jobs
update public.document_metadata dm
set
  lead_id = lcj.lead_id,
  doc_section = 'lead',
  is_personal_vault = false
from public.lead_capture_jobs lcj
where lcj.document_id = dm.id
  and lcj.lead_id is not null
  and dm.lead_id is null
  and dm.deleted_at is null;

-- 6b. Classify remaining documents strictly by verified FK relationships (never guess from filename)
update public.document_metadata dm
set doc_section = case
  when dm.transaction_id is not null then 'financial_proof'
  when dm.lead_id is not null then 'lead'
  when dm.property_id is not null then 'property'
  when dm.project_id is not null then 'project'
  when dm.person_id is not null then 'customer'
  else 'unsorted'
end
where dm.doc_section is null
  and dm.deleted_at is null;

