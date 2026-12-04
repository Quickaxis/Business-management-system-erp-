-- Additive Migration: Durable AI Quick Lead Capture Jobs Queue (Hardened)
-- Safe, non-destructive: adds public.lead_capture_jobs, optional lead AI metadata columns,
-- read-only client RLS, and atomic SECURITY DEFINER worker/retry RPCs.
-- Do NOT apply without explicit approval.

create table if not exists public.lead_capture_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  document_id uuid references public.document_metadata(id) on delete set null,
  storage_object_key text not null,
  file_name text not null,
  mime_type text not null,
  file_size_bytes bigint not null check (file_size_bytes > 0),
  duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
  content_hash text not null,
  phone_number text not null check (char_length(trim(phone_number)) between 5 and 30),
  normalized_mobile text not null check (char_length(trim(normalized_mobile)) between 5 and 20),
  status text not null default 'queued'
    check (status in ('queued', 'processing', 'completed', 'failed')),
  retry_count integer not null default 0 check (retry_count >= 0),
  max_attempts integer not null default 3 check (max_attempts >= 1 and max_attempts <= 10),
  next_retry_at timestamptz not null default now(),
  locked_until timestamptz,
  worker_token uuid,
  started_at timestamptz,
  completed_at timestamptz,
  error_category text,
  error_message text,
  lead_id uuid references public.leads(id) on delete set null,
  lead_activity_id uuid references public.lead_activities(id) on delete set null,
  matched_existing_lead boolean not null default false,
  transcript text,
  extracted_payload jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists lead_capture_jobs_unique_activity_idx
  on public.lead_capture_jobs(lead_activity_id)
  where lead_activity_id is not null;

create index if not exists lead_capture_jobs_queue_idx
  on public.lead_capture_jobs(status, next_retry_at, created_at)
  where status in ('queued', 'processing');

create index if not exists lead_capture_jobs_user_ws_idx
  on public.lead_capture_jobs(user_id, workspace_id, created_at desc);

create index if not exists lead_capture_jobs_ws_hash_idx
  on public.lead_capture_jobs(workspace_id, content_hash);

create index if not exists lead_capture_jobs_lead_idx
  on public.lead_capture_jobs(lead_id, created_at desc)
  where lead_id is not null;

drop trigger if exists lead_capture_jobs_set_updated_at on public.lead_capture_jobs;
create trigger lead_capture_jobs_set_updated_at
  before update on public.lead_capture_jobs
  for each row
  execute function private.set_updated_at();

alter table public.lead_capture_jobs enable row level security;

-- Strictly read-only for authenticated clients: clients cannot INSERT, UPDATE, or DELETE
-- any job or worker-managed column directly via PostgREST.
revoke all on public.lead_capture_jobs from public, anon, authenticated;
grant select on public.lead_capture_jobs to authenticated;

drop policy if exists "lead_capture_jobs_select_own" on public.lead_capture_jobs;
drop policy if exists "lead_capture_jobs_insert_own" on public.lead_capture_jobs;
drop policy if exists "lead_capture_jobs_update_own" on public.lead_capture_jobs;

create policy "lead_capture_jobs_select_own"
  on public.lead_capture_jobs
  for select
  to authenticated
  using (
    user_id = auth.uid()
    and private.is_workspace_member(workspace_id)
  );

-- Optional additive links on document_metadata and leads for AI audio playback & insights
alter table public.document_metadata
  add column if not exists lead_id uuid references public.leads(id) on delete set null;

create index if not exists document_metadata_lead_idx
  on public.document_metadata (lead_id)
  where lead_id is not null;

alter table public.leads
  add column if not exists ai_score integer check (ai_score is null or (ai_score >= 0 and ai_score <= 100));

alter table public.leads
  add column if not exists ai_insights jsonb;

-- Controlled retry RPC for authenticated owners of failed jobs (never allows tampering with other fields)
create or replace function public.retry_failed_lead_capture_job(
  p_job_id uuid
)
returns setof public.lead_capture_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  return query
  update public.lead_capture_jobs j
  set
    status = 'queued',
    retry_count = 0,
    next_retry_at = now(),
    locked_until = null,
    worker_token = null,
    completed_at = null,
    error_category = null,
    error_message = null,
    updated_at = now()
  where j.id = p_job_id
    and j.user_id = v_uid
    and private.is_workspace_member(j.workspace_id)
    and j.status = 'failed'
    and j.lead_activity_id is null
  returning j.*;
