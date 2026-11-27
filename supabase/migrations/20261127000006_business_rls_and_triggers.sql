-- Phase 3 Migration 006: Triggers, Cross-Workspace Guards, Audit Hooks & RLS Policies

-- 1. updated_at triggers on all new mutable tables
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'people',
    'person_upi_accounts',
    'projects',
    'payment_obligations',
    'transactions',
    'leads',
    'tasks',
    'notes',
    'document_metadata'
  ]
  loop
    execute format('drop trigger if exists %I_set_updated_at on public.%I', tbl, tbl);
    execute format(
      'create trigger %I_set_updated_at before update on public.%I for each row execute function private.set_updated_at()',
      tbl,
      tbl
    );
  end loop;
end $$;

-- 2. Obligation settlement recalculation with row locking & direction/status filtering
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

-- 3. Payment obligation integrity guard (prevents cross-workspace links and client tampering on settled_amount/direction)
create or replace function private.guard_obligation_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'Obligation workspace_id cannot be changed';
  end if;

  if new.person_id is not null then
    select workspace_id into ref_ws from public.people where id = new.person_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked person does not belong to the target workspace';
    end if;
  end if;

  if new.project_id is not null then
    select workspace_id into ref_ws from public.projects where id = new.project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked project does not belong to the target workspace';
    end if;
  end if;

  if tg_op = 'INSERT' then
    new.settled_amount := 0;
    if new.status is distinct from 'cancelled' then
      new.status := 'open';
    end if;
  elsif coalesce(current_setting('business_os.recomputing_obligation', true), '') <> 'on' then
    if new.direction is distinct from old.direction then
      raise exception 'Obligation direction cannot be changed after creation';
    end if;

    if new.settled_amount is distinct from old.settled_amount then
      raise exception 'settled_amount is system-maintained from linked transactions';
    end if;

    if new.status is distinct from 'cancelled' then
      new.status := case
        when old.settled_amount >= new.expected_amount then 'settled'
        when old.settled_amount > 0 then 'partial'
        else 'open'
      end;
    end if;
  end if;

  return new;
end;
$$;

-- 4. Transaction cross-workspace and obligation direction/status guard
create or replace function private.guard_transaction_workspace_refs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
  ob_dir text;
  ob_status text;
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'Transaction workspace_id cannot be changed';
  end if;

  if new.person_id is not null then
    select workspace_id into ref_ws from public.people where id = new.person_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked person does not belong to the target workspace';
    end if;
  end if;

  if new.project_id is not null then
    select workspace_id into ref_ws from public.projects where id = new.project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked project does not belong to the target workspace';
    end if;
  end if;

  if new.obligation_id is not null then
    select workspace_id, direction, status
      into ref_ws, ob_dir, ob_status
    from public.payment_obligations
    where id = new.obligation_id;

    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked payment obligation does not belong to the target workspace';
    end if;

    if (ob_dir = 'receivable' and new.direction <> 'in')
       or (ob_dir = 'payable' and new.direction <> 'out') then
      raise exception 'Transaction direction does not match the linked obligation direction';
    end if;

    if (tg_op = 'INSERT' or old.obligation_id is distinct from new.obligation_id)
       and ob_status = 'cancelled' then
      raise exception 'Cannot link a transaction to a cancelled payment obligation';
    end if;
  end if;

  return new;
end;
$$;

