-- ============================================================================
-- Migration: Platform Super Admin Workspace Ownership Transfer RPC
-- Purpose:
--   1. Allow narrowly scoped, transaction-local ownership transfers ONLY via
--      SECURITY DEFINER Platform Super Admin RPCs while keeping standard updates
--      to workspaces.owner_user_id and workspaces.type strictly blocked.
--   2. Provide atomic forward transfer (platform_transfer_workspace_ownership)
--      and compensating rollback (platform_rollback_workspace_ownership).
--   3. Handle personal workspaces safely when the receiving Super Admin already
--      owns a personal workspace (workspaces_one_personal_per_owner_idx).
-- ============================================================================

create or replace function private.handle_workspace_updated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved_actor uuid := auth.uid();
  actor_label text := private.resolve_audit_actor_name(auth.uid());
  diff_items jsonb := '[]'::jsonb;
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

  if new.name is distinct from old.name then
    diff_items := diff_items || jsonb_build_array(
      jsonb_build_object('field', 'name', 'label', 'Workspace Name', 'previous', old.name, 'next', new.name)
    );
  end if;

  if new.business_type is distinct from old.business_type then
    diff_items := diff_items || jsonb_build_array(
      jsonb_build_object('field', 'business_type', 'label', 'Business Type', 'previous', old.business_type, 'next', new.business_type)
    );
  end if;

  if jsonb_array_length(diff_items) > 0 then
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
      resolved_actor,
      'workspace_updated',
      'workspace',
      new.id,
      jsonb_build_object(
        'actor_name', actor_label,
        'entity_label', new.name,
        'diff', diff_items
      )
    );
  end if;

  return new;
end;
$$;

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

  -- Idempotent return if already owned by the acting Super Admin
  if v_ws.owner_user_id = p_to_user_id then
    if v_actor_mem is null then
      insert into public.workspace_members (workspace_id, user_id, role, status)
      values (p_workspace_id, p_to_user_id, 'owner', 'active')
      on conflict (workspace_id, user_id) do update
        set role = 'owner', status = 'active', updated_at = now();
    elsif v_actor_mem.role <> 'owner' or v_actor_mem.status <> 'active' then
      update public.workspace_members
         set role = 'owner', status = 'active', updated_at = now()
       where workspace_id = p_workspace_id
         and user_id = p_to_user_id;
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
      set role = 'owner', status = 'active', updated_at = now();
  else
    update public.workspace_members
       set role = 'owner', status = 'active', updated_at = now()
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
           status = p_previous_actor_status,
           updated_at = now()
     where workspace_id = p_workspace_id
       and user_id = v_actor_id;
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
grant execute on function public.platform_rollback_workspace_ownership(uuid, uuid, text, text, text, text) to authenticated;
