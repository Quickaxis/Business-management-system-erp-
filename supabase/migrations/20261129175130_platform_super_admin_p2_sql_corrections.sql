-- Release 3.1: Platform Super Admin P2 SQL Corrections
-- 1. Do not classify missing profiles as 'active' in platform_list_users_page() and platform_list_workspace_members().
--    Return 'missing_profile' when no profile row exists (or account_status is blank) and exclude missing profiles from the 'active' filter.
-- 2. Use bigint for v_offset and offset multiplication in all four pagination RPCs to prevent integer overflow on large p_page values.
-- 3. Preserve existing RPC signatures, Super Admin authorization, RLS isolation, storage attribution, sorting, response shapes, and grants.

-- 1. Paginated Workspaces Directory with Per-Workspace Storage Usage (bigint v_offset)
create or replace function public.platform_list_workspaces_page(
  p_page integer default 1,
  p_page_size integer default 25,
  p_search text default null,
  p_status text default 'all',
  p_type text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_page integer := greatest(coalesce(p_page, 1), 1);
  v_page_size integer := least(greatest(coalesce(p_page_size, 25), 1), 100);
  v_offset bigint;
  v_search text := nullif(trim(coalesce(p_search, '')), '');
  v_pattern text;
  v_status text := case when p_status in ('active', 'suspended') then p_status else 'all' end;
  v_type text := case when p_type in ('company', 'personal') then p_type else 'all' end;
  v_total_count bigint := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  v_offset := ((v_page::bigint - 1) * v_page_size::bigint);
  if v_search is not null then
    v_pattern := '%' || private.escape_ilike_pattern(left(v_search, 80)) || '%';
  end if;

  select count(*)
    into v_total_count
  from public.workspaces w
  left join public.profiles p on p.id = w.owner_user_id
  left join auth.users u on u.id = w.owner_user_id
  where (v_status = 'all' or w.status = v_status)
    and (v_type = 'all' or w.type = v_type)
    and (
      v_pattern is null
      or w.name ilike v_pattern escape '\'
      or coalesce(p.full_name, '') ilike v_pattern escape '\'
      or coalesce(u.email, '') ilike v_pattern escape '\'
      or w.id::text ilike v_pattern escape '\'
    );

  with paged as (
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
      w.created_at,
      w.updated_at
    from public.workspaces w
    left join public.profiles p on p.id = w.owner_user_id
    left join auth.users u on u.id = w.owner_user_id
    where (v_status = 'all' or w.status = v_status)
      and (v_type = 'all' or w.type = v_type)
      and (
        v_pattern is null
        or w.name ilike v_pattern escape '\'
        or coalesce(p.full_name, '') ilike v_pattern escape '\'
        or coalesce(u.email, '') ilike v_pattern escape '\'
        or w.id::text ilike v_pattern escape '\'
      )
    order by w.created_at desc, w.id desc
    limit v_page_size
    offset v_offset
  ),
  member_counts as (
    select wm.workspace_id, count(*)::bigint as member_count
    from public.workspace_members wm
    where wm.workspace_id in (select id from paged)
      and wm.status = 'active'
    group by wm.workspace_id
  ),
  storage_usage as (
    select
      dm.workspace_id,
      count(*)::bigint as document_count,
      coalesce(sum(dm.file_size_bytes), 0)::bigint as storage_bytes
    from public.document_metadata dm
    where dm.workspace_id in (select id from paged)
      and dm.deleted_at is null
    group by dm.workspace_id
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', pg.id,
        'name', pg.name,
        'type', pg.type,
        'business_type', pg.business_type,
        'status', pg.status,
        'suspended_at', pg.suspended_at,
        'suspended_reason', pg.suspended_reason,
        'owner_user_id', pg.owner_user_id,
        'owner_name', pg.owner_name,
        'owner_email', pg.owner_email,
        'member_count', coalesce(mc.member_count, 0),
        'document_count', coalesce(su.document_count, 0),
        'storage_bytes', coalesce(su.storage_bytes, 0),
        'created_at', pg.created_at,
        'updated_at', pg.updated_at
      )
      order by pg.created_at desc, pg.id desc
    ),
    '[]'::jsonb
  )
  into v_items
  from paged pg
  left join member_counts mc on mc.workspace_id = pg.id
  left join storage_usage su on su.workspace_id = pg.id;

  return jsonb_build_object(
    'items', v_items,
    'total_count', v_total_count,
    'page', v_page,
    'page_size', v_page_size,
    'has_more', (v_offset + jsonb_array_length(v_items)::bigint) < v_total_count
  );
end;
$$;

