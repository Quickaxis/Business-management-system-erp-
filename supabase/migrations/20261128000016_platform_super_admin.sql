-- Phase 5 Migration 016: Platform-Wide SaaS Super Admin Control Plane
-- NOTE: Created locally for review; DO NOT auto-apply without release authorization.
-- Compatible with 001-007 and 009-015. Has ZERO dependency on excluded migration 008.
--
-- =============================================================================
-- FIRST PLATFORM SUPER ADMIN BOOTSTRAP PROCEDURE (Controlled / Out-of-Band):
-- Run ONCE from Supabase SQL Editor (postgres role) or server script using
-- SUPABASE_SERVICE_ROLE_KEY after the target operator user has signed up/exists
-- in auth.users:
--
--   select public.bootstrap_first_platform_admin(
--     '<TARGET_AUTH_USER_UUID>'::uuid,
--     'Initial production SaaS super admin bootstrap'
--   );
--
-- No web client, workspace owner, or unprivileged SQL role can call this RPC,
-- and it fails permanently once any row exists in public.platform_admins.
-- =============================================================================

-- 1. Workspace & Profile Platform Status Columns (Non-destructive suspension)
alter table public.workspaces
  add column if not exists status text not null default 'active'
    check (status in ('active', 'suspended'));

alter table public.workspaces
  add column if not exists suspended_at timestamptz;

alter table public.workspaces
  add column if not exists suspended_by uuid references auth.users(id) on delete set null;

alter table public.workspaces
  add column if not exists suspended_reason text
    check (suspended_reason is null or char_length(trim(suspended_reason)) <= 500);

create index if not exists workspaces_status_created_idx
  on public.workspaces (status, created_at desc);

alter table public.profiles
  add column if not exists account_status text not null default 'active'
    check (account_status in ('active', 'suspended'));

alter table public.profiles
  add column if not exists status_reason text
    check (status_reason is null or char_length(trim(status_reason)) <= 500);

alter table public.profiles
  add column if not exists status_updated_at timestamptz;

create index if not exists profiles_account_status_created_idx
  on public.profiles (account_status, created_at desc);

-- 2. Dedicated Platform Administrators Table (Completely separate from workspace_members)
create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'super_admin' check (role in ('super_admin')),
  status text not null default 'active' check (status in ('active', 'revoked')),
  granted_by uuid references auth.users(id) on delete set null,
  grant_reason text check (grant_reason is null or char_length(trim(grant_reason)) <= 500),
  revoked_by uuid references auth.users(id) on delete set null,
  revoked_at timestamptz,
  revoke_reason text check (revoke_reason is null or char_length(trim(revoke_reason)) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists platform_admins_active_idx
  on public.platform_admins (status, role);

drop trigger if exists platform_admins_set_updated_at on public.platform_admins;
create trigger platform_admins_set_updated_at
  before update on public.platform_admins
  for each row execute function private.set_updated_at();

-- 3. Immutable Platform Audit Logs (Strictly operational metadata; zero customer financial records)
create table if not exists public.platform_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_name_snapshot text not null default '',
  action text not null check (char_length(trim(action)) between 2 and 120),
  target_type text not null check (target_type in ('workspace', 'user', 'platform_admin', 'system')),
  target_id uuid,
  target_label text not null default '',
  reason text check (reason is null or char_length(reason) <= 1000),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists platform_audit_logs_created_idx
  on public.platform_audit_logs (created_at desc);

create index if not exists platform_audit_logs_target_idx
  on public.platform_audit_logs (target_type, target_id, created_at desc);

-- 4. Authoritative Server-Side Platform Admin Verification Helper
create or replace function private.is_platform_super_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.platform_admins pa
      join public.profiles p on p.id = pa.user_id
      where pa.user_id = auth.uid()
        and pa.role = 'super_admin'
        and pa.status = 'active'
        and coalesce(p.account_status, 'active') = 'active'
    );
$$;

revoke all on function private.is_platform_super_admin() from public, anon;
grant execute on function private.is_platform_super_admin() to authenticated;

create or replace function private.resolve_platform_actor_name(target_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select nullif(trim(p.full_name), '') from public.profiles p where p.id = target_user_id),
    (select nullif(trim(u.email), '') from auth.users u where u.id = target_user_id),
    'Platform Operator'
  );
$$;