-- 5. Generic cross-workspace FK and workspace_id immutability guard for all other workspace tables
create or replace function private.guard_child_workspace_refs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  j jsonb;
  ref_ws uuid;
  ref_person_id uuid;
  ref_linked_person_id uuid;
  ref_project_id uuid;
  ref_lead_id uuid;
  ref_tx_id uuid;
  ref_qr_doc_id uuid;
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'Workspace cannot be changed once created (%)', tg_table_name;
  end if;

  j := to_jsonb(new);
  ref_person_id := nullif(j ->> 'person_id', '')::uuid;
  ref_linked_person_id := nullif(j ->> 'linked_person_id', '')::uuid;
  ref_project_id := nullif(j ->> 'project_id', '')::uuid;
  ref_lead_id := nullif(j ->> 'lead_id', '')::uuid;
  ref_tx_id := nullif(j ->> 'transaction_id', '')::uuid;
  ref_qr_doc_id := nullif(j ->> 'qr_document_id', '')::uuid;

  if ref_person_id is not null then
    select workspace_id into ref_ws from public.people where id = ref_person_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked person does not belong to the target workspace';
    end if;
  end if;

  if ref_linked_person_id is not null then
    select workspace_id into ref_ws from public.people where id = ref_linked_person_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked person does not belong to the target workspace';
    end if;
  end if;

  if ref_project_id is not null then
    select workspace_id into ref_ws from public.projects where id = ref_project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked project does not belong to the target workspace';
    end if;
  end if;

  if ref_lead_id is not null then
    select workspace_id into ref_ws from public.leads where id = ref_lead_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked lead does not belong to the target workspace';
    end if;
  end if;

  if ref_tx_id is not null then
    select workspace_id into ref_ws from public.transactions where id = ref_tx_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked transaction does not belong to the target workspace';
    end if;
  end if;

  if ref_qr_doc_id is not null then
    select workspace_id into ref_ws from public.document_metadata where id = ref_qr_doc_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked QR document does not belong to the target workspace';
    end if;
  end if;

  return new;
end;
$$;

-- 6. Transaction post-write obligation recomputation & financial audit trail
create or replace function private.handle_transaction_after_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.recompute_obligation_settlement(new.obligation_id);
    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      new.workspace_id,
      coalesce(auth.uid(), new.created_by),
      'transaction.created',
      'transaction',
      new.id,
      jsonb_build_object(
        'direction', new.direction,
        'amount', new.amount,
        'purpose', new.purpose,
        'payment_method', new.payment_method,
        'status', new.status,
        'person_id', new.person_id
      )
    );
    return new;
  elsif tg_op = 'UPDATE' then
    if old.obligation_id is distinct from new.obligation_id
       or old.amount is distinct from new.amount
       or old.direction is distinct from new.direction
       or old.status is distinct from new.status then
      if old.obligation_id is distinct from new.obligation_id then
        perform private.recompute_obligation_settlement(old.obligation_id);
      end if;
      perform private.recompute_obligation_settlement(new.obligation_id);
    end if;

    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      new.workspace_id,
      coalesce(auth.uid(), new.created_by),
      'transaction.updated',
      'transaction',
      new.id,
      jsonb_build_object(
        'previous_amount', old.amount,
        'new_amount', new.amount,
        'previous_status', old.status,
        'new_status', new.status,
        'purpose', new.purpose
      )
    );
    return new;
  elsif tg_op = 'DELETE' then
    perform private.recompute_obligation_settlement(old.obligation_id);
    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      old.workspace_id,
      coalesce(auth.uid(), old.created_by),
      'transaction.deleted',
      'transaction',
      old.id,
      jsonb_build_object(
        'direction', old.direction,
        'amount', old.amount,
        'purpose', old.purpose
      )
    );
    return old;
  end if;
  return null;
end;
$$;

drop trigger if exists payment_obligations_guard_integrity on public.payment_obligations;
create trigger payment_obligations_guard_integrity
  before insert or update on public.payment_obligations
  for each row execute function private.guard_obligation_integrity();

drop trigger if exists transactions_guard_refs on public.transactions;
create trigger transactions_guard_refs
  before insert or update on public.transactions
  for each row execute function private.guard_transaction_workspace_refs();

