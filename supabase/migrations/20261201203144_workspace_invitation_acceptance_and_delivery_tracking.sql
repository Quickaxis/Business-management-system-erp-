-- Phase 3 (Option C): Authenticated Workspace Invitation Acceptance &
-- Persistent Database-Backed Invitation Delivery Tracking

-- ============================================================================
-- PART 1: Authenticated Pending Invitations Listing & Acceptance RPCs
-- ============================================================================
create or replace function public.workspace_list_my_pending_invitations()
returns table (
  member_id uuid,
  workspace_id uuid,
  workspace_name text,
  workspace_type text,
  workspace_status text,
  role text,
  invited_at timestamptz,
  email_confirmed boolean,
  account_status text
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  return query
  select
    wm.id as member_id,
    wm.workspace_id,
    w.name as workspace_name,
    w.type as workspace_type,
    w.status as workspace_status,
    wm.role,
    wm.created_at as invited_at,
    (u.email_confirmed_at is not null) as email_confirmed,
    coalesce(pr.account_status, 'active') as account_status
  from public.workspace_members wm
  join public.workspaces w on w.id = wm.workspace_id
  join auth.users u on u.id = auth.uid()
  left join public.profiles pr on pr.id = auth.uid()
  where wm.user_id = auth.uid()
    and wm.status = 'invited'
  order by wm.created_at desc;
end;
$$;

revoke all on function public.workspace_list_my_pending_invitations() from public, anon;
grant execute on function public.workspace_list_my_pending_invitations() to authenticated;

create or replace function public.workspace_accept_invitation(
  p_workspace_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_email_confirmed_at timestamptz;
  v_account_status text;
  v_ws_name text;
  v_ws_status text;
  v_member_id uuid;
  v_member_role text;
  v_member_status text;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if p_workspace_id is null then
    raise exception 'Workspace identifier is required';
  end if;

  -- Serialize concurrent acceptance and admin membership mutations for this workspace
  perform pg_advisory_xact_lock(
    hashtext('workspace_accept_invitation:' || v_user_id::text || ':' || p_workspace_id::text)
  );
  perform pg_advisory_xact_lock(hashtext('workspace_members:' || p_workspace_id::text));

  select u.email_confirmed_at
    into v_email_confirmed_at
  from auth.users u
  where u.id = v_user_id;

  if v_email_confirmed_at is null then
    raise exception 'Confirm your email address before accepting this workspace invitation';
  end if;

  select coalesce(pr.account_status, 'active')
    into v_account_status
  from public.profiles pr
  where pr.id = v_user_id;

  if v_account_status is distinct from 'active' then
    raise exception 'Your account is suspended and cannot accept workspace invitations';
  end if;

  select w.name, w.status
    into v_ws_name, v_ws_status
  from public.workspaces w
  where w.id = p_workspace_id
  for share;

  if v_ws_name is null then
    raise exception 'Workspace not found';
  end if;

  if v_ws_status <> 'active' then
    raise exception 'Cannot accept invitation because this workspace is suspended';
  end if;

  select wm.id, wm.role, wm.status
    into v_member_id, v_member_role, v_member_status
  from public.workspace_members wm
  where wm.workspace_id = p_workspace_id
    and wm.user_id = v_user_id
  for update;

  if v_member_id is null then
    raise exception 'No invitation found for your account in this workspace';
  end if;

  if v_member_status = 'suspended' then
    raise exception 'Your membership in this workspace is suspended';
  end if;

  -- Idempotent return when already accepted
  if v_member_status = 'active' then
    return jsonb_build_object(
      'accepted', true,
      'already_active', true,
      'workspace_id', p_workspace_id,
      'workspace_name', v_ws_name,
      'role', v_member_role
    );
  end if;

  update public.workspace_members
     set status = 'active'
   where id = v_member_id
     and user_id = v_user_id
     and status = 'invited';

  insert into public.audit_logs (
    workspace_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    summary,
    metadata
  )
  values (
    p_workspace_id,
    v_user_id,
    'invitation_accepted',
    'workspace_member',
    v_member_id,
    'Accepted workspace invitation as ' || v_member_role,
    jsonb_build_object(
      'role', v_member_role,
      'workspace_id', p_workspace_id
    )
  );

  return jsonb_build_object(
    'accepted', true,
    'already_active', false,
    'workspace_id', p_workspace_id,
    'workspace_name', v_ws_name,
    'role', v_member_role
  );
end;
$$;

revoke all on function public.workspace_accept_invitation(uuid) from public, anon;
grant execute on function public.workspace_accept_invitation(uuid) to authenticated;

-- ============================================================================
-- PART 2: Persistent Database-Backed Invitation Delivery Tracking (Private)
-- ============================================================================
create table if not exists private.workspace_invitation_deliveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  target_user_id uuid not null references auth.users(id) on delete cascade,
  support_session_id uuid references private.platform_support_sessions(id) on delete set null,
  normalized_email text not null check (char_length(trim(normalized_email)) between 3 and 320),
  delivery_type text not null check (delivery_type in ('invitation_email', 'sign_in_link')),
  delivery_status text not null check (delivery_status in ('pending', 'sent', 'failed', 'unknown')),
  attempted_at timestamptz not null default now(),
  lease_expires_at timestamptz not null,
  stale_recovered_at timestamptz,
  provider_accepted_at timestamptz,
  requested_by_user_id uuid references auth.users(id) on delete set null,
  provider_error_category text check (
    provider_error_category is null
    or provider_error_category in (
      'rate_limited',
      'already_registered',
      'invalid_recipient',
      'provider_unavailable',
      'delivery_failed',
      'outcome_unknown'
    )
  ),
  is_resend boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists workspace_invitation_deliveries_lookup_idx
  on private.workspace_invitation_deliveries (workspace_id, normalized_email, attempted_at desc);

create unique index if not exists workspace_invitation_deliveries_one_pending_uidx
  on private.workspace_invitation_deliveries (workspace_id, normalized_email)
  where delivery_status = 'pending';

revoke all on table private.workspace_invitation_deliveries from public, anon, authenticated;

create or replace function public.platform_begin_invitation_delivery(
  p_workspace_id uuid,
  p_target_user_id uuid,
  p_email text,
  p_delivery_type text,
  p_is_resend boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_normalized_email text := lower(trim(coalesce(p_email, '')));
  v_session_id uuid;
  v_auth_email text;
  v_ws_name text;
  v_member_role text;
  v_member_status text;
  v_pending_id uuid;
  v_pending_lease_expires_at timestamptz;
  v_pending_user_id uuid;
  v_pending_session_id uuid;
  v_pending_type text;
  v_pending_is_resend boolean;
  v_had_unknown_prior boolean := false;
  v_last_attempt timestamptz;
  v_wait_seconds integer;
  v_delivery_id uuid;
  v_attempted_at timestamptz := clock_timestamp();
  v_lease_expires_at timestamptz := v_attempted_at + interval '120 seconds';
begin
  v_session_id := private.current_support_session_id(p_workspace_id);
  if v_session_id is null then
    raise exception 'An active verified support session is required for invitation delivery';
  end if;

  if v_normalized_email = '' or char_length(v_normalized_email) < 3 then
    raise exception 'Valid email address is required';
  end if;

  if p_delivery_type not in ('invitation_email', 'sign_in_link') then
    raise exception 'Invalid invitation delivery type';
  end if;

  -- Serialize concurrent sends/resends/recoveries for the same workspace and email
  perform pg_advisory_xact_lock(
    hashtext('invitation_delivery:' || p_workspace_id::text || ':' || v_normalized_email)
  );

  -- Revalidate active support session after acquiring lock (never allow expired/revoked session to initiate)
  v_session_id := private.current_support_session_id(p_workspace_id);
  if v_session_id is null then
    raise exception 'Support session expired or revoked while awaiting delivery lock';
  end if;

  -- Enforce Auth identity/email consistency
  select lower(trim(u.email::text))
    into v_auth_email
  from auth.users u
  where u.id = p_target_user_id;

  if v_auth_email is null then
    raise exception 'Target Auth user record not found';
  end if;

  if v_auth_email <> v_normalized_email then
    raise exception 'Target user email does not match the Auth user record';
  end if;

  select wm.role, wm.status
    into v_member_role, v_member_status
  from public.workspace_members wm
  where wm.workspace_id = p_workspace_id
    and wm.user_id = p_target_user_id;

  if v_member_status is null then
    raise exception 'Workspace invitation membership record not found';
  end if;

  if v_member_status = 'active' then
    raise exception 'User is already an active member of this workspace';
  elsif v_member_status = 'suspended' then
    raise exception 'User membership is suspended; reactivate instead of sending an invitation';
  end if;

  -- Check for any pending delivery row under lock; recover stale leased rows to 'unknown'
  select d.id, d.lease_expires_at, d.target_user_id, d.support_session_id, d.delivery_type, d.is_resend
    into v_pending_id, v_pending_lease_expires_at, v_pending_user_id, v_pending_session_id, v_pending_type, v_pending_is_resend
  from private.workspace_invitation_deliveries d
  where d.workspace_id = p_workspace_id
    and d.normalized_email = v_normalized_email
    and d.delivery_status = 'pending'
  for update;

  if v_pending_id is not null then
    if v_pending_lease_expires_at > clock_timestamp() then
      raise exception 'An invitation delivery attempt is already in progress for this email';
    end if;

    -- Lease expired: transition stale pending row to explicit 'unknown' (never 'sent' or 'failed')
    update private.workspace_invitation_deliveries
       set delivery_status = 'unknown',
           stale_recovered_at = clock_timestamp(),
           provider_error_category = 'outcome_unknown'
     where id = v_pending_id
       and delivery_status = 'pending';

    select w.name into v_ws_name from public.workspaces w where w.id = p_workspace_id;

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
      'support_invitation_delivery_unknown',
      'workspace',
      p_workspace_id,
      coalesce(v_ws_name, 'Workspace'),
      'Previous pending invitation delivery exceeded lease and was marked unknown',
      jsonb_build_object(
        'target_user_id', v_pending_user_id,
        'target_email', v_normalized_email,
        'delivery_id', v_pending_id,
        'support_session_id', v_pending_session_id,
        'delivery_type', v_pending_type,
        'error_category', 'outcome_unknown',
        'is_resend', v_pending_is_resend
      )
    );

    v_had_unknown_prior := true;
  else
    select exists (
      select 1
      from private.workspace_invitation_deliveries d
      where d.workspace_id = p_workspace_id
        and d.normalized_email = v_normalized_email
        and d.delivery_status = 'unknown'
    )
    into v_had_unknown_prior;
  end if;

  -- Enforce 60-second cooldown unconditionally for BOTH initial invitations and resends
  select d.attempted_at
    into v_last_attempt
  from private.workspace_invitation_deliveries d
  where d.workspace_id = p_workspace_id
    and d.normalized_email = v_normalized_email
    and d.attempted_at > clock_timestamp() - interval '60 seconds'
  order by d.attempted_at desc
  limit 1;

  if v_last_attempt is not null then
    v_wait_seconds := greatest(
      1,
      ceil(extract(epoch from ((v_last_attempt + interval '60 seconds') - clock_timestamp())))::integer
    );
    raise exception 'Please wait %s seconds before sending another invitation email', v_wait_seconds;
  end if;

  insert into private.workspace_invitation_deliveries (
    workspace_id,
    target_user_id,
    support_session_id,
    normalized_email,
    delivery_type,
    delivery_status,
    attempted_at,
    lease_expires_at,
    requested_by_user_id,
    is_resend
  )
  values (
    p_workspace_id,
    p_target_user_id,
    v_session_id,
    v_normalized_email,
    p_delivery_type,
    'pending',
    v_attempted_at,
    v_lease_expires_at,
    auth.uid(),
    coalesce(p_is_resend, false)
  )
  returning id into v_delivery_id;

  return jsonb_build_object(
    'delivery_id', v_delivery_id,
    'support_session_id', v_session_id,
    'attempted_at', v_attempted_at,
    'lease_expires_at', v_lease_expires_at,
    'previous_outcome_unknown', v_had_unknown_prior,
    'role', v_member_role
  );
end;
$$;

revoke all on function public.platform_begin_invitation_delivery(uuid, uuid, text, text, boolean) from public, anon;
grant execute on function public.platform_begin_invitation_delivery(uuid, uuid, text, text, boolean) to authenticated;

-- Server-only completion RPC (revoked from authenticated clients to prevent client forgery)
drop function if exists public.platform_complete_invitation_delivery(uuid, boolean, text, text);
create or replace function public.platform_complete_invitation_delivery(
  p_delivery_id uuid,
  p_requested_by_user_id uuid,
  p_succeeded boolean,
  p_delivery_type text default null,
  p_error_category text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ws_id uuid;
  v_ws_name text;
  v_email text;
  v_target_user_id uuid;
  v_support_session_id uuid;
  v_requested_by_user_id uuid;
  v_delivery_status text;
  v_is_resend boolean;
  v_initial_type text;
  v_final_type text;
  v_has_valid_reservation boolean := false;
  v_provider_accepted_at timestamptz := case when coalesce(p_succeeded, false) then clock_timestamp() else null end;
  v_safe_category text;
begin
  select
    d.workspace_id,
    d.normalized_email,
    d.target_user_id,
    d.support_session_id,
    d.requested_by_user_id,
    d.delivery_status,
    d.is_resend,
    d.delivery_type
    into
      v_ws_id,
      v_email,
      v_target_user_id,
      v_support_session_id,
      v_requested_by_user_id,
      v_delivery_status,
      v_is_resend,
      v_initial_type
  from private.workspace_invitation_deliveries d
  where d.id = p_delivery_id
  for update;

  if v_ws_id is null then
    raise exception 'Invitation delivery record not found';
  end if;

  if v_delivery_status = 'unknown' then
    raise exception 'Invitation delivery record was already marked unknown after lease expiry';
  end if;

  if v_delivery_status <> 'pending' then
    raise exception 'Invitation delivery record has already been finalized';
  end if;

  if p_requested_by_user_id is null or v_requested_by_user_id is distinct from p_requested_by_user_id then
    raise exception 'Only the initiating administrator may finalize this invitation delivery';
  end if;

  -- Allow finalizing a validly reserved delivery even if the support session expired while in flight
  select w.name
    into v_ws_name
  from public.workspaces w
  where w.id = v_ws_id;

  select exists (
    select 1
    from private.platform_support_sessions s
    where s.id = v_support_session_id
      and s.workspace_id = v_ws_id
      and s.admin_user_id = v_requested_by_user_id
  )
  into v_has_valid_reservation;

  if not v_has_valid_reservation then
    raise exception 'Validly reserved support session record is required to finalize invitation delivery';
  end if;

  -- Prevent arbitrary delivery_type changes
  v_final_type := v_initial_type;
  if p_delivery_type is not null and p_delivery_type is distinct from v_initial_type then
    if v_initial_type = 'invitation_email' and p_delivery_type = 'sign_in_link' then
      v_final_type := 'sign_in_link';
    else
      raise exception 'Invalid delivery type transition';
    end if;
  end if;

  if not coalesce(p_succeeded, false) then
    if p_error_category in (
      'rate_limited',
      'already_registered',
      'invalid_recipient',
      'provider_unavailable',
      'delivery_failed'
    ) then
      v_safe_category := p_error_category;
    else
      v_safe_category := 'delivery_failed';
    end if;
  end if;

  update private.workspace_invitation_deliveries
     set delivery_status = case when coalesce(p_succeeded, false) then 'sent' else 'failed' end,
         provider_accepted_at = v_provider_accepted_at,
         delivery_type = v_final_type,
         provider_error_category = case when coalesce(p_succeeded, false) then null else v_safe_category end
   where id = p_delivery_id
     and delivery_status = 'pending';

  if coalesce(p_succeeded, false) and v_is_resend then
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
      v_requested_by_user_id,
      private.resolve_platform_actor_name(v_requested_by_user_id),
      'support_invitation_resent',
      'workspace',
      v_ws_id,
      coalesce(v_ws_name, 'Workspace'),
      'Resent pending workspace invitation delivery',
      jsonb_build_object(
        'target_user_id', v_target_user_id,
        'target_email', v_email,
        'delivery_id', p_delivery_id,
        'support_session_id', v_support_session_id,
        'delivery_type', v_final_type
      )
    );
  elsif not coalesce(p_succeeded, false) then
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
      v_requested_by_user_id,
      private.resolve_platform_actor_name(v_requested_by_user_id),
      'support_invitation_delivery_failed',
      'workspace',
      v_ws_id,
      coalesce(v_ws_name, 'Workspace'),
      'Invitation delivery failed (' || coalesce(v_safe_category, 'delivery_failed') || ')',
      jsonb_build_object(
        'target_user_id', v_target_user_id,
        'target_email', v_email,
        'delivery_id', p_delivery_id,
        'support_session_id', v_support_session_id,
        'delivery_type', v_final_type,
        'error_category', v_safe_category,
        'is_resend', v_is_resend
      )
    );
  end if;

  return jsonb_build_object(
    'delivery_id', p_delivery_id,
    'support_session_id', v_support_session_id,
    'delivery_status', case when coalesce(p_succeeded, false) then 'sent' else 'failed' end,
    'delivery_type', v_final_type,
    'provider_accepted_at', v_provider_accepted_at
  );
end;
$$;

revoke all on function public.platform_complete_invitation_delivery(uuid, uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.platform_complete_invitation_delivery(uuid, uuid, boolean, text, text) to service_role;

create or replace function public.platform_list_invitation_deliveries(
  p_workspace_id uuid,
  p_email text default null
)
returns table (
  id uuid,
  workspace_id uuid,
  target_user_id uuid,
  support_session_id uuid,
  normalized_email text,
  delivery_type text,
  delivery_status text,
  attempted_at timestamptz,
  lease_expires_at timestamptz,
  stale_recovered_at timestamptz,
  provider_accepted_at timestamptz,
  requested_by_user_id uuid,
  provider_error_category text,
  is_resend boolean
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_filter_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  return query
  select
    d.id,
    d.workspace_id,
    d.target_user_id,
    d.support_session_id,
    d.normalized_email,
    d.delivery_type,
    case
      when d.delivery_status = 'pending' and d.lease_expires_at <= clock_timestamp() then 'unknown'
      else d.delivery_status
    end as delivery_status,
    d.attempted_at,
    d.lease_expires_at,
    d.stale_recovered_at,
    d.provider_accepted_at,
    d.requested_by_user_id,
    d.provider_error_category,
    d.is_resend
  from private.workspace_invitation_deliveries d
  where d.workspace_id = p_workspace_id
    and (v_filter_email is null or d.normalized_email = v_filter_email)
  order by d.attempted_at desc
  limit 50;
end;
$$;

revoke all on function public.platform_list_invitation_deliveries(uuid, text) from public, anon;
grant execute on function public.platform_list_invitation_deliveries(uuid, text) to authenticated;
;
