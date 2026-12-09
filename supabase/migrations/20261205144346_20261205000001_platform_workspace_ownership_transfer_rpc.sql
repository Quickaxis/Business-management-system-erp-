-- ============================================================================
-- Migration: Platform Super Admin Workspace Ownership Transfer RPC
-- Purpose:
--   1. Preserve all existing private.handle_workspace_updated() protections and
--      audit behavior from 20261128000016_platform_super_admin.sql while
--      allowing narrowly scoped ownership/type transfers ONLY when BOTH
--      app.platform_ownership_transfer = 'on' AND private.is_platform_super_admin().
--   2. Provide atomic forward transfer (platform_transfer_workspace_ownership)
--      and compensating rollback (platform_rollback_workspace_ownership).
--   3. Handle personal workspaces safely when the receiving Super Admin already
--      owns a personal workspace (workspaces_one_personal_per_owner_idx).
-- ============================================================================

-- Preserve all 016 workspace checks while allowing narrowly scoped Super Admin ownership transfers
create or replace function private.handle_workspace_updated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  allow_platform_transfer boolean :=
    coalesce(current_setting('app.platform_ownership_transfer', true), '') = 'on'
    and private.is_platform_super_admin();
begin
  if new.owner_user_id is distinct from old.owner_user_id
     and not allow_platform_transfer then
    raise exception 'Workspace ownership cannot be modified through standard updates';
  end if;

  if new.type is distinct from old.type
     and not allow_platform_transfer then
    raise exception 'Workspace type cannot be changed after creation';
  end if;

  if (
    new.status is distinct from old.status
    or new.suspended_at is distinct from old.suspended_at
    or new.suspended_by is distinct from old.suspended_by
    or new.suspended_reason is distinct from old.suspended_reason
  )
  and auth.uid() is not null
  and coalesce(current_setting('business_os.platform_admin_op', true), '') <> 'on' then
    raise exception 'Workspace suspension state can only be modified by a Platform Super Admin';
  end if;

  if new.name is distinct from old.name or new.business_type is distinct from old.business_type then
    insert into public.audit_logs (
      workspace_id,
      actor_user_id,
      action,
      entity_type,
      entity_id,
      metadata
    )
    values (
      new.id,
      coalesce(auth.uid(), new.owner_user_id),
      'workspace.updated',
      'workspace',
      new.id,
      jsonb_build_object(
        'previous_name', old.name,
        'new_name', new.name,
        'previous_business_type', old.business_type,
        'new_business_type', new.business_type
      )
    );
  end if;

  return new;
end;
$$;

revoke all on function private.handle_workspace_updated() from public, anon, authenticated;

create or replace function public.platform_transfer_workspace_ownership(
  p_workspace_id uuid,
  p_from_user_id uuid,
  p_to_user_id uuid,
  p_reason text default 'Super Admin user deletion ownership transfer'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_actor_name text;
  v_ws record;
  v_actor_mem record;
  v_next_type text;
  v_reason text;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin privileges required';
  end if;

  if p_to_user_id is null or p_to_user_id <> v_actor_id then
    raise exception 'Ownership can only be transferred to the acting Platform Super Admin';
  end if;

  if p_from_user_id is null or p_from_user_id = p_to_user_id then
    raise exception 'Invalid source or target owner for ownership transfer';
  end if;

  select id, name, type, owner_user_id
    into v_ws
    from public.workspaces
   where id = p_workspace_id
   for update;

  if not found then
    raise exception 'Workspace not found';
  end if;

  select role, status
    into v_actor_mem
    from public.workspace_members
   where workspace_id = p_workspace_id
     and user_id = p_to_user_id
   for update;

  -- Idempotent return only if already owned by acting Super Admin with an active owner membership;
  -- never silently mutate workspace_members without rollback tracking.
  if v_ws.owner_user_id = p_to_user_id then
    if v_actor_mem is null or v_actor_mem.role <> 'owner' or v_actor_mem.status <> 'active' then
      raise exception 'Workspace is already owned by acting Super Admin without an active owner membership; manual membership repair required';
    end if;

    return jsonb_build_object(
      'status', 'already_transferred',
      'already_transferred', true,
      'workspace_id', v_ws.id,
      'workspace_name', v_ws.name,
      'previous_owner_user_id', p_to_user_id,
      'new_owner_user_id', p_to_user_id,
      'previous_type', v_ws.type,
      'next_type', v_ws.type,
      'previous_actor_role', v_actor_mem.role,
      'previous_actor_status', v_actor_mem.status
    );
  end if;

  if v_ws.owner_user_id is distinct from p_from_user_id then
    raise exception 'Workspace ownership mismatch: target user is not the current owner';
  end if;

  v_next_type := v_ws.type;
  if v_ws.type = 'personal' and exists (
    select 1
      from public.workspaces w2
     where w2.owner_user_id = p_to_user_id
       and w2.type = 'personal'
       and w2.id <> p_workspace_id
  ) then
    -- Respect workspaces_one_personal_per_owner_idx without deleting workspace data
    v_next_type := 'company';
  end if;

  perform set_config('app.platform_ownership_transfer', 'on', true);

  if v_actor_mem is null then
    insert into public.workspace_members (workspace_id, user_id, role, status)
    values (p_workspace_id, p_to_user_id, 'owner', 'active')
    on conflict (workspace_id, user_id) do update
      set role = 'owner', status = 'active';
  else
    update public.workspace_members
       set role = 'owner', status = 'active'
     where workspace_id = p_workspace_id
       and user_id = p_to_user_id;
  end if;

  update public.workspaces
     set owner_user_id = p_to_user_id,
         type = v_next_type,
         updated_at = now()
   where id = p_workspace_id;

  perform set_config('app.platform_ownership_transfer', '', true);

  v_actor_name := private.resolve_platform_actor_name(v_actor_id);
  v_reason := coalesce(nullif(trim(p_reason), ''), 'Super Admin user deletion ownership transfer');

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
    v_actor_id,
    v_actor_name,
    'workspace.ownership_transferred',
    'workspace',
    p_workspace_id,
    v_ws.name,
    v_reason,
    jsonb_build_object(
      'from_user_id', p_from_user_id,
      'to_user_id', p_to_user_id,
      'previous_type', v_ws.type,
      'next_type', v_next_type
    )
  );

  return jsonb_build_object(
    'status', 'transferred',
    'already_transferred', false,
    'workspace_id', v_ws.id,
    'workspace_name', v_ws.name,
    'previous_owner_user_id', v_ws.owner_user_id,
    'new_owner_user_id', p_to_user_id,
    'previous_type', v_ws.type,
    'next_type', v_next_type,
    'previous_actor_role', v_actor_mem.role,
    'previous_actor_status', v_actor_mem.status
  );
