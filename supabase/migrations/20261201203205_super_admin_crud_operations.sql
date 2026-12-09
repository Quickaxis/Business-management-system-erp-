-- Phase 5 Migration 024: Real Super Admin Operational CRUD & Transactional Membership RPCs
-- NOTE: Created locally for review; DO NOT auto-apply without release authorization.
-- Preserves strict separation between Platform Super Admins, Workspace Owners/Admins, and Members/Viewers.

-- 1. Transactional User Provisioning (after Auth user creation in server action)
create or replace function public.platform_provision_user(
  p_user_id uuid,
  p_full_name text,
  p_account_status text default 'active',
  p_memberships jsonb default '[]'::jsonb,
  p_reason text default 'Provisioned user via Platform Super Admin'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_full_name text := trim(coalesce(p_full_name, ''));
  v_status text := coalesce(nullif(trim(p_account_status), ''), 'active');
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_target_email text;
  v_item jsonb;
  v_ws_id uuid;
  v_role text;
  v_ws_type text;
  v_assigned_count integer := 0;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform super admin privileges required';
  end if;

  if p_user_id is null then
    raise exception 'Target user ID is required';
  end if;

  if char_length(v_full_name) < 1 or char_length(v_full_name) > 120 then
    raise exception 'Full name must be between 1 and 120 characters';
  end if;

  if v_status not in ('active', 'suspended') then
    raise exception 'Account status must be active or suspended';
  end if;

  if v_reason is null or char_length(v_reason) < 3 then
    v_reason := 'Provisioned user via Platform Super Admin';
  end if;

  select u.email::text into v_target_email
  from auth.users u
  where u.id = p_user_id;

  if v_target_email is null then
    raise exception 'Auth user record not found';
  end if;

  insert into public.profiles (
    id,
    full_name,
    account_status,
    status_reason,
    status_updated_at
  )
  values (
    p_user_id,
    v_full_name,
    v_status,
    case when v_status = 'suspended' then left(v_reason, 500) else null end,
    case when v_status = 'suspended' then now() else null end
  )
  on conflict (id) do update
  set full_name = excluded.full_name,
      account_status = excluded.account_status,
      status_reason = excluded.status_reason,
      status_updated_at = excluded.status_updated_at;

  if p_memberships is not null and jsonb_typeof(p_memberships) = 'array' then
    for v_item in select value from jsonb_array_elements(p_memberships)
    loop
      v_ws_id := nullif(trim(coalesce(v_item ->> 'workspaceId', v_item ->> 'workspace_id', '')), '')::uuid;
      v_role := lower(trim(coalesce(v_item ->> 'role', 'member')));

      if v_ws_id is null then
        raise exception 'Each workspace assignment must include a valid workspace ID';
      end if;

      if v_role not in ('owner', 'admin', 'member', 'viewer') then
        raise exception 'Invalid workspace role: %', v_role;
      end if;

      select w.type into v_ws_type
      from public.workspaces w
      where w.id = v_ws_id;

      if v_ws_type is null then
        raise exception 'Assigned workspace not found: %', v_ws_id;
      end if;

      insert into public.workspace_members (workspace_id, user_id, role, status)
      values (v_ws_id, p_user_id, v_role, 'active')
      on conflict (workspace_id, user_id) do update
      set role = excluded.role,
          status = 'active';

      v_assigned_count := v_assigned_count + 1;
    end loop;
  end if;

  insert into public.platform_audit_logs (
    actor_user_id,
    actor_name_snapshot,
    action,
    target_type,
    target_id,
    target_label,
    reason,
    metadata
  )
  values (
    auth.uid(),
    private.resolve_platform_actor_name(auth.uid()),
    'user_created',
    'user',
    p_user_id,
    v_target_email,
    left(v_reason, 500),
    jsonb_build_object(
      'full_name', v_full_name,
      'account_status', v_status,
      'assigned_workspaces', v_assigned_count
    )
  );

  return jsonb_build_object(
    'user_id', p_user_id,
    'email', v_target_email,
    'account_status', v_status,
    'assigned_workspaces', v_assigned_count
  );
end;
$$;

revoke all on function public.platform_provision_user(uuid, text, text, jsonb, text) from public, anon;
grant execute on function public.platform_provision_user(uuid, text, text, jsonb, text) to authenticated;

-- 2. Update User Profile
create or replace function public.platform_update_user_profile(
  p_target_user_id uuid,
  p_full_name text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_full_name text := trim(coalesce(p_full_name, ''));
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_target_email text;
  v_previous_name text;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform super admin privileges required';
  end if;

  if p_target_user_id is null then
    raise exception 'Target user ID is required';
  end if;

  if char_length(v_full_name) < 1 or char_length(v_full_name) > 120 then
    raise exception 'Full name must be between 1 and 120 characters';
  end if;

  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'Profile update reason must be at least 3 characters';
  end if;

  select u.email::text, coalesce(p.full_name, '')
    into v_target_email, v_previous_name
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.id = p_target_user_id;

  if v_target_email is null then
    raise exception 'Target user not found';
  end if;

  insert into public.profiles (id, full_name)
  values (p_target_user_id, v_full_name)
  on conflict (id) do update
  set full_name = excluded.full_name;

  insert into public.platform_audit_logs (
    actor_user_id,
    actor_name_snapshot,
    action,
    target_type,
    target_id,
    target_label,
    reason,
    metadata
  )
  values (
    auth.uid(),
    private.resolve_platform_actor_name(auth.uid()),
    'user_profile_updated',
    'user',
    p_target_user_id,
    v_target_email,
    left(v_reason, 500),
    jsonb_build_object(
      'previous_full_name', v_previous_name,
      'new_full_name', v_full_name
    )
  );

  return jsonb_build_object(
    'user_id', p_target_user_id,
    'full_name', v_full_name
  );
end;
$$;

revoke all on function public.platform_update_user_profile(uuid, text, text) from public, anon;
grant execute on function public.platform_update_user_profile(uuid, text, text) to authenticated;

-- 3. Direct Platform Super Admin Workspace Member Assignment / Role / Status Management
create or replace function public.platform_admin_assign_workspace_member(
  p_workspace_id uuid,
  p_target_user_id uuid,
  p_role text,
  p_status text default 'active',
  p_reason text default 'Updated workspace membership via Platform Super Admin'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_target_email text;
  v_ws_name text;
  v_existing_role text;
  v_existing_status text;
  v_other_active_owners integer := 0;
  v_action_name text;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform super admin privileges required';
  end if;

  if p_workspace_id is null or p_target_user_id is null then
    raise exception 'Workspace ID and target user ID are required';
  end if;

  if p_role not in ('owner', 'admin', 'member', 'viewer') then
    raise exception 'Invalid workspace member role';
  end if;

  if p_status not in ('active', 'invited', 'suspended') then
    raise exception 'Invalid workspace member status';
  end if;

  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'Membership change reason must be at least 3 characters';
  end if;

  perform pg_advisory_xact_lock(hashtext('workspace_members:' || p_workspace_id::text));

  if not private.is_platform_super_admin() then
    raise exception 'Platform super admin privileges revoked while awaiting workspace lock';
  end if;

  select w.name into v_ws_name
  from public.workspaces w
  where w.id = p_workspace_id;

  if v_ws_name is null then
    raise exception 'Workspace not found';
  end if;

  select u.email::text into v_target_email
  from auth.users u
  where u.id = p_target_user_id;

  if v_target_email is null then
    raise exception 'Target user not found';
  end if;

  if exists (
    select 1 from public.platform_admins pa
    where pa.user_id = p_target_user_id and pa.status = 'active'
  ) and p_target_user_id <> auth.uid() and p_status = 'suspended' then
    raise exception 'Cannot suspend another active Platform Super Admin membership';
  end if;

  select wm.role, wm.status
    into v_existing_role, v_existing_status
  from public.workspace_members wm
  where wm.workspace_id = p_workspace_id
    and wm.user_id = p_target_user_id;

  if v_existing_role = 'owner' and (p_role <> 'owner' or p_status <> 'active') then
    select count(*) into v_other_active_owners
    from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id <> p_target_user_id
      and wm.role = 'owner'
      and wm.status = 'active';
    if v_other_active_owners = 0 then
      raise exception 'Cannot demote or suspend the last active workspace owner';
    end if;
  end if;

  insert into public.workspace_members (workspace_id, user_id, role, status)
  values (p_workspace_id, p_target_user_id, p_role, p_status)
  on conflict (workspace_id, user_id) do update
  set role = excluded.role,
      status = excluded.status;

  v_action_name := case
    when v_existing_role is null then 'workspace_member_added'
    when v_existing_status is distinct from p_status and p_status = 'suspended' then 'workspace_member_suspended'
    when v_existing_status is distinct from p_status and p_status = 'active' then 'workspace_member_reactivated'
    else 'workspace_member_updated'
  end;

  insert into public.platform_audit_logs (
    actor_user_id,
    actor_name_snapshot,
    action,
    target_type,
    target_id,
    target_label,
    reason,
    metadata
  )
  values (
    auth.uid(),
    private.resolve_platform_actor_name(auth.uid()),
    v_action_name,
    'workspace',
    p_workspace_id,
    v_ws_name,
    left(v_reason, 500),
    jsonb_strip_nulls(jsonb_build_object(
      'target_user_id', p_target_user_id,
      'target_email', v_target_email,
      'previous_role', v_existing_role,
      'role', p_role,
      'previous_status', v_existing_status,
      'status', p_status
    ))
  );

  return jsonb_build_object(
    'workspace_id', p_workspace_id,
    'user_id', p_target_user_id,
    'role', p_role,
    'status', p_status,
    'action', v_action_name
  );
end;
$$;

revoke all on function public.platform_admin_assign_workspace_member(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.platform_admin_assign_workspace_member(uuid, uuid, text, text, text) to authenticated;

-- 4. Direct Platform Super Admin Workspace Member Removal
create or replace function public.platform_admin_remove_workspace_member(
  p_workspace_id uuid,
  p_target_user_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_target_email text;
  v_ws_name text;
  v_existing_role text;
  v_other_active_owners integer := 0;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform super admin privileges required';
  end if;

  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'Membership removal reason must be at least 3 characters';
  end if;

  perform pg_advisory_xact_lock(hashtext('workspace_members:' || p_workspace_id::text));

  if not private.is_platform_super_admin() then
    raise exception 'Platform super admin privileges revoked while awaiting workspace lock';
  end if;

  if exists (
    select 1 from public.platform_admins pa
    where pa.user_id = p_target_user_id and pa.status = 'active'
  ) and p_target_user_id <> auth.uid() then
    raise exception 'Cannot remove another active Platform Super Admin membership';
  end if;

  select wm.role into v_existing_role
  from public.workspace_members wm
  where wm.workspace_id = p_workspace_id
    and wm.user_id = p_target_user_id;

  if v_existing_role is null then
    raise exception 'Workspace membership not found';
  end if;

  if v_existing_role = 'owner' then
    select count(*) into v_other_active_owners
    from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id <> p_target_user_id
      and wm.role = 'owner'
      and wm.status = 'active';
    if v_other_active_owners = 0 then
      raise exception 'Cannot remove the last active workspace owner';
    end if;
  end if;

  delete from public.workspace_members
   where workspace_id = p_workspace_id
     and user_id = p_target_user_id;

  select w.name into v_ws_name from public.workspaces w where w.id = p_workspace_id;
  select u.email::text into v_target_email from auth.users u where u.id = p_target_user_id;

  insert into public.platform_audit_logs (
    actor_user_id,
    actor_name_snapshot,
    action,
    target_type,
    target_id,
    target_label,
    reason,
    metadata
  )
  values (
    auth.uid(),
    private.resolve_platform_actor_name(auth.uid()),
    'workspace_member_removed',
    'workspace',
    p_workspace_id,
    coalesce(v_ws_name, 'Workspace'),
    left(v_reason, 500),
    jsonb_build_object(
      'target_user_id', p_target_user_id,
      'target_email', coalesce(v_target_email, ''),
      'previous_role', v_existing_role
    )
  );

  return jsonb_build_object(
    'removed', true,
    'workspace_id', p_workspace_id,
    'user_id', p_target_user_id
  );
end;
$$;

revoke all on function public.platform_admin_remove_workspace_member(uuid, uuid, text) from public, anon;
grant execute on function public.platform_admin_remove_workspace_member(uuid, uuid, text) to authenticated;

-- 5. Transactional Workspace Creation
create or replace function public.platform_create_workspace(
  p_name text,
  p_type text default 'company',
  p_business_type text default null,
  p_owner_user_id uuid default null,
  p_admin_user_id uuid default null,
  p_reason text default 'Created workspace via Platform Super Admin'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := trim(coalesce(p_name, ''));
  v_type text := lower(trim(coalesce(p_type, 'company')));
  v_business_type text := nullif(trim(coalesce(p_business_type, '')), '');
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_owner_email text;
  v_owner_status text;
  v_admin_email text;
  v_admin_status text;
  v_workspace_id uuid;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform super admin privileges required';
  end if;

  if char_length(v_name) < 1 or char_length(v_name) > 120 then
    raise exception 'Workspace name must be between 1 and 120 characters';
  end if;

  if v_type not in ('company', 'personal') then
    raise exception 'Workspace type must be company or personal';
  end if;

  if v_business_type is not null and char_length(v_business_type) > 80 then
    raise exception 'Business type must be 80 characters or fewer';
  end if;

  if p_owner_user_id is null then
    raise exception 'Initial workspace owner is required';
  end if;

  if v_reason is null or char_length(v_reason) < 3 then
    v_reason := 'Created workspace via Platform Super Admin';
  end if;

  select u.email::text, coalesce(p.account_status, 'active')
    into v_owner_email, v_owner_status
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.id = p_owner_user_id;

  if v_owner_email is null then
    raise exception 'Selected initial owner user does not exist';
  end if;

  if v_owner_status <> 'active' then
    raise exception 'Initial owner account is suspended; reactivate the account first';
  end if;

  if v_type = 'personal' and exists (
    select 1 from public.workspaces w
    where w.owner_user_id = p_owner_user_id and w.type = 'personal'
  ) then
    raise exception 'Selected owner already has a personal workspace';
  end if;

  if p_admin_user_id is not null and p_admin_user_id <> p_owner_user_id then
    select u.email::text, coalesce(p.account_status, 'active')
      into v_admin_email, v_admin_status
    from auth.users u
    left join public.profiles p on p.id = u.id
    where u.id = p_admin_user_id;

    if v_admin_email is null then
      raise exception 'Selected initial administrator user does not exist';
    end if;

    if v_admin_status <> 'active' then
      raise exception 'Initial administrator account is suspended';
    end if;
  end if;

  insert into public.workspaces (name, type, business_type, owner_user_id, status)
  values (v_name, v_type, v_business_type, p_owner_user_id, 'active')
  returning id into v_workspace_id;

  if p_admin_user_id is not null and p_admin_user_id <> p_owner_user_id then
    insert into public.workspace_members (workspace_id, user_id, role, status)
    values (v_workspace_id, p_admin_user_id, 'admin', 'active')
    on conflict (workspace_id, user_id) do update
    set role = 'admin',
        status = 'active';
  end if;

  insert into public.platform_audit_logs (
    actor_user_id,
    actor_name_snapshot,
    action,
    target_type,
    target_id,
    target_label,
    reason,
    metadata
  )
  values (
    auth.uid(),
    private.resolve_platform_actor_name(auth.uid()),
    'workspace_created',
    'workspace',
    v_workspace_id,
    v_name,
    left(v_reason, 500),
    jsonb_strip_nulls(jsonb_build_object(
      'type', v_type,
      'business_type', v_business_type,
      'owner_user_id', p_owner_user_id,
      'owner_email', v_owner_email,
      'admin_user_id', case when p_admin_user_id is not null and p_admin_user_id <> p_owner_user_id then p_admin_user_id else null end,
      'admin_email', v_admin_email
    ))
  );

  return jsonb_build_object(
    'workspace_id', v_workspace_id,
    'name', v_name,
    'type', v_type,
    'owner_user_id', p_owner_user_id
  );
end;
$$;

revoke all on function public.platform_create_workspace(text, text, text, uuid, uuid, text) from public, anon;
grant execute on function public.platform_create_workspace(text, text, text, uuid, uuid, text) to authenticated;

-- 6. Update Workspace Details
create or replace function public.platform_update_workspace(
  p_workspace_id uuid,
  p_name text,
  p_business_type text default null,
  p_reason text default 'Updated workspace details via Platform Super Admin'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := trim(coalesce(p_name, ''));
  v_business_type text := nullif(trim(coalesce(p_business_type, '')), '');
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_prev_name text;
  v_prev_business_type text;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform super admin privileges required';
  end if;

  if p_workspace_id is null then
    raise exception 'Workspace ID is required';
  end if;

  if char_length(v_name) < 1 or char_length(v_name) > 120 then
    raise exception 'Workspace name must be between 1 and 120 characters';
  end if;

  if v_business_type is not null and char_length(v_business_type) > 80 then
    raise exception 'Business type must be 80 characters or fewer';
  end if;

  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'Workspace update reason must be at least 3 characters';
  end if;

  select w.name, w.business_type
    into v_prev_name, v_prev_business_type
  from public.workspaces w
  where w.id = p_workspace_id;

  if v_prev_name is null then
    raise exception 'Workspace not found';
  end if;

  update public.workspaces
     set name = v_name,
         business_type = v_business_type
   where id = p_workspace_id;

  insert into public.platform_audit_logs (
    actor_user_id,
    actor_name_snapshot,
    action,
    target_type,
    target_id,
    target_label,
    reason,
    metadata
  )
  values (
    auth.uid(),
    private.resolve_platform_actor_name(auth.uid()),
    'workspace_updated',
    'workspace',
    p_workspace_id,
    v_name,
    left(v_reason, 500),
    jsonb_strip_nulls(jsonb_build_object(
      'previous_name', v_prev_name,
      'new_name', v_name,
      'previous_business_type', v_prev_business_type,
      'new_business_type', v_business_type
    ))
  );

  return jsonb_build_object(
    'workspace_id', p_workspace_id,
    'name', v_name,
    'business_type', v_business_type
  );
end;
$$;

revoke all on function public.platform_update_workspace(uuid, text, text, text) from public, anon;
grant execute on function public.platform_update_workspace(uuid, text, text, text) to authenticated;

-- 7. Record Auth Admin Audit Events (password reset, invitation resend)
create or replace function public.platform_record_auth_admin_audit(
  p_target_user_id uuid,
  p_action text,
  p_reason text,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_target_email text;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform super admin privileges required';
  end if;

  if p_action not in ('password_reset_sent', 'user_invitation_resent') then
    raise exception 'Unsupported auth admin audit action';
  end if;

  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'Audit reason must be at least 3 characters';
  end if;

  select u.email::text into v_target_email
  from auth.users u
  where u.id = p_target_user_id;

  if v_target_email is null then
    raise exception 'Target user not found';
  end if;

  insert into public.platform_audit_logs (
    actor_user_id,
    actor_name_snapshot,
    action,
    target_type,
    target_id,
    target_label,
    reason,
    metadata
  )
  values (
    auth.uid(),
    private.resolve_platform_actor_name(auth.uid()),
    p_action,
    'user',
    p_target_user_id,
    v_target_email,
    left(v_reason, 500),
    coalesce(p_metadata, '{}'::jsonb)
  );

  return jsonb_build_object(
    'recorded', true,
    'action', p_action,
    'target_user_id', p_target_user_id
  );
end;
$$;

revoke all on function public.platform_record_auth_admin_audit(uuid, text, text, jsonb) from public, anon;
grant execute on function public.platform_record_auth_admin_audit(uuid, text, text, jsonb) to authenticated;

;