revoke all on function private.resolve_platform_actor_name(uuid) from public, anon, authenticated;

-- 5. Anti-Escalation, Last-Admin Protection & Immutability Triggers
create or replace function private.guard_platform_admins_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_remaining integer;
begin
  -- Block any direct authenticated table writes outside controlled RPCs or SQL Editor/service_role bootstrap
  if auth.uid() is not null
     and coalesce(current_setting('business_os.managing_platform_admin', true), '') <> 'on' then
    raise exception 'Platform administrator records can only be modified by authorized platform RPCs';
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    if old.role = 'super_admin'
       and old.status = 'active'
       and (tg_op = 'DELETE' or new.status <> 'active' or new.role <> 'super_admin') then
      select count(*)
        into v_remaining
      from public.platform_admins pa
      where pa.role = 'super_admin'
        and pa.status = 'active'
        and pa.user_id <> old.user_id;

      if coalesce(v_remaining, 0) < 1 then
        raise exception 'Cannot revoke or remove the last active Platform Super Admin';
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists platform_admins_guard_integrity on public.platform_admins;
create trigger platform_admins_guard_integrity
  before insert or update or delete on public.platform_admins
  for each row execute function private.guard_platform_admins_integrity();

create or replace function private.guard_platform_audit_immutable()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Platform audit logs are strictly append-only and immutable';
end;
$$;

drop trigger if exists platform_audit_logs_immutable on public.platform_audit_logs;
create trigger platform_audit_logs_immutable
  before update or delete on public.platform_audit_logs
  for each row execute function private.guard_platform_audit_immutable();

-- Prevent normal profile owners from self-unsuspending or forging status_reason
create or replace function private.guard_profile_status_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (
    new.account_status is distinct from old.account_status
    or new.status_reason is distinct from old.status_reason
    or new.status_updated_at is distinct from old.status_updated_at
  )
  and auth.uid() is not null
  and coalesce(current_setting('business_os.platform_admin_op', true), '') <> 'on' then
    raise exception 'Account operational status can only be modified by a Platform Super Admin';
  end if;

  return new;
end;
$$;

drop trigger if exists profiles_guard_status_write on public.profiles;
create trigger profiles_guard_status_write
  before update on public.profiles
  for each row execute function private.guard_profile_status_write();

-- Preserve all 002 workspace checks while preventing workspace owners from bypassing suspension
create or replace function private.handle_workspace_updated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.owner_user_id is distinct from old.owner_user_id then
    raise exception 'Workspace ownership cannot be modified through standard updates';
  end if;

  if new.type is distinct from old.type then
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

revoke all on function private.guard_platform_admins_integrity() from public, anon, authenticated;
revoke all on function private.guard_platform_audit_immutable() from public, anon, authenticated;
revoke all on function private.guard_profile_status_write() from public, anon, authenticated;
revoke all on function private.handle_workspace_updated() from public, anon, authenticated;

-- 6. RLS Policies for platform_admins & platform_audit_logs (Strict SELECT-only for authenticated)
alter table public.platform_admins enable row level security;
alter table public.platform_audit_logs enable row level security;

revoke all on public.platform_admins from public, anon, authenticated;
revoke all on public.platform_audit_logs from public, anon, authenticated;

grant select on public.platform_admins to authenticated;
grant select on public.platform_audit_logs to authenticated;

drop policy if exists "platform_admins_select_self_or_admin" on public.platform_admins;
create policy "platform_admins_select_self_or_admin"
  on public.platform_admins
  for select
  to authenticated
  using (user_id = auth.uid() or private.is_platform_super_admin());

drop policy if exists "platform_audit_logs_select_admin" on public.platform_audit_logs;
create policy "platform_audit_logs_select_admin"
  on public.platform_audit_logs
  for select
  to authenticated
  using (private.is_platform_super_admin());

