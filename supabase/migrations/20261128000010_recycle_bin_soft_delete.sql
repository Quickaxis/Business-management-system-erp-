-- Phase 4 Migration 010: Recycle Bin Soft Delete, Restore, Guards & Financial Aggregation Filters
-- NOTE: Created locally for review; DO NOT auto-apply without explicit release sign-off.
-- Additive and non-destructive. Works cleanly on top of migrations 001-009.

-- 1. Soft-delete columns & partial indexes on supported deletable entities
alter table public.transactions
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references auth.users(id) on delete set null;

create index if not exists transactions_active_workspace_date_idx
  on public.transactions (workspace_id, transaction_date desc)
  where deleted_at is null;

create index if not exists transactions_recycled_workspace_idx
  on public.transactions (workspace_id, deleted_at desc)
  where deleted_at is not null;

alter table public.document_metadata
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by uuid references auth.users(id) on delete set null;

create index if not exists document_metadata_active_workspace_idx
  on public.document_metadata (workspace_id, created_at desc)
  where deleted_at is null;

create index if not exists document_metadata_recycled_workspace_idx
  on public.document_metadata (workspace_id, deleted_at desc)
  where deleted_at is not null;

-- 2. Recompute obligation settlements strictly excluding soft-deleted transactions
create or replace function private.recompute_obligation_settlement(target_obligation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  ob_direction text;
  exp_amount numeric(14,2);
  curr_status text;
  expected_tx_direction text;
  total_settled numeric(14,2);
begin
  if target_obligation_id is null then
    return;
  end if;

  select direction, expected_amount, status
    into ob_direction, exp_amount, curr_status
  from public.payment_obligations
  where id = target_obligation_id
  for update;

  if not found then
    return;
  end if;

  expected_tx_direction := case ob_direction
    when 'receivable' then 'in'
    else 'out'
  end;

  select coalesce(sum(amount), 0)
    into total_settled
  from public.transactions
  where obligation_id = target_obligation_id
    and deleted_at is null
    and direction = expected_tx_direction
    and status in ('recorded', 'proof_attached', 'reconciled');

  perform set_config('business_os.recomputing_obligation', 'on', true);

  update public.payment_obligations
  set settled_amount = total_settled,
      status = case
        when curr_status = 'cancelled' then 'cancelled'
        when total_settled >= exp_amount then 'settled'
        when total_settled > 0 then 'partial'
        else 'open'
      end
  where id = target_obligation_id;

  perform set_config('business_os.recomputing_obligation', 'off', true);
exception
  when others then
    perform set_config('business_os.recomputing_obligation', 'off', true);
    raise;
end;
$$;

-- 3. Soft-delete transition & permanent deletion integrity guards (enforces owner permission & server-stamped deleted_by)
create or replace function private.guard_soft_delete_transition()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Prevent non-restoration edits on records currently sitting in Recycle Bin,
  -- while permitting system FK ON DELETE SET NULL cascades cleanly.
  if old.deleted_at is not null and new.deleted_at is not null then
    if tg_table_name = 'transactions'
       and old.workspace_id is not distinct from new.workspace_id
       and old.direction is not distinct from new.direction
       and old.amount is not distinct from new.amount
       and old.currency is not distinct from new.currency
       and old.transaction_date is not distinct from new.transaction_date
       and old.purpose is not distinct from new.purpose
       and old.category is not distinct from new.category
       and old.payment_method is not distinct from new.payment_method
       and old.reference_number is not distinct from new.reference_number
       and old.status is not distinct from new.status
       and old.notes is not distinct from new.notes
       and (new.person_id is null or new.person_id is not distinct from old.person_id)
       and (new.project_id is null or new.project_id is not distinct from old.project_id)
       and (new.obligation_id is null or new.obligation_id is not distinct from old.obligation_id) then
      return new;
    elsif tg_table_name = 'document_metadata'
       and old.workspace_id is not distinct from new.workspace_id
       and old.category is not distinct from new.category
       and old.title is not distinct from new.title
       and old.file_name is not distinct from new.file_name
       and old.r2_object_key is not distinct from new.r2_object_key
       and (new.person_id is null or new.person_id is not distinct from old.person_id)
       and (new.transaction_id is null or new.transaction_id is not distinct from old.transaction_id)
       and (new.project_id is null or new.project_id is not distinct from old.project_id) then
      return new;
    end if;
    raise exception 'Cannot modify a recycled record. Restore it first.';
  end if;

  -- Changing deleted_at (moving to Recycle Bin or restoring) requires workspace owner permission
  if new.deleted_at is distinct from old.deleted_at then
    if auth.uid() is not null and not private.is_workspace_owner(new.workspace_id) then
      raise exception 'Only the workspace owner may move records to or restore from the Recycle Bin';
    end if;

    if old.deleted_at is null and new.deleted_at is not null then
      -- Always stamp deleted_by authoritatively in PostgreSQL
      new.deleted_by := auth.uid();
    elsif old.deleted_at is not null and new.deleted_at is null then
      new.deleted_by := null;
    end if;
  elsif new.deleted_by is distinct from old.deleted_by then
    raise exception 'deleted_by is system-maintained';
  end if;

  return new;
end;
$$;

drop trigger if exists transactions_guard_soft_delete on public.transactions;
create trigger transactions_guard_soft_delete
  before update on public.transactions
  for each row execute function private.guard_soft_delete_transition();

drop trigger if exists document_metadata_guard_soft_delete on public.document_metadata;
create trigger document_metadata_guard_soft_delete
  before update on public.document_metadata
  for each row execute function private.guard_soft_delete_transition();

create or replace function private.guard_permanent_delete_from_recycle_bin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null and not private.is_workspace_owner(old.workspace_id) then
    raise exception 'Only the workspace owner may permanently delete records';
  end if;

  if old.deleted_at is null then
    raise exception 'Record must be moved to the Recycle Bin before permanent deletion';
  end if;

  if tg_table_name = 'transactions' then
    if exists (
      select 1
      from public.document_metadata dm
      where dm.transaction_id = old.id
    ) then
      raise exception 'Cannot permanently delete transaction while linked payment proof documents still exist';
    end if;
  elsif tg_table_name = 'document_metadata' then
    if exists (
      select 1
      from public.person_upi_accounts ua
      where ua.qr_document_id = old.id
    ) then
      raise exception 'Cannot permanently delete document while it is linked as a UPI QR code';
    end if;
  end if;

  return old;
end;
$$;

drop trigger if exists transactions_guard_permanent_delete on public.transactions;
create trigger transactions_guard_permanent_delete
  before delete on public.transactions
  for each row execute function private.guard_permanent_delete_from_recycle_bin();

drop trigger if exists document_metadata_guard_permanent_delete on public.document_metadata;
create trigger document_metadata_guard_permanent_delete
  before delete on public.document_metadata
  for each row execute function private.guard_permanent_delete_from_recycle_bin();

-- 4. Update all 6 financial SQL RPCs so soft-deleted transactions are strictly excluded from totals
create or replace function public.get_dashboard_financial_summary(
  p_workspace_ids uuid[],
  p_from timestamptz,
  p_to timestamptz,
  p_prev_from timestamptz,
  p_prev_to timestamptz
)
returns table (
  received_in_period numeric(16,2),
  paid_in_period numeric(16,2),
  net_cash_flow numeric(16,2),
  prev_received_in_period numeric(16,2),
  prev_paid_in_period numeric(16,2),
  pending_in_period numeric(16,2),
  pending_out_period numeric(16,2),
  pending_in_total numeric(16,2),
  pending_out_total numeric(16,2),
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
  with tx_agg as (
    select
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'in'
          and t.status in ('recorded', 'proof_attached', 'reconciled')
          and (p_from is null or t.transaction_date >= p_from)
          and (p_to is null or t.transaction_date <= p_to)
      ), 0), 2)::numeric(16,2) as received_in_period,
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'out'
          and t.status in ('recorded', 'proof_attached', 'reconciled')
          and (p_from is null or t.transaction_date >= p_from)
          and (p_to is null or t.transaction_date <= p_to)
      ), 0), 2)::numeric(16,2) as paid_in_period,
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'in'
          and t.status in ('recorded', 'proof_attached', 'reconciled')
          and p_prev_from is not null
          and p_prev_to is not null
          and t.transaction_date >= p_prev_from
          and t.transaction_date <= p_prev_to
      ), 0), 2)::numeric(16,2) as prev_received_in_period,
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'out'
          and t.status in ('recorded', 'proof_attached', 'reconciled')
          and p_prev_from is not null
          and p_prev_to is not null
          and t.transaction_date >= p_prev_from
          and t.transaction_date <= p_prev_to
      ), 0), 2)::numeric(16,2) as prev_paid_in_period,
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'in'
          and t.status in ('pending', 'initiated')
          and (p_from is null or t.transaction_date >= p_from)
          and (p_to is null or t.transaction_date <= p_to)
      ), 0), 2)::numeric(16,2) as pending_in_period,
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'out'
          and t.status in ('pending', 'initiated')
          and (p_from is null or t.transaction_date >= p_from)
          and (p_to is null or t.transaction_date <= p_to)
      ), 0), 2)::numeric(16,2) as pending_out_period,
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'in'
          and t.status in ('pending', 'initiated')
      ), 0), 2)::numeric(16,2) as pending_in_total,
      round(coalesce(sum(t.amount) filter (
        where t.direction = 'out'
          and t.status in ('pending', 'initiated')
      ), 0), 2)::numeric(16,2) as pending_out_total,
      count(*) filter (
        where t.status in ('pending', 'initiated')
      )::bigint as pending_tx_count
    from public.transactions t
    where t.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
      and t.deleted_at is null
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
  )
  select
    tx.received_in_period,
    tx.paid_in_period,
    round(tx.received_in_period - tx.paid_in_period, 2)::numeric(16,2) as net_cash_flow,
    tx.prev_received_in_period,
    tx.prev_paid_in_period,
    tx.pending_in_period,
    tx.pending_out_period,
    tx.pending_in_total,
    tx.pending_out_total,
    tx.pending_tx_count,
    ob.total_receivables,
    ob.receivables_count,
    ob.total_payables,
    ob.payables_count
  from tx_agg tx
  cross join ob_agg ob;
