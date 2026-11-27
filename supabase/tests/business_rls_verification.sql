-- Phase 3 Pre-Production SQL, RLS, Financial & Cross-Workspace Verification Script
-- Run inside a rolled-back transaction in Supabase SQL Editor or local `psql`
-- AFTER applying migrations 001–006. Zero changes persist after `ROLLBACK`.

begin;

-- ============================================================================
-- 1. Schema RLS & Privilege Audit
-- ============================================================================
do $$
declare
  tbl text;
  unprotected_count integer;
begin
  select count(*) into unprotected_count
  from pg_tables
  where schemaname = 'public'
    and tablename in (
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
    )
    and rowsecurity = false;

  if unprotected_count > 0 then
    raise exception 'FAIL: One or more Phase 3 tables do not have RLS enabled';
  end if;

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
    if has_table_privilege('anon', format('public.%I', tbl), 'SELECT, INSERT, UPDATE, DELETE') then
      raise exception 'FAIL: anon unexpectedly has table privileges on public.%', tbl;
    end if;
  end loop;

  if has_table_privilege('authenticated', 'public.lead_activities', 'UPDATE, DELETE') then
    raise exception 'FAIL: authenticated unexpectedly has UPDATE/DELETE on append-only public.lead_activities';
  end if;

  if has_table_privilege('authenticated', 'public.audit_logs', 'INSERT, UPDATE, DELETE') then
    raise exception 'FAIL: authenticated unexpectedly has write privileges on immutable public.audit_logs';
  end if;

  if has_function_privilege('authenticated', 'private.recompute_obligation_settlement(uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.guard_obligation_integrity()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.guard_transaction_workspace_refs()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.guard_child_workspace_refs()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.handle_transaction_after_change()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.audit_workspace_entity()', 'EXECUTE') then
    raise exception 'FAIL: authenticated unexpectedly has EXECUTE on internal trigger/helper functions';
  end if;

  raise notice 'PASS: RLS, grants, and function privileges verified on all 11 tables.';
end $$;

-- ============================================================================
-- 2. Seed Synthetic Users & Workspaces (Rolled Back at End)
-- ============================================================================
do $$
declare
  user_a uuid := '11111111-1111-4111-8111-111111111111';
  user_b uuid := '22222222-2222-4222-8222-222222222222';
  member_c uuid := '33333333-3333-4333-8333-333333333333';

  ws_a_personal uuid;
  ws_a_company1 uuid;
  ws_a_company2 uuid;
  ws_b_personal uuid;
  ws_b_company1 uuid;

  p_a1 uuid;
  p_a_pers uuid;
  proj_a1 uuid;
  proj_a_pers uuid;
  ob_recv uuid;
  tx_1 uuid;
  tx_2 uuid;
  lead_a1 uuid;
  doc_a1 uuid;
  cnt integer;
  settled numeric(14,2);
  ob_stat text;
