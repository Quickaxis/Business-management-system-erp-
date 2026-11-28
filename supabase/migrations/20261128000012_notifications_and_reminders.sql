-- Phase 4 Migration 012: Notifications & Reminders System
-- NOTE: Created locally for review; DO NOT auto-apply without explicit release sign-off.
-- Builds cleanly on migrations 001-011 (requires 009 audit helpers, 010 soft-delete transactions, 011 recurring schedules).
-- Strictly workspace-scoped, per-user isolated, idempotent, and audit-integrated.

-- 1. User Reminders Table
create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(trim(title)) between 2 and 200),
  description text check (description is null or char_length(description) <= 2000),
  due_date date not null,
  due_time time,
  due_at timestamptz not null,
  priority text not null default 'medium' check (priority in ('low', 'medium', 'high')),
  status text not null default 'pending' check (status in ('pending', 'completed', 'dismissed')),
  entity_type text check (
    entity_type is null
    or entity_type in (
      'transaction',
      'payment_obligation',
      'recurring_schedule',
      'person',
      'lead',
      'project',
      'task'
    )
  ),
  entity_id uuid,
  completed_at timestamptz,
  dismissed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint reminders_entity_pair_check check (
    (entity_type is null and entity_id is null)
    or (entity_type is not null and entity_id is not null)
  )
);

create index if not exists reminders_user_ws_status_due_idx
  on public.reminders (user_id, workspace_id, status, due_at asc);

create index if not exists reminders_pending_scan_idx
  on public.reminders (status, due_date, due_at)
  where status = 'pending';

create index if not exists reminders_entity_idx
  on public.reminders (entity_type, entity_id)
  where entity_id is not null;

-- 2. Persistent Notifications Table (per-user ownership, DB-level idempotency via UNIQUE (user_id, dedupe_key))
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null check (category in ('finance', 'recurring', 'operations', 'reminder')),
  event_type text not null check (
    event_type in (
      'payment_upcoming',
      'payment_overdue',
      'pending_transaction_stale',
      'recurring_upcoming',
      'recurring_due',
      'recurring_generated',
      'recurring_failed',
      'task_due',
      'task_overdue',
      'lead_followup_due',
      'lead_followup_overdue',
      'reminder_due',
      'reminder_overdue'
    )
  ),
  severity text not null default 'info' check (severity in ('info', 'warning', 'critical', 'success')),
  title text not null check (char_length(trim(title)) between 1 and 220),
  body text check (body is null or char_length(body) <= 1000),
  entity_type text check (
    entity_type is null
    or entity_type in (
      'transaction',
      'payment_obligation',
      'recurring_schedule',
      'reminder',
      'task',
      'lead',
      'person',
      'project'
    )
  ),
  entity_id uuid,
  action_href text check (
    action_href is null
    or (action_href like '/%' and position('//' in action_href) = 0 and char_length(action_href) <= 240)
  ),
  dedupe_key text not null check (char_length(trim(dedupe_key)) between 3 and 240),
  due_date date,
  is_read boolean not null default false,
  read_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  constraint notifications_user_dedupe_unique unique (user_id, dedupe_key)
);

create index if not exists notifications_user_active_created_idx
  on public.notifications (user_id, is_read, created_at desc)
  where deleted_at is null;

create index if not exists notifications_user_ws_active_idx
  on public.notifications (user_id, workspace_id, created_at desc)
  where deleted_at is null;

-- 3. Reminder Triggers: updated_at, cross-workspace entity validation, and IST due_at calculation
drop trigger if exists reminders_set_updated_at on public.reminders;
create trigger reminders_set_updated_at
  before update on public.reminders
  for each row execute function private.set_updated_at();

create or replace function private.guard_reminder_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
  effective_time time;
