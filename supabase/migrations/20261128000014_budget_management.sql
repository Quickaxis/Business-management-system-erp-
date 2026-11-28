-- Phase 4 Migration 014: Budget Management, Recurring Budget Periods, Threshold Notifications & Reports
-- NOTE: Created locally for review; DO NOT auto-apply without explicit release sign-off.
-- Additive and compatible with migrations 001-013 (uses transactions.deleted_at from 010 and notifications from 012).

-- 1. Budgets Master Table
create table if not exists public.budgets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 2 and 160),
  budget_kind text not null default 'expense_limit' check (budget_kind in ('expense_limit', 'income_target')),
  scope_type text not null check (scope_type in ('overall', 'category', 'project')),
  amount numeric(14,2) not null check (amount > 0 and amount <= 1000000000),
  currency text not null default 'INR' check (currency = 'INR'),
  category text check (category is null or char_length(trim(category)) between 1 and 80),
  project_id uuid references public.projects(id) on delete set null,
  period_type text not null check (period_type in ('monthly', 'quarterly', 'yearly', 'custom')),
  is_recurring boolean not null default false,
  start_date date not null,
  end_date date not null check (end_date >= start_date),
  alert_thresholds integer[] not null default array[50, 75, 90, 100, 120]::integer[],
  status text not null default 'active' check (status in ('active', 'paused', 'completed', 'archived')),
  notes text check (notes is null or char_length(notes) <= 2000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint budgets_scope_target_check check (
    (scope_type = 'overall' and category is null and project_id is null)
    or (scope_type = 'category' and category is not null and project_id is null)
    or (scope_type = 'project' and project_id is not null and category is null)
  ),
  constraint budgets_custom_recurring_check check (
    not (period_type = 'custom' and is_recurring = true)
  )
);

create index if not exists budgets_workspace_status_idx
  on public.budgets (workspace_id, status, budget_kind, end_date desc);

create index if not exists budgets_project_idx
  on public.budgets (project_id)
  where project_id is not null;

-- 2. Historical & Current Budget Periods Table (Prevents duplicate periods via unique constraint)
create table if not exists public.budget_periods (
  id uuid primary key default gen_random_uuid(),
  budget_id uuid not null references public.budgets(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  period_label text not null check (char_length(trim(period_label)) between 1 and 80),
  period_start date not null,
  period_end date not null check (period_end >= period_start),
  allocated_amount numeric(14,2) not null check (allocated_amount > 0),
  status text not null default 'active' check (status in ('active', 'closed')),
  created_at timestamptz not null default now(),
  constraint budget_periods_unique_window unique (budget_id, period_start, period_end)
);

create index if not exists budget_periods_budget_dates_idx
  on public.budget_periods (budget_id, period_start desc);

create index if not exists budget_periods_workspace_dates_idx
  on public.budget_periods (workspace_id, status, period_end desc);

-- 3. Expand Notifications table constraints cleanly for budget alerts (preserving existing 012 types)
alter table public.notifications drop constraint if exists notifications_event_type_check;
alter table public.notifications
  add constraint notifications_event_type_check check (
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
      'reminder_overdue',
      'budget_threshold',
      'budget_exceeded'
    )
  );

alter table public.notifications drop constraint if exists notifications_entity_type_check;
alter table public.notifications
  add constraint notifications_entity_type_check check (
    entity_type is null
    or entity_type in (
      'transaction',
      'payment_obligation',
      'recurring_schedule',
      'reminder',
      'task',
      'lead',
      'person',
      'project',
      'budget'
    )
  );

-- 4. Pure IST Calendar Period Calculation in PostgreSQL (Never assumes 30-day months)
create or replace function private.compute_budget_period_end(
  p_period_type text,
  p_start_date date,
  p_custom_end date default null
)
returns date
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_month_start date;
  v_q_month integer;
  v_q_start date;
begin
  if p_period_type = 'monthly' then
    v_month_start := date_trunc('month', p_start_date)::date;
    return ((v_month_start + interval '1 month') - interval '1 day')::date;
  elsif p_period_type = 'quarterly' then
    v_q_month := (((extract(month from p_start_date)::integer - 1) / 3) * 3) + 1;
    v_q_start := make_date(extract(year from p_start_date)::integer, v_q_month, 1);
    return ((v_q_start + interval '3 months') - interval '1 day')::date;
  elsif p_period_type = 'yearly' then
    return make_date(extract(year from p_start_date)::integer, 12, 31);
  elsif p_period_type = 'custom' then
    if p_custom_end is null or p_custom_end < p_start_date then
      raise exception 'Custom budget requires an end_date on or after start_date';
    end if;
    return p_custom_end;
  end if;
  raise exception 'Unsupported budget period type: %', p_period_type;
