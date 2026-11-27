-- Phase 4 Migration 007: Owner-Scoped Central People & Multi-Workspace Associations
-- Additive, idempotent migration. Preserves all existing 001-006 tables, IDs, FKs, and financial rules.
-- DO NOT reset or delete existing records.

-- Ensure authenticated role retains USAGE on private schema for RLS helper evaluation
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- 1. Extend public.people for central owner-scoped contact identity
alter table public.people
  add column if not exists owner_user_id uuid references auth.users(id) on delete set null,
  add column if not exists country_code text not null default '+91',
  add column if not exists business_name text,
  add column if not exists gstin text,
  add column if not exists general_notes text;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'people_country_code_len_check'
  ) then
    alter table public.people
      add constraint people_country_code_len_check
      check (char_length(trim(country_code)) between 1 and 8);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'people_business_name_len_check'
  ) then
    alter table public.people
      add constraint people_business_name_len_check
      check (business_name is null or char_length(trim(business_name)) <= 160);
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'people_gstin_len_check'
  ) then
    alter table public.people
      add constraint people_gstin_len_check
      check (gstin is null or char_length(trim(gstin)) <= 20);
  end if;
end $$;

create index if not exists people_owner_user_name_idx
  on public.people (owner_user_id, lower(full_name));

create index if not exists people_owner_normalized_mobile_idx
  on public.people (owner_user_id, normalized_mobile)
  where normalized_mobile is not null and normalized_mobile <> '';

-- Backfill owner_user_id and general_notes on existing people rows
update public.people p
set
  owner_user_id = coalesce(p.owner_user_id, w.owner_user_id, p.created_by),
  general_notes = coalesce(p.general_notes, p.notes)
from public.workspaces w
where w.id = p.workspace_id
  and (p.owner_user_id is null or (p.general_notes is null and p.notes is not null));

-- Auto-populate owner_user_id from workspace on insert when omitted
create or replace function private.set_person_owner_default()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ws_owner uuid;
begin
  if new.owner_user_id is null then
    select w.owner_user_id into ws_owner
    from public.workspaces w
    where w.id = new.workspace_id;

    new.owner_user_id := coalesce(ws_owner, new.created_by, auth.uid());
  end if;
  return new;
end;
$$;

drop trigger if exists people_set_owner_default on public.people;
create trigger people_set_owner_default
  before insert on public.people
  for each row execute function private.set_person_owner_default();

-- Protect owner_user_id and primary workspace_id immutability on public.people
create or replace function private.guard_people_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.owner_user_id is distinct from old.owner_user_id and old.owner_user_id is not null then
    raise exception 'Person owner_user_id cannot be reassigned';
  end if;

  if new.workspace_id is distinct from old.workspace_id then
    raise exception 'Person primary workspace_id cannot be reassigned';
  end if;

  return new;
end;
$$;

drop trigger if exists people_guard_integrity on public.people;
create trigger people_guard_integrity
  before update on public.people
  for each row execute function private.guard_people_integrity();

revoke all on function private.set_person_owner_default() from public, anon, authenticated;
revoke all on function private.guard_people_integrity() from public, anon, authenticated;

-- 2. Person-to-Workspace Associations (many-to-many across Companies & Personal)
create table if not exists public.person_workspace_links (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references public.people(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  roles text[] not null default array[]::text[]
    check (
      roles <@ array[
        'customer',
        'vendor',
        'contractor',
        'employee',
        'supplier',
        'property_owner',
        'broker',
        'labour',
        'business_partner',
        'other'
      ]::text[]
    ),
  company_notes text,
  tags text[] not null default array[]::text[],
  is_active boolean not null default true,
  associated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint person_workspace_links_unique unique (person_id, workspace_id)
);

create index if not exists person_workspace_links_workspace_idx
  on public.person_workspace_links (workspace_id, is_active);

create index if not exists person_workspace_links_person_idx
  on public.person_workspace_links (person_id, is_active);

drop trigger if exists person_workspace_links_set_updated_at on public.person_workspace_links;
create trigger person_workspace_links_set_updated_at
  before update on public.person_workspace_links
  for each row execute function private.set_updated_at();

-- Backfill existing people into person_workspace_links idempotently
insert into public.person_workspace_links (
  person_id,
  workspace_id,
  roles,
  company_notes,
  tags,
  is_active,
  associated_at,
  created_by
)
select
  p.id,
  p.workspace_id,
  coalesce(p.roles, array[]::text[]),
  p.notes,
  coalesce(p.tags, array[]::text[]),
  true,
  p.created_at,
  p.created_by
from public.people p
on conflict (person_id, workspace_id) do nothing;

-- 3. Enhance person_upi_accounts with optional display_name and per-workspace default index
alter table public.person_upi_accounts
  add column if not exists display_name text;

drop index if exists public.person_upi_accounts_one_default_uidx;
create unique index if not exists person_upi_accounts_one_default_per_ws_uidx
  on public.person_upi_accounts (person_id, workspace_id)
  where is_default = true;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'person_upi_accounts_display_name_len_check'
  ) then
    alter table public.person_upi_accounts
      add constraint person_upi_accounts_display_name_len_check
      check (display_name is null or char_length(trim(display_name)) <= 120);
  end if;
