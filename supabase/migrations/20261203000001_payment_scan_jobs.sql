-- Additive Migration: Durable Asynchronous AI Payment Scan Jobs Queue
-- Safe, non-destructive: adds public.payment_scan_jobs, strict RLS, and SKIP LOCKED claim RPC.

create table if not exists public.payment_scan_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  document_id uuid references public.document_metadata(id) on delete set null,
  storage_object_key text not null,
  file_name text not null,
  mime_type text not null,
  file_size_bytes bigint not null check (file_size_bytes > 0),
  content_hash text not null,
  status text not null default 'queued'
    check (status in ('queued', 'processing', 'saved', 'needs_review', 'failed')),
  retry_count integer not null default 0 check (retry_count >= 0),
  max_attempts integer not null default 3 check (max_attempts >= 1 and max_attempts <= 10),
  next_retry_at timestamptz not null default now(),
  locked_until timestamptz,
  worker_token uuid,
  started_at timestamptz,
  completed_at timestamptz,
  error_category text,
  error_message text,
  transaction_id uuid references public.transactions(id) on delete set null,
  duplicate_transaction_id uuid references public.transactions(id) on delete set null,
  extracted_payload jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists payment_scan_jobs_unique_tx_idx
  on public.payment_scan_jobs(transaction_id)
  where transaction_id is not null;

create index if not exists payment_scan_jobs_queue_idx
  on public.payment_scan_jobs(status, next_retry_at, created_at)
  where status in ('queued', 'processing');

create index if not exists payment_scan_jobs_user_ws_idx
  on public.payment_scan_jobs(user_id, workspace_id, created_at desc);

create index if not exists payment_scan_jobs_ws_hash_idx
  on public.payment_scan_jobs(workspace_id, content_hash);

drop trigger if exists payment_scan_jobs_set_updated_at on public.payment_scan_jobs;
create trigger payment_scan_jobs_set_updated_at
  before update on public.payment_scan_jobs
  for each row
  execute function private.set_updated_at();

alter table public.payment_scan_jobs enable row level security;

revoke all on public.payment_scan_jobs from public, anon, authenticated;
grant select, insert, update on public.payment_scan_jobs to authenticated;

drop policy if exists "payment_scan_jobs_select_own" on public.payment_scan_jobs;
create policy "payment_scan_jobs_select_own"
  on public.payment_scan_jobs
  for select
  to authenticated
  using (
    user_id = auth.uid()
    and private.is_workspace_member(workspace_id)
  );

drop policy if exists "payment_scan_jobs_insert_own" on public.payment_scan_jobs;
create policy "payment_scan_jobs_insert_own"
  on public.payment_scan_jobs
  for insert
  to authenticated
  with check (
    user_id = auth.uid()
    and private.is_workspace_member(workspace_id)
  );

drop policy if exists "payment_scan_jobs_update_own" on public.payment_scan_jobs;
create policy "payment_scan_jobs_update_own"
  on public.payment_scan_jobs
  for update
  to authenticated
  using (
    user_id = auth.uid()
    and private.is_workspace_member(workspace_id)
  )
  with check (
    user_id = auth.uid()
    and private.is_workspace_member(workspace_id)
  );

-- Durable atomic queue claim using FOR UPDATE SKIP LOCKED + lease recovery
create or replace function public.claim_payment_scan_jobs(
  p_worker_token uuid,
  p_limit integer default 5,
  p_lease_seconds integer default 90
)
returns setof public.payment_scan_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 5), 25));
  v_lease interval := make_interval(secs => greatest(30, least(coalesce(p_lease_seconds, 90), 300)));
begin
  return query
  with candidates as (
    select j.id
    from public.payment_scan_jobs j
    where j.retry_count < j.max_attempts
      and (
        (j.status = 'queued' and j.next_retry_at <= now())
        or (j.status = 'processing' and (j.locked_until is null or j.locked_until < now()))
      )
    order by j.next_retry_at asc, j.created_at asc
    limit v_limit
    for update skip locked
  )
  update public.payment_scan_jobs j
  set
    status = 'processing',
    worker_token = p_worker_token,
    locked_until = now() + v_lease,
    started_at = coalesce(j.started_at, now()),
    updated_at = now()
  from candidates c
  where j.id = c.id
  returning j.*;
end;
$$;

revoke all on function public.claim_payment_scan_jobs(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.claim_payment_scan_jobs(uuid, integer, integer) to service_role;

-- Retention helper: removes finished scan job metadata older than 90 days (transactions & documents remain intact)
create or replace function public.cleanup_old_payment_scan_jobs(
  p_retain_days integer default 90
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer := 0;
begin
  delete from public.payment_scan_jobs
  where status in ('saved', 'failed')
    and completed_at is not null
    and completed_at < now() - make_interval(days => greatest(7, coalesce(p_retain_days, 90)));
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.cleanup_old_payment_scan_jobs(integer) from public, anon, authenticated;
grant execute on function public.cleanup_old_payment_scan_jobs(integer) to service_role;

