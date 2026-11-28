-- Phase 4 Migration 013: Advanced Financial Reports & Performance Indexes
-- NOTE: Created locally for review; DO NOT auto-apply without explicit release sign-off.
-- Additive and non-destructive. Builds cleanly on migrations 001-012 (uses transactions.deleted_at from 010).

-- 1. Filtered reporting performance indexes on public.transactions (partial on active non-deleted rows)
create index if not exists transactions_active_ws_cat_date_idx
  on public.transactions (workspace_id, category, transaction_date desc)
  where deleted_at is null;

create index if not exists transactions_active_ws_method_date_idx
  on public.transactions (workspace_id, payment_method, transaction_date desc)
  where deleted_at is null;

create index if not exists transactions_active_project_date_idx
  on public.transactions (project_id, transaction_date desc)
  where deleted_at is null and project_id is not null;

-- 2. Parameterized Summary & Comparison RPC (respects direction, category, person, project, method & soft deletes)
create or replace function public.get_advanced_reports_summary(
  p_workspace_ids uuid[],
  p_from timestamptz,
  p_to timestamptz,
  p_prev_from timestamptz,
  p_prev_to timestamptz,
  p_direction text default null,
  p_category text default null,
  p_person_id uuid default null,
  p_project_id uuid default null,
  p_payment_method text default null
)
returns table (
  received_in_period numeric(16,2),
  paid_in_period numeric(16,2),
  net_cash_flow numeric(16,2),
  prev_received_in_period numeric(16,2),
  prev_paid_in_period numeric(16,2),
  pending_in_period numeric(16,2),
  pending_out_period numeric(16,2),
  settled_tx_count bigint,
  pending_tx_count bigint,
  total_receivables numeric(16,2),
  receivables_count bigint,
  total_payables numeric(16,2),
  payables_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with scoped_tx as (
    select
      t.direction,
      t.amount,
      t.status,
      t.transaction_date
    from public.transactions t
    where t.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
      and t.deleted_at is null
      and t.status <> 'cancelled'
      and (nullif(trim(p_direction), '') is null or t.direction = p_direction)
      and (nullif(trim(p_category), '') is null or t.category = p_category)
      and (p_person_id is null or t.person_id = p_person_id)
      and (p_project_id is null or t.project_id = p_project_id)
      and (nullif(trim(p_payment_method), '') is null or t.payment_method = p_payment_method)
  ),
  tx_agg as (
    select
      round(coalesce(sum(s.amount) filter (
        where s.direction = 'in'
          and s.status in ('recorded', 'proof_attached', 'reconciled')
          and (p_from is null or s.transaction_date >= p_from)
          and (p_to is null or s.transaction_date <= p_to)
      ), 0), 2)::numeric(16,2) as received_in_period,
      round(coalesce(sum(s.amount) filter (
        where s.direction = 'out'
          and s.status in ('recorded', 'proof_attached', 'reconciled')
          and (p_from is null or s.transaction_date >= p_from)
          and (p_to is null or s.transaction_date <= p_to)
      ), 0), 2)::numeric(16,2) as paid_in_period,
      round(coalesce(sum(s.amount) filter (
        where s.direction = 'in'
          and s.status in ('recorded', 'proof_attached', 'reconciled')
          and p_prev_from is not null
          and p_prev_to is not null
          and s.transaction_date >= p_prev_from
          and s.transaction_date <= p_prev_to
      ), 0), 2)::numeric(16,2) as prev_received_in_period,
      round(coalesce(sum(s.amount) filter (
        where s.direction = 'out'
          and s.status in ('recorded', 'proof_attached', 'reconciled')
          and p_prev_from is not null
          and p_prev_to is not null
          and s.transaction_date >= p_prev_from
          and s.transaction_date <= p_prev_to
      ), 0), 2)::numeric(16,2) as prev_paid_in_period,
      round(coalesce(sum(s.amount) filter (
        where s.direction = 'in'
          and s.status in ('pending', 'initiated')
          and (p_from is null or s.transaction_date >= p_from)
          and (p_to is null or s.transaction_date <= p_to)
      ), 0), 2)::numeric(16,2) as pending_in_period,
      round(coalesce(sum(s.amount) filter (
        where s.direction = 'out'
          and s.status in ('pending', 'initiated')
          and (p_from is null or s.transaction_date >= p_from)
          and (p_to is null or s.transaction_date <= p_to)
      ), 0), 2)::numeric(16,2) as pending_out_period,
      count(*) filter (
        where s.status in ('recorded', 'proof_attached', 'reconciled')
          and (p_from is null or s.transaction_date >= p_from)
          and (p_to is null or s.transaction_date <= p_to)
      )::bigint as settled_tx_count,
      count(*) filter (
        where s.status in ('pending', 'initiated')
          and (p_from is null or s.transaction_date >= p_from)
          and (p_to is null or s.transaction_date <= p_to)
      )::bigint as pending_tx_count
    from scoped_tx s
  ),
  ob_agg as (
    select
      round(coalesce(sum(greatest(0::numeric, o.expected_amount - o.settled_amount)) filter (
        where o.direction = 'receivable'
          and o.status in ('open', 'partial')
      ), 0), 2)::numeric(16,2) as total_receivables,
      count(*) filter (
        where o.direction = 'receivable'
          and o.status in ('open', 'partial')
      )::bigint as receivables_count,
      round(coalesce(sum(greatest(0::numeric, o.expected_amount - o.settled_amount)) filter (
        where o.direction = 'payable'
          and o.status in ('open', 'partial')
      ), 0), 2)::numeric(16,2) as total_payables,
      count(*) filter (
        where o.direction = 'payable'
          and o.status in ('open', 'partial')
      )::bigint as payables_count
    from public.payment_obligations o
    where o.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
      and (p_person_id is null or o.person_id = p_person_id)
      and (p_project_id is null or o.project_id = p_project_id)
  )
  select
    tx.received_in_period,
    tx.paid_in_period,
    round(tx.received_in_period - tx.paid_in_period, 2)::numeric(16,2) as net_cash_flow,
    tx.prev_received_in_period,
    tx.prev_paid_in_period,
    tx.pending_in_period,
    tx.pending_out_period,
    tx.settled_tx_count,
    tx.pending_tx_count,
    ob.total_receivables,
    ob.receivables_count,
    ob.total_payables,
    ob.payables_count
  from tx_agg tx
  cross join ob_agg ob;
$$;

-- 3. Period-Scoped People Financial Report RPC
create or replace function public.get_reports_people_summary(
  p_workspace_ids uuid[],
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_direction text default null,
  p_category text default null,
  p_project_id uuid default null,
  p_payment_method text default null
)
returns table (
  person_id uuid,
  received numeric(16,2),
  paid numeric(16,2),
  pending_in numeric(16,2),
  pending_out numeric(16,2),
  settled_count bigint,
  pending_count bigint,
  open_receivable numeric(16,2),
  open_payable numeric(16,2)
)
language sql
stable
security invoker
set search_path = ''
as $$
  with tx_people as (
    select
      t.person_id,
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'in'
          and t.status in ('recorded', 'proof_attached', 'reconciled')
      ), 0), 2)::numeric(16,2) as received,
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'out'
          and t.status in ('recorded', 'proof_attached', 'reconciled')
      ), 0), 2)::numeric(16,2) as paid,
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'in'
          and t.status in ('pending', 'initiated')
      ), 0), 2)::numeric(16,2) as pending_in,
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'out'
          and t.status in ('pending', 'initiated')
      ), 0), 2)::numeric(16,2) as pending_out,
      count(*) filter (
        where t.status in ('recorded', 'proof_attached', 'reconciled')
      )::bigint as settled_count,
      count(*) filter (
        where t.status in ('pending', 'initiated')
      )::bigint as pending_count
    from public.transactions t
    where t.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
      and t.deleted_at is null
      and t.status <> 'cancelled'
      and t.person_id is not null
      and (p_from is null or t.transaction_date >= p_from)
      and (p_to is null or t.transaction_date <= p_to)
      and (nullif(trim(p_direction), '') is null or t.direction = p_direction)
      and (nullif(trim(p_category), '') is null or t.category = p_category)
      and (p_project_id is null or t.project_id = p_project_id)
      and (nullif(trim(p_payment_method), '') is null or t.payment_method = p_payment_method)
    group by t.person_id
  ),
  ob_people as (
    select
      o.person_id,
      round(coalesce(sum(greatest(0::numeric, o.expected_amount - o.settled_amount)) filter (
        where o.direction = 'receivable'
          and o.status in ('open', 'partial')
      ), 0), 2)::numeric(16,2) as open_receivable,
      round(coalesce(sum(greatest(0::numeric, o.expected_amount - o.settled_amount)) filter (
        where o.direction = 'payable'
          and o.status in ('open', 'partial')
      ), 0), 2)::numeric(16,2) as open_payable
    from public.payment_obligations o
    where o.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
      and o.person_id is not null
      and o.status in ('open', 'partial')
      and (p_project_id is null or o.project_id = p_project_id)
    group by o.person_id
  )
  select
    coalesce(tp.person_id, op.person_id) as person_id,
    coalesce(tp.received, 0)::numeric(16,2) as received,
    coalesce(tp.paid, 0)::numeric(16,2) as paid,
    coalesce(tp.pending_in, 0)::numeric(16,2) as pending_in,
    coalesce(tp.pending_out, 0)::numeric(16,2) as pending_out,
    coalesce(tp.settled_count, 0)::bigint as settled_count,
    coalesce(tp.pending_count, 0)::bigint as pending_count,
    coalesce(op.open_receivable, 0)::numeric(16,2) as open_receivable,
    coalesce(op.open_payable, 0)::numeric(16,2) as open_payable
  from tx_people tp
  full outer join ob_people op on op.person_id = tp.person_id
  order by (coalesce(tp.received, 0) + coalesce(tp.paid, 0) + coalesce(op.open_receivable, 0) + coalesce(op.open_payable, 0)) desc;