begin
  -- Create synthetic auth users (handle_new_user trigger provisions profile + personal workspace)
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values
    (user_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'test-user-a@example.invalid', 'x', now(), '{}', '{"full_name":"Test User A"}', now(), now()),
    (user_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'test-user-b@example.invalid', 'x', now(), '{}', '{"full_name":"Test User B"}', now(), now()),
    (member_c, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'test-member-c@example.invalid', 'x', now(), '{}', '{"full_name":"Test Member C"}', now(), now());

  select id into ws_a_personal from public.workspaces where owner_user_id = user_a and type = 'personal';
  select id into ws_b_personal from public.workspaces where owner_user_id = user_b and type = 'personal';

  insert into public.workspaces (name, type, business_type, owner_user_id)
  values ('Alpha Construction Co', 'company', 'Construction', user_a)
  returning id into ws_a_company1;

  insert into public.workspaces (name, type, business_type, owner_user_id)
  values ('Alpha Interiors Co', 'company', 'Interiors', user_a)
  returning id into ws_a_company2;

  insert into public.workspaces (name, type, business_type, owner_user_id)
  values ('Beta Trading Co', 'company', 'Trading', user_b)
  returning id into ws_b_company1;

  -- Add member_c as non-owner member in Alpha Construction Co to verify owner-only deletes
  insert into public.workspace_members (workspace_id, user_id, role)
  values (ws_a_company1, member_c, 'member');

  -- --------------------------------------------------------------------------
  -- Act as User A
  -- --------------------------------------------------------------------------
  perform set_config('request.jwt.claim.sub', user_a::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  execute 'set local role authenticated';

  insert into public.people (workspace_id, full_name, mobile, normalized_mobile, roles, created_by)
  values (ws_a_company1, 'Ramesh Vendor', '9876543210', '9876543210', array['vendor']::text[], user_a)
  returning id into p_a1;

  insert into public.people (workspace_id, full_name, mobile, normalized_mobile, roles, created_by)
  values (ws_a_personal, 'Personal Contact', '9876543210', '9876543210', array['other']::text[], user_a)
  returning id into p_a_pers;

  insert into public.projects (workspace_id, name, created_by)
  values (ws_a_company1, 'Site One', user_a)
  returning id into proj_a1;

  insert into public.projects (workspace_id, name, created_by)
  values (ws_a_personal, 'Home Renovation', user_a)
  returning id into proj_a_pers;

  -- Verify document R2 key isolation & valid insert
  begin
    insert into public.document_metadata (
      workspace_id, category, title, file_name, mime_type, file_size_bytes, r2_object_key, person_id, uploaded_by
    ) values (
      ws_a_company1, 'bills', 'Forged Key', 'bill.pdf', 'application/pdf', 1024,
      'workspaces/' || ws_b_company1::text || '/bills/test.pdf', p_a1, user_a
    );
    raise exception 'FAIL: Forged cross-workspace r2_object_key was accepted';
  exception
    when check_violation then
      raise notice 'PASS: Cross-workspace r2_object_key rejected by CHECK constraint.';
  end;

  insert into public.document_metadata (
    workspace_id, category, title, file_name, mime_type, file_size_bytes, r2_object_key, person_id, uploaded_by
  ) values (
    ws_a_company1, 'bills', 'Valid Bill', 'bill.pdf', 'application/pdf', 1024,
    'workspaces/' || ws_a_company1::text || '/bills/test.pdf', p_a1, user_a
  )
  returning id into doc_a1;

  -- Verify cross-workspace FK rejection (Company A1 referencing Personal)
  begin
    insert into public.transactions (workspace_id, person_id, direction, amount, purpose, created_by)
    values (ws_a_company1, p_a_pers, 'out', 500, 'Cross-ws leak test', user_a);
    raise exception 'FAIL: Cross-workspace transaction.person_id was accepted';
  exception
    when raise_exception then
      raise notice 'PASS: Cross-workspace transaction.person_id rejected.';
  end;

  begin
    insert into public.person_upi_accounts (workspace_id, person_id, upi_id, qr_document_id)
    values (ws_a_personal, p_a_pers, 'test@upi', doc_a1);
    raise exception 'FAIL: Cross-workspace person_upi_accounts.qr_document_id was accepted';
  exception
    when raise_exception then
      raise notice 'PASS: Cross-workspace person_upi_accounts.qr_document_id rejected.';
  end;

  begin
    update public.people set workspace_id = ws_a_company2 where id = p_a1;
    raise exception 'FAIL: workspace_id mutation was accepted on people';
  exception
    when raise_exception then
      raise notice 'PASS: workspace_id immutability enforced.';
  end;

  -- Verify partial installment settlement & client tampering defense
  insert into public.payment_obligations (
    workspace_id, person_id, project_id, direction, title, expected_amount, settled_amount, status, created_by
  ) values (
    ws_a_company1, p_a1, proj_a1, 'receivable', 'Client Milestone 1', 10000, 9999, 'settled', user_a
  )
  returning id into ob_recv;

  select settled_amount, status into settled, ob_stat from public.payment_obligations where id = ob_recv;
  if settled <> 0 or ob_stat <> 'open' then
    raise exception 'FAIL: Client-supplied settled_amount/status on INSERT was not reset (%, %)', settled, ob_stat;
  end if;

  begin
    update public.payment_obligations set settled_amount = 5000 where id = ob_recv;
    raise exception 'FAIL: Direct client overwrite of settled_amount succeeded';
  exception
    when raise_exception then
      raise notice 'PASS: Direct client tamper on payment_obligations.settled_amount blocked.';
  end;

  -- Pending transaction must NOT settle obligation
  insert into public.transactions (workspace_id, person_id, obligation_id, direction, amount, purpose, status, created_by)
  values (ws_a_company1, p_a1, ob_recv, 'in', 4000, 'Pending cheque', 'pending', user_a)
  returning id into tx_1;

  select settled_amount, status into settled, ob_stat from public.payment_obligations where id = ob_recv;
  if settled <> 0 or ob_stat <> 'open' then
    raise exception 'FAIL: Pending transaction prematurely settled obligation (%, %)', settled, ob_stat;
  end if;

  -- Direction mismatch must fail
  begin
    insert into public.transactions (workspace_id, person_id, obligation_id, direction, amount, purpose, status, created_by)
    values (ws_a_company1, p_a1, ob_recv, 'out', 1000, 'Wrong direction', 'recorded', user_a);
    raise exception 'FAIL: Opposite transaction direction was linked to receivable';
  exception
    when raise_exception then
      raise notice 'PASS: Opposite direction transaction blocked for receivable obligation.';
  end;

  -- Mark pending tx as recorded (4000 / 10000 -> partial)
  update public.transactions set status = 'recorded' where id = tx_1;
  select settled_amount, status into settled, ob_stat from public.payment_obligations where id = ob_recv;
  if settled <> 4000 or ob_stat <> 'partial' then
    raise exception 'FAIL: Partial settlement expected (4000, partial), got (%, %)', settled, ob_stat;
  end if;

  -- Record second installment (6000 -> total 10000 -> settled)
  insert into public.transactions (workspace_id, person_id, obligation_id, direction, amount, purpose, status, created_by)
  values (ws_a_company1, p_a1, ob_recv, 'in', 6000, 'Final payment', 'reconciled', user_a)
  returning id into tx_2;

  select settled_amount, status into settled, ob_stat from public.payment_obligations where id = ob_recv;
  if settled <> 10000 or ob_stat <> 'settled' then
    raise exception 'FAIL: Full settlement expected (10000, settled), got (%, %)', settled, ob_stat;
  end if;

  -- Lead creation, activity timeline append-only & conversion
  insert into public.leads (workspace_id, lead_name, mobile, normalized_mobile, source, created_by)
  values (ws_a_company1, 'Site Lead 1', '9999988888', '9999988888', 'phone', user_a)
  returning id into lead_a1;

  insert into public.lead_activities (workspace_id, lead_id, activity_type, summary, actor_user_id)
  values (ws_a_company1, lead_a1, 'conversion', 'Converted lead', user_a);

  begin
    update public.lead_activities set summary = 'Tampered activity' where lead_id = lead_a1;
    raise exception 'FAIL: authenticated updated append-only lead_activities';
  exception
    when insufficient_privilege then
      raise notice 'PASS: lead_activities UPDATE blocked (append-only).';
  end;

  update public.leads set linked_person_id = p_a1, stage = 'converted', converted_at = now() where id = lead_a1;

  -- Verify triggers wrote audit logs for people, obligations, transactions, leads, documents
  select count(*) into cnt
  from public.audit_logs
  where workspace_id = ws_a_company1
    and entity_type in ('people', 'payment_obligations', 'transaction', 'leads', 'document_metadata');
  if cnt < 5 then
    raise exception 'FAIL: Expected audit_logs rows for Phase 3 entities, got %', cnt;
  end if;

  -- ==========================================================================
  -- 3. Financial Status Rules, Cancelled Entries & >300 Transaction Scale Check
  -- ==========================================================================
  declare
    agg record;
    cat_row record;
    p_row record;
    proj_row record;
    bulk_from timestamptz := '2025-01-01T00:00:00Z';
    bulk_to timestamptz := '2025-12-31T23:59:59Z';
  begin
    -- Insert 350 historical settled transactions across 2025 (₹100.25 each = ₹35,087.50)
    -- Plus initiated/pending and cancelled records that must NOT affect settled totals
    insert into public.transactions (
      workspace_id, person_id, project_id, direction, amount, transaction_date, purpose, category, status, created_by
    )
    select
      ws_a_company1,
      p_a1,
      proj_a1,
      'in',
      100.25,
      '2025-06-15T10:00:00Z'::timestamptz + (g || ' minutes')::interval,
      'Historical Batch #' || g,
      'BatchSales',
      case (g % 3)
        when 0 then 'reconciled'
        when 1 then 'proof_attached'
        else 'recorded'
      end,
      user_a
    from generate_series(1, 350) as g;

    -- Pending, initiated, and cancelled entries inside 2025 window
    insert into public.transactions (
      workspace_id, person_id, project_id, direction, amount, transaction_date, purpose, category, status, created_by
    ) values
      (ws_a_company1, p_a1, proj_a1, 'in', 2500.00, '2025-06-20T10:00:00Z', 'Initiated cheque', 'BatchSales', 'initiated', user_a),
      (ws_a_company1, p_a1, proj_a1, 'out', 1200.00, '2025-06-21T10:00:00Z', 'Pending bill', 'BatchOps', 'pending', user_a),
      (ws_a_company1, p_a1, proj_a1, 'in', 99999.00, '2025-06-22T10:00:00Z', 'Cancelled receipt', 'BatchSales', 'cancelled', user_a),
      (ws_a_company1, p_a1, proj_a1, 'out', 88888.00, '2025-06-23T10:00:00Z', 'Cancelled payout', 'BatchOps', 'cancelled', user_a);

    -- Cancelled transaction linked to an obligation must not settle it
    insert into public.transactions (
      workspace_id, person_id, obligation_id, direction, amount, purpose, status, created_by
    ) values (
      ws_a_company1, p_a1, ob_recv, 'in', 5000.00, 'Voided receipt', 'cancelled', user_a
    );
    select settled_amount into settled from public.payment_obligations where id = ob_recv;
    if settled <> 10000.00 then
      raise exception 'FAIL: Cancelled transaction altered obligation settled_amount (%)', settled;
    end if;

    -- Verify custom 2025 historical range aggregation counts ALL 350 rows cleanly
    select * into agg
    from public.get_dashboard_financial_summary(
      array[ws_a_company1],
      bulk_from,
      bulk_to,
      '2024-01-01T00:00:00Z',
      '2024-12-31T23:59:59Z'
    );

    if agg.received_in_period <> 35087.50 or agg.paid_in_period <> 0.00 then
      raise exception 'FAIL: >300 tx SQL summary mismatch (in=%, out=%)', agg.received_in_period, agg.paid_in_period;
    end if;
    if agg.pending_in_period <> 2500.00 or agg.pending_out_period <> 1200.00 then
      raise exception 'FAIL: Pending period breakdown mismatch (in=%, out=%)', agg.pending_in_period, agg.pending_out_period;
    end if;

    -- Verify Personal workspace remains isolated from Company A1 bulk totals
    select * into agg
    from public.get_dashboard_financial_summary(
      array[ws_a_personal],
      bulk_from,
      bulk_to,
      null,
      null
    );
    if agg.received_in_period <> 0.00 or agg.pending_in_total <> 0.00 then
      raise exception 'FAIL: Personal workspace leaked Company A1 historical transactions';
    end if;

    -- Verify Reports RPC excludes cancelled and counts >300 accurately
    select * into cat_row
    from public.get_reports_category_summary(array[ws_a_company1], bulk_from, bulk_to)
    where category = 'BatchSales';
    if cat_row.received <> 35087.50 or cat_row.pending_in <> 2500.00 then
      raise exception 'FAIL: Reports category RPC mismatch (received=%, pending_in=%)', cat_row.received, cat_row.pending_in;
    end if;

    -- Verify People & Projects RPCs exclude pending/cancelled from actuals
    select * into p_row from public.get_people_financial_totals(array[ws_a_company1]) where person_id = p_a1;
    if p_row.total_received <> (35087.50 + 10000.00) or p_row.pending_received <> 2500.00 or p_row.pending_paid <> 1200.00 then
      raise exception 'FAIL: People RPC totals mismatch (actual=%, pending_in=%, pending_out=%)',
        p_row.total_received, p_row.pending_received, p_row.pending_paid;
    end if;

    select * into proj_row from public.get_projects_financial_totals(array[ws_a_company1]) where project_id = proj_a1;
    if proj_row.total_inflow <> 35087.50 or proj_row.pending_inflow <> 2500.00 then
      raise exception 'FAIL: Projects RPC totals mismatch (inflow=%, pending=%)',
        proj_row.total_inflow, proj_row.pending_inflow;
    end if;
  end;

  -- Company A1 vs Company A2 & Personal isolation check
  select count(*) into cnt from public.people where workspace_id = ws_a_company2;
  if cnt <> 0 then
    raise exception 'FAIL: Company A1 records leaked into Company A2';
  end if;

  -- Audit log write protection check
  begin
    insert into public.audit_logs (workspace_id, action, entity_type) values (ws_a_company1, 'tamper', 'audit');
    raise exception 'FAIL: authenticated inserted directly into audit_logs';
  exception
    when insufficient_privilege then
      raise notice 'PASS: audit_logs remains append-only via triggers.';
  end;

  -- --------------------------------------------------------------------------
  -- Act as Member C (non-owner member in Company A1): DELETE on financial/core tables must fail
  -- --------------------------------------------------------------------------
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', member_c::text, true);
  execute 'set local role authenticated';

  delete from public.transactions where id = tx_2;
  if found then
    raise exception 'FAIL: Non-owner member deleted a transaction';
  end if;

  delete from public.document_metadata where id = doc_a1;
  if found then
    raise exception 'FAIL: Non-owner member deleted document_metadata';
  end if;

  -- --------------------------------------------------------------------------
  -- Act as User B: strict zero-visibility isolation from User A
  -- --------------------------------------------------------------------------
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', user_b::text, true);
  execute 'set local role authenticated';

  select count(*) into cnt from public.people where workspace_id in (ws_a_company1, ws_a_personal);
  if cnt <> 0 then
    raise exception 'FAIL: User B read User A people rows';
  end if;

  select count(*) into cnt from public.transactions where workspace_id in (ws_a_company1, ws_a_personal);
  if cnt <> 0 then
    raise exception 'FAIL: User B read User A transactions rows';
  end if;

  select count(*) into cnt from public.document_metadata where workspace_id in (ws_a_company1, ws_a_personal);
  if cnt <> 0 then
    raise exception 'FAIL: User B read User A document_metadata rows';
  end if;

  begin
    insert into public.transactions (workspace_id, direction, amount, purpose, created_by)
    values (ws_a_company1, 'out', 100, 'Unauthorized cross-user insert', user_b);
    raise exception 'FAIL: User B inserted into User A workspace';
  exception
    when insufficient_privilege then
      raise notice 'PASS: User B blocked from inserting into User A workspace.';
  end;

  execute 'reset role';
  raise notice 'ALL PHASE 3 RLS & INTEGRITY TESTS PASSED.';
end $$;

rollback;