end $$;

-- 4. Multi-workspace person access & association helpers (SECURITY DEFINER, private schema)
create or replace function private.can_access_person(p_person_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.people p
    where p.id = p_person_id
      and (
        p.owner_user_id = auth.uid()
        or private.is_workspace_member(p.workspace_id)
        or exists (
          select 1
          from public.person_workspace_links pwl
          where pwl.person_id = p.id
            and private.is_workspace_member(pwl.workspace_id)
        )
      )
  );
$$;

create or replace function private.is_person_actively_associated_with_workspace(
  p_person_id uuid,
  p_workspace_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.people p
    where p.id = p_person_id
      and (
        exists (
          select 1
          from public.person_workspace_links pwl
          where pwl.person_id = p.id
            and pwl.workspace_id = p_workspace_id
            and pwl.is_active = true
        )
        or (
          p.workspace_id = p_workspace_id
          and not exists (
            select 1
            from public.person_workspace_links pwl
            where pwl.person_id = p.id
              and pwl.workspace_id = p_workspace_id
          )
        )
      )
  );
$$;

-- Prevent re-pointing an existing link row to another person or workspace
create or replace function private.guard_person_workspace_link_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.person_id is distinct from old.person_id then
    raise exception 'person_id cannot be changed on an existing workspace link';
  end if;
  if new.workspace_id is distinct from old.workspace_id then
    raise exception 'workspace_id cannot be changed on an existing workspace link';
  end if;
  return new;
end;
$$;

drop trigger if exists person_workspace_links_guard_integrity on public.person_workspace_links;
create trigger person_workspace_links_guard_integrity
  before update on public.person_workspace_links
  for each row execute function private.guard_person_workspace_link_integrity();

-- Helper for workspace admin/owner mutations on central contacts & links
create or replace function private.is_workspace_admin_or_owner(target_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.workspace_members wm
      where wm.workspace_id = target_workspace_id
        and wm.user_id = auth.uid()
        and wm.role in ('owner', 'admin')
        and wm.status = 'active'
    );
$$;

-- RLS-callable helpers MUST allow EXECUTE to authenticated (denied to public/anon)
revoke all on function private.is_workspace_admin_or_owner(uuid) from public, anon;
grant execute on function private.is_workspace_admin_or_owner(uuid) to authenticated;

revoke all on function private.can_access_person(uuid) from public, anon;
grant execute on function private.can_access_person(uuid) to authenticated;

-- Trigger-only helpers MUST remain locked down from direct client execution
revoke all on function private.is_person_actively_associated_with_workspace(uuid, uuid) from public, anon, authenticated;
revoke all on function private.guard_person_workspace_link_integrity() from public, anon, authenticated;

-- 5. Update RLS policies on public.people and enable RLS on public.person_workspace_links
drop policy if exists "people_select_member" on public.people;
create policy "people_select_member"
  on public.people
  for select
  to authenticated
  using (
    owner_user_id = auth.uid()
    or private.is_workspace_member(workspace_id)
    or exists (
      select 1
      from public.person_workspace_links pwl
      where pwl.person_id = id
        and private.is_workspace_member(pwl.workspace_id)
    )
  );

drop policy if exists "people_insert_member" on public.people;
create policy "people_insert_member"
  on public.people
  for insert
  to authenticated
  with check (
    private.is_workspace_member(workspace_id)
    and (created_by is null or created_by = auth.uid())
    and (owner_user_id is null or owner_user_id = auth.uid())
  );

drop policy if exists "people_update_member" on public.people;
create policy "people_update_member"
  on public.people
  for update
  to authenticated
  using (
    owner_user_id = auth.uid()
    or private.is_workspace_admin_or_owner(workspace_id)
  )
  with check (
    owner_user_id = auth.uid()
    or private.is_workspace_admin_or_owner(workspace_id)
  );