-- 7. Controlled One-Time First Super Admin Bootstrap RPC
-- Strictly callable ONLY via service_role / postgres SQL editor when ZERO platform_admins exist.
create or replace function public.bootstrap_first_platform_admin(
  p_user_id uuid,
  p_reason text default 'Initial platform super admin bootstrap'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := coalesce(nullif(trim(p_reason), ''), 'Initial platform super admin bootstrap');
  v_target_email text;
begin
  if auth.uid() is not null then
    raise exception 'Bootstrap RPC cannot be invoked from an authenticated client session';
  end if;

  perform pg_advisory_xact_lock(904216001);

  if exists (select 1 from public.platform_admins) then
    raise exception 'Platform administrator already bootstrapped; add new admins via platform_grant_admin';
  end if;

  select email into v_target_email
  from auth.users
  where id = p_user_id;

  if v_target_email is null then
    raise exception 'Target user ID does not exist in auth.users';
  end if;

  perform set_config('business_os.managing_platform_admin', 'on', true);

  insert into public.platform_admins (user_id, role, status, granted_by, grant_reason)
  values (p_user_id, 'super_admin', 'active', null, left(v_reason, 500));

  perform set_config('business_os.managing_platform_admin', 'off', true);

  insert into public.platform_audit_logs (
    actor_user_id, actor_name_snapshot, action, target_type, target_id, target_label, reason, metadata
  )
  values (
    null,
    'System Bootstrap',
    'platform_admin.bootstrapped',
    'platform_admin',
    p_user_id,
    v_target_email,
    left(v_reason, 1000),
    jsonb_build_object('role', 'super_admin', 'source', 'bootstrap_rpc')
  );

  return jsonb_build_object(
    'status', 'bootstrapped',
    'user_id', p_user_id,
    'email', v_target_email
  );
exception
  when others then
    perform set_config('business_os.managing_platform_admin', 'off', true);
    raise;
end;
$$;

revoke all on function public.bootstrap_first_platform_admin(uuid, text) from public, anon, authenticated;
grant execute on function public.bootstrap_first_platform_admin(uuid, text) to service_role;

-- 8. Platform Super Admin Dashboard Metrics RPC (Zero customer financial rows)
create or replace function public.platform_get_overview_metrics()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_total_users bigint;
  v_active_users bigint;
  v_suspended_users bigint;
  v_total_workspaces bigint;
  v_active_workspaces bigint;
  v_suspended_workspaces bigint;
  v_company_workspaces bigint;
  v_personal_workspaces bigint;
  v_total_memberships bigint;
  v_active_admins bigint;
  v_user_series jsonb;
  v_ws_series jsonb;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  select
    count(*),
    count(*) filter (where coalesce(p.account_status, 'active') = 'active'),
    count(*) filter (where p.account_status = 'suspended')
  into v_total_users, v_active_users, v_suspended_users
  from auth.users u
  left join public.profiles p on p.id = u.id;

  select
    count(*),
    count(*) filter (where w.status = 'active'),
    count(*) filter (where w.status = 'suspended'),
    count(*) filter (where w.type = 'company'),
    count(*) filter (where w.type = 'personal')
  into v_total_workspaces, v_active_workspaces, v_suspended_workspaces, v_company_workspaces, v_personal_workspaces
  from public.workspaces w;

  select count(*) into v_total_memberships
  from public.workspace_members wm
  where wm.status = 'active';

  select count(*) into v_active_admins
  from public.platform_admins pa
  where pa.status = 'active' and pa.role = 'super_admin';

  -- 14-day UTC/IST calendar day registration counts
  select coalesce(jsonb_agg(jsonb_build_object('day', to_char(d::date, 'YYYY-MM-DD'), 'count', coalesce(c.cnt, 0)) order by d::date asc), '[]'::jsonb)
  into v_user_series
  from generate_series(
    ((now() at time zone 'Asia/Kolkata')::date - 13),
    ((now() at time zone 'Asia/Kolkata')::date),
    interval '1 day'
  ) as d
  left join (
    select (created_at at time zone 'Asia/Kolkata')::date as reg_day, count(*) as cnt
    from auth.users
    where created_at >= (now() - interval '15 days')
    group by 1
  ) c on c.reg_day = d::date;

  select coalesce(jsonb_agg(jsonb_build_object('day', to_char(d::date, 'YYYY-MM-DD'), 'count', coalesce(c.cnt, 0)) order by d::date asc), '[]'::jsonb)
  into v_ws_series
  from generate_series(
    ((now() at time zone 'Asia/Kolkata')::date - 13),
    ((now() at time zone 'Asia/Kolkata')::date),
    interval '1 day'
  ) as d
  left join (
    select (created_at at time zone 'Asia/Kolkata')::date as ws_day, count(*) as cnt
    from public.workspaces
    where created_at >= (now() - interval '15 days')
    group by 1
  ) c on c.ws_day = d::date;

  return jsonb_build_object(
    'total_users', coalesce(v_total_users, 0),
    'active_users', coalesce(v_active_users, 0),
    'suspended_users', coalesce(v_suspended_users, 0),
    'total_workspaces', coalesce(v_total_workspaces, 0),
    'active_workspaces', coalesce(v_active_workspaces, 0),
    'suspended_workspaces', coalesce(v_suspended_workspaces, 0),
    'company_workspaces', coalesce(v_company_workspaces, 0),
    'personal_workspaces', coalesce(v_personal_workspaces, 0),
    'total_memberships', coalesce(v_total_memberships, 0),
    'active_platform_admins', coalesce(v_active_admins, 0),
    'user_signups_series', v_user_series,
    'workspace_creations_series', v_ws_series
  );
end;
$$;

-- 9. Platform Workspaces Directory RPC (Metadata & member counts only; zero ledger data)
create or replace function public.platform_list_workspaces()
returns table (
  id uuid,
  name text,
  type text,
  business_type text,
  status text,
  suspended_at timestamptz,
  suspended_reason text,
  owner_user_id uuid,
  owner_name text,
  owner_email text,
  member_count bigint,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  return query
  select
    w.id,
    w.name,
    w.type,
    w.business_type,
    w.status,
    w.suspended_at,
    w.suspended_reason,
    w.owner_user_id,
    coalesce(nullif(trim(p.full_name), ''), split_part(coalesce(u.email, ''), '@', 1), 'Owner') as owner_name,
    coalesce(u.email, '') as owner_email,
    (
      select count(*)
      from public.workspace_members wm
      where wm.workspace_id = w.id
        and wm.status = 'active'
    )::bigint as member_count,
    w.created_at,
    w.updated_at
  from public.workspaces w
  left join public.profiles p on p.id = w.owner_user_id
  left join auth.users u on u.id = w.owner_user_id
  order by w.created_at desc
  limit 500;
end;
$$;

-- 10. Platform Users Directory RPC (Profile, status, memberships; zero secrets/tokens/docs)
create or replace function public.platform_list_users()
returns table (
  user_id uuid,
  email text,
  full_name text,
  account_status text,
  status_reason text,
  status_updated_at timestamptz,
  is_platform_admin boolean,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  memberships jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  return query
  select
    u.id as user_id,
    coalesce(u.email, '') as email,
    coalesce(nullif(trim(p.full_name), ''), split_part(coalesce(u.email, ''), '@', 1), 'User') as full_name,
    coalesce(p.account_status, 'active') as account_status,
    p.status_reason,
    p.status_updated_at,
    exists (
      select 1
      from public.platform_admins pa
      where pa.user_id = u.id
        and pa.status = 'active'
        and pa.role = 'super_admin'
    ) as is_platform_admin,
    u.created_at,
    u.last_sign_in_at,
    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'workspaceId', w.id,
            'workspaceName', w.name,
            'workspaceType', w.type,
            'workspaceStatus', w.status,
            'role', wm.role,
            'memberStatus', wm.status
          )
          order by w.created_at asc
        )
        from public.workspace_members wm
        join public.workspaces w on w.id = wm.workspace_id
        where wm.user_id = u.id
      ),
      '[]'::jsonb
    ) as memberships
  from auth.users u
  left join public.profiles p on p.id = u.id
  order by u.created_at desc
  limit 500;