$$;

create or replace function public.get_monthly_cashflow_series(
  p_workspace_ids uuid[],
  p_since timestamptz,
  p_until timestamptz,
  p_tz text default 'Asia/Kolkata'
)
returns table (
  month_key text,
  received numeric(16,2),
  paid numeric(16,2)
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    to_char(date_trunc('month', t.transaction_date at time zone coalesce(nullif(p_tz, ''), 'Asia/Kolkata')), 'YYYY-MM') as month_key,
    round(coalesce(sum(t.amount) filter (where t.direction = 'in'), 0), 2)::numeric(16,2) as received,
    round(coalesce(sum(t.amount) filter (where t.direction = 'out'), 0), 2)::numeric(16,2) as paid
  from public.transactions t
  where t.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
    and t.deleted_at is null
    and t.status in ('recorded', 'proof_attached', 'reconciled')
    and (p_since is null or t.transaction_date >= p_since)
    and (p_until is null or t.transaction_date <= p_until)
  group by 1
  order by 1 asc;
$$;

create or replace function public.get_people_financial_totals(
  p_workspace_ids uuid[]
)
returns table (
  person_id uuid,
  total_received numeric(16,2),
  total_paid numeric(16,2),
  pending_received numeric(16,2),
  pending_paid numeric(16,2),
  last_transaction_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    t.person_id,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'in'
        and t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as total_received,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'out'
        and t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as total_paid,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'in'
        and t.status in ('pending', 'initiated')
    ), 0), 2)::numeric(16,2) as pending_received,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'out'
        and t.status in ('pending', 'initiated')
    ), 0), 2)::numeric(16,2) as pending_paid,
    max(t.transaction_date) filter (
      where t.status in ('recorded', 'proof_attached', 'reconciled')
    ) as last_transaction_at
  from public.transactions t
  where t.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
    and t.deleted_at is null
    and t.person_id is not null
  group by t.person_id;