drop trigger if exists transactions_after_change on public.transactions;
create trigger transactions_after_change
  after insert or update or delete on public.transactions
  for each row execute function private.handle_transaction_after_change();

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'people',
    'person_upi_accounts',
    'projects',
    'project_person_links',
    'leads',
    'lead_activities',
    'tasks',
    'notes',
    'document_metadata'
  ]
  loop
    execute format('drop trigger if exists %I_guard_refs on public.%I', tbl, tbl);
    execute format(
      'create trigger %I_guard_refs before insert or update on public.%I for each row execute function private.guard_child_workspace_refs()',
      tbl,
      tbl
    );
  end loop;
end $$;

-- 7. Generic workspace-scoped audit logger for People, Leads, Projects, Obligations, Tasks & Documents
create or replace function private.audit_workspace_entity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  row_data jsonb;
  target_ws uuid;
  target_id uuid;
  actor_id uuid;
  action_name text;
  entity_label text;
begin
  row_data := to_jsonb(coalesce(new, old));
  if tg_op = 'DELETE' then
    target_ws := old.workspace_id;
    target_id := old.id;
    action_name := tg_table_name || '.deleted';
  elsif tg_op = 'UPDATE' then
    target_ws := new.workspace_id;
    target_id := new.id;
    action_name := tg_table_name || '.updated';
  else
    target_ws := new.workspace_id;
    target_id := new.id;
    action_name := tg_table_name || '.created';
  end if;

  actor_id := coalesce(
    auth.uid(),
    nullif(row_data ->> 'created_by', '')::uuid,
    nullif(row_data ->> 'uploaded_by', '')::uuid
  );

  entity_label := coalesce(
    row_data ->> 'full_name',
    row_data ->> 'lead_name',
    row_data ->> 'name',
    row_data ->> 'title',
    ''
  );

  insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    target_ws,
    actor_id,
    action_name,
    tg_table_name,
    target_id,
    jsonb_strip_nulls(
      jsonb_build_object(
        'label', nullif(entity_label, ''),
        'status', row_data ->> 'status',
        'stage', row_data ->> 'stage',
        'direction', row_data ->> 'direction'
      )
    )
  );

  return coalesce(new, old);
end;
$$;

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'people',
    'leads',
    'projects',
    'payment_obligations',
    'tasks',
    'document_metadata'
  ]
  loop
    execute format('drop trigger if exists %I_audit_change on public.%I', tbl, tbl);
    execute format(
      'create trigger %I_audit_change after insert or update or delete on public.%I for each row execute function private.audit_workspace_entity()',
      tbl,
      tbl
    );
  end loop;
end $$;

-- Lock down execute privileges on internal trigger/helper functions
revoke all on function private.recompute_obligation_settlement(uuid) from public, anon, authenticated;
revoke all on function private.guard_obligation_integrity() from public, anon, authenticated;
revoke all on function private.guard_transaction_workspace_refs() from public, anon, authenticated;
revoke all on function private.guard_child_workspace_refs() from public, anon, authenticated;
revoke all on function private.handle_transaction_after_change() from public, anon, authenticated;
revoke all on function private.audit_workspace_entity() from public, anon, authenticated;

-- 8. Enable RLS & Lock Down Grants on All New Tables
do $$
declare
  tbl text;
  insert_check text;
