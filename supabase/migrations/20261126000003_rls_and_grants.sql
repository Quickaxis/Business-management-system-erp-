-- Phase 2 Migration 003: Non-recursive RLS policies and strict table grants

-- 1. Private membership & ownership helpers (non-recursive, SECURITY DEFINER, fixed search_path)
create or replace function private.is_workspace_member(target_workspace_id uuid)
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
        and wm.status = 'active'
    );
$$;

create or replace function private.is_workspace_owner(target_workspace_id uuid)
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
        and wm.role = 'owner'
        and wm.status = 'active'
    );
$$;

revoke all on function private.is_workspace_member(uuid) from public, anon;
grant execute on function private.is_workspace_member(uuid) to authenticated;

revoke all on function private.is_workspace_owner(uuid) from public, anon;
grant execute on function private.is_workspace_owner(uuid) to authenticated;

-- 2. Enable RLS on all exposed public tables
alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.workspace_settings enable row level security;
alter table public.audit_logs enable row level security;

-- 3. Lock down default privileges before granting only required operations
revoke all on public.profiles from public, anon, authenticated;
revoke all on public.workspaces from public, anon, authenticated;
revoke all on public.workspace_members from public, anon, authenticated;
revoke all on public.workspace_settings from public, anon, authenticated;
revoke all on public.audit_logs from public, anon, authenticated;

grant select, update on public.profiles to authenticated;
grant select, insert, update on public.workspaces to authenticated;
grant select on public.workspace_members to authenticated;
grant select, update on public.workspace_settings to authenticated;
grant select on public.audit_logs to authenticated;

-- 4. PROFILES policies
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles
  for select
  to authenticated
  using (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles
  for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- 5. WORKSPACES policies
drop policy if exists "workspaces_select_member" on public.workspaces;
create policy "workspaces_select_member"
  on public.workspaces
  for select
  to authenticated
  using (
    owner_user_id = auth.uid()
    or private.is_workspace_member(id)
  );

drop policy if exists "workspaces_insert_company_owner" on public.workspaces;
create policy "workspaces_insert_company_owner"
  on public.workspaces
  for insert
  to authenticated
  with check (
    auth.uid() is not null
    and owner_user_id = auth.uid()
    and type = 'company'
  );

drop policy if exists "workspaces_update_owner" on public.workspaces;
create policy "workspaces_update_owner"
  on public.workspaces
  for update
  to authenticated
  using (
    private.is_workspace_owner(id)
    and type = 'company'
  )
  with check (
    private.is_workspace_owner(id)
    and owner_user_id = auth.uid()
    and type = 'company'
  );

-- 6. WORKSPACE_MEMBERS policies (read-only from client in Phase 2; trigger inserts owner row)
drop policy if exists "workspace_members_select_member" on public.workspace_members;
create policy "workspace_members_select_member"
  on public.workspace_members
  for select
  to authenticated
  using (private.is_workspace_member(workspace_id));

-- 7. WORKSPACE_SETTINGS policies
drop policy if exists "workspace_settings_select_member" on public.workspace_settings;
create policy "workspace_settings_select_member"
  on public.workspace_settings
  for select
  to authenticated
  using (private.is_workspace_member(workspace_id));

drop policy if exists "workspace_settings_update_owner" on public.workspace_settings;
create policy "workspace_settings_update_owner"
  on public.workspace_settings
  for update
  to authenticated
  using (private.is_workspace_owner(workspace_id))
  with check (private.is_workspace_owner(workspace_id));

-- 8. AUDIT_LOGS policies (read-only for workspace members; immutable from client)
drop policy if exists "audit_logs_select_member" on public.audit_logs;
create policy "audit_logs_select_member"
  on public.audit_logs
  for select
  to authenticated
  using (
    (workspace_id is not null and private.is_workspace_member(workspace_id))
    or (workspace_id is null and actor_user_id = auth.uid())
  );