$$;

create or replace function public.get_projects_financial_totals(
  p_workspace_ids uuid[]
)
returns table (
  project_id uuid,
  total_inflow numeric(16,2),
  total_outflow numeric(16,2),
  pending_inflow numeric(16,2),
  pending_outflow numeric(16,2)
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
    ), 0), 2)::numeric(16,2) as total_inflow,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'out'
        and t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as total_outflow,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'in'
        and t.status in ('pending', 'initiated')
    ), 0), 2)::numeric(16,2) as pending_inflow,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'out'
        and t.status in ('pending', 'initiated')
    ), 0), 2)::numeric(16,2) as pending_outflow
  from public.transactions t
  where t.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
    and t.deleted_at is null
    and t.project_id is not null
  group by t.project_id;
$$;

create or replace function public.get_reports_workspace_summary(
  p_workspace_ids uuid[],
  p_from timestamptz default null,
  p_to timestamptz default null
)
returns table (
  workspace_id uuid,
  received numeric(16,2),
  paid numeric(16,2),
  net_cash_flow numeric(16,2),
  pending_in numeric(16,2),
  pending_out numeric(16,2),
  tx_count bigint,
  pending_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    t.workspace_id,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'in'
        and t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as received,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'out'
        and t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as paid,
    round(
      coalesce(sum(t.amount) filter (
        where t.direction = 'in'
          and t.status in ('recorded', 'proof_attached', 'reconciled')
      ), 0)
      - coalesce(sum(t.amount) filter (
        where t.direction = 'out'
          and t.status in ('recorded', 'proof_attached', 'reconciled')
      ), 0),
      2
    )::numeric(16,2) as net_cash_flow,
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
    )::bigint as tx_count,
    count(*) filter (
      where t.status in ('pending', 'initiated')
    )::bigint as pending_count
  from public.transactions t
  where t.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
    and t.deleted_at is null
    and (p_from is null or t.transaction_date >= p_from)
    and (p_to is null or t.transaction_date <= p_to)
  group by t.workspace_id;
