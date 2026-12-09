-- Phase 2 (Corrected): Database-Backed Platform Super Admin Support Sessions (Option C)
-- Table Classification (29 production public tables):
--   Full support CRUD (17):
--     people, person_workspace_links, person_upi_accounts, projects, project_person_links,
--     payment_obligations, transactions, leads, lead_activities, tasks, notes,
--     document_metadata, recurring_schedules, budgets, budget_periods,
--     approval_policies, workspace_settings
--   Scoped SELECT + UPDATE (2):
--     notifications, reminders
--   Read-only support SELECT (7):
--     workspaces, profiles (workspace-associated members only), workspace_members,
--     audit_logs, recurring_transaction_occurrences, approval_requests, approval_decisions
--     (Note: workspace_members mutations use dedicated RPCs; approvals use workflow RPCs)
--   No support access (3):
--     platform_admins, platform_audit_logs, r2_cleanup_queue

-- ============================================================================
-- PHASE 2A: Private Support Session Table + Concurrency-Safe Single Active Rule
-- ============================================================================
create table if not exists private.platform_support_sessions (
  id uuid primary key default gen_random_uuid(),
  admin_user_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  token_hash text not null unique,
  reason text not null check (char_length(trim(reason)) >= 3),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_activity_at timestamptz not null default now(),
  revoked_at timestamptz,
  check (expires_at > created_at)
);

create index if not exists platform_support_sessions_admin_active_idx
  on private.platform_support_sessions (admin_user_id, revoked_at, expires_at);

create index if not exists platform_support_sessions_ws_active_idx
  on private.platform_support_sessions (workspace_id, revoked_at, expires_at);

create unique index if not exists platform_support_sessions_one_active_per_admin_uidx
  on private.platform_support_sessions (admin_user_id)
  where revoked_at is null;

revoke all on table private.platform_support_sessions from public, anon, authenticated;

-- ============================================================================
-- PHASE 2B: Header-Based Token Hashing & Authorization Helpers (30m abs / 10m idle)
-- ============================================================================
create or replace function private.current_support_session_token_hash()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when nullif(trim(coalesce((current_setting('request.headers', true)::jsonb ->> 'x-platform-support-token'), '')), '') is null
      then null
    else encode(
      extensions.digest(
        convert_to(
          trim(current_setting('request.headers', true)::jsonb ->> 'x-platform-support-token'),
          'UTF8'
        ),
        'sha256'
      ),
      'hex'
    )
  end;
$$;

revoke all on function private.current_support_session_token_hash() from public, anon, authenticated;