end;
$$;

revoke all on function public.retry_failed_lead_capture_job(uuid) from public, anon;
grant execute on function public.retry_failed_lead_capture_job(uuid) to authenticated;

-- Durable atomic queue claim using FOR UPDATE SKIP LOCKED + abandoned-job lease recovery
create or replace function public.claim_lead_capture_jobs(
  p_worker_token uuid,
  p_limit integer default 5,
  p_lease_seconds integer default 90
)
returns setof public.lead_capture_jobs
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
    from public.lead_capture_jobs j
    where j.retry_count < j.max_attempts
      and (
        (j.status = 'queued' and j.next_retry_at <= now())
        or (j.status = 'processing' and (j.locked_until is null or j.locked_until < now()))
      )
    order by j.next_retry_at asc, j.created_at asc
    limit v_limit
    for update skip locked
  )
  update public.lead_capture_jobs j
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

revoke all on function public.claim_lead_capture_jobs(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.claim_lead_capture_jobs(uuid, integer, integer) to service_role;

-- Atomic lead deduplication, safe merge, activity creation, and job completion.
-- Prevents stale worker_token writes, concurrent duplicate-phone leads, and duplicate activities.
create or replace function public.complete_lead_capture_job(
  p_job_id uuid,
  p_worker_token uuid,
  p_lead_name text,
  p_interest text,
  p_requirements text,
  p_location text,
  p_budget numeric,
  p_priority text,
  p_next_follow_up_at timestamptz,
  p_notes text,
  p_ai_score integer,
  p_ai_insights jsonb,
  p_transcript text,
  p_activity_summary text,
  p_allow_name_upgrade boolean default false,
  p_allow_interest_fill boolean default false,
  p_allow_location_fill boolean default false,
  p_allow_budget_fill boolean default false,
  p_allow_follow_up_fill boolean default false,
  p_allow_priority_upgrade boolean default false
)
returns table (
  lead_id uuid,
  lead_activity_id uuid,
  matched_existing_lead boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.lead_capture_jobs%rowtype;
  v_existing public.leads%rowtype;
  v_lead_id uuid;
  v_activity_id uuid;
  v_matched boolean := false;
  v_priority_rank integer;
  v_new_rank integer;
begin
  select *
  into v_job
  from public.lead_capture_jobs j
  where j.id = p_job_id
  for update;

  if not found then
    raise exception 'Lead capture job not found';
  end if;

  if v_job.worker_token is distinct from p_worker_token or v_job.status <> 'processing' then
    raise exception 'Stale worker token or job is no longer processing';
  end if;

  if v_job.lead_id is not null and v_job.lead_activity_id is not null then
    update public.lead_capture_jobs
    set
      status = 'completed',
      locked_until = null,
      worker_token = null,
      completed_at = coalesce(completed_at, now()),
      updated_at = now()
    where id = v_job.id;

    return query select v_job.lead_id, v_job.lead_activity_id, v_job.matched_existing_lead;
    return;
  end if;

  -- Serialize same-workspace + same-phone lead lookup/creation across concurrent workers
  perform pg_advisory_xact_lock(
    hashtext(v_job.workspace_id::text || ':' || v_job.normalized_mobile)
  );

  select *
  into v_existing
  from public.leads l
  where l.workspace_id = v_job.workspace_id
    and l.normalized_mobile = v_job.normalized_mobile
  order by l.created_at asc
  limit 1;

  if found then
    v_matched := true;
    v_lead_id := v_existing.id;

    v_priority_rank := case v_existing.priority when 'hot' then 3 when 'warm' then 2 else 1 end;
    v_new_rank := case p_priority when 'hot' then 3 when 'warm' then 2 else 1 end;

    update public.leads l
    set
      lead_name = case
        when p_allow_name_upgrade
          and p_lead_name is not null
          and (
            l.lead_name ~* '^voice lead\b'
            or l.lead_name ~* '^ai lead\b'
            or l.lead_name ~* '^audio lead\b'
            or l.lead_name ~* '^unnamed lead$'
            or l.lead_name ~* '^unknown customer$'
            or l.lead_name ~* '^unknown$'
            or l.lead_name ~ '^[+0-9 ()-]{5,30}$'
          )
        then left(trim(p_lead_name), 120)
        else l.lead_name
      end,
      interest = case
        when p_allow_interest_fill and l.interest is null and p_interest is not null
        then left(trim(p_interest), 160)
        else l.interest
      end,
      location = case
        when p_allow_location_fill and l.location is null and p_location is not null
        then left(trim(p_location), 160)
        else l.location
      end,
      budget = case
        when p_allow_budget_fill and l.budget is null and p_budget is not null
        then p_budget
        else l.budget
      end,
      requirements = case
        when l.requirements is null and p_requirements is not null
        then p_requirements
        else l.requirements
      end,
      next_follow_up_at = case
        when p_allow_follow_up_fill and l.next_follow_up_at is null and p_next_follow_up_at is not null
        then p_next_follow_up_at
        else l.next_follow_up_at
      end,
      priority = case
        when p_allow_priority_upgrade and v_new_rank > v_priority_rank and p_priority in ('hot', 'warm', 'cold')
        then p_priority
        else l.priority
      end,
      ai_score = coalesce(p_ai_score, l.ai_score),
      ai_insights = coalesce(p_ai_insights, l.ai_insights),
      updated_at = now()
    where l.id = v_lead_id;
  else
    insert into public.leads (
      workspace_id,
      lead_name,
      mobile,
      normalized_mobile,
      source,
      interest,
      requirements,
      location,
      budget,
      priority,
      stage,
      next_follow_up_at,
      notes,
      ai_score,
      ai_insights,
      created_by
    )
    values (
      v_job.workspace_id,
      left(coalesce(nullif(trim(p_lead_name), ''), v_job.phone_number), 120),
      v_job.phone_number,
      v_job.normalized_mobile,
      'phone',
      case when p_interest is not null then left(trim(p_interest), 160) else null end,
      p_requirements,
      case when p_location is not null then left(trim(p_location), 160) else null end,
      p_budget,
      case when p_priority in ('hot', 'warm', 'cold') then p_priority else 'warm' end,
      'new',
      p_next_follow_up_at,
      p_notes,
      p_ai_score,
      p_ai_insights,
      v_job.user_id
    )
    returning id into v_lead_id;
  end if;

  if v_job.document_id is not null then
    update public.document_metadata
    set lead_id = v_lead_id
    where id = v_job.document_id
      and workspace_id = v_job.workspace_id;
  end if;

  insert into public.lead_activities (
    workspace_id,
    lead_id,
    activity_type,
    summary,
    actor_user_id
  )
  values (
    v_job.workspace_id,
    v_lead_id,
    'call',
    p_activity_summary,
    v_job.user_id
  )
  returning id into v_activity_id;

  update public.lead_capture_jobs
  set
    status = 'completed',
    lead_id = v_lead_id,
    lead_activity_id = v_activity_id,
    matched_existing_lead = v_matched,
    transcript = p_transcript,
    extracted_payload = p_ai_insights,
    locked_until = null,
    worker_token = null,
    completed_at = now(),
    error_category = null,
    error_message = null,
    updated_at = now()
  where id = v_job.id
    and worker_token = p_worker_token;

  return query select v_lead_id, v_activity_id, v_matched;
end;
$$;

revoke all on function public.complete_lead_capture_job(
  uuid, uuid, text, text, text, text, numeric, text, timestamptz, text,
  integer, jsonb, text, text, boolean, boolean, boolean, boolean, boolean, boolean
) from public, anon, authenticated;
grant execute on function public.complete_lead_capture_job(
  uuid, uuid, text, text, text, text, numeric, text, timestamptz, text,
  integer, jsonb, text, text, boolean, boolean, boolean, boolean, boolean, boolean
) to service_role;