$$;

create or replace function public.get_reports_category_summary(
  p_workspace_ids uuid[],
  p_from timestamptz default null,
  p_to timestamptz default null
)
returns table (
  category text,
  received numeric(16,2),
  paid numeric(16,2),
  pending_in numeric(16,2),
  pending_out numeric(16,2)
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    coalesce(nullif(trim(t.category), ''), 'General') as category,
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
    ), 0), 2)::numeric(16,2) as pending_out
  from public.transactions t
  where t.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
    and t.deleted_at is null
    and t.status <> 'cancelled'
    and (p_from is null or t.transaction_date >= p_from)
    and (p_to is null or t.transaction_date <= p_to)
  group by 1
  order by (
    coalesce(sum(t.amount) filter (where t.status in ('recorded', 'proof_attached', 'reconciled')), 0)
  ) desc, 1 asc;
$$;

-- 5. Update transaction & document audit triggers cleanly to emit soft_deleted, restored, and permanent delete events
create or replace function private.handle_transaction_after_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved_actor uuid;
  actor_label text;
  diff_items jsonb := '[]'::jsonb;
begin
  if tg_op = 'INSERT' then
    perform private.recompute_obligation_settlement(new.obligation_id);
    resolved_actor := coalesce(auth.uid(), new.created_by);
    actor_label := private.resolve_audit_actor_name(resolved_actor);

    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      new.workspace_id,
      resolved_actor,
      'transaction.created',
      'transaction',
      new.id,
      jsonb_strip_nulls(
        jsonb_build_object(
          'actor_name', actor_label,
          'entity_name', new.purpose,
          'direction', new.direction,
          'amount', new.amount,
          'purpose', new.purpose,
          'category', new.category,
          'payment_method', new.payment_method,
          'status', new.status,
          'reference_number', new.reference_number,
          'person_id', new.person_id,
          'project_id', new.project_id,
          'source', 'db_trigger'
        )
      )
    );
    return new;
  elsif tg_op = 'UPDATE' then
    if old.obligation_id is distinct from new.obligation_id
       or old.amount is distinct from new.amount
       or old.direction is distinct from new.direction
       or old.status is distinct from new.status
       or old.deleted_at is distinct from new.deleted_at then
      if old.obligation_id is distinct from new.obligation_id then
        perform private.recompute_obligation_settlement(old.obligation_id);
      end if;
      perform private.recompute_obligation_settlement(new.obligation_id);
    end if;

    resolved_actor := auth.uid();
    actor_label := private.resolve_audit_actor_name(resolved_actor);

    if old.deleted_at is null and new.deleted_at is not null then
      insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
      values (
        new.workspace_id,
        resolved_actor,
        'transaction.soft_deleted',
        'transaction',
        new.id,
        jsonb_strip_nulls(
          jsonb_build_object(
            'actor_name', actor_label,
            'entity_name', new.purpose,
            'direction', new.direction,
            'amount', new.amount,
            'purpose', new.purpose,
            'category', new.category,
            'payment_method', new.payment_method,
            'status', new.status,
            'deletion_mode', 'recycle_bin',
            'source', 'db_trigger'
          )
        )
      );
      return new;
    elsif old.deleted_at is not null and new.deleted_at is null then
      insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
      values (
        new.workspace_id,
        resolved_actor,
        'transaction.restored',
        'transaction',
        new.id,
        jsonb_strip_nulls(
          jsonb_build_object(
            'actor_name', actor_label,
            'entity_name', new.purpose,
            'direction', new.direction,
            'amount', new.amount,
            'purpose', new.purpose,
            'category', new.category,
            'status', new.status,
            'source', 'db_trigger'
          )
        )
      );
      return new;
    end if;

    if old.amount is distinct from new.amount then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'amount', 'label', 'Amount', 'previous', old.amount, 'next', new.amount));
    end if;
    if old.direction is distinct from new.direction then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'direction', 'label', 'Direction', 'previous', old.direction, 'next', new.direction));
    end if;
    if old.purpose is distinct from new.purpose then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'purpose', 'label', 'Purpose', 'previous', old.purpose, 'next', new.purpose));
    end if;
    if old.category is distinct from new.category then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'category', 'label', 'Category', 'previous', old.category, 'next', new.category));
    end if;
    if old.payment_method is distinct from new.payment_method then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'payment_method', 'label', 'Payment Method', 'previous', old.payment_method, 'next', new.payment_method));
    end if;
    if old.status is distinct from new.status then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'status', 'label', 'Status', 'previous', old.status, 'next', new.status));
    end if;
    if old.reference_number is distinct from new.reference_number then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'reference_number', 'label', 'Reference Number', 'previous', old.reference_number, 'next', new.reference_number));
    end if;
    if old.transaction_date is distinct from new.transaction_date then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'transaction_date', 'label', 'Transaction Date', 'previous', old.transaction_date, 'next', new.transaction_date));
    end if;
    if old.notes is distinct from new.notes then
      diff_items := diff_items || jsonb_build_array(
        jsonb_build_object(
          'field', 'notes',
          'label', 'Notes',
          'previous', private.mask_audit_field_value('notes', to_jsonb(old.notes)),
          'next', private.mask_audit_field_value('notes', to_jsonb(new.notes))
        )
      );
    end if;

    if jsonb_array_length(diff_items) > 0 then
      insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
      values (
        new.workspace_id,
        resolved_actor,
        'transaction.updated',
        'transaction',
        new.id,
        jsonb_strip_nulls(
          jsonb_build_object(
            'actor_name', actor_label,
            'entity_name', new.purpose,
            'direction', new.direction,
            'purpose', new.purpose,
            'previous_amount', old.amount,
            'new_amount', new.amount,
            'previous_status', old.status,
            'new_status', new.status,
            'changes', diff_items,
            'source', 'db_trigger'
          )
        )
      );
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    perform private.recompute_obligation_settlement(old.obligation_id);
    resolved_actor := auth.uid();
    actor_label := private.resolve_audit_actor_name(resolved_actor);

    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      old.workspace_id,
      resolved_actor,
      'transaction.deleted',
      'transaction',
      old.id,
      jsonb_strip_nulls(
        jsonb_build_object(
          'actor_name', actor_label,
          'entity_name', old.purpose,
          'direction', old.direction,
          'amount', old.amount,
          'purpose', old.purpose,
          'category', old.category,
          'payment_method', old.payment_method,
          'status', old.status,
          'transaction_date', old.transaction_date,
          'permanent', true,
          'source', 'db_trigger'
        )
      )
    );
    return old;
  end if;
  return null;