create or replace function private.current_support_session_id(target_workspace_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select s.id
  from private.platform_support_sessions s
  join public.workspaces w on w.id = s.workspace_id
  where target_workspace_id is not null
    and auth.uid() is not null
    and private.is_platform_super_admin()
    and private.current_support_session_token_hash() is not null
    and s.workspace_id = target_workspace_id
    and s.admin_user_id = auth.uid()
    and s.token_hash = private.current_support_session_token_hash()
    and s.revoked_at is null
    and s.expires_at > clock_timestamp()
    and s.last_activity_at > clock_timestamp() - interval '10 minutes'
    and w.status = 'active'
  limit 1;
$$;

revoke all on function private.current_support_session_id(uuid) from public, anon, authenticated;

create or replace function private.is_platform_support_session_for_workspace(target_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.current_support_session_id(target_workspace_id) is not null;
$$;

revoke all on function private.is_platform_support_session_for_workspace(uuid) from public, anon;
grant execute on function private.is_platform_support_session_for_workspace(uuid) to authenticated;

-- ============================================================================
-- PHASE 2A/2F: Support Session Lifecycle & Audit RPCs
-- ============================================================================
-- Server-only support session issuance (revoked from authenticated/anon so raw token never leaves server)
drop function if exists public.platform_start_support_session(uuid, text);
create or replace function public.platform_start_support_session(
  p_admin_user_id uuid,
  p_workspace_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_admin_status text;
  v_admin_role text;
  v_profile_status text;
  v_ws_name text;
  v_ws_status text;
  v_raw_token text;
  v_token_hash text;
  v_session_id uuid;
  v_expires_at timestamptz := now() + interval '30 minutes';
  v_actor_name text;
  v_prev_revoked integer := 0;
begin
  if p_admin_user_id is null then
    raise exception 'Platform Super Admin access required';
  end if;

  if p_workspace_id is null then
    raise exception 'Workspace identifier is required';
  end if;

  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'Support reason must be at least 3 characters';
  end if;

  -- Concurrency-safe single-active-session lock per Platform Admin, followed by
  -- canonical row locks (platform_admins -> profiles -> workspaces -> platform_support_sessions)
  -- to serialize against concurrent admin revocation, profile suspension, or workspace suspension
  -- without deadlocking existing status-change functions.
  perform pg_advisory_xact_lock(hashtext('platform_support_session:' || p_admin_user_id::text));

  select pa.status, pa.role
    into v_admin_status, v_admin_role
  from public.platform_admins pa
  where pa.user_id = p_admin_user_id
  for update;

  select pr.account_status
    into v_profile_status
  from public.profiles pr
  where pr.id = p_admin_user_id
  for update;

  select w.name, w.status
    into v_ws_name, v_ws_status
  from public.workspaces w
  where w.id = p_workspace_id
  for update;

  -- Revalidate Super Admin eligibility and workspace status AFTER acquiring locks
  if v_admin_status is distinct from 'active'
     or v_admin_role is distinct from 'super_admin'
     or v_profile_status is distinct from 'active' then
    raise exception 'Platform Super Admin access required';
  end if;

  if v_ws_name is null then
    raise exception 'Workspace not found';
  end if;

  if v_ws_status <> 'active' then
    raise exception 'Cannot start full support session on a suspended workspace';
  end if;

  update private.platform_support_sessions
     set revoked_at = now()
   where admin_user_id = p_admin_user_id
     and revoked_at is null;
  get diagnostics v_prev_revoked = row_count;

  v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_token_hash := encode(extensions.digest(convert_to(v_raw_token, 'UTF8'), 'sha256'), 'hex');

  insert into private.platform_support_sessions (
    admin_user_id,
    workspace_id,
    token_hash,
    reason,
    expires_at,
    last_activity_at
  )
  values (
    p_admin_user_id,
    p_workspace_id,
    v_token_hash,
    left(v_reason, 500),
    v_expires_at,
    now()
  )
  returning id into v_session_id;

  v_actor_name := private.resolve_platform_actor_name(p_admin_user_id);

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
    p_admin_user_id,
    v_actor_name,
    case when v_prev_revoked > 0 then 'support_workspace_switched' else 'support_session_started' end,
    'workspace',
    p_workspace_id,
    v_ws_name,
    left(v_reason, 500),
    jsonb_build_object(
      'session_id', v_session_id,
      'expires_at', v_expires_at,
      'previous_sessions_revoked', v_prev_revoked
    )
  );

  return jsonb_build_object(
    'session_id', v_session_id,
    'workspace_id', p_workspace_id,
    'workspace_name', v_ws_name,
    'token', v_raw_token,
    'expires_at', v_expires_at
  );
end;
$$;

create or replace function public.platform_end_support_session(
  p_reason text default 'Support session ended'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token_hash text := private.current_support_session_token_hash();
  v_reason text := coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Support session ended');
  v_session_id uuid;
  v_ws_id uuid;
  v_ws_name text;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  if v_token_hash is null then
    return jsonb_build_object('revoked', false, 'session_id', null);
  end if;

  update private.platform_support_sessions
     set revoked_at = now()
   where admin_user_id = auth.uid()
     and token_hash = v_token_hash
     and revoked_at is null
  returning id, workspace_id into v_session_id, v_ws_id;

  if v_session_id is not null then
    select w.name into v_ws_name from public.workspaces w where w.id = v_ws_id;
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
      'support_session_ended',
      'workspace',
      v_ws_id,
      coalesce(v_ws_name, 'Workspace'),
      left(v_reason, 500),
      jsonb_build_object('session_id', v_session_id)
    );
  end if;

  return jsonb_build_object(
    'revoked', v_session_id is not null,
    'session_id', v_session_id
  );
end;
$$;

create or replace function public.platform_revoke_support_session(
  p_session_id uuid,
  p_reason text default 'Support session revoked'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Support session revoked');
  v_ws_id uuid;
  v_ws_name text;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  update private.platform_support_sessions
     set revoked_at = now()
   where id = p_session_id
     and revoked_at is null
  returning workspace_id into v_ws_id;

  if v_ws_id is null then
    return jsonb_build_object('revoked', false, 'session_id', p_session_id);
  end if;

  select w.name into v_ws_name from public.workspaces w where w.id = v_ws_id;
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
    'support_session_revoked',
    'workspace',
    v_ws_id,
    coalesce(v_ws_name, 'Workspace'),
    left(v_reason, 500),
    jsonb_build_object('session_id', p_session_id)
  );

  return jsonb_build_object('revoked', true, 'session_id', p_session_id);
end;
$$;

create or replace function public.platform_verify_active_support_session(
  p_workspace_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_token_hash text := private.current_support_session_token_hash();
  v_session_id uuid;
  v_expires_at timestamptz;
  v_last_activity_at timestamptz;
  v_reason text;
begin
  if auth.uid() is null then
    return jsonb_build_object('active', false);
  end if;

  -- Immediately revoke open sessions if the admin became inactive or profile was suspended
  if not private.is_platform_super_admin() then
    update private.platform_support_sessions
       set revoked_at = now()
     where admin_user_id = auth.uid()
       and revoked_at is null;
    return jsonb_build_object('active', false);
  end if;

  if v_token_hash is null or p_workspace_id is null then
    return jsonb_build_object('active', false);
  end if;

  if exists (
    select 1
    from public.workspaces w
    where w.id = p_workspace_id
      and w.status <> 'active'
  ) then
    update private.platform_support_sessions
       set revoked_at = now()
     where workspace_id = p_workspace_id
       and revoked_at is null;
    return jsonb_build_object('active', false);
  end if;

  -- Validate BOTH absolute (30m) and idle (10m) expiry BEFORE refreshing activity
  select s.id, s.expires_at, s.last_activity_at, s.reason
    into v_session_id, v_expires_at, v_last_activity_at, v_reason
  from private.platform_support_sessions s
  join public.workspaces w on w.id = s.workspace_id
  where s.workspace_id = p_workspace_id
    and s.admin_user_id = auth.uid()
    and s.token_hash = v_token_hash
    and s.revoked_at is null
    and s.expires_at > clock_timestamp()
    and s.last_activity_at > clock_timestamp() - interval '10 minutes'
    and w.status = 'active'
  limit 1;

  if v_session_id is null then
    return jsonb_build_object('active', false);
  end if;

  -- Rate-limit last_activity_at writes (update at most once every 60 seconds)
  if v_last_activity_at <= now() - interval '60 seconds' then
    update private.platform_support_sessions
       set last_activity_at = now()
     where id = v_session_id
       and revoked_at is null
       and expires_at > now()
       and last_activity_at > now() - interval '10 minutes';
  end if;

  return jsonb_build_object(
    'active', true,
    'session_id', v_session_id,
    'workspace_id', p_workspace_id,
    'expires_at', v_expires_at,
    'reason', v_reason
  );
end;
$$;

-- ============================================================================
-- PHASE 2C (Exception 1): Server-Authorized Workspace Membership Management RPCs
-- Production workspace_members columns: id, workspace_id, user_id, role, status, created_at
-- Allowed statuses: 'active', 'invited', 'suspended' (NO 'removed'; use DELETE for removal)
-- ============================================================================
create or replace function public.platform_support_manage_workspace_member(
  p_workspace_id uuid,
  p_target_user_id uuid,
  p_role text,
  p_status text,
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
  v_support_session_id uuid;
begin
  if not (
    private.is_platform_support_session_for_workspace(p_workspace_id)
    or private.is_workspace_owner(p_workspace_id)
  ) then
    raise exception 'Active support session or workspace owner privileges required';
  end if;

  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'Membership change reason must be at least 3 characters';
  end if;

  if p_role not in ('owner', 'admin', 'member', 'viewer') then
    raise exception 'Invalid workspace member role';
  end if;

  if p_status not in ('active', 'invited', 'suspended') then
    raise exception 'Invalid workspace member status';
  end if;

  -- Serialize all membership mutations for this workspace so concurrent calls cannot drop the last active owner
  perform pg_advisory_xact_lock(hashtext('workspace_members:' || p_workspace_id::text));

  -- Revalidate authorization AFTER acquiring the workspace lock
  if not (
    private.is_platform_support_session_for_workspace(p_workspace_id)
    or private.is_workspace_owner(p_workspace_id)
  ) then
    raise exception 'Support session expired or authorization revoked while awaiting workspace lock';
  end if;

  if exists (
    select 1 from public.platform_admins pa
    where pa.user_id = p_target_user_id and pa.status = 'active'
  ) and p_target_user_id <> auth.uid() then
    raise exception 'Cannot alter another active Platform Super Admin membership here';
  end if;

  select wm.role into v_existing_role
  from public.workspace_members wm
  where wm.workspace_id = p_workspace_id
    and wm.user_id = p_target_user_id;

  if v_existing_role is null then
    raise exception 'Workspace membership not found';
  end if;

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

  update public.workspace_members
     set role = p_role,
         status = p_status
   where workspace_id = p_workspace_id
     and user_id = p_target_user_id;

  select w.name into v_ws_name from public.workspaces w where w.id = p_workspace_id;
  select u.email::text into v_target_email from auth.users u where u.id = p_target_user_id;
  v_support_session_id := private.current_support_session_id(p_workspace_id);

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
    'support_member_updated',
    'workspace',
    p_workspace_id,
    coalesce(v_ws_name, 'Workspace'),
    left(v_reason, 500),
    jsonb_strip_nulls(jsonb_build_object(
      'target_user_id', p_target_user_id,
      'target_email', coalesce(v_target_email, ''),
      'role', p_role,
      'status', p_status,
      'support_session_id', v_support_session_id
    ))
  );

  return jsonb_build_object(
    'workspace_id', p_workspace_id,
    'user_id', p_target_user_id,
    'role', p_role,
    'status', p_status
  );
end;
$$;

create or replace function public.platform_support_remove_workspace_member(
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
  v_support_session_id uuid;
begin
  if not (
    private.is_platform_support_session_for_workspace(p_workspace_id)
    or private.is_workspace_owner(p_workspace_id)
  ) then
    raise exception 'Active support session or workspace owner privileges required';
  end if;

  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'Membership removal reason must be at least 3 characters';
  end if;

  -- Serialize all membership mutations for this workspace so concurrent calls cannot remove the last active owner
  perform pg_advisory_xact_lock(hashtext('workspace_members:' || p_workspace_id::text));

  -- Revalidate authorization AFTER acquiring the workspace lock
  if not (
    private.is_platform_support_session_for_workspace(p_workspace_id)
    or private.is_workspace_owner(p_workspace_id)
  ) then
    raise exception 'Support session expired or authorization revoked while awaiting workspace lock';
  end if;

  if exists (
    select 1 from public.platform_admins pa
    where pa.user_id = p_target_user_id and pa.status = 'active'
  ) and p_target_user_id <> auth.uid() then
    raise exception 'Cannot remove another active Platform Super Admin membership here';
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
  v_support_session_id := private.current_support_session_id(p_workspace_id);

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
    'support_member_removed',
    'workspace',
    p_workspace_id,
    coalesce(v_ws_name, 'Workspace'),
    left(v_reason, 500),
    jsonb_strip_nulls(jsonb_build_object(
      'target_user_id', p_target_user_id,
      'target_email', coalesce(v_target_email, ''),
      'previous_role', v_existing_role,
      'support_session_id', v_support_session_id
    ))
  );

  return jsonb_build_object(
    'removed', true,
    'workspace_id', p_workspace_id,
    'user_id', p_target_user_id
  );
end;
$$;

create or replace function public.platform_support_invite_workspace_member(
  p_workspace_id uuid,
  p_target_user_id uuid,
  p_role text,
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
  v_existing_status text;
  v_support_session_id uuid;
begin
  if not (
    private.is_platform_support_session_for_workspace(p_workspace_id)
    or private.is_workspace_owner(p_workspace_id)
  ) then
    raise exception 'Active support session or workspace owner privileges required';
  end if;

  if v_reason is null or char_length(v_reason) < 3 then
    raise exception 'Invitation reason must be at least 3 characters';
  end if;

  if p_role not in ('admin', 'member', 'viewer') then
    raise exception 'Invalid invited member role';
  end if;

  -- Serialize membership mutations for this workspace before inspecting existing membership
  perform pg_advisory_xact_lock(hashtext('workspace_members:' || p_workspace_id::text));

  -- Revalidate authorization AFTER acquiring the workspace lock
  if not (
    private.is_platform_support_session_for_workspace(p_workspace_id)
    or private.is_workspace_owner(p_workspace_id)
  ) then
    raise exception 'Support session expired or authorization revoked while awaiting workspace lock';
  end if;

  select u.email::text into v_target_email from auth.users u where u.id = p_target_user_id;
  if v_target_email is null then
    raise exception 'Invited user record not found';
  end if;

  select wm.role, wm.status
    into v_existing_role, v_existing_status
  from public.workspace_members wm
  where wm.workspace_id = p_workspace_id
    and wm.user_id = p_target_user_id;

  if v_existing_status = 'active' then
    raise exception 'User is already an active member of this workspace';
  elsif v_existing_status = 'invited' then
    raise exception 'User already has a pending invitation in this workspace';
  elsif v_existing_status = 'suspended' then
    raise exception 'User membership is currently suspended; reactivate via member management instead of inviting';
  end if;

  insert into public.workspace_members (workspace_id, user_id, role, status)
  values (p_workspace_id, p_target_user_id, p_role, 'invited');

  select w.name into v_ws_name from public.workspaces w where w.id = p_workspace_id;
  v_support_session_id := private.current_support_session_id(p_workspace_id);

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
    'support_member_invited',
    'workspace',
    p_workspace_id,
    coalesce(v_ws_name, 'Workspace'),
    left(v_reason, 500),
    jsonb_strip_nulls(jsonb_build_object(
      'target_user_id', p_target_user_id,
      'target_email', v_target_email,
      'role', p_role,
      'status', 'invited',
      'support_session_id', v_support_session_id
    ))
  );

  return jsonb_build_object(
    'workspace_id', p_workspace_id,
    'user_id', p_target_user_id,
    'role', p_role,
    'status', 'invited'
  );
end;
$$;

-- ============================================================================
-- PHASE 2F: Tamper-Proof Support Audit Provenance on Workspace audit_logs
-- ============================================================================
create or replace function private.attach_support_audit_provenance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session_id uuid;
begin
  if new.workspace_id is not null and auth.uid() is not null then
    v_session_id := private.current_support_session_id(new.workspace_id);
    if v_session_id is not null then
      -- Always force actor_user_id to the verified authenticated admin and prevent metadata key spoofing
      new.actor_user_id := auth.uid();
      new.metadata := (coalesce(new.metadata, '{}'::jsonb) - 'support_mode' - 'support_session_id' - 'support_admin_user_id')
        || jsonb_build_object(
          'support_mode', true,
          'support_session_id', v_session_id,
          'support_admin_user_id', auth.uid()
        );
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.attach_support_audit_provenance() from public, anon, authenticated;

drop trigger if exists audit_logs_attach_support_provenance on public.audit_logs;
create trigger audit_logs_attach_support_provenance
  before insert on public.audit_logs
  for each row execute function private.attach_support_audit_provenance();

-- ============================================================================
-- PHASE 2D: Preserve Recycle-Bin & Integrity Triggers for Verified Support Sessions
-- ============================================================================
create or replace function private.guard_soft_delete_transition()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.deleted_at is not null and new.deleted_at is not null then
    if tg_table_name = 'transactions'
       and old.workspace_id is not distinct from new.workspace_id
       and old.direction is not distinct from new.direction
       and old.amount is not distinct from new.amount
       and old.currency is not distinct from new.currency
       and old.transaction_date is not distinct from new.transaction_date
       and old.purpose is not distinct from new.purpose
       and old.category is not distinct from new.category
       and old.payment_method is not distinct from new.payment_method
       and old.reference_number is not distinct from new.reference_number
       and old.status is not distinct from new.status
       and old.notes is not distinct from new.notes
       and (new.person_id is null or new.person_id is not distinct from old.person_id)
       and (new.project_id is null or new.project_id is not distinct from old.project_id)
       and (new.obligation_id is null or new.obligation_id is not distinct from old.obligation_id) then
      return new;
    elsif tg_table_name = 'document_metadata'
       and old.workspace_id is not distinct from new.workspace_id
       and old.category is not distinct from new.category
       and old.title is not distinct from new.title
       and old.file_name is not distinct from new.file_name
       and old.r2_object_key is not distinct from new.r2_object_key
       and (new.person_id is null or new.person_id is not distinct from old.person_id)
       and (new.transaction_id is null or new.transaction_id is not distinct from old.transaction_id)
       and (new.project_id is null or new.project_id is not distinct from old.project_id) then
      return new;
    end if;
    raise exception 'Cannot modify a recycled record. Restore it first.';
  end if;

  if new.deleted_at is distinct from old.deleted_at then
    if auth.uid() is not null and not (
      private.is_workspace_owner(new.workspace_id)
      or private.is_platform_support_session_for_workspace(new.workspace_id)
    ) then
      raise exception 'Only the workspace owner may move records to or restore from the Recycle Bin';
    end if;

    if old.deleted_at is null and new.deleted_at is not null then
      new.deleted_by := auth.uid();
    elsif old.deleted_at is not null and new.deleted_at is null then
      new.deleted_by := null;
    end if;
  elsif new.deleted_by is distinct from old.deleted_by then
    raise exception 'deleted_by is system-maintained';
  end if;

  return new;
end;
$$;

revoke all on function private.guard_soft_delete_transition() from public, anon, authenticated;

create or replace function private.guard_permanent_delete_from_recycle_bin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not (
    private.is_workspace_owner(old.workspace_id)
    or private.is_platform_support_session_for_workspace(old.workspace_id)
  ) then
    raise exception 'Only the workspace owner may permanently delete records';
  end if;

  if old.deleted_at is null then
    raise exception 'Record must be moved to the Recycle Bin before permanent deletion';
  end if;

  if tg_table_name = 'transactions' then
    if exists (
      select 1
      from public.document_metadata dm
      where dm.transaction_id = old.id
    ) then
      raise exception 'Cannot permanently delete transaction while linked payment proof documents still exist';
    end if;
  elsif tg_table_name = 'document_metadata' then
    if exists (
      select 1
      from public.person_upi_accounts ua
      where ua.qr_document_id = old.id
    ) then
      raise exception 'Cannot permanently delete document while it is linked as a UPI QR code';
    end if;
  end if;

  return old;
end;
$$;

revoke all on function private.guard_permanent_delete_from_recycle_bin() from public, anon, authenticated;

-- ============================================================================
-- PHASE 2C: Scoped Support RLS Policies (Exact 29 Production Tables)
-- ============================================================================
drop policy if exists "workspaces_select_support_session" on public.workspaces;
create policy "workspaces_select_support_session"
  on public.workspaces
  for select
  to authenticated
  using (private.is_platform_support_session_for_workspace(id));

drop policy if exists "profiles_select_support_workspace" on public.profiles;
create policy "profiles_select_support_workspace"
  on public.profiles
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.workspace_members wm
      where wm.user_id = profiles.id
        and private.is_platform_support_session_for_workspace(wm.workspace_id)
    )
  );

drop policy if exists "workspace_members_select_support_session" on public.workspace_members;
create policy "workspace_members_select_support_session"
  on public.workspace_members
  for select
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "audit_logs_select_support_session" on public.audit_logs;
create policy "audit_logs_select_support_session"
  on public.audit_logs
  for select
  to authenticated
  using (
    workspace_id is not null
    and private.is_platform_support_session_for_workspace(workspace_id)
  );

drop policy if exists "recurring_transaction_occurrences_select_support_session" on public.recurring_transaction_occurrences;
create policy "recurring_transaction_occurrences_select_support_session"
  on public.recurring_transaction_occurrences
  for select
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "approval_requests_select_support_session" on public.approval_requests;
create policy "approval_requests_select_support_session"
  on public.approval_requests
  for select
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "approval_decisions_select_support_session" on public.approval_decisions;
create policy "approval_decisions_select_support_session"
  on public.approval_decisions
  for select
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "notifications_select_support_session" on public.notifications;
create policy "notifications_select_support_session"
  on public.notifications
  for select
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "notifications_update_support_session" on public.notifications;
create policy "notifications_update_support_session"
  on public.notifications
  for update
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id))
  with check (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "reminders_select_support_session" on public.reminders;
create policy "reminders_select_support_session"
  on public.reminders
  for select
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "reminders_update_support_session" on public.reminders;
create policy "reminders_update_support_session"
  on public.reminders
  for update
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id))
  with check (private.is_platform_support_session_for_workspace(workspace_id));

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
          or private.is_platform_support_session_for_workspace(p.workspace_id)
          or exists (
            select 1
            from public.person_workspace_links pwl
            where pwl.person_id = p.id
              and (
                private.is_workspace_member(pwl.workspace_id)
                or private.is_platform_support_session_for_workspace(pwl.workspace_id)
              )
          )
        )
    );