end;
$$;

create or replace function private.format_budget_period_label(
  p_period_type text,
  p_start date,
  p_end date
)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_period_type = 'monthly' then
    return to_char(p_start, 'Mon YYYY');
  elsif p_period_type = 'quarterly' then
    return 'Q' || (((extract(month from p_start)::integer - 1) / 3) + 1)::text || ' ' || extract(year from p_start)::integer::text;
  elsif p_period_type = 'yearly' then
    return 'FY/CY ' || extract(year from p_start)::integer::text;
  end if;
  return p_start::text || ' to ' || p_end::text;
end;
$$;

-- 5. Triggers on public.budgets: updated_at, cross-workspace guard, normalized fields, and initial period creation
drop trigger if exists budgets_set_updated_at on public.budgets;
create trigger budgets_set_updated_at
  before update on public.budgets
  for each row execute function private.set_updated_at();

create or replace function private.guard_budget_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
  clean_thresholds integer[];
begin
  if tg_op = 'INSERT' then
    if coalesce(current_setting('business_os.executing_approval', true), '') <> 'on' then
      new.created_by := coalesce(auth.uid(), new.created_by);
    end if;
    if auth.uid() is not null
       and coalesce(current_setting('business_os.executing_approval', true), '') <> 'on'
       and not private.is_workspace_member(new.workspace_id) then
      raise exception 'You are not authorized to create budgets in this workspace';
    end if;
  else
    if new.workspace_id is distinct from old.workspace_id then
      raise exception 'Budget workspace_id cannot be changed';
    end if;
    if new.budget_kind is distinct from old.budget_kind then
      raise exception 'Budget kind cannot be changed after creation';
    end if;
  end if;

  if new.scope_type = 'overall' then
    new.category := null;
    new.project_id := null;
  elsif new.scope_type = 'category' then
    new.category := nullif(trim(coalesce(new.category, '')), '');
    new.project_id := null;
    if new.category is null then
      raise exception 'Category budget requires a valid category name';
    end if;
  elsif new.scope_type = 'project' then
    new.category := null;
    if new.project_id is null then
      raise exception 'Project budget requires a valid project_id';
    end if;
    select workspace_id into ref_ws from public.projects where id = new.project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked project does not belong to the target workspace';
    end if;
  end if;

  if new.period_type = 'custom' then
    new.is_recurring := false;
  end if;

  new.end_date := private.compute_budget_period_end(new.period_type, new.start_date, new.end_date);

  -- Sanitize, deduplicate & sort alert thresholds (1..1000%)
  select coalesce(array_agg(distinct val order by val asc), array[50, 75, 90, 100, 120]::integer[])
    into clean_thresholds
  from unnest(coalesce(new.alert_thresholds, array[50, 75, 90, 100, 120]::integer[])) as val
  where val between 1 and 1000;

  if coalesce(array_length(clean_thresholds, 1), 0) = 0 then
    clean_thresholds := array[50, 75, 90, 100, 120]::integer[];
  end if;
  new.alert_thresholds := clean_thresholds;

  return new;
end;
$$;

drop trigger if exists budgets_guard_integrity on public.budgets;
create trigger budgets_guard_integrity
  before insert or update on public.budgets
  for each row execute function private.guard_budget_integrity();

create or replace function private.handle_budget_after_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label text := private.format_budget_period_label(new.period_type, new.start_date, new.end_date);
begin
  if tg_op = 'INSERT' then
    insert into public.budget_periods (
      budget_id, workspace_id, period_label, period_start, period_end, allocated_amount, status
    )
    values (
      new.id, new.workspace_id, v_label, new.start_date, new.end_date, new.amount, 'active'
    )
    on conflict (budget_id, period_start, period_end) do nothing;
  elsif tg_op = 'UPDATE' then
    -- Sync allocated_amount and period window on active period row when dates/amount change without duplicating history
    update public.budget_periods
    set
      allocated_amount = new.amount,
      period_label = v_label,
      status = case when new.status in ('completed', 'archived') then 'closed' else 'active' end
    where budget_id = new.id
      and period_start = new.start_date
      and period_end = new.end_date;

    if not found then
      update public.budget_periods
      set status = 'closed'
      where budget_id = new.id
        and status = 'active'
        and (period_start <> new.start_date or period_end <> new.end_date);

      insert into public.budget_periods (
        budget_id, workspace_id, period_label, period_start, period_end, allocated_amount, status
      )
      values (
        new.id, new.workspace_id, v_label, new.start_date, new.end_date, new.amount,
        case when new.status in ('completed', 'archived') then 'closed' else 'active' end
      )
      on conflict (budget_id, period_start, period_end) do update
      set allocated_amount = excluded.allocated_amount,
          period_label = excluded.period_label,
          status = excluded.status;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists budgets_sync_period on public.budgets;