begin
  if tg_op = 'INSERT' then
    new.user_id := coalesce(auth.uid(), new.user_id);
    if new.user_id is null then
      raise exception 'Reminder owner user_id is required';
    end if;
    if not exists (
      select 1
      from public.workspace_members wm
      where wm.workspace_id = new.workspace_id
        and wm.user_id = new.user_id
        and wm.status = 'active'
    ) then
      raise exception 'Reminder owner is not an active member of the target workspace';
    end if;
  else
    if new.workspace_id is distinct from old.workspace_id then
      raise exception 'Reminder workspace_id cannot be changed';
    end if;
    if new.user_id is distinct from old.user_id then
      raise exception 'Reminder owner cannot be changed';
    end if;
  end if;

  if new.entity_type is not null then
    if new.entity_id is null then
      raise exception 'Linked entity_id is required when entity_type is provided';
    end if;

    if new.entity_type = 'transaction' then
      if tg_op = 'UPDATE'
         and new.entity_type is not distinct from old.entity_type
         and new.entity_id is not distinct from old.entity_id then
        select workspace_id into ref_ws from public.transactions where id = new.entity_id;
      else
        select workspace_id into ref_ws from public.transactions where id = new.entity_id and deleted_at is null;
      end if;
    elsif new.entity_type = 'payment_obligation' then
      select workspace_id into ref_ws from public.payment_obligations where id = new.entity_id;
    elsif new.entity_type = 'recurring_schedule' then
      select workspace_id into ref_ws from public.recurring_schedules where id = new.entity_id;
    elsif new.entity_type = 'person' then
      if private.is_person_actively_associated_with_workspace(new.entity_id, new.workspace_id) then
        ref_ws := new.workspace_id;
      end if;
    elsif new.entity_type = 'lead' then
      select workspace_id into ref_ws from public.leads where id = new.entity_id;
    elsif new.entity_type = 'project' then
      select workspace_id into ref_ws from public.projects where id = new.entity_id;
    elsif new.entity_type = 'task' then
      select workspace_id into ref_ws from public.tasks where id = new.entity_id;
    end if;

    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked entity does not exist inside the selected workspace';
    end if;
  end if;

  effective_time := coalesce(new.due_time, '09:00:00'::time);
  new.due_at := ((new.due_date::text || ' ' || effective_time::text)::timestamp at time zone 'Asia/Kolkata');

  if new.status = 'completed' then
    new.completed_at := coalesce(new.completed_at, now());
    new.dismissed_at := null;
  elsif new.status = 'dismissed' then
    new.dismissed_at := coalesce(new.dismissed_at, now());
    new.completed_at := null;
  else
    new.completed_at := null;
    new.dismissed_at := null;
  end if;

  return new;
end;
$$;

drop trigger if exists reminders_guard_integrity on public.reminders;
create trigger reminders_guard_integrity
  before insert or update on public.reminders
  for each row execute function private.guard_reminder_integrity();

-- 4. Notification Immutable Fields Guard (prevents client-side spoofing of content/dedupe_key via UPDATE)
create or replace function private.guard_notification_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    if new.id is distinct from old.id
       or new.workspace_id is distinct from old.workspace_id
       or new.user_id is distinct from old.user_id
       or new.category is distinct from old.category
       or new.event_type is distinct from old.event_type
       or new.severity is distinct from old.severity
       or new.title is distinct from old.title
       or new.body is distinct from old.body
       or new.entity_type is distinct from old.entity_type
       or new.entity_id is distinct from old.entity_id
       or new.action_href is distinct from old.action_href
       or new.dedupe_key is distinct from old.dedupe_key
       or new.due_date is distinct from old.due_date
       or new.created_at is distinct from old.created_at then
      raise exception 'Only read status and deletion timestamp may be updated by users';
    end if;
  end if;

  if new.deleted_at is not null and old.deleted_at is null then
    new.is_read := true;
    new.read_at := coalesce(new.read_at, now());
  elsif new.is_read = true and old.is_read = false then
    new.read_at := coalesce(new.read_at, now());
  elsif new.is_read = false and new.deleted_at is null then
    new.read_at := null;
  end if;

  return new;
end;
$$;

drop trigger if exists notifications_guard_update on public.notifications;
create trigger notifications_guard_update
  before update on public.notifications
  for each row execute function private.guard_notification_update();

-- 5. Enable RLS & strict table grants
alter table public.reminders enable row level security;
alter table public.notifications enable row level security;

revoke all on public.reminders from public, anon, authenticated;
revoke all on public.notifications from public, anon, authenticated;