end;
$$;

create or replace function private.audit_workspace_entity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  row_data jsonb;
  old_data jsonb;
  target_ws uuid;
  target_id uuid;
  actor_id uuid;
  actor_label text;
  action_name text;
  entity_label text;
  diff_items jsonb := '[]'::jsonb;
  key_name text;
  track_keys text[];
  old_deleted text;
  new_deleted text;
  is_permanent boolean := false;
begin
  row_data := to_jsonb(coalesce(new, old));
  old_data := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;
  old_deleted := nullif(old_data ->> 'deleted_at', '');
  new_deleted := nullif(row_data ->> 'deleted_at', '');

  if tg_op = 'DELETE' then
    target_ws := old.workspace_id;
    target_id := old.id;
    action_name := tg_table_name || '.deleted';
    actor_id := auth.uid();
    is_permanent := (tg_table_name = 'document_metadata');
  elsif tg_op = 'UPDATE' then
    target_ws := new.workspace_id;
    target_id := new.id;
    actor_id := auth.uid();
    if old_deleted is null and new_deleted is not null then
      action_name := tg_table_name || '.soft_deleted';
    elsif old_deleted is not null and new_deleted is null then
      action_name := tg_table_name || '.restored';
    else
      action_name := tg_table_name || '.updated';
    end if;
  else
    target_ws := new.workspace_id;
    target_id := new.id;
    action_name := tg_table_name || '.created';
    actor_id := coalesce(
      auth.uid(),
      nullif(row_data ->> 'created_by', '')::uuid,
      nullif(row_data ->> 'uploaded_by', '')::uuid
    );
  end if;

  actor_label := private.resolve_audit_actor_name(actor_id);

  entity_label := coalesce(
    row_data ->> 'full_name',
    row_data ->> 'lead_name',
    row_data ->> 'name',
    row_data ->> 'title',
    row_data ->> 'file_name',
    ''
  );

  if tg_op = 'UPDATE' and action_name = tg_table_name || '.updated' then
    track_keys := case tg_table_name
      when 'people' then array['full_name', 'mobile', 'email', 'roles', 'city', 'address', 'business_name', 'gstin', 'notes']
      when 'projects' then array['name', 'location', 'status', 'start_date', 'expected_completion_date', 'budget', 'description']
      when 'leads' then array['lead_name', 'mobile', 'email', 'stage', 'priority', 'expected_value', 'next_follow_up_at']
      when 'tasks' then array['title', 'status', 'priority', 'due_at', 'completed_at']
      when 'payment_obligations' then array['title', 'expected_amount', 'settled_amount', 'due_date', 'status']
      when 'document_metadata' then array['title', 'category', 'file_name']
      else array[]::text[]
    end;

    foreach key_name in array track_keys loop
      if (old_data -> key_name) is distinct from (row_data -> key_name) then
        diff_items := diff_items || jsonb_build_array(
          jsonb_build_object(
            'field', key_name,
            'label', initcap(replace(key_name, '_', ' ')),
            'previous', private.mask_audit_field_value(key_name, old_data -> key_name),
            'next', private.mask_audit_field_value(key_name, row_data -> key_name)
          )
        );
      end if;
    end loop;

    if jsonb_array_length(diff_items) = 0 then
      return new;
    end if;
  end if;

  insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    target_ws,
    actor_id,
    action_name,
    tg_table_name,
    target_id,
    jsonb_strip_nulls(
      jsonb_build_object(
        'actor_name', actor_label,
        'entity_name', nullif(entity_label, ''),
        'label', nullif(entity_label, ''),
        'status', row_data ->> 'status',
        'stage', row_data ->> 'stage',
        'direction', row_data ->> 'direction',
        'category', row_data ->> 'category',
        'file_name', row_data ->> 'file_name',
        'permanent', case when is_permanent then true else null end,
        'changes', case when action_name = tg_table_name || '.updated' then diff_items else null end,
        'source', 'db_trigger'
      )
    )
  );

  return coalesce(new, old);