drop policy if exists "people_delete_authorized" on public.people;
create policy "people_delete_authorized"
  on public.people
  for delete
  to authenticated
  using (
    owner_user_id = auth.uid()
    or private.is_workspace_owner(workspace_id)
  );

alter table public.person_workspace_links enable row level security;
revoke all on public.person_workspace_links from public, anon, authenticated;
grant select, insert, update, delete on public.person_workspace_links to authenticated;

drop policy if exists "person_workspace_links_select_member" on public.person_workspace_links;
create policy "person_workspace_links_select_member"
  on public.person_workspace_links
  for select
  to authenticated
  using (private.is_workspace_member(workspace_id));

drop policy if exists "person_workspace_links_insert_member" on public.person_workspace_links;
create policy "person_workspace_links_insert_member"
  on public.person_workspace_links
  for insert
  to authenticated
  with check (
    private.is_workspace_admin_or_owner(workspace_id)
    and (created_by is null or created_by = auth.uid())
    and private.can_access_person(person_id)
  );

drop policy if exists "person_workspace_links_update_member" on public.person_workspace_links;
create policy "person_workspace_links_update_member"
  on public.person_workspace_links
  for update
  to authenticated
  using (private.is_workspace_admin_or_owner(workspace_id))
  with check (
    private.is_workspace_admin_or_owner(workspace_id)
    and private.can_access_person(person_id)
  );

drop policy if exists "person_workspace_links_delete_authorized" on public.person_workspace_links;
create policy "person_workspace_links_delete_authorized"
  on public.person_workspace_links
  for delete
  to authenticated
  using (private.is_workspace_owner(workspace_id));

-- 6. Update cross-workspace guard triggers to validate person association with target workspace
create or replace function private.guard_obligation_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'Obligation workspace_id cannot be changed';
  end if;

  if new.person_id is not null then
    if tg_op = 'INSERT' then
      if not private.is_person_actively_associated_with_workspace(new.person_id, new.workspace_id) then
        raise exception 'Linked person does not have an active association with the target workspace';
      end if;
    elsif old.person_id is distinct from new.person_id then
      if not private.is_person_actively_associated_with_workspace(new.person_id, new.workspace_id) then
        raise exception 'Linked person does not have an active association with the target workspace';
      end if;
    end if;
  end if;

  if new.project_id is not null then
    select workspace_id into ref_ws from public.projects where id = new.project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked project does not belong to the target workspace';
    end if;
  end if;

  if tg_op = 'INSERT' then
    new.settled_amount := 0;
    if new.status is distinct from 'cancelled' then
      new.status := 'open';
    end if;
  elsif coalesce(current_setting('business_os.recomputing_obligation', true), '') <> 'on' then
    if new.direction is distinct from old.direction then
      raise exception 'Obligation direction cannot be changed after creation';
    end if;

    if new.settled_amount is distinct from old.settled_amount then
      raise exception 'settled_amount is system-maintained from linked transactions';
    end if;

    if new.status is distinct from 'cancelled' then
      new.status := case
        when old.settled_amount >= new.expected_amount then 'settled'
        when old.settled_amount > 0 then 'partial'
        else 'open'
      end;
    end if;
  end if;

  return new;
end;
$$;

create or replace function private.guard_transaction_workspace_refs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
  ob_dir text;
  ob_status text;
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'Transaction workspace_id cannot be changed';
  end if;

  if new.person_id is not null then
    if tg_op = 'INSERT' then
      if not private.is_person_actively_associated_with_workspace(new.person_id, new.workspace_id) then
        raise exception 'Linked person does not have an active association with the target workspace';
      end if;
    elsif old.person_id is distinct from new.person_id then
      if not private.is_person_actively_associated_with_workspace(new.person_id, new.workspace_id) then
        raise exception 'Linked person does not have an active association with the target workspace';
      end if;
    end if;
  end if;

  if new.project_id is not null then
    select workspace_id into ref_ws from public.projects where id = new.project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked project does not belong to the target workspace';
    end if;
  end if;

  if new.obligation_id is not null then
    select workspace_id, direction, status
      into ref_ws, ob_dir, ob_status
    from public.payment_obligations
    where id = new.obligation_id;

    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked payment obligation does not belong to the target workspace';
    end if;

    if (ob_dir = 'receivable' and new.direction <> 'in')
       or (ob_dir = 'payable' and new.direction <> 'out') then
      raise exception 'Transaction direction does not match the linked obligation direction';
    end if;

    if (tg_op = 'INSERT' or old.obligation_id is distinct from new.obligation_id)
       and ob_status = 'cancelled' then
      raise exception 'Cannot link a transaction to a cancelled payment obligation';
    end if;
  end if;

  return new;
