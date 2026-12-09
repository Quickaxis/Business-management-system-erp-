-- Operational Multi-Tenant Super Admin Queries
-- Additive RPCs preserving existing signatures, SECURITY DEFINER, search_path = '',
-- private.is_platform_super_admin() authorization, and RLS isolation.

-- 1. Enrich platform_list_workspaces_page with total_member_count & active_member_count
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
    select
      wm.workspace_id,
      count(*)::bigint as total_member_count,
      count(*) filter (where wm.status = 'active')::bigint as active_member_count
    from public.workspace_members wm
    where wm.workspace_id in (select id from paged)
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
        'member_count', coalesce(mc.active_member_count, 0),
        'total_member_count', coalesce(mc.total_member_count, 0),
        'active_member_count', coalesce(mc.active_member_count, 0),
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

-- 2. Operational Users Directory with multi-filter, workspace/role filter, and sorting
create or replace function public.platform_list_users_operational_page(
  p_page integer default 1,
  p_page_size integer default 25,
  p_search text default null,
  p_account_status text default 'all',
  p_platform_access text default 'all',
  p_workspace_id uuid default null,
  p_workspace_role text default 'all',
  p_sort_by text default 'created_at',
  p_sort_dir text default 'desc'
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
  v_account_status text := case when p_account_status in ('active', 'suspended', 'missing_profile') then p_account_status else 'all' end;
  v_platform_access text := case when p_platform_access in ('super_admin', 'standard') then p_platform_access else 'all' end;
  v_workspace_role text := case when p_workspace_role in ('owner', 'admin', 'member', 'viewer') then p_workspace_role else 'all' end;
  v_sort_by text := case when p_sort_by in ('full_name', 'last_sign_in_at', 'created_at') then p_sort_by else 'created_at' end;
  v_sort_dir text := case when lower(coalesce(p_sort_dir, 'desc')) = 'asc' then 'asc' else 'desc' end;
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
    v_account_status = 'all'
    or (v_account_status = 'active' and p.id is not null and p.account_status = 'active')
    or (v_account_status = 'suspended' and p.account_status = 'suspended')
    or (v_account_status = 'missing_profile' and (p.id is null or nullif(trim(coalesce(p.account_status, '')), '') is null))
  )
  and (
    v_platform_access = 'all'
    or (
      v_platform_access = 'super_admin'
      and exists (
        select 1 from public.platform_admins pa
        where pa.user_id = u.id and pa.status = 'active' and pa.role = 'super_admin'
      )
    )
    or (
      v_platform_access = 'standard'
      and not exists (
        select 1 from public.platform_admins pa
        where pa.user_id = u.id and pa.status = 'active' and pa.role = 'super_admin'
      )
    )
  )
  and (
    p_workspace_id is null
    or exists (
      select 1 from public.workspace_members wm
      where wm.user_id = u.id
        and wm.workspace_id = p_workspace_id
        and (v_workspace_role = 'all' or wm.role = v_workspace_role)
    )
  )
  and (
    p_workspace_id is not null
    or v_workspace_role = 'all'
    or exists (
      select 1 from public.workspace_members wm
      where wm.user_id = u.id and wm.role = v_workspace_role
    )
  )
  and (
    v_pattern is null
    or coalesce(u.email, '') ilike v_pattern escape '\'
    or coalesce(p.full_name, '') ilike v_pattern escape '\'
    or u.id::text ilike v_pattern escape '\'
  );

  with base as (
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
      v_account_status = 'all'
      or (v_account_status = 'active' and p.id is not null and p.account_status = 'active')
      or (v_account_status = 'suspended' and p.account_status = 'suspended')
      or (v_account_status = 'missing_profile' and (p.id is null or nullif(trim(coalesce(p.account_status, '')), '') is null))
    )
    and (
      v_platform_access = 'all'
      or (
        v_platform_access = 'super_admin'
        and exists (
          select 1 from public.platform_admins pa
          where pa.user_id = u.id and pa.status = 'active' and pa.role = 'super_admin'
        )
      )
      or (
        v_platform_access = 'standard'
        and not exists (
          select 1 from public.platform_admins pa
          where pa.user_id = u.id and pa.status = 'active' and pa.role = 'super_admin'
        )
      )
    )
    and (
      p_workspace_id is null
      or exists (
        select 1 from public.workspace_members wm
        where wm.user_id = u.id
          and wm.workspace_id = p_workspace_id
          and (v_workspace_role = 'all' or wm.role = v_workspace_role)
      )
    )
    and (
      p_workspace_id is not null
      or v_workspace_role = 'all'
      or exists (
        select 1 from public.workspace_members wm
        where wm.user_id = u.id and wm.role = v_workspace_role
      )
    )
    and (
      v_pattern is null
      or coalesce(u.email, '') ilike v_pattern escape '\'
      or coalesce(p.full_name, '') ilike v_pattern escape '\'
      or u.id::text ilike v_pattern escape '\'
    )
  ),
  paged as (
    select
      b.*,
      row_number() over (
        order by
          case when v_sort_by = 'full_name' and v_sort_dir = 'asc' then lower(b.full_name) end asc nulls last,
          case when v_sort_by = 'full_name' and v_sort_dir = 'desc' then lower(b.full_name) end desc nulls last,
          case when v_sort_by = 'last_sign_in_at' and v_sort_dir = 'asc' then b.last_sign_in_at end asc nulls last,
          case when v_sort_by = 'last_sign_in_at' and v_sort_dir = 'desc' then b.last_sign_in_at end desc nulls last,
          case when v_sort_by = 'created_at' and v_sort_dir = 'asc' then b.created_at end asc,
          case when v_sort_by = 'created_at' and v_sort_dir = 'desc' then b.created_at end desc,
          b.user_id desc
      ) as sort_idx
    from base b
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
                'memberStatus', wm.status,
                'joinedAt', wm.created_at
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
      order by pg.sort_idx asc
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

-- 3. Single User Detail RPC
create or replace function public.platform_get_user_detail(
  p_user_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_res jsonb;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  if p_user_id is null then
    raise exception 'User identifier is required';
  end if;

  select jsonb_build_object(
    'user_id', u.id,
    'email', coalesce(u.email, ''),
    'full_name', coalesce(nullif(trim(p.full_name), ''), split_part(coalesce(u.email, ''), '@', 1), 'User'),
    'account_status', case
      when p.id is null then 'missing_profile'
      else coalesce(nullif(trim(p.account_status), ''), 'missing_profile')
    end,
    'status_reason', p.status_reason,
    'status_updated_at', p.status_updated_at,
    'is_platform_admin', exists (
      select 1 from public.platform_admins pa
      where pa.user_id = u.id and pa.status = 'active' and pa.role = 'super_admin'
    ),
    'email_confirmed_at', u.email_confirmed_at,
    'created_at', u.created_at,
    'last_sign_in_at', u.last_sign_in_at,
    'memberships', coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'workspaceId', w.id,
            'workspaceName', w.name,
            'workspaceType', w.type,
            'workspaceStatus', w.status,
            'role', wm.role,
            'memberStatus', wm.status,
            'joinedAt', wm.created_at
          )
          order by wm.created_at desc, w.id asc
        )
        from public.workspace_members wm
        join public.workspaces w on w.id = wm.workspace_id
        where wm.user_id = u.id
      ),
      '[]'::jsonb
    )
  )
  into v_res
  from auth.users u
  left join public.profiles p on p.id = u.id
  where u.id = p_user_id;

  if v_res is null then
    raise exception 'User not found';
  end if;

  return v_res;