end;
$$;

revoke all on function public.platform_transfer_workspace_ownership(uuid, uuid, uuid, text) from public, anon;
grant execute on function public.platform_transfer_workspace_ownership(uuid, uuid, uuid, text) to authenticated;

create or replace function public.platform_rollback_workspace_ownership(
  p_workspace_id uuid,
  p_restore_owner_user_id uuid,
  p_restore_type text default null,
  p_previous_actor_role text default null,
  p_previous_actor_status text default null,
  p_reason text default 'Rollback after failed user deletion'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_actor_name text;
  v_ws record;
  v_target_type text;
  v_mem_row_count integer;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin privileges required';
  end if;

  if p_restore_owner_user_id is null then
    raise exception 'Restore owner user ID is required';
  end if;

  select id, name, type, owner_user_id
    into v_ws
    from public.workspaces
   where id = p_workspace_id
   for update;

  if not found then
    raise exception 'Workspace not found';
  end if;

  if v_ws.owner_user_id is distinct from v_actor_id then
    raise exception 'Rollback rejected: workspace is not currently held by acting Super Admin';
  end if;

  v_target_type := coalesce(nullif(trim(p_restore_type), ''), v_ws.type);

  perform set_config('app.platform_ownership_transfer', 'on', true);

  update public.workspaces
     set owner_user_id = p_restore_owner_user_id,
         type = v_target_type,
         updated_at = now()
   where id = p_workspace_id;

  perform set_config('app.platform_ownership_transfer', '', true);

  if p_previous_actor_role is not null and p_previous_actor_status is not null then
    update public.workspace_members
       set role = p_previous_actor_role,
           status = p_previous_actor_status
     where workspace_id = p_workspace_id
       and user_id = v_actor_id;

    get diagnostics v_mem_row_count = row_count;
    if v_mem_row_count <> 1 then
      raise exception 'Rollback failed: expected to restore 1 actor membership row, updated %', v_mem_row_count;
    end if;
  else
    delete from public.workspace_members
     where workspace_id = p_workspace_id
       and user_id = v_actor_id;
  end if;

  v_actor_name := private.resolve_platform_actor_name(v_actor_id);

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
    v_actor_id,
    v_actor_name,
    'workspace.ownership_transfer_rolled_back',
    'workspace',
    p_workspace_id,
    v_ws.name,
    coalesce(nullif(trim(p_reason), ''), 'Rollback after failed user deletion'),
    jsonb_build_object(
      'restored_owner_user_id', p_restore_owner_user_id,
      'restored_type', v_target_type
    )
  );

  return jsonb_build_object(
    'status', 'rolled_back',
    'workspace_id', p_workspace_id,
    'restored_owner_user_id', p_restore_owner_user_id
  );
end;
$$;

revoke all on function public.platform_rollback_workspace_ownership(uuid, uuid, text, text, text, text) from public, anon;
grant execute on function public.platform_rollback_workspace_ownership(uuid, uuid, text, text, text, text) to authenticated;;
