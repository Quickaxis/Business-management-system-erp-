-- Release 1.1: P0 Security Follow-Up Fix
-- Replace negative status blocklist in private.can_access_person(uuid) with
-- explicit active-state allowlist enforcement for both profile and workspace.
--
-- Additive & non-destructive: CREATE OR REPLACE FUNCTION + explicit REVOKE/GRANT only.
-- Preserves function signature, SECURITY DEFINER, set search_path = '', and grants.

create or replace function private.can_access_person(p_person_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.profiles pr
      where pr.id = auth.uid()
        and pr.account_status = 'active'
    )
    and exists (
      select 1
      from public.people p
      where p.id = p_person_id
        and (
          (
            p.owner_user_id = auth.uid()
            and exists (
              select 1
              from public.workspaces w
              where w.id = p.workspace_id
                and w.status = 'active'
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

revoke all on function private.can_access_person(uuid) from public, anon;
grant execute on function private.can_access_person(uuid) to authenticated;