-- Users manage their own reminders inside workspaces they belong to
grant select, insert, update, delete on public.reminders to authenticated;
-- Users CANNOT directly insert or hard-delete notifications (prevents client-side spoofing and preserves dedupe_key on soft delete)
grant select, update on public.notifications to authenticated;

drop policy if exists "reminders_select_own_member" on public.reminders;
create policy "reminders_select_own_member"
  on public.reminders
  for select
  to authenticated
  using (
    user_id = auth.uid()
    and private.is_workspace_member(workspace_id)
  );

drop policy if exists "reminders_insert_own_member" on public.reminders;
create policy "reminders_insert_own_member"
  on public.reminders
  for insert
  to authenticated
  with check (
    user_id = auth.uid()
    and private.is_workspace_member(workspace_id)
  );

drop policy if exists "reminders_update_own_member" on public.reminders;
create policy "reminders_update_own_member"
  on public.reminders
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

drop policy if exists "reminders_delete_own_member" on public.reminders;
create policy "reminders_delete_own_member"
  on public.reminders
  for delete
  to authenticated
  using (
    user_id = auth.uid()
    and private.is_workspace_member(workspace_id)
  );

drop policy if exists "notifications_select_own_member" on public.notifications;
create policy "notifications_select_own_member"
  on public.notifications
  for select
  to authenticated
  using (
    user_id = auth.uid()
    and private.is_workspace_member(workspace_id)
  );

drop policy if exists "notifications_update_own_member" on public.notifications;
create policy "notifications_update_own_member"
  on public.notifications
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

-- 6. Audit trigger for reminder lifecycle (create, update diffs, complete, dismiss, reopen)
create or replace function private.handle_reminder_audit()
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
  track_keys text[] := array['title', 'description', 'due_date', 'due_time', 'priority', 'entity_type', 'entity_id'];
  old_json jsonb;
  new_json jsonb;
begin
  if tg_op = 'INSERT' then
    resolved_actor := coalesce(auth.uid(), new.user_id);
    actor_label := private.resolve_audit_actor_name(resolved_actor);
    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      new.workspace_id,
      resolved_actor,
      'reminders.created',
      'reminders',
      new.id,
      jsonb_strip_nulls(
        jsonb_build_object(
          'actor_name', actor_label,
          'entity_name', new.title,
          'due_date', new.due_date,
          'priority', new.priority,
          'linked_entity_type', new.entity_type,
          'source', 'db_trigger'
        )
      )
    );
    return new;
  elsif tg_op = 'UPDATE' then
    resolved_actor := coalesce(auth.uid(), new.user_id);
    actor_label := private.resolve_audit_actor_name(resolved_actor);

    if old.status is distinct from new.status then
      action_name := case new.status
        when 'completed' then 'reminders.completed'
        when 'dismissed' then 'reminders.dismissed'
        else 'reminders.reopened'
      end;

      insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
      values (
        new.workspace_id,
        resolved_actor,
        action_name,
        'reminders',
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
        'reminders.updated',
        'reminders',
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
  elsif tg_op = 'DELETE' then
    resolved_actor := coalesce(auth.uid(), old.user_id);
    actor_label := private.resolve_audit_actor_name(resolved_actor);
    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      old.workspace_id,
      resolved_actor,
      'reminders.deleted',
      'reminders',
      old.id,
      jsonb_strip_nulls(
        jsonb_build_object(
          'actor_name', actor_label,
          'entity_name', old.title,
          'source', 'db_trigger'
        )
      )
    );
    return old;
  end if;

  return null;
end;
$$;

drop trigger if exists reminders_audit_change on public.reminders;
create trigger reminders_audit_change
  after insert or update or delete on public.reminders
  for each row execute function private.handle_reminder_audit();

