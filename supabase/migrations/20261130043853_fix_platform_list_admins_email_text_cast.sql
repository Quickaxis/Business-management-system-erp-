-- Fix platform_list_admins() RETURNS TABLE email type mismatch (42804):
-- auth.users.email is character varying(255), so coalesce(u.email, '') must be
-- explicitly cast to text to match RETURNS TABLE (..., email text, ...).
-- Preserves exact signature, SECURITY DEFINER, set search_path = '',
-- private.is_platform_super_admin() guard, sorting, and grants.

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
    coalesce(u.email, '')::text as email,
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

-- Grant EXECUTE to authenticated and revoke from PUBLIC and anon; service_role retains its Supabase default EXECUTE grant, and the RPC enforces private.is_platform_super_admin().
revoke all on function public.platform_list_admins() from public, anon;
grant execute on function public.platform_list_admins() to authenticated;