$$;

revoke all on function private.can_access_person(uuid) from public, anon;
grant execute on function private.can_access_person(uuid) to authenticated;

drop policy if exists "people_insert_support_session" on public.people;
create policy "people_insert_support_session"
  on public.people
  for insert
  to authenticated
  with check (
    private.is_platform_support_session_for_workspace(workspace_id)
    and (created_by is null or created_by = auth.uid())
  );

drop policy if exists "people_update_support_session" on public.people;
create policy "people_update_support_session"
  on public.people
  for update
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id))
  with check (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "people_delete_support_session" on public.people;
create policy "people_delete_support_session"
  on public.people
  for delete
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id));

-- Workspace-scoped business tables with created_by column
do $$
declare
  tbl text;
  tbls_with_created_by text[] := array[
    'person_workspace_links',
    'projects',
    'payment_obligations',
    'transactions',
    'leads',
    'tasks',
    'notes',
    'recurring_schedules',
    'budgets'
  ];
  tbls_plain text[] := array[
    'workspace_settings',
    'person_upi_accounts',
    'project_person_links',
    'budget_periods',
    'approval_policies'
  ];
begin
  foreach tbl in array tbls_with_created_by loop
    execute format('drop policy if exists %I on public.%I', tbl || '_support_session_select', tbl);
    execute format(
      'create policy %I on public.%I for select to authenticated using (private.is_platform_support_session_for_workspace(workspace_id))',
      tbl || '_support_session_select', tbl
    );

    execute format('drop policy if exists %I on public.%I', tbl || '_support_session_insert', tbl);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check (private.is_platform_support_session_for_workspace(workspace_id) and (created_by is null or created_by = auth.uid()))',
      tbl || '_support_session_insert', tbl
    );

    execute format('drop policy if exists %I on public.%I', tbl || '_support_session_update', tbl);
    execute format(
      'create policy %I on public.%I for update to authenticated using (private.is_platform_support_session_for_workspace(workspace_id)) with check (private.is_platform_support_session_for_workspace(workspace_id))',
      tbl || '_support_session_update', tbl
    );

    execute format('drop policy if exists %I on public.%I', tbl || '_support_session_delete', tbl);
    execute format(
      'create policy %I on public.%I for delete to authenticated using (private.is_platform_support_session_for_workspace(workspace_id))',
      tbl || '_support_session_delete', tbl
    );
  end loop;

  foreach tbl in array tbls_plain loop
    execute format('drop policy if exists %I on public.%I', tbl || '_support_session_all', tbl);
    execute format(
      'create policy %I on public.%I for all to authenticated using (private.is_platform_support_session_for_workspace(workspace_id)) with check (private.is_platform_support_session_for_workspace(workspace_id))',
      tbl || '_support_session_all', tbl
    );
  end loop;