begin
  foreach tbl in array array[
    'people',
    'person_upi_accounts',
    'projects',
    'project_person_links',
    'payment_obligations',
    'transactions',
    'leads',
    'lead_activities',
    'tasks',
    'notes',
    'document_metadata'
  ]
  loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('revoke all on public.%I from public, anon, authenticated', tbl);

    if tbl = 'lead_activities' then
      -- Append-only CRM activity log
      execute format('grant select, insert on public.%I to authenticated', tbl);
    else
      execute format('grant select, insert, update, delete on public.%I to authenticated', tbl);
    end if;

    execute format('drop policy if exists "%s_select_member" on public.%I', tbl, tbl);
    execute format(
      'create policy "%s_select_member" on public.%I for select to authenticated using (private.is_workspace_member(workspace_id))',
      tbl,
      tbl
    );

    if tbl in ('people', 'projects', 'payment_obligations', 'transactions', 'leads', 'tasks', 'notes') then
      insert_check := 'private.is_workspace_member(workspace_id) and (created_by is null or created_by = auth.uid())';
    elsif tbl = 'lead_activities' then
      insert_check := 'private.is_workspace_member(workspace_id) and (actor_user_id is null or actor_user_id = auth.uid())';
    elsif tbl = 'document_metadata' then
      insert_check := 'private.is_workspace_member(workspace_id) and (uploaded_by is null or uploaded_by = auth.uid())';
    else
      insert_check := 'private.is_workspace_member(workspace_id)';
    end if;

    execute format('drop policy if exists "%s_insert_member" on public.%I', tbl, tbl);
    execute format(
      'create policy "%s_insert_member" on public.%I for insert to authenticated with check (%s)',
      tbl,
      tbl,
      insert_check
    );

    execute format('drop policy if exists "%s_update_member" on public.%I', tbl, tbl);
    execute format('drop policy if exists "%s_delete_authorized" on public.%I', tbl, tbl);

    if tbl <> 'lead_activities' then
      execute format(
        'create policy "%s_update_member" on public.%I for update to authenticated using (private.is_workspace_member(workspace_id)) with check (private.is_workspace_member(workspace_id))',
        tbl,
        tbl
      );

      -- Restrict destructive deletes on core business, financial, and document records to workspace owners
      if tbl in ('people', 'projects', 'payment_obligations', 'transactions', 'leads', 'document_metadata') then
        execute format(
          'create policy "%s_delete_authorized" on public.%I for delete to authenticated using (private.is_workspace_owner(workspace_id))',
          tbl,
          tbl
        );
      else
        execute format(
          'create policy "%s_delete_authorized" on public.%I for delete to authenticated using (private.is_workspace_member(workspace_id))',
          tbl,
          tbl
        );
      end if;
    end if;
  end loop;
end $$;

-- 9. Database-Side Read-Only Financial Aggregation RPCs (SECURITY INVOKER, RLS-enforced, NUMERIC precision)
-- Canonical status rules:
--   Actual/settled cash flow: status in ('recorded', 'proof_attached', 'reconciled')
--   Pending payments (reported separately): status in ('pending', 'initiated')
--   Cancelled (excluded from all totals & obligations): status = 'cancelled'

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
    and t.status <> 'cancelled'
    and (p_from is null or t.transaction_date >= p_from)
    and (p_to is null or t.transaction_date <= p_to)
  group by 1
  order by (
    coalesce(sum(t.amount) filter (where t.status in ('recorded', 'proof_attached', 'reconciled')), 0)
  ) desc, 1 asc;
$$;

revoke all on function public.get_dashboard_financial_summary(uuid[], timestamptz, timestamptz, timestamptz, timestamptz) from public, anon;
grant execute on function public.get_dashboard_financial_summary(uuid[], timestamptz, timestamptz, timestamptz, timestamptz) to authenticated;

revoke all on function public.get_monthly_cashflow_series(uuid[], timestamptz, timestamptz, text) from public, anon;
grant execute on function public.get_monthly_cashflow_series(uuid[], timestamptz, timestamptz, text) to authenticated;

revoke all on function public.get_people_financial_totals(uuid[]) from public, anon;
grant execute on function public.get_people_financial_totals(uuid[]) to authenticated;

revoke all on function public.get_projects_financial_totals(uuid[]) from public, anon;
grant execute on function public.get_projects_financial_totals(uuid[]) to authenticated;

revoke all on function public.get_reports_workspace_summary(uuid[], timestamptz, timestamptz) from public, anon;
grant execute on function public.get_reports_workspace_summary(uuid[], timestamptz, timestamptz) to authenticated;

revoke all on function public.get_reports_category_summary(uuid[], timestamptz, timestamptz) from public, anon;
grant execute on function public.get_reports_category_summary(uuid[], timestamptz, timestamptz) to authenticated;