create trigger budgets_sync_period
  after insert or update on public.budgets
  for each row execute function private.handle_budget_after_write();

-- 6. Enable RLS & strict table grants (No DELETE grant on budgets/periods to preserve history)
alter table public.budgets enable row level security;
alter table public.budget_periods enable row level security;

revoke all on public.budgets from public, anon, authenticated;
revoke all on public.budget_periods from public, anon, authenticated;

grant select, insert, update on public.budgets to authenticated;
grant select on public.budget_periods to authenticated;

drop policy if exists "budgets_select_member" on public.budgets;
create policy "budgets_select_member"
  on public.budgets
  for select
  to authenticated
  using (private.is_workspace_member(workspace_id));

drop policy if exists "budgets_insert_member" on public.budgets;
create policy "budgets_insert_member"
  on public.budgets
  for insert
  to authenticated
  with check (
    private.is_workspace_member(workspace_id)
    and (created_by is null or created_by = auth.uid())
  );

drop policy if exists "budgets_update_member" on public.budgets;
create policy "budgets_update_member"
  on public.budgets
  for update
  to authenticated
  using (private.is_workspace_member(workspace_id))
  with check (private.is_workspace_member(workspace_id));

drop policy if exists "budget_periods_select_member" on public.budget_periods;
create policy "budget_periods_select_member"
  on public.budget_periods
  for select
  to authenticated
  using (private.is_workspace_member(workspace_id));

-- 7. Recurring Budget Period Advancement RPC (Safely advances expired recurring periods without duplicates)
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
    select *
    from public.budgets
    where status = 'active'
      and end_date < p_as_of_date
      and (p_workspace_ids is null or workspace_id = any(p_workspace_ids))
    for update skip locked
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
      -- Non-recurring expired budget transitions cleanly to completed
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

  select coalesce(array_agg(ws_id), array[]::uuid[])
    into v_authorized_ws
  from unnest(coalesce(p_workspace_ids, array[]::uuid[])) as ws_id
  where private.is_workspace_member(ws_id);

  return private.advance_due_recurring_budgets(v_authorized_ws, ((now() at time zone 'Asia/Kolkata')::date));
end;
$$;