-- 7. Server-Side Idempotent Notification Generator (Separated cleanly from transaction execution)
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
  -- A. Payment Obligations (Upcoming within 3 days, or Overdue)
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
  join public.workspace_members wm
    on wm.workspace_id = ob.workspace_id
   and wm.status = 'active'
  where ob.status in ('open', 'partial')
    and ob.due_date is not null
    and ob.due_date <= v_soon_date
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
    and (p_workspace_ids is null or ob.workspace_id = any(p_workspace_ids))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_inserted := v_inserted + v_rows;

  -- B. Stale Pending / Initiated Transactions (unsettled for >= 1 day IST)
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
  join public.workspace_members wm
    on wm.workspace_id = tx.workspace_id
   and wm.status = 'active'
  where tx.deleted_at is null
    and tx.status in ('pending', 'initiated')
    and (tx.transaction_date at time zone 'Asia/Kolkata')::date < v_today
    and (tx.transaction_date at time zone 'Asia/Kolkata')::date >= (v_today - 60)
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
    and (p_workspace_ids is null or tx.workspace_id = any(p_workspace_ids))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_inserted := v_inserted + v_rows;

  -- C. Recurring Schedules (Upcoming within 3 days, Due today/Review needed, or Missed/Failed Auto Execution)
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
  join public.workspace_members wm
    on wm.workspace_id = rs.workspace_id
   and wm.status = 'active'
  where rs.status = 'active'
    and rs.next_run_date is not null
    and rs.next_run_date <= v_soon_date
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
    and (p_workspace_ids is null or rs.workspace_id = any(p_workspace_ids))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_inserted := v_inserted + v_rows;

  -- D. Recently Generated Recurring Transactions (informational confirmation without creating transactions)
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
  join public.recurring_schedules rs on rs.id = occ.schedule_id
  join public.workspace_members wm
    on wm.workspace_id = occ.workspace_id
   and wm.status = 'active'
  where occ.status = 'generated'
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
  join public.workspace_members wm
    on wm.workspace_id = t.workspace_id
   and wm.status = 'active'
  where t.status <> 'completed'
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
  join public.workspace_members wm
    on wm.workspace_id = l.workspace_id
   and wm.status = 'active'
  where l.stage not in ('converted', 'lost')
    and l.next_follow_up_at is not null
    and (l.next_follow_up_at at time zone 'Asia/Kolkata')::date <= v_today
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
    and (p_workspace_ids is null or l.workspace_id = any(p_workspace_ids))
  on conflict (user_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_inserted := v_inserted + v_rows;

  -- G. Custom User Reminders (Strictly private to reminder owner user_id!)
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
  join public.workspace_members wm
    on wm.workspace_id = r.workspace_id
   and wm.user_id = r.user_id
   and wm.status = 'active'
  where r.status = 'pending'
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

-- 8. Authenticated user sync RPC (strictly scoped to caller's auth.uid() and authorized workspaces)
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
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  if p_workspace_ids is null then
    select coalesce(array_agg(wm.workspace_id), array[]::uuid[])
      into v_authorized_ws
    from public.workspace_members wm
    where wm.user_id = auth.uid()
      and wm.status = 'active';
  else
    select coalesce(array_agg(ws_id), array[]::uuid[])
      into v_authorized_ws
    from unnest(p_workspace_ids) as ws_id
    where private.is_workspace_member(ws_id);
  end if;

  if coalesce(array_length(v_authorized_ws, 1), 0) = 0 then
    return jsonb_build_object('inserted', 0);
  end if;

  return private.sync_workspace_notifications(auth.uid(), v_authorized_ws, now());
end;
$$;

-- 9. Unattended Cron RPC (service_role only — generates notifications across all active users & workspaces)
create or replace function public.run_scheduled_notifications_cron()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select private.sync_workspace_notifications(null, null, now());
$$;

-- Lock down internal helpers vs authorized RPC entrypoints
revoke all on function private.guard_reminder_integrity() from public, anon, authenticated;
revoke all on function private.guard_notification_update() from public, anon, authenticated;
revoke all on function private.handle_reminder_audit() from public, anon, authenticated;
revoke all on function private.sync_workspace_notifications(uuid, uuid[], timestamptz) from public, anon, authenticated;

revoke all on function public.sync_my_notifications(uuid[]) from public, anon;
grant execute on function public.sync_my_notifications(uuid[]) to authenticated;

revoke all on function public.run_scheduled_notifications_cron() from public, anon, authenticated;
grant execute on function public.run_scheduled_notifications_cron() to service_role;

