-- Migration 017: Cloudflare R2 Storage Reliability & Pending Cleanup Queue
-- Compatible with migrations 001-007 and 009-016 (no dependency on excluded 008).

create table if not exists public.r2_cleanup_queue (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  document_id uuid not null unique,
  r2_object_key text not null check (
    char_length(trim(r2_object_key)) >= 16
    and r2_object_key like ('workspaces/' || workspace_id::text || '/%')
    and position('..' in r2_object_key) = 0
  ),
  status text not null default 'pending' check (
    status in ('pending', 'completed', 'failed_permanent')
  ),
  attempt_count integer not null default 1 check (attempt_count >= 1),
  last_error text,
  requested_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists r2_cleanup_queue_status_created_idx
  on public.r2_cleanup_queue (status, created_at asc);

create index if not exists r2_cleanup_queue_workspace_idx
  on public.r2_cleanup_queue (workspace_id, created_at desc);

drop trigger if exists r2_cleanup_queue_set_updated_at on public.r2_cleanup_queue;
create trigger r2_cleanup_queue_set_updated_at
  before update on public.r2_cleanup_queue
  for each row execute function private.set_updated_at();

alter table public.r2_cleanup_queue enable row level security;
revoke all on public.r2_cleanup_queue from public, anon, authenticated;
grant select, insert, update on public.r2_cleanup_queue to authenticated;

drop policy if exists "r2_cleanup_queue_owner_select" on public.r2_cleanup_queue;
create policy "r2_cleanup_queue_owner_select"
  on public.r2_cleanup_queue
  for select
  to authenticated
  using (private.is_workspace_owner(workspace_id));

drop policy if exists "r2_cleanup_queue_owner_insert" on public.r2_cleanup_queue;
create policy "r2_cleanup_queue_owner_insert"
  on public.r2_cleanup_queue
  for insert
  to authenticated
  with check (
    private.is_workspace_owner(workspace_id)
    and (requested_by is null or requested_by = auth.uid())
  );

drop policy if exists "r2_cleanup_queue_owner_update" on public.r2_cleanup_queue;
create policy "r2_cleanup_queue_owner_update"
  on public.r2_cleanup_queue
  for update
  to authenticated
  using (private.is_workspace_owner(workspace_id))
  with check (private.is_workspace_owner(workspace_id));

-- Aggregate-only backlog counter for Platform Super Admin System Health
-- Never returns object keys, file names, or customer document rows.
create or replace function public.platform_get_r2_cleanup_backlog()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_pending_count bigint := 0;
  v_failed_permanent_count bigint := 0;
begin
  if not private.is_platform_super_admin() then
    raise exception 'Platform Super Admin access required';
  end if;

  select
    count(*) filter (where status = 'pending'),
    count(*) filter (where status = 'failed_permanent')
  into v_pending_count, v_failed_permanent_count
  from public.r2_cleanup_queue;

  return jsonb_build_object(
    'pending_count', coalesce(v_pending_count, 0),
    'failed_permanent_count', coalesce(v_failed_permanent_count, 0)
  );
end;
$$;

revoke all on function public.platform_get_r2_cleanup_backlog() from public, anon;
grant execute on function public.platform_get_r2_cleanup_backlog() to authenticated;
