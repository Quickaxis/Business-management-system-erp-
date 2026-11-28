-- Phase 6 Migration 019: Enforce Workspace & Account Suspension in Cron / Scheduler RPCs
-- NOTE: Created locally for pre-release review; DO NOT auto-apply without explicit deployment authorization.
-- Builds cleanly on migrations 011, 012, 014, 016 (no dependency on excluded migration 008).
-- Backward-compatible: preserves all RPC signatures, existing row-locking, and unique idempotency constraints.

-- 1. Enforce active workspace check inside private.execute_recurring_occurrence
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
  v_ws_status text;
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

  if p_actor_user_id is not null and exists (
    select 1
    from public.profiles p
    where p.id = p_actor_user_id
      and coalesce(p.account_status, 'active') = 'suspended'
  ) then
    return jsonb_build_object(
      'status', 'account_suspended',
      'message', 'User account is suspended; recurring execution is blocked.'
    );
  end if;

  select *
    into v_sched
  from public.recurring_schedules
  where id = p_schedule_id
  for update;

  if not found then
    return jsonb_build_object('status', 'not_found', 'message', 'Schedule not found.');
  end if;

  select coalesce(w.status, 'active')
    into v_ws_status
  from public.workspaces w
  where w.id = v_sched.workspace_id;

  if v_ws_status is distinct from 'active' then
    return jsonb_build_object(
      'status', 'workspace_suspended',
      'message', 'Workspace is suspended; recurring schedules are preserved without posting until reactivation.'
    );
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

-- 2. Exclude suspended workspaces, add advisory overlap protection for global cron,
--    use FOR UPDATE OF rs SKIP LOCKED, and report per-row failures separately from skipped rows.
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
  v_failed integer := 0;
begin
  -- Prevent overlapping global cron bursts from duplicating lock contention
  if p_workspace_ids is null then
    if not pg_try_advisory_xact_lock(904219001) then
      return jsonb_build_object(
        'generated', 0,
        'skipped', 0,
        'failed', 0,
        'concurrent_skip', true
      );
    end if;
  end if;

  for v_rec in
    select rs.id
    from public.recurring_schedules rs
    join public.workspaces w on w.id = rs.workspace_id
    where rs.status = 'active'
      and coalesce(w.status, 'active') = 'active'
      and rs.execution_mode = 'auto'
      and rs.next_run_date is not null
      and rs.next_run_date <= p_as_of_date
      and (p_workspace_ids is null or rs.workspace_id = any(p_workspace_ids))
    order by rs.next_run_date asc
    limit greatest(1, least(250, p_limit))
    for update of rs skip locked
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
        v_failed := v_failed + 1;
    end;
  end loop;

  return jsonb_build_object(
    'generated', v_generated,
    'skipped', v_skipped,
    'failed', v_failed,
    'concurrent_skip', false
  );
end;
$$;

-- Guard authenticated recurring catch-up against suspended accounts & suspended workspaces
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

  if exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.account_status, 'active') = 'suspended'
  ) then
    return jsonb_build_object('generated', 0, 'skipped', 0, 'failed', 0);
  end if;

  select coalesce(array_agg(ws_id), array[]::uuid[])
    into v_authorized_ws
  from unnest(coalesce(p_workspace_ids, array[]::uuid[])) as ws_id
  join public.workspaces w on w.id = ws_id
  where private.is_workspace_member(ws_id)
    and coalesce(w.status, 'active') = 'active';

  if coalesce(array_length(v_authorized_ws, 1), 0) = 0 then
    return jsonb_build_object('generated', 0, 'skipped', 0, 'failed', 0);
  end if;

  return private.process_due_auto_recurring_schedules(
    ((now() at time zone 'Asia/Kolkata')::date),
    v_authorized_ws,
    50
  );
end;
$$;

