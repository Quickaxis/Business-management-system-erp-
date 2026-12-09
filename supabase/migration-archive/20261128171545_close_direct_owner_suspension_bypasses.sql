-- Release 1.3: Close Remaining Direct RLS Suspension Bypasses
-- Hardens direct owner branches on public.people (SELECT, UPDATE, DELETE) and
-- enforces active profile + active initial status on public.workspaces INSERT.
-- Preserves intentional suspension visibility (profiles_select_own,
-- profiles_update_own, workspaces_select_member) and workspace creation trigger.

-- 1. people_select_member: delegate to hardened private.can_access_person(id)
-- (enforces active caller profile + active workspace for owner, member, and linked workspaces)
drop policy if exists "people_select_member" on public.people;
create policy "people_select_member"
  on public.people
  for select
  to authenticated
  using (private.can_access_person(id));

-- 2. people_update_member: require active profile + active workspace on owner branch,
-- preserving private.is_workspace_admin_or_owner(workspace_id) without broadening UPDATE to members.
drop policy if exists "people_update_member" on public.people;
create policy "people_update_member"
  on public.people
  for update
  to authenticated
  using (
    (
      owner_user_id = auth.uid()
      and exists (
        select 1
        from public.profiles pr
        where pr.id = auth.uid()
          and pr.account_status = 'active'
      )
      and exists (
        select 1
        from public.workspaces w
        where w.id = workspace_id
          and w.status = 'active'
      )
    )
    or private.is_workspace_admin_or_owner(workspace_id)
  )
  with check (
    (
      owner_user_id = auth.uid()
      and exists (
        select 1
        from public.profiles pr
        where pr.id = auth.uid()
          and pr.account_status = 'active'
      )
      and exists (
        select 1
        from public.workspaces w
        where w.id = workspace_id
          and w.status = 'active'
      )
    )
    or private.is_workspace_admin_or_owner(workspace_id)
  );

-- 3. people_delete_authorized: require active profile + active workspace on owner branch,
-- preserving private.is_workspace_owner(workspace_id) without broadening DELETE.
drop policy if exists "people_delete_authorized" on public.people;
create policy "people_delete_authorized"
  on public.people
  for delete
  to authenticated
  using (
    (
      owner_user_id = auth.uid()
      and exists (
        select 1
        from public.profiles pr
        where pr.id = auth.uid()
          and pr.account_status = 'active'
      )
      and exists (
        select 1
        from public.workspaces w
        where w.id = workspace_id
          and w.status = 'active'
      )
    )
    or private.is_workspace_owner(workspace_id)
  );

-- 4. workspaces_insert_company_owner: require active profile & explicit status = 'active'
-- so suspended profiles cannot create workspaces via direct PostgREST INSERT with stale JWTs.
drop policy if exists "workspaces_insert_company_owner" on public.workspaces;
create policy "workspaces_insert_company_owner"
  on public.workspaces
  for insert
  to authenticated
  with check (
    auth.uid() is not null
    and owner_user_id = auth.uid()
    and type = 'company'
    and status = 'active'
    and exists (
      select 1
      from public.profiles pr
      where pr.id = auth.uid()
        and pr.account_status = 'active'
    )
  );