-- 8. Server-Side Budget Actual Aggregation RPC (Integer-exact numeric precision, excludes soft-deleted & cancelled)
create or replace function public.get_budgets_actual_totals(
  p_workspace_ids uuid[],
  p_from_date date default null,
  p_to_date date default null
)
returns table (
  budget_id uuid,
  actual_amount numeric(16,2),
  pending_amount numeric(16,2),
  settled_tx_count bigint,
  pending_tx_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    b.id as budget_id,
    round(coalesce(sum(t.amount) filter (
      where t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as actual_amount,
    round(coalesce(sum(t.amount) filter (
      where t.status in ('pending', 'initiated')
    ), 0), 2)::numeric(16,2) as pending_amount,
    count(t.id) filter (
      where t.status in ('recorded', 'proof_attached', 'reconciled')
    )::bigint as settled_tx_count,
    count(t.id) filter (
      where t.status in ('pending', 'initiated')
    )::bigint as pending_tx_count
  from public.budgets b
  left join public.transactions t
    on t.workspace_id = b.workspace_id
   and t.deleted_at is null
   and t.status <> 'cancelled'
   and t.direction = case when b.budget_kind = 'income_target' then 'in' else 'out' end
   and (t.transaction_date at time zone 'Asia/Kolkata')::date >= greatest(b.start_date, coalesce(p_from_date, b.start_date))
   and (t.transaction_date at time zone 'Asia/Kolkata')::date <= least(b.end_date, coalesce(p_to_date, b.end_date))
   and (
     b.scope_type = 'overall'
     or (b.scope_type = 'category' and coalesce(nullif(trim(t.category), ''), 'General') = b.category)
     or (b.scope_type = 'project' and t.project_id = b.project_id)
   )
  where b.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
  group by b.id;
$$;

revoke all on function public.get_budgets_actual_totals(uuid[], date, date) from public, anon;
grant execute on function public.get_budgets_actual_totals(uuid[], date, date) to authenticated;

-- 9. Audit Log Trigger for Budgets
create or replace function private.handle_budget_audit()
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
  track_keys text[] := array['name', 'amount', 'scope_type', 'category', 'project_id', 'period_type', 'is_recurring', 'start_date', 'end_date', 'alert_thresholds', 'notes'];
  old_json jsonb;
  new_json jsonb;
begin
  if tg_op = 'UPDATE' and coalesce(current_setting('business_os.advancing_budget', true), '') = 'on' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    resolved_actor := coalesce(auth.uid(), new.created_by);
    actor_label := private.resolve_audit_actor_name(resolved_actor);
    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      new.workspace_id,
      resolved_actor,
      'budgets.created',
      'budgets',
      new.id,
      jsonb_strip_nulls(
        jsonb_build_object(
          'actor_name', actor_label,
          'entity_name', new.name,
          'budget_kind', new.budget_kind,
          'scope_type', new.scope_type,
          'amount', new.amount,
          'period_type', new.period_type,
          'category', new.category,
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
        when 'paused' then 'budgets.paused'
        when 'active' then case when old.status = 'paused' then 'budgets.resumed' else 'budgets.updated' end
        when 'completed' then 'budgets.completed'
        when 'archived' then 'budgets.archived'
        else 'budgets.updated'
      end;

      insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
      values (
        new.workspace_id,
        resolved_actor,
        action_name,
        'budgets',
        new.id,
        jsonb_strip_nulls(
          jsonb_build_object(
            'actor_name', actor_label,
            'entity_name', new.name,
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
        'budgets.updated',
        'budgets',
        new.id,
        jsonb_strip_nulls(
          jsonb_build_object(
            'actor_name', actor_label,
            'entity_name', new.name,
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

drop trigger if exists budgets_audit_change on public.budgets;
create trigger budgets_audit_change
  after insert or update on public.budgets
  for each row execute function private.handle_budget_audit();

-- 10. Dedicated Idempotent Budget Threshold Notification Sync Helper (Invoked alongside sync_workspace_notifications)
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
  where hc.crossed_threshold is not null
    and (p_target_user_id is null or wm.user_id = p_target_user_id)
  on conflict (user_id, dedupe_key) do nothing;

  get diagnostics v_inserted = row_count;
  return v_inserted;
end;
$$;

-- Extend existing sync_my_notifications & cron RPCs to invoke budget threshold checks safely alongside 012 checks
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

  v_base := private.sync_workspace_notifications(auth.uid(), v_authorized_ws, now());
  v_budget_inserted := private.sync_budget_threshold_notifications(auth.uid(), v_authorized_ws, now());

  return jsonb_build_object(
    'inserted', coalesce((v_base ->> 'inserted')::integer, 0) + v_budget_inserted
  );
end;
$$;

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
  v_base := private.sync_workspace_notifications(null, null, now());
  v_budget_inserted := private.sync_budget_threshold_notifications(null, null, now());
  return jsonb_build_object(
    'inserted', coalesce((v_base ->> 'inserted')::integer, 0) + v_budget_inserted
  );
end;
$$;

-- Lock down internal helpers vs authorized RPCs
revoke all on function private.compute_budget_period_end(text, date, date) from public, anon, authenticated;
revoke all on function private.format_budget_period_label(text, date, date) from public, anon, authenticated;
revoke all on function private.guard_budget_integrity() from public, anon, authenticated;
revoke all on function private.handle_budget_after_write() from public, anon, authenticated;
revoke all on function private.advance_due_recurring_budgets(uuid[], date) from public, anon, authenticated;
revoke all on function private.handle_budget_audit() from public, anon, authenticated;
revoke all on function private.sync_budget_threshold_notifications(uuid, uuid[], timestamptz) from public, anon, authenticated;

revoke all on function public.advance_my_recurring_budgets(uuid[]) from public, anon;
grant execute on function public.advance_my_recurring_budgets(uuid[]) to authenticated;

revoke all on function public.run_scheduled_notifications_cron() from public, anon, authenticated;
grant execute on function public.run_scheduled_notifications_cron() to service_role;