-- 3. Exclude suspended workspaces and suspended accounts across all Notification sync sections
create or replace function private.sync_workspace_notifications(
  p_target_user_id uuid default null,
  p_workspace_ids uuid[] default null,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (p_now at time zone 'Asia/Kolkata')::date;
  v_soon_date date := ((p_now at time zone 'Asia/Kolkata')::date + 3);
  v_task_soon_date date := ((p_now at time zone 'Asia/Kolkata')::date + 1);
  v_recent_since timestamptz := p_now - interval '7 days';
  v_inserted integer := 0;
  v_rows integer := 0;
begin
  if p_target_user_id is not null and exists (
    select 1
    from public.profiles p
    where p.id = p_target_user_id
      and coalesce(p.account_status, 'active') = 'suspended'
  ) then
    return jsonb_build_object(
      'inserted', 0,
      'as_of_ist_date', v_today::text
    );
  end if;

  -- A. Payment Obligations (Active workspaces & active user accounts only)
  insert into public.notifications (
    workspace_id, user_id, category, event_type, severity, title, body,
    entity_type, entity_id, action_href, dedupe_key, due_date
  )
  select
    ob.workspace_id,
    wm.user_id,
    'finance',
    case when ob.due_date < v_today then 'payment_overdue' else 'payment_upcoming' end,
    case when ob.due_date < v_today then 'critical' else 'warning' end,
    case
      when ob.due_date < v_today then
        left(format('Overdue %s: %s', case when ob.direction = 'receivable' then 'Receivable' else 'Payable' end, ob.title), 215)
      when ob.due_date = v_today then
        left(format('%s due today: %s', case when ob.direction = 'receivable' then 'Receivable' else 'Payable' end, ob.title), 215)
      else
        left(format('Upcoming %s (%s): %s', case when ob.direction = 'receivable' then 'Receivable' else 'Payable' end, ob.due_date::text, ob.title), 215)
    end,
    left(format('Remaining ₹%s · Due %s', trim(to_char(greatest(0, ob.expected_amount - ob.settled_amount), 'FM999,999,990.00')), ob.due_date::text), 950),
    'payment_obligation',
    ob.id,
    case when ob.direction = 'receivable' then '/money?tab=receivables' else '/money?tab=payables' end,
    format('%s:%s:%s', case when ob.due_date < v_today then 'obligation_overdue' else 'obligation_upcoming' end, ob.id::text, ob.due_date::text),
    ob.due_date
  from public.payment_obligations ob
  join public.workspaces w
    on w.id = ob.workspace_id
   and coalesce(w.status, 'active') = 'active'
  join public.workspace_members wm
    on wm.workspace_id = ob.workspace_id
   and wm.status = 'active'
  left join public.profiles p on p.id = wm.user_id
  where ob.status in ('open', 'partial')
    and coalesce(p.account_status, 'active') = 'active'
    and ob.due_date is not null
    and ob.due_date <= v_soon_date
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
    and (p_workspace_ids is null or ob.workspace_id = any(p_workspace_ids))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_inserted := v_inserted + v_rows;

  -- B. Stale Pending / Initiated Transactions
  insert into public.notifications (
    workspace_id, user_id, category, event_type, severity, title, body,
    entity_type, entity_id, action_href, dedupe_key, due_date
  )
  select
    tx.workspace_id,
    wm.user_id,
    'finance',
    'pending_transaction_stale',
    'warning',
    left(format('Pending settlement: %s', tx.purpose), 215),
    left(format('%s of ₹%s recorded %s is still %s',
      case when tx.direction = 'in' then 'Money In' else 'Money Out' end,
      trim(to_char(tx.amount, 'FM999,999,990.00')),
      ((tx.transaction_date at time zone 'Asia/Kolkata')::date)::text,
      replace(tx.status, '_', ' ')
    ), 950),
    'transaction',
    tx.id,
    format('/money/%s', tx.id::text),
    format('tx_pending:%s:%s', tx.id::text, ((tx.transaction_date at time zone 'Asia/Kolkata')::date)::text),
    ((tx.transaction_date at time zone 'Asia/Kolkata')::date)
  from public.transactions tx
  join public.workspaces w
    on w.id = tx.workspace_id
   and coalesce(w.status, 'active') = 'active'
  join public.workspace_members wm
    on wm.workspace_id = tx.workspace_id
   and wm.status = 'active'
  left join public.profiles p on p.id = wm.user_id
  where tx.deleted_at is null
    and coalesce(p.account_status, 'active') = 'active'
    and tx.status in ('pending', 'initiated')
    and (tx.transaction_date at time zone 'Asia/Kolkata')::date < v_today
    and (tx.transaction_date at time zone 'Asia/Kolkata')::date >= (v_today - 60)
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
    and (p_workspace_ids is null or tx.workspace_id = any(p_workspace_ids))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_inserted := v_inserted + v_rows;

  -- C. Recurring Schedules
  insert into public.notifications (
    workspace_id, user_id, category, event_type, severity, title, body,
    entity_type, entity_id, action_href, dedupe_key, due_date
  )
  select
    rs.workspace_id,
    wm.user_id,
    'recurring',
    case
      when rs.execution_mode = 'auto' and rs.next_run_date < v_today then 'recurring_failed'
      when rs.next_run_date <= v_today then 'recurring_due'
      else 'recurring_upcoming'
    end,
    case
      when rs.execution_mode = 'auto' and rs.next_run_date < v_today then 'critical'
      when rs.next_run_date <= v_today then 'warning'
      else 'info'
    end,
    case
      when rs.execution_mode = 'auto' and rs.next_run_date < v_today then
        left(format('Recurring auto-run missed: %s', rs.title), 215)
      when rs.next_run_date <= v_today then
        left(format('Recurring payment due%s: %s', case when rs.execution_mode = 'review' then ' (review)' else '' end, rs.title), 215)
      else
        left(format('Upcoming recurring %s (%s): %s', case when rs.direction = 'in' then 'Money In' else 'Money Out' end, rs.next_run_date::text, rs.title), 215)
    end,
    left(format('%s ₹%s · Scheduled %s (%s)',
      case when rs.direction = 'in' then 'Money In' else 'Money Out' end,
      trim(to_char(rs.amount, 'FM999,999,990.00')),
      rs.next_run_date::text,
      rs.frequency
    ), 950),
    'recurring_schedule',
    rs.id,
    '/recurring',
    format('%s:%s:%s',
      case
        when rs.execution_mode = 'auto' and rs.next_run_date < v_today then 'recurring_failed'
        when rs.next_run_date <= v_today then 'recurring_due'
        else 'recurring_upcoming'
      end,
      rs.id::text,
      rs.next_run_date::text
    ),
    rs.next_run_date
  from public.recurring_schedules rs
  join public.workspaces w
    on w.id = rs.workspace_id
   and coalesce(w.status, 'active') = 'active'
  join public.workspace_members wm
    on wm.workspace_id = rs.workspace_id
   and wm.status = 'active'
  left join public.profiles p on p.id = wm.user_id
  where rs.status = 'active'
    and coalesce(p.account_status, 'active') = 'active'
    and rs.next_run_date is not null
    and rs.next_run_date <= v_soon_date
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
    and (p_workspace_ids is null or rs.workspace_id = any(p_workspace_ids))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_inserted := v_inserted + v_rows;

  -- D. Recently Generated Recurring Transactions
  insert into public.notifications (
    workspace_id, user_id, category, event_type, severity, title, body,
    entity_type, entity_id, action_href, dedupe_key, due_date
  )
  select
    occ.workspace_id,
    wm.user_id,
    'recurring',
    'recurring_generated',
    'success',
    left(format('Recurring %s generated: %s', case when rs.direction = 'in' then 'Money In' else 'Money Out' end, rs.title), 215),
    left(format('₹%s posted for %s', trim(to_char(rs.amount, 'FM999,999,990.00')), occ.occurrence_date::text), 950),
    case when occ.transaction_id is not null then 'transaction' else 'recurring_schedule' end,
    coalesce(occ.transaction_id, rs.id),
    case when occ.transaction_id is not null then format('/money/%s', occ.transaction_id::text) else '/recurring' end,
    format('recurring_generated:%s:%s', occ.schedule_id::text, occ.occurrence_date::text),
    occ.occurrence_date
  from public.recurring_transaction_occurrences occ
  join public.workspaces w
    on w.id = occ.workspace_id
   and coalesce(w.status, 'active') = 'active'
  join public.recurring_schedules rs on rs.id = occ.schedule_id
  join public.workspace_members wm
    on wm.workspace_id = occ.workspace_id
   and wm.status = 'active'
  left join public.profiles p on p.id = wm.user_id
  where occ.status = 'generated'
    and coalesce(p.account_status, 'active') = 'active'
    and occ.created_at >= v_recent_since
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
    and (p_workspace_ids is null or occ.workspace_id = any(p_workspace_ids))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_inserted := v_inserted + v_rows;

  -- E. Tasks Due Today/Tomorrow or Overdue
  insert into public.notifications (
    workspace_id, user_id, category, event_type, severity, title, body,
    entity_type, entity_id, action_href, dedupe_key, due_date
  )
  select
    t.workspace_id,
    wm.user_id,
    'operations',
    case when (t.due_at at time zone 'Asia/Kolkata')::date < v_today then 'task_overdue' else 'task_due' end,
    case
      when (t.due_at at time zone 'Asia/Kolkata')::date < v_today and t.priority = 'high' then 'critical'
      when (t.due_at at time zone 'Asia/Kolkata')::date < v_today then 'warning'
      else 'info'
    end,
    case
      when (t.due_at at time zone 'Asia/Kolkata')::date < v_today then left(format('Overdue task: %s', t.title), 215)
      else left(format('Task due %s: %s', ((t.due_at at time zone 'Asia/Kolkata')::date)::text, t.title), 215)
    end,
    left(format('Priority: %s · Status: %s', initcap(t.priority), replace(t.status, '_', ' ')), 950),
    'task',
    t.id,
    '/tasks',
    format('%s:%s:%s',
      case when (t.due_at at time zone 'Asia/Kolkata')::date < v_today then 'task_overdue' else 'task_due' end,
      t.id::text,
      ((t.due_at at time zone 'Asia/Kolkata')::date)::text
    ),
    ((t.due_at at time zone 'Asia/Kolkata')::date)
  from public.tasks t
  join public.workspaces w
    on w.id = t.workspace_id
   and coalesce(w.status, 'active') = 'active'
  join public.workspace_members wm
    on wm.workspace_id = t.workspace_id
   and wm.status = 'active'
  left join public.profiles p on p.id = wm.user_id
  where t.status <> 'completed'
    and coalesce(p.account_status, 'active') = 'active'
    and t.due_at is not null
    and (t.due_at at time zone 'Asia/Kolkata')::date <= v_task_soon_date
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
    and (p_workspace_ids is null or t.workspace_id = any(p_workspace_ids))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_inserted := v_inserted + v_rows;

  -- F. Lead Follow-ups Due Today or Overdue
  insert into public.notifications (
    workspace_id, user_id, category, event_type, severity, title, body,
    entity_type, entity_id, action_href, dedupe_key, due_date
  )
  select
    l.workspace_id,
    wm.user_id,
    'operations',
    case when (l.next_follow_up_at at time zone 'Asia/Kolkata')::date < v_today then 'lead_followup_overdue' else 'lead_followup_due' end,
    case when (l.next_follow_up_at at time zone 'Asia/Kolkata')::date < v_today then 'warning' else 'info' end,
    case
      when (l.next_follow_up_at at time zone 'Asia/Kolkata')::date < v_today then left(format('Overdue lead follow-up: %s', l.lead_name), 215)
      else left(format('Lead follow-up today: %s', l.lead_name), 215)
    end,
    left(coalesce(nullif(trim(l.interest), ''), format('Stage: %s', replace(l.stage, '_', ' '))), 950),
    'lead',
    l.id,
    format('/leads/%s', l.id::text),
    format('%s:%s:%s',
      case when (l.next_follow_up_at at time zone 'Asia/Kolkata')::date < v_today then 'lead_followup_overdue' else 'lead_followup_due' end,
      l.id::text,
      ((l.next_follow_up_at at time zone 'Asia/Kolkata')::date)::text
    ),
    ((l.next_follow_up_at at time zone 'Asia/Kolkata')::date)
  from public.leads l
  join public.workspaces w
    on w.id = l.workspace_id
   and coalesce(w.status, 'active') = 'active'
  join public.workspace_members wm
    on wm.workspace_id = l.workspace_id
   and wm.status = 'active'
  left join public.profiles p on p.id = wm.user_id
  where l.stage not in ('converted', 'lost')
    and coalesce(p.account_status, 'active') = 'active'
    and l.next_follow_up_at is not null
    and (l.next_follow_up_at at time zone 'Asia/Kolkata')::date <= v_today
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
    and (p_workspace_ids is null or l.workspace_id = any(p_workspace_ids))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_inserted := v_inserted + v_rows;

  -- G. Custom User Reminders (Strictly private to active reminder owner in active workspace)
  insert into public.notifications (
    workspace_id, user_id, category, event_type, severity, title, body,
    entity_type, entity_id, action_href, dedupe_key, due_date
  )
  select
    r.workspace_id,
    r.user_id,
    'reminder',
    case when r.due_date < v_today or (r.due_time is not null and r.due_at < (p_now - interval '15 minutes')) then 'reminder_overdue' else 'reminder_due' end,
    case
      when r.priority = 'high' or r.due_date < v_today then 'critical'
      else 'warning'
    end,
    case
      when r.due_date < v_today then left(format('Overdue reminder: %s', r.title), 215)
      else left(format('Reminder: %s', r.title), 215)
    end,
    left(coalesce(nullif(trim(r.description), ''), format('Scheduled for %s%s', r.due_date::text, case when r.due_time is not null then ' at ' || to_char(r.due_time, 'HH24:MI') || ' IST' else '' end)), 950),
    'reminder',
    r.id,
    case
      when r.entity_type = 'transaction' and r.entity_id is not null then format('/money/%s', r.entity_id::text)
      when r.entity_type = 'person' and r.entity_id is not null then format('/people/%s', r.entity_id::text)
      when r.entity_type = 'lead' and r.entity_id is not null then format('/leads/%s', r.entity_id::text)
      when r.entity_type = 'recurring_schedule' then '/recurring'
      when r.entity_type = 'payment_obligation' then '/money?tab=receivables'
      when r.entity_type = 'project' then '/projects'
      when r.entity_type = 'task' then '/tasks'
      else '/notifications?tab=reminders'
    end,
    format('%s:%s:%s',
      case when r.due_date < v_today or (r.due_time is not null and r.due_at < (p_now - interval '15 minutes')) then 'reminder_overdue' else 'reminder_due' end,
      r.id::text,
      r.due_date::text
    ),
    r.due_date
  from public.reminders r
  join public.workspaces w
    on w.id = r.workspace_id
   and coalesce(w.status, 'active') = 'active'
  join public.workspace_members wm
    on wm.workspace_id = r.workspace_id
   and wm.user_id = r.user_id
   and wm.status = 'active'
  left join public.profiles p on p.id = r.user_id
  where r.status = 'pending'
    and coalesce(p.account_status, 'active') = 'active'
    and (
      r.due_date < v_today
      or (r.due_date = v_today and (r.due_time is null or r.due_at <= p_now))
    )
    and (p_target_user_id is null or r.user_id = p_target_user_id)
    and (p_workspace_ids is null or r.workspace_id = any(p_workspace_ids))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_inserted := v_inserted + v_rows;

  return jsonb_build_object(
    'inserted', v_inserted,
    'as_of_ist_date', v_today::text
  );
end;
$$;

-- 4. Exclude suspended workspaces from recurring budget period advancement
create or replace function private.advance_due_recurring_budgets(
  p_workspace_ids uuid[] default null,
  p_as_of_date date default ((now() at time zone 'Asia/Kolkata')::date)
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_b public.budgets;
  v_next_start date;
  v_next_end date;
  v_advanced integer := 0;
begin
  for v_b in
    select b.*
    from public.budgets b
    join public.workspaces w on w.id = b.workspace_id
    where b.status = 'active'
      and coalesce(w.status, 'active') = 'active'
      and b.end_date < p_as_of_date
      and (p_workspace_ids is null or b.workspace_id = any(p_workspace_ids))
    for update of b skip locked
  loop
    if v_b.is_recurring and v_b.period_type in ('monthly', 'quarterly', 'yearly') then
      update public.budget_periods
      set status = 'closed'
      where budget_id = v_b.id
        and status = 'active'
        and period_end < p_as_of_date;

      v_next_start := v_b.start_date;
      loop
        if v_b.period_type = 'monthly' then
          v_next_start := (date_trunc('month', v_next_start)::date + interval '1 month')::date;
        elsif v_b.period_type = 'quarterly' then
          v_next_start := (date_trunc('month', v_next_start)::date + interval '3 months')::date;
        else
          v_next_start := make_date(extract(year from v_next_start)::integer + 1, 1, 1);
        end if;
        v_next_end := private.compute_budget_period_end(v_b.period_type, v_next_start, null);
        exit when v_next_end >= p_as_of_date;
      end loop;

      perform set_config('business_os.advancing_budget', 'on', true);
      update public.budgets
      set start_date = v_next_start,
          end_date = v_next_end
      where id = v_b.id;
      perform set_config('business_os.advancing_budget', 'off', true);

      v_advanced := v_advanced + 1;
    else
      perform set_config('business_os.advancing_budget', 'on', true);
      update public.budget_periods
      set status = 'closed'
      where budget_id = v_b.id
        and status = 'active';

      update public.budgets
      set status = 'completed'
      where id = v_b.id;
      perform set_config('business_os.advancing_budget', 'off', true);
    end if;
  end loop;

  return jsonb_build_object('advanced', v_advanced);
exception
  when others then
    perform set_config('business_os.advancing_budget', 'off', true);
    raise;
end;
$$;

-- 5. Exclude suspended workspaces and suspended accounts from budget threshold alerts
create or replace function private.sync_budget_threshold_notifications(
  p_target_user_id uuid default null,
  p_workspace_ids uuid[] default null,
  p_now timestamptz default now()
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (p_now at time zone 'Asia/Kolkata')::date;
  v_inserted integer := 0;
begin
  if p_target_user_id is not null and exists (
    select 1
    from public.profiles p
    where p.id = p_target_user_id
      and coalesce(p.account_status, 'active') = 'suspended'
  ) then
    return 0;
  end if;

  perform private.advance_due_recurring_budgets(p_workspace_ids, v_today);

  with active_usage as (
    select
      b.id as budget_id,
      b.workspace_id,
      b.name,
      b.budget_kind,
      b.amount,
      b.start_date,
      b.end_date,
      b.alert_thresholds,
      round(coalesce(sum(t.amount) filter (
        where t.status in ('recorded', 'proof_attached', 'reconciled')
      ), 0), 2) as actual_amount
    from public.budgets b
    join public.workspaces w
      on w.id = b.workspace_id
     and coalesce(w.status, 'active') = 'active'
    left join public.transactions t
      on t.workspace_id = b.workspace_id
     and t.deleted_at is null
     and t.status <> 'cancelled'
     and t.direction = case when b.budget_kind = 'income_target' then 'in' else 'out' end
     and (t.transaction_date at time zone 'Asia/Kolkata')::date between b.start_date and b.end_date
     and (
       b.scope_type = 'overall'
       or (b.scope_type = 'category' and coalesce(nullif(trim(t.category), ''), 'General') = b.category)
       or (b.scope_type = 'project' and t.project_id = b.project_id)
     )
    where b.status = 'active'
      and b.budget_kind = 'expense_limit'
      and b.start_date <= v_today
      and b.end_date >= v_today
      and (p_workspace_ids is null or b.workspace_id = any(p_workspace_ids))
    group by b.id
  ),
  highest_crossed as (
    select
      au.*,
      round((au.actual_amount / greatest(0.01, au.amount)) * 100, 1) as used_pct,
      (
        select max(th)
        from unnest(au.alert_thresholds) as th
        where round((au.actual_amount / greatest(0.01, au.amount)) * 100, 2) >= th
      ) as crossed_threshold
    from active_usage au
  )
  insert into public.notifications (
    workspace_id, user_id, category, event_type, severity, title, body,
    entity_type, entity_id, action_href, dedupe_key, due_date
  )
  select
    hc.workspace_id,
    wm.user_id,
    'finance',
    case when hc.crossed_threshold >= 100 then 'budget_exceeded' else 'budget_threshold' end,
    case
      when hc.crossed_threshold >= 100 then 'critical'
      when hc.crossed_threshold >= 75 then 'warning'
      else 'info'
    end,
    case
      when hc.crossed_threshold > 100 then left(format('Budget exceeded (%s%%): %s', hc.used_pct::text, hc.name), 215)
      when hc.crossed_threshold = 100 then left(format('Budget limit reached (100%%): %s', hc.name), 215)
      else left(format('Budget %s%% threshold crossed (%s%% used): %s', hc.crossed_threshold::text, hc.used_pct::text, hc.name), 215)
    end,
    left(format('Spent ₹%s of ₹%s (%s to %s)',
      trim(to_char(hc.actual_amount, 'FM999,999,990.00')),
      trim(to_char(hc.amount, 'FM999,999,990.00')),
      hc.start_date::text,
      hc.end_date::text
    ), 950),
    'budget',
    hc.budget_id,
    format('/budgets/%s', hc.budget_id::text),
    format('budget_alert:%s:%s:%s', hc.budget_id::text, hc.start_date::text, hc.crossed_threshold::text),
    hc.end_date
  from highest_crossed hc
  join public.workspace_members wm
    on wm.workspace_id = hc.workspace_id
   and wm.status = 'active'
  left join public.profiles p on p.id = wm.user_id
  where hc.crossed_threshold is not null
    and coalesce(p.account_status, 'active') = 'active'
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
  on conflict (user_id, dedupe_key) do nothing;

  get diagnostics v_inserted = row_count;
  return v_inserted;
end;
$$;

-- 6. Guard authenticated sync_my_notifications & advance_my_recurring_budgets against suspended accounts/workspaces
create or replace function public.advance_my_recurring_budgets(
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

  if exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.account_status, 'active') = 'suspended'
  ) then
    return jsonb_build_object('advanced', 0);
  end if;

  select coalesce(array_agg(ws_id), array[]::uuid[])
    into v_authorized_ws
  from unnest(coalesce(p_workspace_ids, array[]::uuid[])) as ws_id
  join public.workspaces w on w.id = ws_id
  where private.is_workspace_member(ws_id)
    and coalesce(w.status, 'active') = 'active';

  if coalesce(array_length(v_authorized_ws, 1), 0) = 0 then
    return jsonb_build_object('advanced', 0);
  end if;

  return private.advance_due_recurring_budgets(v_authorized_ws, ((now() at time zone 'Asia/Kolkata')::date));
end;
$$;

create or replace function public.sync_my_notifications(
  p_workspace_ids uuid[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_authorized_ws uuid[];
  v_base jsonb;
  v_budget_inserted integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and coalesce(p.account_status, 'active') = 'suspended'
  ) then
    return jsonb_build_object('inserted', 0);
  end if;

  if p_workspace_ids is null then
    select coalesce(array_agg(wm.workspace_id), array[]::uuid[])
      into v_authorized_ws
    from public.workspace_members wm
    join public.workspaces w on w.id = wm.workspace_id
    where wm.user_id = auth.uid()
      and wm.status = 'active'
      and coalesce(w.status, 'active') = 'active';
  else
    select coalesce(array_agg(ws_id), array[]::uuid[])
      into v_authorized_ws
    from unnest(p_workspace_ids) as ws_id
    join public.workspaces w on w.id = ws_id
    where private.is_workspace_member(ws_id)
      and coalesce(w.status, 'active') = 'active';
  end if;

  if coalesce(array_length(v_authorized_ws, 1), 0) = 0 then
    return jsonb_build_object('inserted', 0);
  end if;

  v_base := private.sync_workspace_notifications(auth.uid(), v_authorized_ws, now());
  v_budget_inserted := private.sync_budget_threshold_notifications(auth.uid(), v_authorized_ws, now());

  return jsonb_build_object(
    'inserted', coalesce((v_base ->> 'inserted')::integer, 0) + v_budget_inserted
  );
end;
$$;

-- Add advisory lock around unattended notifications cron too so overlapping retries do not collide
create or replace function public.run_scheduled_notifications_cron()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_base jsonb;
  v_budget_inserted integer := 0;
begin
  if not pg_try_advisory_xact_lock(904219002) then
    return jsonb_build_object('inserted', 0, 'concurrent_skip', true);
  end if;

  v_base := private.sync_workspace_notifications(null, null, now());
  v_budget_inserted := private.sync_budget_threshold_notifications(null, null, now());
  return jsonb_build_object(
    'inserted', coalesce((v_base ->> 'inserted')::integer, 0) + v_budget_inserted,
    'concurrent_skip', false
  );
end;
$$;

-- Re-affirm exact least-privilege grants
revoke all on function private.execute_recurring_occurrence(uuid, text, uuid, date) from public, anon, authenticated;
revoke all on function private.process_due_auto_recurring_schedules(date, uuid[], integer) from public, anon, authenticated;
revoke all on function private.sync_workspace_notifications(uuid, uuid[], timestamptz) from public, anon, authenticated;
revoke all on function private.advance_due_recurring_budgets(uuid[], date) from public, anon, authenticated;
revoke all on function private.sync_budget_threshold_notifications(uuid, uuid[], timestamptz) from public, anon, authenticated;

revoke all on function public.process_my_due_auto_recurring_schedules(uuid[]) from public, anon;
grant execute on function public.process_my_due_auto_recurring_schedules(uuid[]) to authenticated;

revoke all on function public.advance_my_recurring_budgets(uuid[]) from public, anon;
grant execute on function public.advance_my_recurring_budgets(uuid[]) to authenticated;

revoke all on function public.sync_my_notifications(uuid[]) from public, anon;
grant execute on function public.sync_my_notifications(uuid[]) to authenticated;

revoke all on function public.run_scheduled_recurring_cron(integer) from public, anon, authenticated;
grant execute on function public.run_scheduled_recurring_cron(integer) to service_role;

revoke all on function public.run_scheduled_notifications_cron() from public, anon, authenticated;
grant execute on function public.run_scheduled_notifications_cron() to service_role;

