-- Phase 4 Migration 011: Recurring Transactions, Occurrences & Idempotent Execution
-- NOTE: Created locally for review; DO NOT auto-apply without explicit release sign-off.
-- Builds cleanly on migrations 001-010 (requires 009 audit helpers and 010 soft-delete columns on transactions).

-- 1. Recurring Schedules Table
create table if not exists public.recurring_schedules (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid references public.people(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  direction text not null check (direction in ('in', 'out')),
  title text not null check (char_length(trim(title)) between 2 and 200),
  amount numeric(14,2) not null check (amount > 0 and amount <= 1000000000),
  currency text not null default 'INR' check (currency = 'INR'),
  category text not null default 'General' check (char_length(trim(category)) between 1 and 80),
  payment_method text not null default 'upi' check (payment_method in ('upi', 'bank_transfer', 'cash', 'cheque', 'card', 'other')),
  notes text,
  frequency text not null check (frequency in ('daily', 'weekly', 'monthly', 'quarterly', 'yearly', 'custom')),
  custom_interval integer not null default 1 check (custom_interval between 1 and 365),
  custom_unit text not null default 'months' check (custom_unit in ('days', 'weeks', 'months', 'years')),
  execution_mode text not null default 'auto' check (execution_mode in ('auto', 'review')),
  start_date date not null,
  end_date date check (end_date is null or end_date >= start_date),
  anchor_day integer not null check (anchor_day between 1 and 31),
  next_run_date date,
  last_run_date date,
  occurrences_generated integer not null default 0 check (occurrences_generated >= 0),
  status text not null default 'active' check (status in ('active', 'paused', 'completed', 'cancelled')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists recurring_schedules_workspace_status_idx
  on public.recurring_schedules (workspace_id, status, next_run_date);

create index if not exists recurring_schedules_due_scan_idx
  on public.recurring_schedules (status, execution_mode, next_run_date)
  where status = 'active' and next_run_date is not null;

create index if not exists recurring_schedules_person_idx
  on public.recurring_schedules (person_id);

-- 2. Recurring Transaction Occurrences (Database-level idempotency via UNIQUE (schedule_id, occurrence_date))
create table if not exists public.recurring_transaction_occurrences (
  id uuid primary key default gen_random_uuid(),
  schedule_id uuid not null references public.recurring_schedules(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  occurrence_date date not null,
  status text not null check (status in ('generated', 'skipped')),
  transaction_id uuid references public.transactions(id) on delete set null,
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint recurring_occurrences_schedule_date_unique unique (schedule_id, occurrence_date)
);

create index if not exists recurring_occurrences_workspace_date_idx
  on public.recurring_transaction_occurrences (workspace_id, created_at desc);

create index if not exists recurring_occurrences_transaction_idx
  on public.recurring_transaction_occurrences (transaction_id)
  where transaction_id is not null;

-- 3. Optional lineage link on public.transactions
alter table public.transactions
  add column if not exists recurring_schedule_id uuid references public.recurring_schedules(id) on delete set null;

create index if not exists transactions_recurring_schedule_idx
  on public.transactions (recurring_schedule_id, transaction_date desc)
  where recurring_schedule_id is not null;

-- 4. Updated_at & Cross-workspace integrity guards
drop trigger if exists recurring_schedules_set_updated_at on public.recurring_schedules;
create trigger recurring_schedules_set_updated_at
  before update on public.recurring_schedules
  for each row execute function private.set_updated_at();

drop trigger if exists recurring_schedules_guard_refs on public.recurring_schedules;
create trigger recurring_schedules_guard_refs
  before insert or update on public.recurring_schedules
  for each row execute function private.guard_child_workspace_refs();

-- 5. Enable RLS & strict table grants
alter table public.recurring_schedules enable row level security;
alter table public.recurring_transaction_occurrences enable row level security;

revoke all on public.recurring_schedules from public, anon, authenticated;
revoke all on public.recurring_transaction_occurrences from public, anon, authenticated;

grant select, insert, update on public.recurring_schedules to authenticated;
grant select on public.recurring_transaction_occurrences to authenticated;

drop policy if exists "recurring_schedules_select_member" on public.recurring_schedules;
create policy "recurring_schedules_select_member"
  on public.recurring_schedules
  for select
  to authenticated
  using (private.is_workspace_member(workspace_id));

drop policy if exists "recurring_schedules_insert_member" on public.recurring_schedules;
create policy "recurring_schedules_insert_member"
  on public.recurring_schedules
  for insert
  to authenticated
  with check (
    private.is_workspace_member(workspace_id)
    and (created_by is null or created_by = auth.uid())
  );

drop policy if exists "recurring_schedules_update_member" on public.recurring_schedules;
create policy "recurring_schedules_update_member"
  on public.recurring_schedules
  for update
  to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));

drop policy if exists "recurring_occurrences_select_member" on public.recurring_transaction_occurrences;
create policy "recurring_occurrences_select_member"
  on public.recurring_transaction_occurrences
  for select
  to authenticated
  using (private.is_workspace_member(workspace_id));

-- 6. Safe month-end anchored calendar date arithmetic in PostgreSQL
create or replace function private.compute_next_occurrence_date(
  p_anchor_day integer,
  p_current_date date,
  p_frequency text,
  p_custom_interval integer default 1,
  p_custom_unit text default 'months'
)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_months_to_add integer := 0;
  v_days_to_add integer := 0;
  v_target_month_start date;
  v_days_in_month integer;
  v_clamped_day integer;
  v_interval integer := greatest(1, coalesce(p_custom_interval, 1));
begin
  if p_frequency = 'daily' then
    v_days_to_add := 1;
  elsif p_frequency = 'weekly' then
    v_days_to_add := 7;
  elsif p_frequency = 'monthly' then
    v_months_to_add := 1;
  elsif p_frequency = 'quarterly' then
    v_months_to_add := 3;
  elsif p_frequency = 'yearly' then
    v_months_to_add := 12;
  elsif p_frequency = 'custom' then
    if p_custom_unit = 'days' then
      v_days_to_add := v_interval;
    elsif p_custom_unit = 'weeks' then
      v_days_to_add := v_interval * 7;
    elsif p_custom_unit = 'years' then
      v_months_to_add := v_interval * 12;
    else
      v_months_to_add := v_interval;
    end if;
  else
    raise exception 'Unsupported recurrence frequency: %', p_frequency;
  end if;

  if v_days_to_add > 0 then
    return p_current_date + make_interval(days => v_days_to_add);
  end if;

  v_target_month_start := (date_trunc('month', p_current_date)::date + make_interval(months => v_months_to_add))::date;
  v_days_in_month := extract(day from ((v_target_month_start + interval '1 month') - interval '1 day'))::integer;
  v_clamped_day := least(greatest(1, coalesce(p_anchor_day, extract(day from p_current_date)::integer)), v_days_in_month);
  return v_target_month_start + (v_clamped_day - 1);
end;
$$;

-- 7. Atomic, idempotent execution engine for a single occurrence (generate or skip)
create or replace function private.execute_recurring_occurrence(
  p_schedule_id uuid,
  p_operation text,
  p_actor_user_id uuid default null,
  p_as_of_date date default ((now() at time zone 'Asia/Kolkata')::date)
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sched public.recurring_schedules;
  v_occ_date date;
  v_next_date date;
  v_next_status text;
  v_occ_id uuid;
  v_tx_id uuid;
  v_actor_name text;
begin
  if p_operation not in ('generate', 'skip') then
    raise exception 'Invalid recurring schedule operation: %', p_operation;
  end if;

  select *
    into v_sched
  from public.recurring_schedules
  where id = p_schedule_id
  for update;

  if not found then
    return jsonb_build_object('status', 'not_found', 'message', 'Schedule not found.');
  end if;

  if v_sched.status <> 'active' then
    return jsonb_build_object(
      'status', 'inactive',
      'schedule_status', v_sched.status,
      'message', 'Only active schedules can generate or skip occurrences.'
    );
  end if;

  v_occ_date := v_sched.next_run_date;
  if v_occ_date is null then
    return jsonb_build_object('status', 'completed', 'message', 'No upcoming occurrence remains.');
  end if;

  if v_sched.end_date is not null and v_occ_date > v_sched.end_date then
    update public.recurring_schedules
    set status = 'completed', next_run_date = null
    where id = v_sched.id;

    return jsonb_build_object('status', 'completed', 'message', 'Schedule has reached its end date.');
  end if;

  -- Prevent premature generation of future occurrences
  if p_operation = 'generate' and v_occ_date > p_as_of_date then
    return jsonb_build_object(
      'status', 'not_due',
      'next_run_date', v_occ_date,
      'message', 'Next occurrence is not due yet.'
    );
  end if;

  v_actor_name := private.resolve_audit_actor_name(p_actor_user_id);

  -- Claim (schedule_id, occurrence_date) idempotently
  insert into public.recurring_transaction_occurrences (
    schedule_id,
    workspace_id,
    occurrence_date,
    status,
    actor_user_id
  )
  values (
    v_sched.id,
    v_sched.workspace_id,
    v_occ_date,
    case when p_operation = 'generate' then 'generated' else 'skipped' end,
    p_actor_user_id
  )
  on conflict (schedule_id, occurrence_date) do nothing
  returning id into v_occ_id;

  if v_occ_id is null then
    v_next_date := private.compute_next_occurrence_date(
      v_sched.anchor_day,
      v_occ_date,
      v_sched.frequency,
      v_sched.custom_interval,
      v_sched.custom_unit
    );
    if v_sched.end_date is not null and v_next_date > v_sched.end_date then
      v_next_status := 'completed';
      v_next_date := null;
    else
      v_next_status := 'active';
    end if;

    perform set_config('business_os.advancing_recurring_schedule', 'on', true);
    update public.recurring_schedules
    set next_run_date = v_next_date,
        status = v_next_status
    where id = v_sched.id
      and next_run_date = v_occ_date;
    perform set_config('business_os.advancing_recurring_schedule', 'off', true);

    return jsonb_build_object(
      'status', 'duplicate_skipped',
      'occurrence_date', v_occ_date,
      'message', 'This occurrence has already been processed.'
    );
  end if;

  perform set_config('business_os.advancing_recurring_schedule', 'on', true);

  if p_operation = 'generate' then
    insert into public.transactions (
      workspace_id,
      person_id,
      project_id,
      direction,
      amount,
      currency,
      transaction_date,
      purpose,
      category,
      payment_method,
      status,
      notes,
      recurring_schedule_id,
      created_by
    )
    values (
      v_sched.workspace_id,
      v_sched.person_id,
      v_sched.project_id,
      v_sched.direction,
      v_sched.amount,
      v_sched.currency,
      ((v_occ_date::text || 'T12:00:00+05:30')::timestamptz),
      v_sched.title,
      v_sched.category,
      v_sched.payment_method,
      'recorded',
      v_sched.notes,
      v_sched.id,
      coalesce(p_actor_user_id, v_sched.created_by)
    )
    returning id into v_tx_id;

    update public.recurring_transaction_occurrences
    set transaction_id = v_tx_id
    where id = v_occ_id;
  end if;

  v_next_date := private.compute_next_occurrence_date(
    v_sched.anchor_day,
    v_occ_date,
    v_sched.frequency,
    v_sched.custom_interval,
    v_sched.custom_unit
  );

  if v_sched.end_date is not null and v_next_date > v_sched.end_date then
    v_next_status := 'completed';
    v_next_date := null;
  else
    v_next_status := 'active';
  end if;

  update public.recurring_schedules
  set
    next_run_date = v_next_date,
    last_run_date = case when p_operation = 'generate' then v_occ_date else last_run_date end,
    occurrences_generated = case when p_operation = 'generate' then occurrences_generated + 1 else occurrences_generated end,
    status = v_next_status
  where id = v_sched.id;

  perform set_config('business_os.advancing_recurring_schedule', 'off', true);

  insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    v_sched.workspace_id,
    p_actor_user_id,
    case when p_operation = 'generate' then 'recurring_schedules.occurrence_generated' else 'recurring_schedules.occurrence_skipped' end,
    'recurring_schedules',
    v_sched.id,
    jsonb_strip_nulls(
      jsonb_build_object(
        'actor_name', v_actor_name,
        'entity_name', v_sched.title,
        'direction', v_sched.direction,
        'amount', v_sched.amount,
        'occurrence_date', v_occ_date,
        'next_run_date', v_next_date,
        'transaction_id', v_tx_id,
        'source', case when p_actor_user_id is null then 'cron' else 'server_rpc' end
      )
    )
  );

  return jsonb_build_object(
    'status', 'ok',
    'operation', p_operation,
    'occurrence_date', v_occ_date,
    'next_run_date', v_next_date,
    'next_status', v_next_status,
    'transaction_id', v_tx_id
  );
exception
  when others then
    perform set_config('business_os.advancing_recurring_schedule', 'off', true);
    raise;
end;
$$;

-- 8. Authenticated RPC entrypoint enforcing workspace membership
create or replace function public.trigger_recurring_schedule_occurrence(
  p_schedule_id uuid,
  p_operation text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ws_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select workspace_id into v_ws_id
  from public.recurring_schedules
  where id = p_schedule_id;

  if v_ws_id is null or not private.is_workspace_member(v_ws_id) then
    raise exception 'You are not authorized to access this recurring schedule';
  end if;

  return private.execute_recurring_occurrence(
    p_schedule_id,
    p_operation,
    auth.uid(),
    ((now() at time zone 'Asia/Kolkata')::date)
  );
end;
$$;

-- 9. Cron / Scheduler batch processor (processes strictly 'auto' active due schedules, max 1 occurrence per call or catches up safely)
create or replace function private.process_due_auto_recurring_schedules(
  p_as_of_date date default ((now() at time zone 'Asia/Kolkata')::date),
  p_workspace_ids uuid[] default null,
  p_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rec record;
  v_res jsonb;
  v_generated integer := 0;
  v_skipped integer := 0;
begin
  for v_rec in
    select id
    from public.recurring_schedules
    where status = 'active'
      and execution_mode = 'auto'
      and next_run_date is not null
      and next_run_date <= p_as_of_date
      and (p_workspace_ids is null or workspace_id = any(p_workspace_ids))
    order by next_run_date asc
    limit greatest(1, least(250, p_limit))
  loop
    begin
      v_res := private.execute_recurring_occurrence(v_rec.id, 'generate', null, p_as_of_date);
      if v_res ->> 'status' = 'ok' then
        v_generated := v_generated + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    exception
      when others then
        perform set_config('business_os.advancing_recurring_schedule', 'off', true);
        v_skipped := v_skipped + 1;
    end;
  end loop;

  return jsonb_build_object('generated', v_generated, 'skipped', v_skipped);
end;
$$;

-- User-triggered catchup RPC strictly scoped to caller's authorized workspaces
create or replace function public.process_my_due_auto_recurring_schedules(
  p_workspace_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_authorized_ws uuid[];
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select coalesce(array_agg(ws_id), array[]::uuid[])
    into v_authorized_ws
  from unnest(coalesce(p_workspace_ids, array[]::uuid[])) as ws_id
  where private.is_workspace_member(ws_id);

  return private.process_due_auto_recurring_schedules(
    ((now() at time zone 'Asia/Kolkata')::date),
    v_authorized_ws,
    50
  );
end;
$$;

-- 10. Recurring Schedules Lifecycle Audit Trigger
create or replace function private.handle_recurring_schedule_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved_actor uuid;
  actor_label text;
  action_name text;
  diff_items jsonb := '[]'::jsonb;
  key_name text;
  track_keys text[] := array[
    'title', 'direction', 'amount', 'category', 'payment_method',
    'frequency', 'custom_interval', 'custom_unit', 'execution_mode',
    'start_date', 'end_date', 'next_run_date', 'notes'
  ];
  old_json jsonb;
  new_json jsonb;
begin
  -- Skip redundant audit when internal RPC just recorded occurrence_generated / occurrence_skipped
  if tg_op = 'UPDATE' and coalesce(current_setting('business_os.advancing_recurring_schedule', true), '') = 'on' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    resolved_actor := coalesce(auth.uid(), new.created_by);
    actor_label := private.resolve_audit_actor_name(resolved_actor);

    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      new.workspace_id,
      resolved_actor,
      'recurring_schedules.created',
      'recurring_schedules',
      new.id,
      jsonb_strip_nulls(
        jsonb_build_object(
          'actor_name', actor_label,
          'entity_name', new.title,
          'direction', new.direction,
          'amount', new.amount,
          'frequency', new.frequency,
          'execution_mode', new.execution_mode,
          'next_run_date', new.next_run_date,
          'source', 'db_trigger'
        )
      )
    );
    return new;
  elsif tg_op = 'UPDATE' then
    resolved_actor := auth.uid();
    actor_label := private.resolve_audit_actor_name(resolved_actor);

    if old.status is distinct from new.status then
      action_name := case new.status
        when 'paused' then 'recurring_schedules.paused'
        when 'active' then case when old.status = 'paused' then 'recurring_schedules.resumed' else 'recurring_schedules.updated' end
        when 'cancelled' then 'recurring_schedules.cancelled'
        when 'completed' then 'recurring_schedules.completed'
        else 'recurring_schedules.updated'
      end;

      insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
      values (
        new.workspace_id,
        resolved_actor,
        action_name,
        'recurring_schedules',
        new.id,
        jsonb_strip_nulls(
          jsonb_build_object(
            'actor_name', actor_label,
            'entity_name', new.title,
            'previous_status', old.status,
            'new_status', new.status,
            'source', 'db_trigger'
          )
        )
      );
      return new;
    end if;

    old_json := to_jsonb(old);
    new_json := to_jsonb(new);

    foreach key_name in array track_keys loop
      if (old_json -> key_name) is distinct from (new_json -> key_name) then
        diff_items := diff_items || jsonb_build_array(
          jsonb_build_object(
            'field', key_name,
            'label', initcap(replace(key_name, '_', ' ')),
            'previous', private.mask_audit_field_value(key_name, old_json -> key_name),
            'next', private.mask_audit_field_value(key_name, new_json -> key_name)
          )
        );
      end if;
    end loop;

    if jsonb_array_length(diff_items) > 0 then
      insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
      values (
        new.workspace_id,
        resolved_actor,
        'recurring_schedules.updated',
        'recurring_schedules',
        new.id,
        jsonb_strip_nulls(
          jsonb_build_object(
            'actor_name', actor_label,
            'entity_name', new.title,
            'changes', diff_items,
            'source', 'db_trigger'
          )
        )
      );
    end if;

    return new;
  end if;

  return null;
end;
$$;

drop trigger if exists recurring_schedules_audit_change on public.recurring_schedules;
create trigger recurring_schedules_audit_change
  after insert or update on public.recurring_schedules
  for each row execute function private.handle_recurring_schedule_audit();

-- Lock down internal functions vs user-callable RPCs
revoke all on function private.compute_next_occurrence_date(integer, date, text, integer, text) from public, anon, authenticated;
revoke all on function private.execute_recurring_occurrence(uuid, text, uuid, date) from public, anon, authenticated;
revoke all on function private.process_due_auto_recurring_schedules(date, uuid[], integer) from public, anon, authenticated;
revoke all on function private.handle_recurring_schedule_audit() from public, anon, authenticated;

revoke all on function public.trigger_recurring_schedule_occurrence(uuid, text) from public, anon;
grant execute on function public.trigger_recurring_schedule_occurrence(uuid, text) to authenticated;

revoke all on function public.process_my_due_auto_recurring_schedules(uuid[]) from public, anon;
grant execute on function public.process_my_due_auto_recurring_schedules(uuid[]) to authenticated;

-- 11. Unattended scheduler entrypoint strictly restricted to service_role
create or replace function public.run_scheduled_recurring_cron(
  p_limit integer default 100
)
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.process_due_auto_recurring_schedules(
    ((now() at time zone 'Asia/Kolkata')::date),
    null,
    greatest(1, least(250, coalesce(p_limit, 100)))
  );
$$;

revoke all on function public.run_scheduled_recurring_cron(integer) from public, anon, authenticated;
grant execute on function public.run_scheduled_recurring_cron(integer) to service_role;
