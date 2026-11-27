-- NON-PRODUCTION POSTGRES VERIFICATION SUITE FOR MIGRATION 007
-- Executed against an isolated, disposable local PostgreSQL cluster (NOT production).
-- Wrapped in BEGIN / ROLLBACK so zero test data persists.

begin;

-- 1. Verify schema & EXECUTE privilege matrix on private/public functions
do $$
begin
  if not has_schema_privilege('authenticated', 'private', 'USAGE') then
    raise exception 'PRIVILEGE FAILURE: authenticated lacks USAGE on schema private';
  end if;

  if has_schema_privilege('anon', 'private', 'USAGE') then
    raise exception 'PRIVILEGE FAILURE: anon unexpectedly has USAGE on schema private';
  end if;

  -- Functions called directly by RLS MUST be executable by authenticated, NOT anon
  if not has_function_privilege('authenticated', 'private.is_workspace_member(uuid)', 'EXECUTE') then
    raise exception 'PRIVILEGE FAILURE: authenticated lacks EXECUTE on private.is_workspace_member(uuid)';
  end if;
  if not has_function_privilege('authenticated', 'private.is_workspace_owner(uuid)', 'EXECUTE') then
    raise exception 'PRIVILEGE FAILURE: authenticated lacks EXECUTE on private.is_workspace_owner(uuid)';
  end if;
  if not has_function_privilege('authenticated', 'private.is_workspace_admin_or_owner(uuid)', 'EXECUTE') then
    raise exception 'PRIVILEGE FAILURE: authenticated lacks EXECUTE on private.is_workspace_admin_or_owner(uuid)';
  end if;
  if not has_function_privilege('authenticated', 'private.can_access_person(uuid)', 'EXECUTE') then
    raise exception 'PRIVILEGE FAILURE: authenticated lacks EXECUTE on private.can_access_person(uuid)';
  end if;
  if not has_function_privilege('authenticated', 'public.get_person_workspace_breakdown(uuid, uuid[])', 'EXECUTE') then
    raise exception 'PRIVILEGE FAILURE: authenticated lacks EXECUTE on public.get_person_workspace_breakdown';
  end if;

  -- Anon must NEVER execute private RLS helpers
  if has_function_privilege('anon', 'private.can_access_person(uuid)', 'EXECUTE')
     or has_function_privilege('anon', 'private.is_workspace_admin_or_owner(uuid)', 'EXECUTE') then
    raise exception 'PRIVILEGE FAILURE: anon can execute private helper functions';
  end if;

  -- Trigger-only helpers MUST NOT be directly executable by authenticated or anon
  if has_function_privilege('authenticated', 'private.is_person_actively_associated_with_workspace(uuid, uuid)', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.set_person_owner_default()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.guard_people_integrity()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.guard_person_workspace_link_integrity()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.guard_obligation_integrity()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.guard_transaction_workspace_refs()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.guard_child_workspace_refs()', 'EXECUTE') then
    raise exception 'PRIVILEGE FAILURE: trigger-only function exposed to authenticated role';
  end if;
end $$;

-- 2. Setup synthetic test users (Owner A, Ordinary Member A, Owner B)
insert into auth.users (id, email)
values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'owner-a@test.local'),
  ('aaaaaaaa-0000-4000-8000-000000000009', 'member-a@test.local'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'owner-b@test.local')
on conflict (id) do nothing;