end;
$$;

-- 11. Platform Admins List RPC
create or replace function public.platform_list_admins()
returns table (
  user_id uuid,
  email text,
  full_name text,
  role text,
  status text,
  grant_reason text,
  revoke_reason text,
  granted_by_name text,
  revoked_at timestamptz,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  return query
  select
    pa.user_id,
    coalesce(u.email, '') as email,
    coalesce(nullif(trim(p.full_name), ''), split_part(coalesce(u.email, ''), '@', 1), 'Admin') as full_name,
    pa.role,
    pa.status,
    pa.grant_reason,
    pa.revoke_reason,
    case
      when pa.granted_by is null then 'Bootstrap'
      else private.resolve_platform_actor_name(pa.granted_by)
    end as granted_by_name,
    pa.revoked_at,
    pa.created_at
  from public.platform_admins pa
  join auth.users u on u.id = pa.user_id
  left join public.profiles p on p.id = pa.user_id
  order by (case when pa.status = 'active' then 0 else 1 end) asc, pa.created_at asc;
end;
$$;

-- 12. Workspace Suspend / Reactivate RPC (Non-destructive; requires reason)
create or replace function public.platform_set_workspace_status(
  p_workspace_id uuid,
  p_next_status text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_reason text := trim(coalesce(p_reason, ''));
  v_ws public.workspaces;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  if p_next_status not in ('active', 'suspended') then
    raise exception 'Invalid workspace status transition';
  end if;

  if char_length(v_reason) < 3 or char_length(v_reason) > 500 then
    raise exception 'A clear administrative reason (3-500 characters) is required';
  end if;

  select * into v_ws
  from public.workspaces
  where id = p_workspace_id
  for update;

  if not found then
    raise exception 'Workspace not found';
  end if;

  if v_ws.status = p_next_status then
    return jsonb_build_object('status', v_ws.status, 'workspace_id', v_ws.id, 'changed', false);
  end if;

  v_actor_name := private.resolve_platform_actor_name(v_uid);
  perform set_config('business_os.platform_admin_op', 'on', true);

  update public.workspaces
  set
    status = p_next_status,
    suspended_at = case when p_next_status = 'suspended' then now() else null end,
    suspended_by = case when p_next_status = 'suspended' then v_uid else null end,
    suspended_reason = case when p_next_status = 'suspended' then v_reason else null end
  where id = v_ws.id;

  perform set_config('business_os.platform_admin_op', 'off', true);

  insert into public.platform_audit_logs (
    actor_user_id, actor_name_snapshot, action, target_type, target_id, target_label, reason, metadata
  )
  values (
    v_uid,
    v_actor_name,
    case when p_next_status = 'suspended' then 'workspace.suspended' else 'workspace.reactivated' end,
    'workspace',
    v_ws.id,
    v_ws.name || ' (' || v_ws.type || ')',
    v_reason,
    jsonb_build_object(
      'previous_status', v_ws.status,
      'next_status', p_next_status,
      'workspace_type', v_ws.type
    )
  );

  return jsonb_build_object('status', p_next_status, 'workspace_id', v_ws.id, 'changed', true);
exception
  when others then
    perform set_config('business_os.platform_admin_op', 'off', true);
    raise;
end;
$$;

-- 13. User Account Suspend / Reactivate RPC (Protects self & active platform super admins)
create or replace function public.platform_set_user_status(
  p_target_user_id uuid,
  p_next_status text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_reason text := trim(coalesce(p_reason, ''));
  v_target_email text;
  v_prev_status text;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  if p_next_status not in ('active', 'suspended') then
    raise exception 'Invalid account status';
  end if;

  if char_length(v_reason) < 3 or char_length(v_reason) > 500 then
    raise exception 'A clear administrative reason (3-500 characters) is required';
  end if;

  if p_target_user_id = v_uid then
    raise exception 'Self-protection rule: you cannot suspend or alter your own account status';
  end if;

  if p_next_status = 'suspended' and exists (
    select 1 from public.platform_admins
    where user_id = p_target_user_id and status = 'active'
  ) then
    raise exception 'Revoke Platform Super Admin privileges before suspending this account';
  end if;

  select u.email, coalesce(p.account_status, 'active')
    into v_target_email, v_prev_status
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.id = p_target_user_id;

  if v_target_email is null then
    raise exception 'Target registered user not found';
  end if;

  v_actor_name := private.resolve_platform_actor_name(v_uid);
  perform set_config('business_os.platform_admin_op', 'on', true);

  insert into public.profiles (id, full_name, account_status, status_reason, status_updated_at)
  values (p_target_user_id, split_part(v_target_email, '@', 1), p_next_status, case when p_next_status = 'suspended' then v_reason else null end, now())
  on conflict (id) do update
  set
    account_status = p_next_status,
    status_reason = case when p_next_status = 'suspended' then v_reason else null end,
    status_updated_at = now();

  perform set_config('business_os.platform_admin_op', 'off', true);

  insert into public.platform_audit_logs (
    actor_user_id, actor_name_snapshot, action, target_type, target_id, target_label, reason, metadata
  )
  values (
    v_uid,
    v_actor_name,
    case when p_next_status = 'suspended' then 'user.suspended' else 'user.reactivated' end,
    'user',
    p_target_user_id,
    v_target_email,
    v_reason,
    jsonb_build_object('previous_status', v_prev_status, 'next_status', p_next_status)
  );

  return jsonb_build_object('status', p_next_status, 'user_id', p_target_user_id, 'email', v_target_email);
exception
  when others then
    perform set_config('business_os.platform_admin_op', 'off', true);
    raise;
end;
$$;

-- 14. Grant & Revoke Platform Super Admin RPCs (Last-Admin protection + Audit trail)
create or replace function public.platform_grant_admin(
  p_target_email text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_clean_email text := lower(trim(coalesce(p_target_email, '')));
  v_reason text := trim(coalesce(p_reason, ''));
  v_target_id uuid;
  v_account_status text;
  v_existing_status text;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  if v_clean_email = '' or position('@' in v_clean_email) < 2 then
    raise exception 'Enter a valid registered user email address';
  end if;

  if char_length(v_reason) < 3 or char_length(v_reason) > 500 then
    raise exception 'A clear justification reason (3-500 characters) is required';
  end if;

  select u.id, coalesce(p.account_status, 'active')
    into v_target_id, v_account_status
  from auth.users u
  left join public.profiles p on p.id = u.id
  where lower(u.email) = v_clean_email
  limit 1;

  if v_target_id is null then
    raise exception 'No registered user found with email "%". User must sign up first.', v_clean_email;
  end if;

  if v_account_status = 'suspended' then
    raise exception 'Cannot grant Platform Super Admin privileges to a suspended account';
  end if;

  select status into v_existing_status
  from public.platform_admins
  where user_id = v_target_id;

  if v_existing_status = 'active' then
    raise exception 'This user is already an active Platform Super Admin';
  end if;

  v_actor_name := private.resolve_platform_actor_name(v_uid);
  perform set_config('business_os.managing_platform_admin', 'on', true);

  insert into public.platform_admins (user_id, role, status, granted_by, grant_reason, revoked_by, revoked_at, revoke_reason)
  values (v_target_id, 'super_admin', 'active', v_uid, v_reason, null, null, null)
  on conflict (user_id) do update
  set
    role = 'super_admin',
    status = 'active',
    granted_by = v_uid,
    grant_reason = v_reason,
    revoked_by = null,
    revoked_at = null,
    revoke_reason = null;

  perform set_config('business_os.managing_platform_admin', 'off', true);

  insert into public.platform_audit_logs (
    actor_user_id, actor_name_snapshot, action, target_type, target_id, target_label, reason, metadata
  )
  values (
    v_uid,
    v_actor_name,
    case when v_existing_status = 'revoked' then 'platform_admin.reactivated' else 'platform_admin.granted' end,
    'platform_admin',
    v_target_id,
    v_clean_email,
    v_reason,
    jsonb_build_object('role', 'super_admin')
  );

  return jsonb_build_object('user_id', v_target_id, 'email', v_clean_email, 'status', 'active');
exception
  when others then
    perform set_config('business_os.managing_platform_admin', 'off', true);
    raise;
end;
$$;

create or replace function public.platform_revoke_admin(
  p_target_user_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_actor_name text;
  v_reason text := trim(coalesce(p_reason, ''));
  v_active_count integer;
  v_target_email text;
  v_admin public.platform_admins;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  if char_length(v_reason) < 3 or char_length(v_reason) > 500 then
    raise exception 'A clear revocation reason (3-500 characters) is required';
  end if;

  perform pg_advisory_xact_lock(904216002);

  select * into v_admin
  from public.platform_admins
  where user_id = p_target_user_id
  for update;

  if not found or v_admin.status <> 'active' then
    raise exception 'Target user is not an active Platform Super Admin';
  end if;

  select count(*) into v_active_count
  from public.platform_admins
  where status = 'active' and role = 'super_admin';

  if coalesce(v_active_count, 0) <= 1 then
    raise exception 'Last-admin protection: cannot revoke the final active Platform Super Admin';
  end if;

  select coalesce(email, p_target_user_id::text) into v_target_email
  from auth.users
  where id = p_target_user_id;

  v_actor_name := private.resolve_platform_actor_name(v_uid);
  perform set_config('business_os.managing_platform_admin', 'on', true);

  update public.platform_admins
  set
    status = 'revoked',
    revoked_by = v_uid,
    revoked_at = now(),
    revoke_reason = v_reason
  where user_id = p_target_user_id;

  perform set_config('business_os.managing_platform_admin', 'off', true);

  insert into public.platform_audit_logs (
    actor_user_id, actor_name_snapshot, action, target_type, target_id, target_label, reason, metadata
  )
  values (
    v_uid,
    v_actor_name,
    'platform_admin.revoked',
    'platform_admin',
    p_target_user_id,
    v_target_email,
    v_reason,
    jsonb_build_object('previous_role', v_admin.role, 'self_revoked', (p_target_user_id = v_uid))
  );

  return jsonb_build_object('user_id', p_target_user_id, 'status', 'revoked');
exception
  when others then
    perform set_config('business_os.managing_platform_admin', 'off', true);
    raise;
end;
$$;

-- 15. Real Verifiable Platform System Health Telemetry RPC (Zero fake stats, schema-agnostic)
create or replace function public.platform_get_system_health()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_pg_version text;
  v_db_size_bytes bigint;
  v_latest_migration text := null;
  v_applied_migrations integer := null;
  v_recurring_due_count bigint := null;
  v_recurring_last_run timestamptz := null;
  v_unread_notifications bigint := null;
  v_pending_approvals bigint := null;
  v_platform_audit_count bigint := 0;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  v_pg_version := version();
  v_db_size_bytes := pg_database_size(current_database());

  select count(*) into v_platform_audit_count from public.platform_audit_logs;

  begin
    execute 'select max(version)::text, count(*)::integer from supabase_migrations.schema_migrations'
      into v_latest_migration, v_applied_migrations;
  exception
    when others then
      v_latest_migration := null;
      v_applied_migrations := null;
  end;

  if to_regclass('public.recurring_schedules') is not null then
    execute $q$
      select
        count(*) filter (where status = 'active' and execution_mode = 'auto' and next_run_date <= (now() at time zone 'Asia/Kolkata')::date),
        max(updated_at) filter (where last_run_date is not null)
      from public.recurring_schedules
    $q$ into v_recurring_due_count, v_recurring_last_run;
  end if;

  if to_regclass('public.notifications') is not null then
    execute 'select count(*) from public.notifications where deleted_at is null and is_read = false'
      into v_unread_notifications;
  end if;

  if to_regclass('public.approval_requests') is not null then
    execute 'select count(*) from public.approval_requests where status = ''pending'''
      into v_pending_approvals;
  end if;

  return jsonb_build_object(
    'db_connected', true,
    'pg_version', v_pg_version,
    'db_size_bytes', v_db_size_bytes,
    'latest_migration', v_latest_migration,
    'applied_migrations_count', v_applied_migrations,
    'recurring_due_backlog', v_recurring_due_count,
    'recurring_last_run_at', v_recurring_last_run,
    'unread_notifications_backlog', v_unread_notifications,
    'pending_approvals_backlog', v_pending_approvals,
    'platform_audit_events_count', v_platform_audit_count,
    'checked_at', now()
  );
end;
$$;

-- Lock down execute grants on all platform RPCs cleanly
revoke all on function public.platform_get_overview_metrics() from public, anon;
grant execute on function public.platform_get_overview_metrics() to authenticated;

revoke all on function public.platform_list_workspaces() from public, anon;
grant execute on function public.platform_list_workspaces() to authenticated;

revoke all on function public.platform_list_users() from public, anon;
grant execute on function public.platform_list_users() to authenticated;

revoke all on function public.platform_list_admins() from public, anon;
grant execute on function public.platform_list_admins() to authenticated;

revoke all on function public.platform_set_workspace_status(uuid, text, text) from public, anon;
grant execute on function public.platform_set_workspace_status(uuid, text, text) to authenticated;

revoke all on function public.platform_set_user_status(uuid, text, text) from public, anon;
grant execute on function public.platform_set_user_status(uuid, text, text) to authenticated;

revoke all on function public.platform_grant_admin(text, text) from public, anon;
grant execute on function public.platform_grant_admin(text, text) to authenticated;

revoke all on function public.platform_revoke_admin(uuid, text) from public, anon;
grant execute on function public.platform_revoke_admin(uuid, text) to authenticated;

revoke all on function public.platform_get_system_health() from public, anon;
grant execute on function public.platform_get_system_health() to authenticated;