end;
$$;

create or replace function private.guard_child_workspace_refs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  j jsonb;
  old_j jsonb;
  ref_ws uuid;
  ref_person_id uuid;
  ref_linked_person_id uuid;
  old_person_id uuid;
  old_linked_person_id uuid;
  ref_project_id uuid;
  ref_lead_id uuid;
  ref_tx_id uuid;
  ref_qr_doc_id uuid;
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'Workspace cannot be changed once created (%)', tg_table_name;
  end if;

  j := to_jsonb(new);
  ref_person_id := nullif(j ->> 'person_id', '')::uuid;
  ref_linked_person_id := nullif(j ->> 'linked_person_id', '')::uuid;
  ref_project_id := nullif(j ->> 'project_id', '')::uuid;
  ref_lead_id := nullif(j ->> 'lead_id', '')::uuid;
  ref_tx_id := nullif(j ->> 'transaction_id', '')::uuid;
  ref_qr_doc_id := nullif(j ->> 'qr_document_id', '')::uuid;

  if tg_op = 'UPDATE' then
    old_j := to_jsonb(old);
    old_person_id := nullif(old_j ->> 'person_id', '')::uuid;
    old_linked_person_id := nullif(old_j ->> 'linked_person_id', '')::uuid;
  end if;

  if ref_person_id is not null then
    if tg_op = 'INSERT' or old_person_id is distinct from ref_person_id then
      if not private.is_person_actively_associated_with_workspace(ref_person_id, new.workspace_id) then
        raise exception 'Linked person does not have an active association with the target workspace';
      end if;
    end if;
  end if;

  if ref_linked_person_id is not null then
    if tg_op = 'INSERT' or old_linked_person_id is distinct from ref_linked_person_id then
      if not private.is_person_actively_associated_with_workspace(ref_linked_person_id, new.workspace_id) then
        raise exception 'Linked person does not have an active association with the target workspace';
      end if;
    end if;
  end if;

  if ref_project_id is not null then
    select workspace_id into ref_ws from public.projects where id = ref_project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked project does not belong to the target workspace';
    end if;
  end if;

  if ref_lead_id is not null then
    select workspace_id into ref_ws from public.leads where id = ref_lead_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked lead does not belong to the target workspace';
    end if;
  end if;

  if ref_tx_id is not null then
    select workspace_id into ref_ws from public.transactions where id = ref_tx_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked transaction does not belong to the target workspace';
    end if;
  end if;

  if ref_qr_doc_id is not null then
    select workspace_id into ref_ws from public.document_metadata where id = ref_qr_doc_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked QR document does not belong to the target workspace';
    end if;
  end if;

  return new;
end;
$$;

-- 7. Company-wise + Personal financial breakdown RPC for a single central person
create or replace function public.get_person_workspace_breakdown(
  p_person_id uuid,
  p_workspace_ids uuid[]
)
returns table (
  workspace_id uuid,
  total_received numeric(16,2),
  total_paid numeric(16,2),
  pending_received numeric(16,2),
  pending_paid numeric(16,2),
  tx_count bigint,
  last_transaction_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    t.workspace_id,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'in'
        and t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as total_received,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'out'
        and t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as total_paid,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'in'
        and t.status in ('pending', 'initiated')
    ), 0), 2)::numeric(16,2) as pending_received,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'out'
        and t.status in ('pending', 'initiated')
    ), 0), 2)::numeric(16,2) as pending_paid,
    count(*) filter (where t.status <> 'cancelled')::bigint as tx_count,
    max(t.transaction_date) filter (
      where t.status in ('recorded', 'proof_attached', 'reconciled')
    ) as last_transaction_at
  from public.transactions t
  where t.person_id = p_person_id
    and t.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
  group by t.workspace_id;
$$;

revoke all on function private.guard_obligation_integrity() from public, anon, authenticated;
revoke all on function private.guard_transaction_workspace_refs() from public, anon, authenticated;
revoke all on function private.guard_child_workspace_refs() from public, anon, authenticated;

drop trigger if exists person_workspace_links_audit_change on public.person_workspace_links;
create trigger person_workspace_links_audit_change
  after insert or update or delete on public.person_workspace_links
  for each row execute function private.audit_workspace_entity();

revoke all on function public.get_person_workspace_breakdown(uuid, uuid[]) from public, anon;
grant execute on function public.get_person_workspace_breakdown(uuid, uuid[]) to authenticated;

