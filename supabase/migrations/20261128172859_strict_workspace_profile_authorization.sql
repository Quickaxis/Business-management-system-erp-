-- Release 1.2: Strict Workspace & Profile Authorization
-- Require an existing public.profiles row with explicit account_status = 'active'
-- and explicit workspaces.status = 'active' in all three workspace membership
-- SECURITY DEFINER helpers via strict INNER JOINs.
--
-- Additive & non-destructive: CREATE OR REPLACE FUNCTION + explicit REVOKE/GRANT only.
-- Preserves function signatures, LANGUAGE SQL, STABLE, SECURITY DEFINER,
-- SET search_path = '', and authenticated-only EXECUTE grants.

-- 1. private.is_workspace_member(uuid)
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
      join public.workspaces w on w.id = wm.workspace_id
      join public.profiles p on p.id = wm.user_id
      where wm.workspace_id = target_workspace_id
        and wm.user_id = auth.uid()
        and wm.status = 'active'
        and w.status = 'active'
        and p.account_status = 'active'
    );
$$;

-- 2. private.is_workspace_owner(uuid)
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
      join public.workspaces w on w.id = wm.workspace_id
      join public.profiles p on p.id = wm.user_id
      where wm.workspace_id = target_workspace_id
        and wm.user_id = auth.uid()
        and wm.role = 'owner'
        and wm.status = 'active'
        and w.status = 'active'
        and p.account_status = 'active'
    );
$$;

-- 3. private.is_workspace_admin_or_owner(uuid)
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
      join public.workspaces w on w.id = wm.workspace_id
      join public.profiles p on p.id = wm.user_id
      where wm.workspace_id = target_workspace_id
        and wm.user_id = auth.uid()
        and wm.role in ('owner', 'admin')
        and wm.status = 'active'
        and w.status = 'active'
        and p.account_status = 'active'
    );
$$;

-- 4. Preserve strict execute grants (authenticated only; denied to public/anon)
revoke all on function private.is_workspace_member(uuid) from public, anon;
grant execute on function private.is_workspace_member(uuid) to authenticated;

revoke all on function private.is_workspace_owner(uuid) from public, anon;
grant execute on function private.is_workspace_owner(uuid) to authenticated;

revoke all on function private.is_workspace_admin_or_owner(uuid) from public, anon;
grant execute on function private.is_workspace_admin_or_owner(uuid) to authenticated;
