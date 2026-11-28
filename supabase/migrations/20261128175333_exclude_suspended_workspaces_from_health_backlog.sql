-- Release 2: Platform Super Admin P1 Remediation
-- Exclude suspended workspaces from recurring_due_backlog in public.platform_get_system_health().
-- Preserves exact function signature, return type, SECURITY DEFINER, SET search_path = '',
-- and authenticated-only EXECUTE grants.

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
        count(*) filter (
          where rs.status = 'active'
            and rs.execution_mode = 'auto'
            and rs.next_run_date <= (now() at time zone 'Asia/Kolkata')::date
            and w.status = 'active'
        ),
        max(rs.updated_at) filter (where rs.last_run_date is not null)
      from public.recurring_schedules rs
      join public.workspaces w on w.id = rs.workspace_id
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

revoke all on function public.platform_get_system_health() from public, anon;
grant execute on function public.platform_get_system_health() to authenticated;