end $$;

-- lead_activities uses actor_user_id instead of created_by
drop policy if exists "lead_activities_support_session_select" on public.lead_activities;
create policy "lead_activities_support_session_select"
  on public.lead_activities
  for select
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "lead_activities_support_session_insert" on public.lead_activities;
create policy "lead_activities_support_session_insert"
  on public.lead_activities
  for insert
  to authenticated
  with check (
    private.is_platform_support_session_for_workspace(workspace_id)
    and (actor_user_id is null or actor_user_id = auth.uid())
  );

drop policy if exists "lead_activities_support_session_update" on public.lead_activities;
create policy "lead_activities_support_session_update"
  on public.lead_activities
  for update
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id))
  with check (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "lead_activities_support_session_delete" on public.lead_activities;
create policy "lead_activities_support_session_delete"
  on public.lead_activities
  for delete
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id));

-- document_metadata uses uploaded_by instead of created_by
drop policy if exists "document_metadata_support_session_select" on public.document_metadata;
create policy "document_metadata_support_session_select"
  on public.document_metadata
  for select
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "document_metadata_support_session_insert" on public.document_metadata;
create policy "document_metadata_support_session_insert"
  on public.document_metadata
  for insert
  to authenticated
  with check (
    private.is_platform_support_session_for_workspace(workspace_id)
    and (uploaded_by is null or uploaded_by = auth.uid())
  );