-- Workspaces: Owner A has Company A, Company B, Personal A; Owner B has Company C
insert into public.workspaces (id, name, type, owner_user_id)
values
  ('11111111-aaaa-4000-8000-000000000001', 'Test Company A', 'company', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('11111111-aaaa-4000-8000-000000000002', 'Test Company B', 'company', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('22222222-bbbb-4000-8000-000000000001', 'Test Company C', 'company', 'bbbbbbbb-0000-4000-8000-000000000002')
on conflict (id) do nothing;

-- Add Ordinary Member A ONLY to Company A as 'member' (NOT Company B, NOT owner/admin)
insert into public.workspace_members (workspace_id, user_id, role, status)
values (
  '11111111-aaaa-4000-8000-000000000001',
  'aaaaaaaa-0000-4000-8000-000000000009',
  'member',
  'active'
)
on conflict (workspace_id, user_id) do nothing;

-- 3. Verify Legacy Duplicate-Name Preservation & Backfill Idempotency
insert into public.people (id, workspace_id, full_name, mobile, normalized_mobile, roles, notes, created_by)
values
  ('77777777-0001-4000-8000-000000000001', '11111111-aaaa-4000-8000-000000000001', 'Rakesh Sharma', '9800000001', '9800000001', array['customer'], 'Legacy Company A note', 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('77777777-0002-4000-8000-000000000002', '11111111-aaaa-4000-8000-000000000002', 'Rakesh Sharma', null, null, array['vendor'], 'Legacy Company B note', 'aaaaaaaa-0000-4000-8000-000000000001');

-- Run backfill twice to verify idempotency and zero duplicate link creation
insert into public.person_workspace_links (person_id, workspace_id, roles, company_notes, tags, is_active, associated_at, created_by)
select p.id, p.workspace_id, coalesce(p.roles, array[]::text[]), p.notes, coalesce(p.tags, array[]::text[]), true, p.created_at, p.created_by
from public.people p
on conflict (person_id, workspace_id) do nothing;

insert into public.person_workspace_links (person_id, workspace_id, roles, company_notes, tags, is_active, associated_at, created_by)
select p.id, p.workspace_id, coalesce(p.roles, array[]::text[]), p.notes, coalesce(p.tags, array[]::text[]), true, p.created_at, p.created_by
from public.people p
on conflict (person_id, workspace_id) do nothing;

do $$
declare
  cnt int;
  personal_ws uuid;
begin
  select count(*) into cnt from public.people where id in ('77777777-0001-4000-8000-000000000001', '77777777-0002-4000-8000-000000000002');
  if cnt <> 2 then
    raise exception 'DUPLICATE MERGE FAILURE: Legacy people were unexpectedly merged';
  end if;

  select count(*) into cnt from public.person_workspace_links where person_id = '77777777-0001-4000-8000-000000000001';
  if cnt <> 1 then
    raise exception 'IDEMPOTENCY FAILURE: Backfill created % links instead of 1', cnt;
  end if;

  select id into personal_ws from public.workspaces where owner_user_id = 'aaaaaaaa-0000-4000-8000-000000000001' and type = 'personal';
  if personal_ws is null then
    raise exception 'SETUP FAILURE: Owner A Personal workspace missing';
  end if;
end $$;

-- 4. Test Actual SELECT / INSERT / UPDATE / DELETE as Authenticated Owner A
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}', true);

-- INSERT into public.people (triggers run on INSERT with no access to OLD)
insert into public.people (id, workspace_id, full_name, mobile, normalized_mobile, roles, created_by)
values (
  '99999999-aaaa-4000-8000-000000000001',
  '11111111-aaaa-4000-8000-000000000001',
  'Rakesh Central',
  '9876543210',
  '9876543210',
  array['vendor'],
  'aaaaaaaa-0000-4000-8000-000000000001'
);

-- Link central contact to Company A (vendor) & Company B (contractor + private B notes/tags)
insert into public.person_workspace_links (person_id, workspace_id, roles, company_notes, tags, created_by)
values
  ('99999999-aaaa-4000-8000-000000000001', '11111111-aaaa-4000-8000-000000000001', array['vendor'], 'Company A terms', array['tag-a'], 'aaaaaaaa-0000-4000-8000-000000000001'),
  ('99999999-aaaa-4000-8000-000000000001', '11111111-aaaa-4000-8000-000000000002', array['contractor'], 'Secret Company B note', array['secret-b'], 'aaaaaaaa-0000-4000-8000-000000000001');

-- Insert Company A & Company B transactions, obligation, and UPI accounts
insert into public.payment_obligations (id, workspace_id, person_id, direction, title, expected_amount, created_by)
values (
  '44444444-0000-4000-8000-000000000002',
  '11111111-aaaa-4000-8000-000000000002',
  '99999999-aaaa-4000-8000-000000000001',
  'receivable',
  'Company B Invoice #1',
  5000.00,
  'aaaaaaaa-0000-4000-8000-000000000001'
);

insert into public.transactions (id, workspace_id, person_id, direction, amount, purpose, category, payment_method, status, created_by)
values
  ('33333333-0000-4000-8000-000000000001', '11111111-aaaa-4000-8000-000000000001', '99999999-aaaa-4000-8000-000000000001', 'out', 1000.00, 'Company A Steel', 'Vendor Payment', 'upi', 'recorded', 'aaaaaaaa-0000-4000-8000-000000000001');

insert into public.transactions (id, workspace_id, person_id, obligation_id, direction, amount, purpose, category, payment_method, status, created_by)
values
  ('33333333-0000-4000-8000-000000000002', '11111111-aaaa-4000-8000-000000000002', '99999999-aaaa-4000-8000-000000000001', '44444444-0000-4000-8000-000000000002', 'in', 2500.00, 'Company B Part 1', 'Customer Payment', 'bank_transfer', 'recorded', 'aaaaaaaa-0000-4000-8000-000000000001');

insert into public.person_upi_accounts (workspace_id, person_id, upi_id, label, is_default)
values
  ('11111111-aaaa-4000-8000-000000000001', '99999999-aaaa-4000-8000-000000000001', 'rakesh-a@okaxis', 'Business A', true),
  ('11111111-aaaa-4000-8000-000000000002', '99999999-aaaa-4000-8000-000000000001', 'rakesh-b@okicici', 'Business B Secret UPI', true);

-- Verify RPC returns separate Company A and Company B breakdown
do $$
declare
  b_paid numeric;
  b_rec numeric;
begin
  select total_paid, total_received into b_paid, b_rec
  from public.get_person_workspace_breakdown(
    '99999999-aaaa-4000-8000-000000000001',
    array['11111111-aaaa-4000-8000-000000000002'::uuid]
  );
  if b_paid <> 0 or b_rec <> 2500.00 then
    raise exception 'RPC ISOLATION FAILURE: Company B returned paid=% rec=%', b_paid, b_rec;
  end if;
end $$;

-- Deactivate Company B association -> existing tx, obligation, UPI preserved; new tx blocked
update public.person_workspace_links
set is_active = false
where person_id = '99999999-aaaa-4000-8000-000000000001'
  and workspace_id = '11111111-aaaa-4000-8000-000000000002';

update public.transactions
set notes = 'Historical update after deactivation allowed'
where id = '33333333-0000-4000-8000-000000000002';

do $$
begin
  begin
    insert into public.transactions (workspace_id, person_id, direction, amount, purpose, category, payment_method, status, created_by)
    values ('11111111-aaaa-4000-8000-000000000002', '99999999-aaaa-4000-8000-000000000001', 'out', 100.00, 'Blocked after deactivation', 'Other', 'cash', 'recorded', 'aaaaaaaa-0000-4000-8000-000000000001');
    raise exception 'TRIGGER FAILURE: Inactive association allowed new transaction insert';
  exception when others then
    if position('active association' in sqlerrm) = 0 then
      raise;
    end if;
  end;
end $$;

-- Reactivate without duplicating link row
update public.person_workspace_links
set is_active = true
where person_id = '99999999-aaaa-4000-8000-000000000001'
  and workspace_id = '11111111-aaaa-4000-8000-000000000002';

-- 5. Test Ordinary Company A Member ('member') CANNOT see Company B data or mutate associations/shared people
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000009","role":"authenticated"}', true);

do $$
declare
  c int;
  updated_cnt int;
begin
  -- Can read Company A transactions & links
  select count(*) into c from public.transactions where workspace_id = '11111111-aaaa-4000-8000-000000000001';
  if c <> 1 then
    raise exception 'MEMBER SELECT FAILURE: Member A cannot read Company A transactions';
  end if;

  -- MUST NOT see Company B transactions, Company B links, or Company B UPI accounts
  select count(*) into c from public.transactions where workspace_id = '11111111-aaaa-4000-8000-000000000002';
  if c <> 0 then
    raise exception 'CROSS-COMPANY LEAK: Member A saw Company B transactions';
  end if;

  select count(*) into c from public.person_workspace_links where workspace_id = '11111111-aaaa-4000-8000-000000000002';
  if c <> 0 then
    raise exception 'CROSS-COMPANY LEAK: Member A saw Company B association notes/tags';
  end if;

  select count(*) into c from public.person_upi_accounts where workspace_id = '11111111-aaaa-4000-8000-000000000002';
  if c <> 0 then
    raise exception 'CROSS-COMPANY LEAK: Member A saw Company B UPI accounts';
  end if;

  -- Ordinary member MUST NOT mutate shared people or association links
  update public.people set full_name = 'Hijacked Name' where id = '99999999-aaaa-4000-8000-000000000001';
  get diagnostics updated_cnt = row_count;
  if updated_cnt <> 0 then
    raise exception 'PRIVILEGE ESCALATION: Ordinary member updated shared people row';
  end if;

  update public.person_workspace_links set company_notes = 'Tampered' where person_id = '99999999-aaaa-4000-8000-000000000001';
  get diagnostics updated_cnt = row_count;
  if updated_cnt <> 0 then
    raise exception 'PRIVILEGE ESCALATION: Ordinary member updated association row';
  end if;
end $$;

-- 6. Test Unauthorized Owner B (User B) isolation on SELECT, INSERT, UPDATE, DELETE
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-0000-4000-8000-000000000002","role":"authenticated"}', true);

do $$
declare
  c int;
begin
  select count(*) into c from public.people where owner_user_id = 'aaaaaaaa-0000-4000-8000-000000000001';
  if c <> 0 then
    raise exception 'RLS FAILURE: User B read User A people';
  end if;

  select count(*) into c from public.person_workspace_links where person_id = '99999999-aaaa-4000-8000-000000000001';
  if c <> 0 then
    raise exception 'RLS FAILURE: User B read User A workspace links';
  end if;

  select count(*) into c from public.person_upi_accounts where person_id = '99999999-aaaa-4000-8000-000000000001';
  if c <> 0 then
    raise exception 'RLS FAILURE: User B read User A UPI accounts';
  end if;

  begin
    insert into public.person_workspace_links (person_id, workspace_id, created_by)
    values ('99999999-aaaa-4000-8000-000000000001', '22222222-bbbb-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002');
    raise exception 'RLS FAILURE: User B linked User A person to Company C';
  exception when insufficient_privilege then
    null;
  end;

  delete from public.people where id = '99999999-aaaa-4000-8000-000000000001';
  get diagnostics c = row_count;
  if c <> 0 then
    raise exception 'RLS FAILURE: User B deleted User A person';
  end if;
end $$;

rollback;