-- 2. Paginated Users Directory (missing_profile handling + bigint v_offset)
create or replace function public.platform_list_users_page(
  p_page integer default 1,
  p_page_size integer default 25,
  p_search text default null,
  p_filter text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_page integer := greatest(coalesce(p_page, 1), 1);
  v_page_size integer := least(greatest(coalesce(p_page_size, 25), 1), 100);
  v_offset bigint;
  v_search text := nullif(trim(coalesce(p_search, '')), '');
  v_pattern text;
  v_filter text := case when p_filter in ('active', 'suspended', 'admins') then p_filter else 'all' end;
  v_total_count bigint := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  v_offset := ((v_page::bigint - 1) * v_page_size::bigint);
  if v_search is not null then
    v_pattern := '%' || private.escape_ilike_pattern(left(v_search, 80)) || '%';
  end if;

  select count(*)
    into v_total_count
  from auth.users u
  left join public.profiles p on p.id = u.id
  where (
    v_filter = 'all'
    or (v_filter = 'active' and p.id is not null and p.account_status = 'active')
    or (v_filter = 'suspended' and p.account_status = 'suspended')
    or (
      v_filter = 'admins'
      and exists (
        select 1
        from public.platform_admins pa
        where pa.user_id = u.id
          and pa.status = 'active'
          and pa.role = 'super_admin'
      )
    )
  )
  and (
    v_pattern is null
    or coalesce(u.email, '') ilike v_pattern escape '\'
    or coalesce(p.full_name, '') ilike v_pattern escape '\'
    or u.id::text ilike v_pattern escape '\'
  );

  with paged as (
    select
      u.id as user_id,
      coalesce(u.email, '') as email,
      coalesce(nullif(trim(p.full_name), ''), split_part(coalesce(u.email, ''), '@', 1), 'User') as full_name,
      case
        when p.id is null then 'missing_profile'
        else coalesce(nullif(trim(p.account_status), ''), 'missing_profile')
      end as account_status,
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
      u.last_sign_in_at
    from auth.users u
    left join public.profiles p on p.id = u.id
    where (
      v_filter = 'all'
      or (v_filter = 'active' and p.id is not null and p.account_status = 'active')
      or (v_filter = 'suspended' and p.account_status = 'suspended')
      or (
        v_filter = 'admins'
        and exists (
          select 1
          from public.platform_admins pa
          where pa.user_id = u.id
            and pa.status = 'active'
            and pa.role = 'super_admin'
        )
      )
    )
    and (
      v_pattern is null
      or coalesce(u.email, '') ilike v_pattern escape '\'
      or coalesce(p.full_name, '') ilike v_pattern escape '\'
      or u.id::text ilike v_pattern escape '\'
    )
    order by u.created_at desc, u.id desc
    limit v_page_size
    offset v_offset
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'user_id', pg.user_id,
        'email', pg.email,
        'full_name', pg.full_name,
        'account_status', pg.account_status,
        'status_reason', pg.status_reason,
        'status_updated_at', pg.status_updated_at,
        'is_platform_admin', pg.is_platform_admin,
        'created_at', pg.created_at,
        'last_sign_in_at', pg.last_sign_in_at,
        'memberships', coalesce(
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
              order by w.created_at asc, w.id asc
            )
            from public.workspace_members wm
            join public.workspaces w on w.id = wm.workspace_id
            where wm.user_id = pg.user_id
          ),
          '[]'::jsonb
        )
      )
      order by pg.created_at desc, pg.user_id desc
    ),
    '[]'::jsonb
  )
  into v_items
  from paged pg;

  return jsonb_build_object(
    'items', v_items,
    'total_count', v_total_count,
    'page', v_page,
    'page_size', v_page_size,
    'has_more', (v_offset + jsonb_array_length(v_items)::bigint) < v_total_count
  );
end;
$$;

-- 3. Paginated Workspace Members Directory (missing_profile handling + bigint v_offset)
create or replace function public.platform_list_workspace_members(
  p_workspace_id uuid,
  p_page integer default 1,
  p_page_size integer default 25
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_page integer := greatest(coalesce(p_page, 1), 1);
  v_page_size integer := least(greatest(coalesce(p_page_size, 25), 1), 100);
  v_offset bigint;
  v_total_count bigint := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  if p_workspace_id is null or not exists (select 1 from public.workspaces where id = p_workspace_id) then
    raise exception 'Workspace not found';
  end if;

  v_offset := ((v_page::bigint - 1) * v_page_size::bigint);

  select count(*)
    into v_total_count
  from public.workspace_members wm
  where wm.workspace_id = p_workspace_id;

  with paged as (
    select
      wm.id,
      wm.user_id,
      coalesce(nullif(trim(p.full_name), ''), split_part(coalesce(u.email, ''), '@', 1), 'User') as full_name,
      coalesce(u.email, '') as email,
      wm.role,
      wm.status as member_status,
      case
        when p.id is null then 'missing_profile'
        else coalesce(nullif(trim(p.account_status), ''), 'missing_profile')
      end as account_status,
      wm.created_at as joined_at,
      (case wm.role when 'owner' then 0 when 'admin' then 1 when 'member' then 2 else 3 end) as role_rank
    from public.workspace_members wm
    left join public.profiles p on p.id = wm.user_id
    left join auth.users u on u.id = wm.user_id
    where wm.workspace_id = p_workspace_id
    order by role_rank asc, wm.created_at asc, wm.id asc
    limit v_page_size
    offset v_offset
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', pg.id,
        'user_id', pg.user_id,
        'full_name', pg.full_name,
        'email', pg.email,
        'role', pg.role,
        'member_status', pg.member_status,
        'account_status', pg.account_status,
        'joined_at', pg.joined_at
      )
      order by pg.role_rank asc, pg.joined_at asc, pg.id asc
    ),
    '[]'::jsonb
  )
  into v_items
  from paged pg;

  return jsonb_build_object(
    'workspace_id', p_workspace_id,
    'items', v_items,
    'total_count', v_total_count,
    'page', v_page,
    'page_size', v_page_size,
    'has_more', (v_offset + jsonb_array_length(v_items)::bigint) < v_total_count
  );