drop policy if exists "document_metadata_support_session_update" on public.document_metadata;
create policy "document_metadata_support_session_update"
  on public.document_metadata
  for update
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id))
  with check (private.is_platform_support_session_for_workspace(workspace_id));

drop policy if exists "document_metadata_support_session_delete" on public.document_metadata;
create policy "document_metadata_support_session_delete"
  on public.document_metadata
  for delete
  to authenticated
  using (private.is_platform_support_session_for_workspace(workspace_id));

-- ============================================================================
-- Lock down EXECUTE grants on all new public RPCs
-- ============================================================================
revoke all on function public.platform_start_support_session(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.platform_start_support_session(uuid, uuid, text) to service_role;

revoke all on function public.platform_end_support_session(text) from public, anon;
grant execute on function public.platform_end_support_session(text) to authenticated;

revoke all on function public.platform_revoke_support_session(uuid, text) from public, anon;
grant execute on function public.platform_revoke_support_session(uuid, text) to authenticated;

revoke all on function public.platform_verify_active_support_session(uuid) from public, anon;
grant execute on function public.platform_verify_active_support_session(uuid) to authenticated;

revoke all on function public.platform_support_manage_workspace_member(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.platform_support_manage_workspace_member(uuid, uuid, text, text, text) to authenticated;

revoke all on function public.platform_support_remove_workspace_member(uuid, uuid, text) from public, anon;
grant execute on function public.platform_support_remove_workspace_member(uuid, uuid, text) to authenticated;

revoke all on function public.platform_support_invite_workspace_member(uuid, uuid, text, text) from public, anon;
grant execute on function public.platform_support_invite_workspace_member(uuid, uuid, text, text) to authenticated;


-- ============================================================================
-- PHASE 2G: Permanent Support Session Revocation Triggers
-- Revoke all active support sessions atomically when an admin loses eligibility
-- or a workspace is suspended/deactivated, so old tokens stay revoked even
-- after later reactivation.
-- ============================================================================
create or replace function private.revoke_support_sessions_on_admin_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_admin_user_id uuid;
  v_should_revoke boolean := false;
begin
  if tg_table_name = 'platform_admins' then
    v_admin_user_id := old.user_id;
    v_should_revoke := (tg_op = 'DELETE')
      or (new.status is distinct from 'active')
      or (new.role is distinct from 'super_admin');
  elsif tg_table_name = 'profiles' then
    v_admin_user_id := old.id;
    v_should_revoke := (tg_op = 'DELETE')
      or (new.account_status is distinct from 'active');
  end if;

  if v_should_revoke and v_admin_user_id is not null then
    update private.platform_support_sessions
       set revoked_at = now()
     where admin_user_id = v_admin_user_id
       and revoked_at is null;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function private.revoke_support_sessions_on_admin_change() from public, anon, authenticated;

create or replace function private.revoke_support_sessions_on_workspace_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' or (new.status is distinct from 'active') then
    update private.platform_support_sessions
       set revoked_at = now()
     where workspace_id = old.id
       and revoked_at is null;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function private.revoke_support_sessions_on_workspace_change() from public, anon, authenticated;

drop trigger if exists platform_admins_revoke_support_sessions on public.platform_admins;
create trigger platform_admins_revoke_support_sessions
  after update or delete on public.platform_admins
  for each row execute function private.revoke_support_sessions_on_admin_change();

drop trigger if exists profiles_revoke_support_sessions on public.profiles;
create trigger profiles_revoke_support_sessions
  after update or delete on public.profiles
  for each row execute function private.revoke_support_sessions_on_admin_change();

drop trigger if exists workspaces_revoke_support_sessions on public.workspaces;
create trigger workspaces_revoke_support_sessions
  after update or delete on public.workspaces
  for each row execute function private.revoke_support_sessions_on_workspace_change();

-- ============================================================================
-- PHASE 2H: Immutable Attribution Columns During Support Mode
-- Prevents support-mode UPDATEs from rewriting created_by, uploaded_by, or
-- actor_user_id on business tables, preserving original ownership & history.
-- ============================================================================
create or replace function private.guard_immutable_attribution_columns()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and private.is_platform_support_session_for_workspace(old.workspace_id) then
    if tg_table_name = 'lead_activities' then
      if new.actor_user_id is distinct from old.actor_user_id then
        raise exception 'actor_user_id cannot be modified during a support session';
      end if;
    elsif tg_table_name = 'document_metadata' then
      if new.uploaded_by is distinct from old.uploaded_by then
        raise exception 'uploaded_by cannot be modified during a support session';
      end if;
    else
      if new.created_by is distinct from old.created_by then
        raise exception 'created_by cannot be modified during a support session';
      end if;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function private.guard_immutable_attribution_columns() from public, anon, authenticated;

do $$
declare
  tbl text;
  attribution_tbls text[] := array[
    'people',
    'person_workspace_links',
    'projects',
    'payment_obligations',
    'transactions',
    'leads',
    'tasks',
    'notes',
    'recurring_schedules',
    'budgets',
    'lead_activities',
    'document_metadata'
  ];
begin
  foreach tbl in array attribution_tbls loop
    execute format('drop trigger if exists %I on public.%I', tbl || '_guard_immutable_attribution', tbl);
    execute format(
      'create trigger %I before update on public.%I for each row execute function private.guard_immutable_attribution_columns()',
      tbl || '_guard_immutable_attribution', tbl
    );
  end loop;
end $$;

-- ============================================================================
-- PHASE 2I: Support-Session Compatibility for Recurring Budgets & Approval Decisions
-- Preserves auth.uid() as the actual Super Admin actor, maker-checker separation,
-- role eligibility, requester ownership, and approval payload integrity rules.
-- ============================================================================
create or replace function public.advance_my_recurring_budgets(
  p_workspace_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_authorized_ws uuid[];
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.account_status, 'active') = 'suspended'
  ) then
    return jsonb_build_object('advanced', 0);
  end if;

  select coalesce(array_agg(ws_id), array[]::uuid[])
    into v_authorized_ws
  from unnest(coalesce(p_workspace_ids, array[]::uuid[])) as ws_id
  join public.workspaces w on w.id = ws_id
  where (
      private.is_workspace_member(ws_id)
      or private.is_platform_support_session_for_workspace(ws_id)
    )
    and coalesce(w.status, 'active') = 'active';

  if coalesce(array_length(v_authorized_ws, 1), 0) = 0 then
    return jsonb_build_object('advanced', 0);
  end if;

  return private.advance_due_recurring_budgets(v_authorized_ws, ((now() at time zone 'Asia/Kolkata')::date));
end;
$$;

revoke all on function public.advance_my_recurring_budgets(uuid[]) from public, anon;
grant execute on function public.advance_my_recurring_budgets(uuid[]) to authenticated;

create or replace function public.process_approval_decision(
  p_request_id uuid,
  p_decision text, -- 'approved' | 'rejected' | 'cancelled'
  p_comment text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_req public.approval_requests;
  v_actor_role text;
  v_actor_name text;
  v_support_session_id uuid;
  v_eligible_roles text[];
  v_new_count integer;
  v_exec_type text := null;
  v_exec_id uuid := null;
  v_payload jsonb;
  v_ref_ws uuid;
  v_clean_comment text := nullif(trim(coalesce(p_comment, '')), '');
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if p_decision is null or p_decision not in ('approved', 'rejected', 'cancelled') then
    raise exception 'Invalid approval decision: %', coalesce(p_decision, '<null>');
  end if;

  select * into v_req
  from public.approval_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Approval request not found';
  end if;

  -- Verified support session takes precedence over any existing viewer/member role in workspace_members
  v_support_session_id := private.current_support_session_id(v_req.workspace_id);
  if v_support_session_id is not null then
    v_actor_role := 'owner';
    v_actor_name := private.resolve_platform_actor_name(v_uid) || ' (Platform Support)';
  else
    v_actor_role := private.get_workspace_member_role(v_req.workspace_id, v_uid);
    if v_actor_role is null then
      raise exception 'You are not authorized for this workspace';
    end if;
    v_actor_name := coalesce(private.resolve_audit_actor_name(v_uid), 'Member');
  end if;

  if v_req.status in ('approved', 'rejected', 'cancelled', 'expired') then
    raise exception 'This approval request has already been finalized (%)', v_req.status;
  end if;

  if v_req.expires_at is not null and now() > v_req.expires_at and p_decision <> 'cancelled' then
    update public.approval_requests set status = 'expired' where id = v_req.id;
    raise exception 'This approval request has expired';
  end if;

  -- Cancellation flow (Requester or Admin/Owner only)
  if p_decision = 'cancelled' then
    if v_req.requester_user_id <> v_uid and v_actor_role not in ('owner', 'admin') then
      raise exception 'Only the requester or a workspace admin/owner can cancel this request';
    end if;

    update public.approval_requests
    set
      status = 'cancelled',
      decision_reason = coalesce(v_clean_comment, 'Cancelled before approval'),
      decided_by = v_uid,
      decided_at = now()
    where id = v_req.id;

    insert into public.approval_decisions (
      request_id, workspace_id, actor_user_id, actor_name_snapshot, actor_role, decision, comment
    )
    values (
      v_req.id, v_req.workspace_id, v_uid, v_actor_name, v_actor_role, 'cancelled', coalesce(v_clean_comment, 'Cancelled')
    );

    if v_req.requester_user_id <> v_uid then
      insert into public.notifications (
        workspace_id, user_id, category, event_type, severity, title, body,
        entity_type, entity_id, action_href, dedupe_key
      )
      values (
        v_req.workspace_id, v_req.requester_user_id, 'approval', 'approval_cancelled', 'info',
        left(format('Request cancelled (%s): %s', v_req.request_number, v_req.summary), 215),
        v_clean_comment, 'approval_request', v_req.id,
        format('/approvals/%s', v_req.id::text),
        format('approval_cancelled:%s:%s', v_req.id::text, v_req.requester_user_id::text)
      )
      on conflict (user_id, dedupe_key) do nothing;
    end if;

    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      v_req.workspace_id, v_uid, 'approval_requests.cancelled', 'approval_requests', v_req.id,
      jsonb_strip_nulls(jsonb_build_object(
        'actor_name', v_actor_name,
        'entity_name', v_req.request_number || ' · ' || v_req.summary,
        'request_number', v_req.request_number,
        'reason', v_clean_comment,
        'source', 'server_rpc'
      ))
    );

    return jsonb_build_object('status', 'cancelled', 'request_id', v_req.id);
  end if;

  -- Remaining decisions apply strictly to PENDING requests with MAKER-CHECKER separation
  if v_req.status <> 'pending' then
    raise exception 'Draft requests must be submitted before approval or rejection';
  end if;

  if v_req.requester_user_id = v_uid then
    raise exception 'Maker-checker rule: requester cannot approve or reject their own request';
  end if;

  select coalesce(array_agg(r), array['owner', 'admin']::text[])
    into v_eligible_roles
  from jsonb_array_elements_text(coalesce(v_req.policy_snapshot -> 'eligibleRoles', '["owner","admin"]'::jsonb)) as r;

  if v_actor_role = 'viewer' or not (v_actor_role = any(v_eligible_roles)) then
    raise exception 'Your workspace role (%) is not eligible to approve this request', v_actor_role;
  end if;

  -- Rejection flow
  if p_decision = 'rejected' then
    if v_clean_comment is null or char_length(v_clean_comment) < 3 then
      raise exception 'A rejection reason (at least 3 characters) is required';
    end if;

    insert into public.approval_decisions (
      request_id, workspace_id, actor_user_id, actor_name_snapshot, actor_role, decision, comment
    )
    values (
      v_req.id, v_req.workspace_id, v_uid, v_actor_name, v_actor_role, 'rejected', v_clean_comment
    );

    update public.approval_requests
    set
      status = 'rejected',
      decision_reason = v_clean_comment,
      decided_by = v_uid,
      decided_at = now()
    where id = v_req.id;

    insert into public.notifications (
      workspace_id, user_id, category, event_type, severity, title, body,
      entity_type, entity_id, action_href, dedupe_key
    )
    values (
      v_req.workspace_id, v_req.requester_user_id, 'approval', 'approval_rejected', 'critical',
      left(format('Request rejected (%s): %s', v_req.request_number, v_req.summary), 215),
      left(format('Rejected by %s: %s', v_actor_name, v_clean_comment), 950),
      'approval_request', v_req.id,
      format('/approvals/%s', v_req.id::text),
      format('approval_rejected:%s:%s', v_req.id::text, v_req.requester_user_id::text)
    )
    on conflict (user_id, dedupe_key) do nothing;

    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      v_req.workspace_id, v_uid, 'approval_requests.rejected', 'approval_requests', v_req.id,
      jsonb_strip_nulls(jsonb_build_object(
        'actor_name', v_actor_name,
        'entity_name', v_req.request_number || ' · ' || v_req.summary,
        'request_number', v_req.request_number,
        'reason', v_clean_comment,
        'source', 'server_rpc'
      ))
    );

    return jsonb_build_object('status', 'rejected', 'request_id', v_req.id);
  end if;

  if p_decision is distinct from 'approved' then
    raise exception 'Invalid approval decision: %', coalesce(p_decision, '<null>');
  end if;

  -- Approval flow (UNIQUE partial index guards duplicate approval by same actor!)
  insert into public.approval_decisions (
    request_id, workspace_id, actor_user_id, actor_name_snapshot, actor_role, decision, comment
  )
  values (
    v_req.id, v_req.workspace_id, v_uid, v_actor_name, v_actor_role, 'approved', v_clean_comment
  );

  v_new_count := v_req.approvals_count + 1;

  if v_new_count < v_req.required_approvals then
    update public.approval_requests
    set approvals_count = v_new_count
    where id = v_req.id;

    insert into public.notifications (
      workspace_id, user_id, category, event_type, severity, title, body,
      entity_type, entity_id, action_href, dedupe_key
    )
    select
      v_req.workspace_id,
      wm.user_id,
      'approval',
      'approval_step_needed',
      'warning',
      left(format('Additional approval needed (%s · %s/%s): %s', v_req.request_number, v_new_count::text, v_req.required_approvals::text, v_req.summary), 215),
      left(format('%s approved · Awaiting remaining approver(s)', v_actor_name), 950),
      'approval_request',
      v_req.id,
      format('/approvals/%s', v_req.id::text),
      format('approval_step:%s:%s:%s', v_req.id::text, v_new_count::text, wm.user_id::text)
    from public.workspace_members wm
    where wm.workspace_id = v_req.workspace_id
      and wm.status = 'active'
      and wm.user_id <> v_req.requester_user_id
      and wm.user_id <> v_uid
      and wm.role = any(v_eligible_roles)
    on conflict (user_id, dedupe_key) do nothing;

    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      v_req.workspace_id, v_uid, 'approval_requests.step_approved', 'approval_requests', v_req.id,
      jsonb_strip_nulls(jsonb_build_object(
        'actor_name', v_actor_name,
        'entity_name', v_req.request_number || ' · ' || v_req.summary,
        'approvals_count', v_new_count,
        'required_approvals', v_req.required_approvals,
        'source', 'server_rpc'
      ))
    );

    return jsonb_build_object(
      'status', 'pending',
      'request_id', v_req.id,
      'approvals_count', v_new_count,
      'required_approvals', v_req.required_approvals
    );
  end if;

  -- Final approval threshold met: atomically execute the underlying ERP operation!
  if v_req.executed_entity_id is not null then
    raise exception 'Operation has already been executed for this approval request';
  end if;

  v_payload := v_req.payload;
  if v_req.amount is not null
     and nullif(coalesce(v_payload ->> 'amount', ''), '') is not null
     and round((v_payload ->> 'amount')::numeric, 2) is distinct from round(v_req.amount, 2) then
    raise exception 'Approval payload amount integrity mismatch';
  end if;

  perform set_config('business_os.executing_approval', 'on', true);

  if v_req.operation_type = 'money_out' then
    if nullif(v_payload ->> 'personId', '') is not null
       and not private.is_person_actively_associated_with_workspace((v_payload ->> 'personId')::uuid, v_req.workspace_id) then
      raise exception 'Linked person does not belong to target workspace';
    end if;
    if nullif(v_payload ->> 'projectId', '') is not null then
      select workspace_id into v_ref_ws from public.projects where id = (v_payload ->> 'projectId')::uuid;
      if v_ref_ws is distinct from v_req.workspace_id then
        raise exception 'Linked project does not belong to target workspace';
      end if;
    end if;
    if nullif(v_payload ->> 'obligationId', '') is not null then
      select workspace_id into v_ref_ws from public.payment_obligations where id = (v_payload ->> 'obligationId')::uuid;
      if v_ref_ws is distinct from v_req.workspace_id then
        raise exception 'Linked obligation does not belong to target workspace';
      end if;
    end if;

    insert into public.transactions (
      workspace_id,
      person_id,
      project_id,
      obligation_id,
      direction,
      amount,
      currency,
      transaction_date,
      purpose,
      category,
      payment_method,
      reference_number,
      status,
      notes,
      created_by
    )
    values (
      v_req.workspace_id,
      nullif(v_payload ->> 'personId', '')::uuid,
      nullif(v_payload ->> 'projectId', '')::uuid,
      nullif(v_payload ->> 'obligationId', '')::uuid,
      'out',
      coalesce(v_req.amount, (v_payload ->> 'amount')::numeric(14,2)),
      'INR',
      coalesce(nullif(v_payload ->> 'transactionDate', '')::timestamptz, now()),
      v_payload ->> 'purpose',
      coalesce(nullif(trim(v_payload ->> 'category'), ''), 'General'),
      coalesce(nullif(v_payload ->> 'paymentMethod', ''), 'upi'),
      nullif(v_payload ->> 'referenceNumber', ''),
      coalesce(nullif(v_payload ->> 'status', ''), 'recorded'),
      nullif(v_payload ->> 'notes', ''),
      v_req.requester_user_id
    )
    returning id into v_exec_id;

    v_exec_type := 'transaction';

  elsif v_req.operation_type = 'budget_create' then
    if nullif(v_payload ->> 'projectId', '') is not null then
      select workspace_id into v_ref_ws from public.projects where id = (v_payload ->> 'projectId')::uuid;
      if v_ref_ws is distinct from v_req.workspace_id then
        raise exception 'Linked project does not belong to target workspace';
      end if;
    end if;

    insert into public.budgets (
      workspace_id,
      name,
      budget_kind,
      scope_type,
      amount,
      currency,
      category,
      project_id,
      period_type,
      is_recurring,
      start_date,
      end_date,
      alert_thresholds,
      status,
      notes,
      created_by
    )
    values (
      v_req.workspace_id,
      v_payload ->> 'name',
      coalesce(v_payload ->> 'budgetKind', 'expense_limit'),
      coalesce(v_payload ->> 'scopeType', 'overall'),
      coalesce(v_req.amount, (v_payload ->> 'amount')::numeric(14,2)),
      'INR',
      nullif(v_payload ->> 'category', ''),
      nullif(v_payload ->> 'projectId', '')::uuid,
      coalesce(v_payload ->> 'periodType', 'monthly'),
      coalesce((v_payload ->> 'isRecurring')::boolean, false),
      (v_payload ->> 'startDate')::date,
      coalesce(nullif(v_payload ->> 'endDate', '')::date, (v_payload ->> 'startDate')::date),
      case
        when jsonb_typeof(v_payload -> 'alertThresholds') = 'array' then
          coalesce(array(select jsonb_array_elements_text(v_payload -> 'alertThresholds')::integer), array[50, 75, 90, 100, 120]::integer[])
        else array[50, 75, 90, 100, 120]::integer[]
      end,
      'active',
      nullif(v_payload ->> 'notes', ''),
      v_req.requester_user_id
    )
    returning id into v_exec_id;

    v_exec_type := 'budget';

  elsif v_req.operation_type = 'budget_update' then
    v_exec_id := (v_payload ->> 'budgetId')::uuid;
    if nullif(v_payload ->> 'projectId', '') is not null then
      select workspace_id into v_ref_ws from public.projects where id = (v_payload ->> 'projectId')::uuid;
      if v_ref_ws is distinct from v_req.workspace_id then
        raise exception 'Linked project does not belong to target workspace';
      end if;
    end if;

    update public.budgets
    set
      name = v_payload ->> 'name',
      scope_type = coalesce(v_payload ->> 'scopeType', scope_type),
      amount = coalesce(v_req.amount, (v_payload ->> 'amount')::numeric(14,2)),
      category = nullif(v_payload ->> 'category', ''),
      project_id = nullif(v_payload ->> 'projectId', '')::uuid,
      period_type = coalesce(v_payload ->> 'periodType', period_type),
      is_recurring = coalesce((v_payload ->> 'isRecurring')::boolean, is_recurring),
      start_date = (v_payload ->> 'startDate')::date,
      end_date = coalesce(nullif(v_payload ->> 'endDate', '')::date, (v_payload ->> 'startDate')::date),
      alert_thresholds = case
        when jsonb_typeof(v_payload -> 'alertThresholds') = 'array' then
          coalesce(array(select jsonb_array_elements_text(v_payload -> 'alertThresholds')::integer), alert_thresholds)
        else alert_thresholds
      end,
      notes = nullif(v_payload ->> 'notes', '')
    where id = v_exec_id
      and workspace_id = v_req.workspace_id;

    if not found then
      raise exception 'Target budget for approved update was not found';
    end if;

    v_exec_type := 'budget';
  end if;

  perform set_config('business_os.executing_approval', 'off', true);

  update public.approval_requests
  set
    status = 'approved',
    approvals_count = v_new_count,
    decided_by = v_uid,
    decided_at = now(),
    decision_reason = v_clean_comment,
    executed_entity_type = v_exec_type,
    executed_entity_id = v_exec_id
  where id = v_req.id;

  insert into public.notifications (
    workspace_id, user_id, category, event_type, severity, title, body,
    entity_type, entity_id, action_href, dedupe_key
  )
  values (
    v_req.workspace_id, v_req.requester_user_id, 'approval', 'approval_approved', 'success',
    left(format('Request approved (%s): %s', v_req.request_number, v_req.summary), 215),
    left(format('Approved by %s and executed.', v_actor_name), 950),
    'approval_request', v_req.id,
    case
      when v_exec_type = 'transaction' and v_exec_id is not null then format('/money/%s', v_exec_id::text)
      when v_exec_type = 'budget' and v_exec_id is not null then format('/budgets/%s', v_exec_id::text)
      else format('/approvals/%s', v_req.id::text)
    end,
    format('approval_approved:%s:%s', v_req.id::text, v_req.requester_user_id::text)
  )
  on conflict (user_id, dedupe_key) do nothing;

  insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    v_req.workspace_id, v_uid, 'approval_requests.approved', 'approval_requests', v_req.id,
    jsonb_strip_nulls(jsonb_build_object(
      'actor_name', v_actor_name,
      'entity_name', v_req.request_number || ' · ' || v_req.summary,
      'request_number', v_req.request_number,
      'executed_entity_type', v_exec_type,
      'executed_entity_id', v_exec_id,
      'source', 'server_rpc'
    ))
  );

  return jsonb_build_object(
    'status', 'approved',
    'request_id', v_req.id,
    'executed_entity_type', v_exec_type,
    'executed_entity_id', v_exec_id
  );
exception
  when others then
    perform set_config('business_os.executing_approval', 'off', true);
    raise;
end;
$$;

revoke all on function public.process_approval_decision(uuid, text, text) from public, anon;
grant execute on function public.process_approval_decision(uuid, text, text) to authenticated;
;