end;
$$;

-- Lock down execute privileges on internal triggers and helpers
revoke all on function private.recompute_obligation_settlement(uuid) from public, anon, authenticated;
revoke all on function private.guard_soft_delete_transition() from public, anon, authenticated;
revoke all on function private.guard_permanent_delete_from_recycle_bin() from public, anon, authenticated;
revoke all on function private.handle_transaction_after_change() from public, anon, authenticated;
revoke all on function private.audit_workspace_entity() from public, anon, authenticated;

-- 6. Exclude soft-deleted transactions from person workspace breakdown & fix ambiguous RLS id in people_select_member
create or replace function public.get_person_workspace_breakdown(
  p_person_id uuid,
  p_workspace_ids uuid[]
)
returns table (
  workspace_id uuid,
  total_received numeric(16,2),
  total_paid numeric(16,2),
  pending_received numeric(16,2),
  pending_paid numeric(16,2),
  tx_count bigint,
  last_transaction_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    t.workspace_id,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'in'
        and t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as total_received,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'out'
        and t.status in ('recorded', 'proof_attached', 'reconciled')
    ), 0), 2)::numeric(16,2) as total_paid,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'in'
        and t.status in ('pending', 'initiated')
    ), 0), 2)::numeric(16,2) as pending_received,
    round(coalesce(sum(t.amount) filter (
      where t.direction = 'out'
        and t.status in ('pending', 'initiated')
    ), 0), 2)::numeric(16,2) as pending_paid,
    count(*) filter (where t.status <> 'cancelled')::bigint as tx_count,
    max(t.transaction_date) filter (
      where t.status in ('recorded', 'proof_attached', 'reconciled')
    ) as last_transaction_at
  from public.transactions t
  where t.person_id = p_person_id
    and t.deleted_at is null
    and t.workspace_id = any(coalesce(p_workspace_ids, array[]::uuid[]))
  group by t.workspace_id;
$$;

revoke all on function public.get_person_workspace_breakdown(uuid, uuid[]) from public, anon;
grant execute on function public.get_person_workspace_breakdown(uuid, uuid[]) to authenticated;

drop policy if exists "people_select_member" on public.people;
create policy "people_select_member"
  on public.people
  for select
  to authenticated
  using (
    owner_user_id = auth.uid()
    or private.is_workspace_member(workspace_id)
    or exists (
      select 1
      from public.person_workspace_links pwl
      where pwl.person_id = people.id
        and private.is_workspace_member(pwl.workspace_id)
    )
  );