end;
$$;

-- 4. Workspace Detail RPC + Filtered Workspace Members RPC
create or replace function public.platform_get_workspace_detail(
  p_workspace_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_res jsonb;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  if p_workspace_id is null then
    raise exception 'Workspace identifier is required';
  end if;

  select jsonb_build_object(
    'id', w.id,
    'name', w.name,
    'type', w.type,
    'business_type', w.business_type,
    'status', w.status,
    'suspended_at', w.suspended_at,
    'suspended_reason', w.suspended_reason,
    'owner_user_id', w.owner_user_id,
    'owner_name', coalesce(nullif(trim(p.full_name), ''), split_part(coalesce(u.email, ''), '@', 1), 'Owner'),
    'owner_email', coalesce(u.email, ''),
    'total_member_count', (select count(*)::bigint from public.workspace_members wm where wm.workspace_id = w.id),
    'active_member_count', (select count(*)::bigint from public.workspace_members wm where wm.workspace_id = w.id and wm.status = 'active'),
    'invited_member_count', (select count(*)::bigint from public.workspace_members wm where wm.workspace_id = w.id and wm.status = 'invited'),
    'suspended_member_count', (select count(*)::bigint from public.workspace_members wm where wm.workspace_id = w.id and wm.status = 'suspended'),
    'document_count', (select count(*)::bigint from public.document_metadata dm where dm.workspace_id = w.id and dm.deleted_at is null),
    'storage_bytes', (select coalesce(sum(dm.file_size_bytes), 0)::bigint from public.document_metadata dm where dm.workspace_id = w.id and dm.deleted_at is null),
    'created_at', w.created_at,
    'updated_at', w.updated_at
  )
  into v_res
  from public.workspaces w
  left join public.profiles p on p.id = w.owner_user_id
  left join auth.users u on u.id = w.owner_user_id
  where w.id = p_workspace_id;

  if v_res is null then
    raise exception 'Workspace not found';
  end if;

  return v_res;
end;
$$;

create or replace function public.platform_list_workspace_members_filtered(
  p_workspace_id uuid,
  p_page integer default 1,
  p_page_size integer default 25,
  p_search text default null,
  p_role text default 'all',
  p_status text default 'all'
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
  v_role text := case when p_role in ('owner', 'admin', 'member', 'viewer') then p_role else 'all' end;
  v_status text := case when p_status in ('active', 'invited', 'suspended') then p_status else 'all' end;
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
  if v_search is not null then
    v_pattern := '%' || private.escape_ilike_pattern(left(v_search, 80)) || '%';
  end if;

  select count(*)
    into v_total_count
  from public.workspace_members wm
  left join public.profiles p on p.id = wm.user_id
  left join auth.users u on u.id = wm.user_id
  where wm.workspace_id = p_workspace_id
    and (v_role = 'all' or wm.role = v_role)
    and (v_status = 'all' or wm.status = v_status)
    and (
      v_pattern is null
      or coalesce(u.email, '') ilike v_pattern escape '\'
      or coalesce(p.full_name, '') ilike v_pattern escape '\'
      or wm.user_id::text ilike v_pattern escape '\'
    );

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
      and (v_role = 'all' or wm.role = v_role)
      and (v_status = 'all' or wm.status = v_status)
      and (
        v_pattern is null
        or coalesce(u.email, '') ilike v_pattern escape '\'
        or coalesce(p.full_name, '') ilike v_pattern escape '\'
        or wm.user_id::text ilike v_pattern escape '\'
      )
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

-- 5. Filtered Platform Audit Logs (actor, target, action, date range, workspace)
create or replace function public.platform_list_audit_logs_filtered(
  p_page integer default 1,
  p_page_size integer default 25,
  p_search text default null,
  p_target_type text default 'all',
  p_action text default null,
  p_actor_search text default null,
  p_workspace_id uuid default null,
  p_from_date date default null,
  p_to_date date default null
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
  v_action text := nullif(trim(coalesce(p_action, '')), '');
  v_actor_search text := nullif(trim(coalesce(p_actor_search, '')), '');
  v_actor_pattern text;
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
  if v_actor_search is not null then
    v_actor_pattern := '%' || private.escape_ilike_pattern(left(v_actor_search, 80)) || '%';
  end if;

  select count(*)
    into v_total_count
  from public.platform_audit_logs l
  where (v_target_type = 'all' or l.target_type = v_target_type)
    and (v_action is null or l.action = v_action)
    and (
      v_actor_pattern is null
      or l.actor_name_snapshot ilike v_actor_pattern escape '\'
      or coalesce(l.actor_user_id::text, '') ilike v_actor_pattern escape '\'
    )
    and (
      p_workspace_id is null
      or (l.target_type = 'workspace' and l.target_id = p_workspace_id)
    )
    and (p_from_date is null or (l.created_at at time zone 'Asia/Kolkata')::date >= p_from_date)
    and (p_to_date is null or (l.created_at at time zone 'Asia/Kolkata')::date <= p_to_date)
    and (
      v_pattern is null
      or l.actor_name_snapshot ilike v_pattern escape '\'
      or l.action ilike v_pattern escape '\'
      or l.target_label ilike v_pattern escape '\'
      or coalesce(l.target_id::text, '') ilike v_pattern escape '\'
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
      and (v_action is null or l.action = v_action)
      and (
        v_actor_pattern is null
        or l.actor_name_snapshot ilike v_actor_pattern escape '\'
        or coalesce(l.actor_user_id::text, '') ilike v_actor_pattern escape '\'
      )
      and (
        p_workspace_id is null
        or (l.target_type = 'workspace' and l.target_id = p_workspace_id)
      )
      and (p_from_date is null or (l.created_at at time zone 'Asia/Kolkata')::date >= p_from_date)
      and (p_to_date is null or (l.created_at at time zone 'Asia/Kolkata')::date <= p_to_date)
      and (
        v_pattern is null
        or l.actor_name_snapshot ilike v_pattern escape '\'
        or l.action ilike v_pattern escape '\'
        or l.target_label ilike v_pattern escape '\'
        or coalesce(l.target_id::text, '') ilike v_pattern escape '\'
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

revoke all on function public.platform_list_users_operational_page(integer, integer, text, text, text, uuid, text, text, text) from public, anon;
grant execute on function public.platform_list_users_operational_page(integer, integer, text, text, text, uuid, text, text, text) to authenticated;

revoke all on function public.platform_get_user_detail(uuid) from public, anon;
grant execute on function public.platform_get_user_detail(uuid) to authenticated;

revoke all on function public.platform_get_workspace_detail(uuid) from public, anon;
grant execute on function public.platform_get_workspace_detail(uuid) to authenticated;

revoke all on function public.platform_list_workspace_members_filtered(uuid, integer, integer, text, text, text) from public, anon;
grant execute on function public.platform_list_workspace_members_filtered(uuid, integer, integer, text, text, text) to authenticated;

revoke all on function public.platform_list_audit_logs_filtered(integer, integer, text, text, text, text, uuid, date, date) from public, anon;
grant execute on function public.platform_list_audit_logs_filtered(integer, integer, text, text, text, text, uuid, date, date) to authenticated;

;