$$;

-- 4. Period-Scoped Project Financial Report RPC
create or replace function public.get_reports_projects_summary(
  p_workspace_ids uuid[],
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_direction text default null,
  p_category text default null,
  p_person_id uuid default null,
  p_payment_method text default null
)
returns table (
  project_id uuid,
  received numeric(16,2),
  paid numeric(16,2),
  pending_in numeric(16,2),
  pending_out numeric(16,2),
  settled_count bigint,
  pending_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    t.project_id,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'in'
        and t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as received,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'out'
        and t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as paid,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'in'
        and t.status in ('pending', 'initiated')
    ), 0), 2)::numeric(16,2) as pending_in,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'out'
        and t.status in ('pending', 'initiated')
    ), 0), 2)::numeric(16,2) as pending_out,
    count(*) filter (
      where t.status in ('recorded', 'proof_attached', 'reconciled')
    )::bigint as settled_count,
    count(*) filter (
      where t.status in ('pending', 'initiated')
    )::bigint as pending_count
  from public.transactions t
  where t.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
    and t.deleted_at is null
    and t.status <> 'cancelled'
    and t.project_id is not null
    and (p_from is null or t.transaction_date >= p_from)
    and (p_to is null or t.transaction_date <= p_to)
    and (nullif(trim(p_direction), '') is null or t.direction = p_direction)
    and (nullif(trim(p_category), '') is null or t.category = p_category)
    and (p_person_id is null or t.person_id = p_person_id)
    and (nullif(trim(p_payment_method), '') is null or t.payment_method = p_payment_method)
  group by t.project_id
  order by (
    coalesce(sum(t.amount) filter (where t.status in ('recorded', 'proof_attached', 'reconciled')), 0)
  ) desc;
$$;

revoke all on function public.get_advanced_reports_summary(uuid[], timestamptz, timestamptz, timestamptz, timestamptz, text, text, uuid, uuid, text) from public, anon;
grant execute on function public.get_advanced_reports_summary(uuid[], timestamptz, timestamptz, timestamptz, timestamptz, text, text, uuid, uuid, text) to authenticated;

revoke all on function public.get_reports_people_summary(uuid[], timestamptz, timestamptz, text, text, uuid, text) from public, anon;
grant execute on function public.get_reports_people_summary(uuid[], timestamptz, timestamptz, text, text, uuid, text) to authenticated;

revoke all on function public.get_reports_projects_summary(uuid[], timestamptz, timestamptz, text, text, uuid, text) from public, anon;
grant execute on function public.get_reports_projects_summary(uuid[], timestamptz, timestamptz, text, text, uuid, text) to authenticated;