end;
$$;

-- 4. Paginated Platform Audit Logs (bigint v_offset)
create or replace function public.platform_list_audit_logs_page(
  p_page integer default 1,
  p_page_size integer default 25,
  p_search text default null,
  p_target_type text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_page integer := greatest(coalesce(p_page, 1), 1);
  v_page_size integer := least(greatest(coalesce(p_page_size, 25), 1), 100);
  v_offset bigint;
  v_search text := nullif(trim(coalesce(p_search, '')), '');
  v_pattern text;
  v_target_type text := case when p_target_type in ('workspace', 'user', 'platform_admin', 'system') then p_target_type else 'all' end;
  v_total_count bigint := 0;
  v_items jsonb := '[]'::jsonb;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  v_offset := ((v_page::bigint - 1) * v_page_size::bigint);
  if v_search is not null then
    v_pattern := '%' || private.escape_ilike_pattern(left(v_search, 80)) || '%';
  end if;

  select count(*)
    into v_total_count
  from public.platform_audit_logs l
  where (v_target_type = 'all' or l.target_type = v_target_type)
    and (
      v_pattern is null
      or l.actor_name_snapshot ilike v_pattern escape '\'
      or l.action ilike v_pattern escape '\'
      or l.target_label ilike v_pattern escape '\'
      or coalesce(l.reason, '') ilike v_pattern escape '\'
    );

  with paged as (
    select
      l.id,
      l.actor_user_id,
      l.actor_name_snapshot,
      l.action,
      l.target_type,
      l.target_id,
      l.target_label,
      l.reason,
      l.metadata,
      l.created_at
    from public.platform_audit_logs l
    where (v_target_type = 'all' or l.target_type = v_target_type)
      and (
        v_pattern is null
        or l.actor_name_snapshot ilike v_pattern escape '\'
        or l.action ilike v_pattern escape '\'
        or l.target_label ilike v_pattern escape '\'
        or coalesce(l.reason, '') ilike v_pattern escape '\'
      )
    order by l.created_at desc, l.id desc
    limit v_page_size
    offset v_offset
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', pg.id,
        'actor_user_id', pg.actor_user_id,
        'actor_name_snapshot', pg.actor_name_snapshot,
        'action', pg.action,
        'target_type', pg.target_type,
        'target_id', pg.target_id,
        'target_label', pg.target_label,
        'reason', pg.reason,
        'metadata', pg.metadata,
        'created_at', pg.created_at
      )
      order by pg.created_at desc, pg.id desc
    ),
    '[]'::jsonb
  )
  into v_items
  from paged pg;

  return jsonb_build_object(
    'items', v_items,
    'total_count', v_total_count,
    'page', v_page,
    'page_size', v_page_size,
    'has_more', (v_offset + jsonb_array_length(v_items)::bigint) < v_total_count
  );
end;
$$;

-- Grant EXECUTE to authenticated and revoke from PUBLIC and anon; service_role retains its Supabase default EXECUTE grant, and the RPCs enforce private.is_platform_super_admin().
revoke all on function public.platform_list_workspaces_page(integer, integer, text, text, text) from public, anon;
grant execute on function public.platform_list_workspaces_page(integer, integer, text, text, text) to authenticated;

revoke all on function public.platform_list_users_page(integer, integer, text, text) from public, anon;
grant execute on function public.platform_list_users_page(integer, integer, text, text) to authenticated;

revoke all on function public.platform_list_workspace_members(uuid, integer, integer) from public, anon;
grant execute on function public.platform_list_workspace_members(uuid, integer, integer) to authenticated;

revoke all on function public.platform_list_audit_logs_page(integer, integer, text, text) from public, anon;
grant execute on function public.platform_list_audit_logs_page(integer, integer, text, text) to authenticated;
