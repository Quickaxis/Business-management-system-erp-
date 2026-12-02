-- Release 1: Platform Super Admin P0 Security Remediation
-- Enforce workspace suspension (workspaces.status = 'active') and user profile
-- suspension (profiles.account_status = 'active') inside core SECURITY DEFINER
-- RLS helper functions so stale JWTs, direct PostgREST calls, or API queries
-- cannot bypass suspension restrictions.
--
-- Additive & non-destructive: CREATE OR REPLACE FUNCTION + explicit REVOKE/GRANT only.
-- Preserves all function signatures, grants, role semantics, and search_path protections.
-- Zero RLS recursion: SECURITY DEFINER helpers query underlying tables directly.

-- 1. Harden private.is_workspace_member(uuid)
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
      left join public.profiles p on p.id = wm.user_id
      where wm.workspace_id = target_workspace_id
        and wm.user_id = auth.uid()
        and wm.status = 'active'
        and coalesce(w.status, 'active') = 'active'
        and coalesce(p.account_status, 'active') = 'active'
    );
$$;

-- 2. Harden private.is_workspace_owner(uuid)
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
      left join public.profiles p on p.id = wm.user_id
      where wm.workspace_id = target_workspace_id
        and wm.user_id = auth.uid()
        and wm.role = 'owner'
        and wm.status = 'active'
        and coalesce(w.status, 'active') = 'active'
        and coalesce(p.account_status, 'active') = 'active'
    );
$$;

-- 3. Harden private.is_workspace_admin_or_owner(uuid)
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
      left join public.profiles p on p.id = wm.user_id
      where wm.workspace_id = target_workspace_id
        and wm.user_id = auth.uid()
        and wm.role in ('owner', 'admin')
        and wm.status = 'active'
        and coalesce(w.status, 'active') = 'active'
        and coalesce(p.account_status, 'active') = 'active'
    );
$$;

-- 4. Harden private.can_access_person(uuid)
-- Ensures suspended users cannot access central people records even via owner_user_id,
-- and suspended workspaces do not grant access via p.workspace_id.
create or replace function private.can_access_person(p_person_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and not exists (
      select 1
      from public.profiles pr
      where pr.id = auth.uid()
        and pr.account_status = 'suspended'
    )
    and exists (
      select 1
      from public.people p
      where p.id = p_person_id
        and (
          (
            p.owner_user_id = auth.uid()
            and not exists (
              select 1
              from public.workspaces w
              where w.id = p.workspace_id
                and w.status = 'suspended'
            )
          )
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

-- 5. Preserve strict execute grants (authenticated only; denied to public/anon)
revoke all on function private.is_workspace_member(uuid) from public, anon;
grant execute on function private.is_workspace_member(uuid) to authenticated;

revoke all on function private.is_workspace_owner(uuid) from public, anon;
grant execute on function private.is_workspace_owner(uuid) to authenticated;

revoke all on function private.is_workspace_admin_or_owner(uuid) from public, anon;
grant execute on function private.is_workspace_admin_or_owner(uuid) to authenticated;

revoke all on function private.can_access_person(uuid) from public, anon;
grant execute on function private.can_access_person(uuid) to authenticated;

