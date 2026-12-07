-- Additive Migration: Two-Stage AI Voice Lead Processing (Stage A STT + Stage B Extraction)
-- Backward-compatible and non-destructive. Do NOT apply without explicit approval.

alter table public.lead_capture_jobs
  add column if not exists processing_stage text not null default 'queued'
    check (processing_stage in ('uploaded', 'queued', 'transcribing', 'extracting', 'completed', 'failed'));

alter table public.lead_capture_jobs
  add column if not exists transcript_provider text;

alter table public.lead_capture_jobs
  add column if not exists transcribed_at timestamptz;

alter table public.lead_capture_jobs
  alter column max_attempts set default 6;

-- Backfill processing_stage safely for existing rows
update public.lead_capture_jobs
set processing_stage = case
  when status = 'completed' then 'completed'
  when status = 'failed' then 'failed'
  when status = 'processing' and transcript is not null and char_length(trim(transcript)) > 0 then 'extracting'
  when status = 'processing' then 'transcribing'
  when status = 'queued' and transcript is not null and char_length(trim(transcript)) > 0 then 'extracting'
  else 'queued'
end
where processing_stage = 'queued'
  and (status <> 'queued' or (transcript is not null and char_length(trim(transcript)) > 0));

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
    processing_stage = case
      when j.transcript is not null and char_length(trim(j.transcript)) > 0 then 'extracting'
      else 'transcribing'
    end,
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

create or replace function public.save_lead_capture_transcript(
  p_job_id uuid,
  p_worker_token uuid,
  p_transcript text,
  p_provider text
)
returns setof public.lead_capture_jobs
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_transcript is null or char_length(trim(p_transcript)) = 0 then
    raise exception 'Transcript cannot be empty';
  end if;

  return query
  update public.lead_capture_jobs j
  set
    transcript = trim(p_transcript),
    transcript_provider = nullif(trim(p_provider), ''),
    transcribed_at = now(),
    processing_stage = 'extracting',
    locked_until = now() + interval '90 seconds',
    updated_at = now()
  where j.id = p_job_id
    and j.worker_token = p_worker_token
    and j.status = 'processing'
  returning j.*;
end;
$$;

revoke all on function public.save_lead_capture_transcript(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.save_lead_capture_transcript(uuid, uuid, text, text) to service_role;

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
    processing_stage = case
      when j.transcript is not null and char_length(trim(j.transcript)) > 0 then 'extracting'
      else 'queued'
    end,
    retry_count = 0,
    max_attempts = greatest(j.max_attempts, 6),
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
