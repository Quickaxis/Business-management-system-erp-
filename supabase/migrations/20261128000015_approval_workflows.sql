-- Phase 4 Migration 015: Maker-Checker Approval Workflows, Policies, Requests & Atomic Execution
-- NOTE: Created locally for review; DO NOT auto-apply without explicit release sign-off.
-- Additive and compatible with migrations 001-014 (excludes 008).

-- 1. Role & Admin Helpers (Strict Workspace Scope, Never Trust Client Claims)
create or replace function private.get_workspace_member_role(
  target_workspace_id uuid,
  target_user_id uuid
)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select
    case
      when exists (
        select 1
        from public.workspaces w
        where w.id = target_workspace_id
          and w.owner_user_id = target_user_id
      ) then 'owner'
      else (
        select wm.role
        from public.workspace_members wm
        where wm.workspace_id = target_workspace_id
          and wm.user_id = target_user_id
          and wm.status = 'active'
        limit 1
      )
    end;
$$;

create or replace function private.is_workspace_admin_or_owner(target_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and private.get_workspace_member_role(target_workspace_id, auth.uid()) in ('owner', 'admin');
$$;

revoke all on function private.get_workspace_member_role(uuid, uuid) from public, anon, authenticated;

revoke all on function private.is_workspace_admin_or_owner(uuid) from public, anon;
grant execute on function private.is_workspace_admin_or_owner(uuid) to authenticated;

-- 2. Approval Policies Table (Per workspace & operation type)
create table if not exists public.approval_policies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  operation_type text not null check (operation_type in ('money_out', 'budget_change')),
  is_enabled boolean not null default false,
  require_all_operations boolean not null default false,
  min_amount numeric(14,2) not null default 0 check (min_amount >= 0 and min_amount <= 1000000000),
  category_rules text[] not null default array[]::text[],
  amount_tiers jsonb not null default '[]'::jsonb,
  eligible_roles text[] not null default array['owner', 'admin']::text[]
    check (cardinality(eligible_roles) >= 1 and eligible_roles <@ array['owner', 'admin', 'member']::text[]),
  required_approvals integer not null default 1 check (required_approvals between 1 and 5),
  policy_version integer not null default 1 check (policy_version >= 1),
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint approval_policies_ws_op_unique unique (workspace_id, operation_type)
);

create index if not exists approval_policies_ws_idx
  on public.approval_policies (workspace_id, is_enabled);

-- 3. Sequence & Approval Requests Table
create sequence if not exists public.approval_request_seq start with 1 increment by 1;

create table if not exists public.approval_requests (
  id uuid primary key default gen_random_uuid(),
  request_number text not null unique,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  requester_user_id uuid not null references auth.users(id) on delete restrict,
  requester_name_snapshot text not null default '',
  operation_type text not null check (operation_type in ('money_out', 'budget_create', 'budget_update')),
  status text not null default 'pending' check (status in ('draft', 'pending', 'approved', 'rejected', 'cancelled', 'expired')),
  amount numeric(14,2) check (amount is null or amount >= 0),
  summary text not null check (char_length(trim(summary)) between 2 and 240),
  payload jsonb not null,
  policy_id uuid references public.approval_policies(id) on delete set null,
  policy_version integer not null default 1,
  policy_snapshot jsonb not null default '{}'::jsonb,
  required_approvals integer not null default 1 check (required_approvals between 1 and 5),
  approvals_count integer not null default 0 check (approvals_count >= 0),
  executed_entity_type text check (executed_entity_type is null or executed_entity_type in ('transaction', 'budget')),
  executed_entity_id uuid,
  decision_reason text check (decision_reason is null or char_length(decision_reason) <= 1000),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.approval_requests drop constraint if exists approval_requests_single_execution_unique;

-- Guarantee at most one created ledger entity per money_out or budget_create approval
create unique index if not exists approval_requests_single_create_unique
  on public.approval_requests (executed_entity_type, executed_entity_id)
  where status = 'approved' and operation_type in ('money_out', 'budget_create');

create index if not exists approval_requests_ws_status_idx
  on public.approval_requests (workspace_id, status, created_at desc);

create index if not exists approval_requests_requester_idx
  on public.approval_requests (requester_user_id, status, created_at desc);

-- 4. Approval Decisions Log (Append-only step & audit trail)
create table if not exists public.approval_decisions (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.approval_requests(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  actor_name_snapshot text not null default '',
  actor_role text not null,
  decision text not null check (decision in ('draft_saved', 'submitted', 'approved', 'rejected', 'cancelled')),
  comment text check (comment is null or char_length(comment) <= 1000),
  created_at timestamptz not null default now()
);

create index if not exists approval_decisions_request_idx
  on public.approval_decisions (request_id, created_at asc);

-- Prevent any user from casting duplicate final votes on a single request
create unique index if not exists approval_decisions_unique_vote_idx
  on public.approval_decisions (request_id, actor_user_id)
  where decision in ('approved', 'rejected');

-- 5. Expand Notifications constraints cleanly for Approval workflow events
alter table public.notifications drop constraint if exists notifications_category_check;
alter table public.notifications
  add constraint notifications_category_check check (
    category in ('finance', 'recurring', 'operations', 'reminder', 'approval')
  );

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
      'budget_exceeded',
      'approval_pending',
      'approval_step_needed',
      'approval_approved',
      'approval_rejected',
      'approval_cancelled'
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
      'budget',
      'approval_request'
    )
  );

-- 6. Triggers & Versioning on approval_policies
drop trigger if exists approval_policies_set_updated_at on public.approval_policies;
create trigger approval_policies_set_updated_at
  before update on public.approval_policies
  for each row execute function private.set_updated_at();

drop trigger if exists approval_requests_set_updated_at on public.approval_requests;
create trigger approval_requests_set_updated_at
  before update on public.approval_requests
  for each row execute function private.set_updated_at();

create or replace function private.guard_approval_policy_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean_cats text[];
  resolved_actor uuid := auth.uid();
  actor_label text;
begin
  if resolved_actor is not null and not private.is_workspace_admin_or_owner(new.workspace_id) then
    raise exception 'Only workspace owners or admins can manage approval policies';
  end if;

  if tg_op = 'UPDATE' then
    if new.workspace_id is distinct from old.workspace_id or new.operation_type is distinct from old.operation_type then
      raise exception 'Approval policy workspace and operation_type cannot be changed';
    end if;
    new.policy_version := old.policy_version + 1;
  end if;

  select coalesce(array_agg(distinct nullif(trim(c), '') order by nullif(trim(c), '')), array[]::text[])
    into clean_cats
  from unnest(coalesce(new.category_rules, array[]::text[])) as c
  where nullif(trim(c), '') is not null;

  new.category_rules := clean_cats;

  if jsonb_typeof(coalesce(new.amount_tiers, '[]'::jsonb)) <> 'array' then
    raise exception 'amount_tiers must be a JSON array';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(coalesce(new.amount_tiers, '[]'::jsonb)) as elem
    where jsonb_typeof(elem) <> 'object'
       or coalesce((elem ->> 'minAmount')::numeric, -1) < 0
       or coalesce((elem ->> 'requiredApprovals')::integer, 0) not between 1 and 5
  ) then
    raise exception 'Each amount tier requires non-negative minAmount and requiredApprovals between 1 and 5';
  end if;

  new.updated_by := coalesce(resolved_actor, new.updated_by);
  actor_label := private.resolve_audit_actor_name(new.updated_by);

  insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    new.workspace_id,
    new.updated_by,
    case when tg_op = 'INSERT' then 'approval_policies.created' else 'approval_policies.updated' end,
    'approval_policies',
    new.id,
    jsonb_strip_nulls(
      jsonb_build_object(
        'actor_name', actor_label,
        'entity_name', new.operation_type || ' approval policy',
        'operation_type', new.operation_type,
        'is_enabled', new.is_enabled,
        'min_amount', new.min_amount,
        'required_approvals', new.required_approvals,
        'policy_version', new.policy_version,
        'source', 'db_trigger'
      )
    )
  );

  return new;
end;
$$;

drop trigger if exists approval_policies_guard_and_audit on public.approval_policies;
create trigger approval_policies_guard_and_audit
  before insert or update on public.approval_policies
  for each row execute function private.guard_approval_policy_write();

-- 7. Policy Evaluation Helper (Checks if Money Out or Budget change requires approval)
create or replace function private.evaluate_workspace_approval_policy(
  p_workspace_id uuid,
  p_operation_type text, -- 'money_out' | 'budget_create' | 'budget_update'
  p_amount numeric,
  p_category text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_policy_op text;
  v_pol public.approval_policies;
  v_req_count integer;
  v_tier record;
  v_clean_cat text := coalesce(nullif(trim(coalesce(p_category, '')), ''), 'General');
  v_triggered boolean := false;
begin
  v_policy_op := case when p_operation_type = 'money_out' then 'money_out' else 'budget_change' end;

  select *
    into v_pol
  from public.approval_policies
  where workspace_id = p_workspace_id
    and operation_type = v_policy_op
    and is_enabled = true;

  if not found then
    return jsonb_build_object('requires_approval', false);
  end if;

  if v_pol.require_all_operations then
    v_triggered := true;
  elsif p_amount is not null and p_amount >= v_pol.min_amount then
    v_triggered := true;
  elsif p_operation_type = 'money_out' and v_clean_cat = any(v_pol.category_rules) then
    v_triggered := true;
  end if;

  if not v_triggered then
    return jsonb_build_object('requires_approval', false);
  end if;

  v_req_count := v_pol.required_approvals;
  if jsonb_typeof(v_pol.amount_tiers) = 'array' and p_amount is not null then
    for v_tier in
      select
        coalesce((elem ->> 'minAmount')::numeric, 0) as tier_min,
        coalesce((elem ->> 'requiredApprovals')::integer, v_pol.required_approvals) as tier_reqs
      from jsonb_array_elements(v_pol.amount_tiers) as elem
    loop
      if p_amount >= v_tier.tier_min then
        v_req_count := greatest(v_req_count, least(5, greatest(1, v_tier.tier_reqs)));
      end if;
    end loop;
  end if;

  return jsonb_build_object(
    'requires_approval', true,
    'policy_id', v_pol.id,
    'policy_version', v_pol.policy_version,
    'required_approvals', v_req_count,
    'policy_snapshot', jsonb_build_object(
      'policyId', v_pol.id,
      'policyVersion', v_pol.policy_version,
      'operationType', v_pol.operation_type,
      'requireAllOperations', v_pol.require_all_operations,
      'minAmount', v_pol.min_amount,
      'categoryRules', v_pol.category_rules,
      'amountTiers', v_pol.amount_tiers,
      'eligibleRoles', v_pol.eligible_roles,
      'requiredApprovals', v_req_count
    )
  );
end;
$$;

-- 8. Database-Level Anti-Bypass Trigger on transactions & budgets
-- Blocks direct client INSERT/UPDATE via REST when an approval policy requires maker-checker approval
create or replace function private.guard_direct_policy_bypass()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_eval jsonb;
begin
  -- Allow atomic approval execution engine & scheduled recurring system runs
  if coalesce(current_setting('business_os.executing_approval', true), '') = 'on'
     or coalesce(current_setting('business_os.advancing_recurring_schedule', true), '') = 'on'
     or coalesce(current_setting('business_os.advancing_budget', true), '') = 'on'
     or auth.uid() is null then
    return new;
  end if;

  if tg_table_name = 'transactions' then
    if tg_op = 'INSERT' and new.recurring_schedule_id is not null then
      raise exception 'Recurring schedule transactions can only be created by the recurring execution engine';
    end if;

    if new.direction = 'out' and (
      tg_op = 'INSERT'
      or old.direction is distinct from new.direction
      or old.amount is distinct from new.amount
      or old.category is distinct from new.category
    ) then
      v_eval := private.evaluate_workspace_approval_policy(
        new.workspace_id,
        'money_out',
        greatest(coalesce(new.amount, 0), case when tg_op = 'UPDATE' then coalesce(old.amount, 0) else 0 end),
        coalesce(new.category, case when tg_op = 'UPDATE' then old.category else null end)
      );
      if coalesce((v_eval ->> 'requires_approval')::boolean, false) then
        raise exception 'Maker-checker approval required by workspace policy. Submit an approval request instead of direct modification.';
      end if;
    end if;
  elsif tg_table_name = 'budgets' then
    if tg_op = 'INSERT' then
      v_eval := private.evaluate_workspace_approval_policy(new.workspace_id, 'budget_create', new.amount, new.category);
      if coalesce((v_eval ->> 'requires_approval')::boolean, false) then
        raise exception 'Maker-checker approval required by workspace policy before creating this budget.';
      end if;
    elsif tg_op = 'UPDATE' then
      -- Status toggles (pause/resume/archive/complete) are allowed; material financial/window changes require approval
      if new.amount is distinct from old.amount
         or new.scope_type is distinct from old.scope_type
         or new.category is distinct from old.category
         or new.project_id is distinct from old.project_id
         or new.period_type is distinct from old.period_type
         or new.start_date is distinct from old.start_date
         or new.end_date is distinct from old.end_date then
        v_eval := private.evaluate_workspace_approval_policy(
          new.workspace_id,
          'budget_update',
          greatest(coalesce(new.amount, 0), coalesce(old.amount, 0)),
          coalesce(new.category, old.category)
        );
        if coalesce((v_eval ->> 'requires_approval')::boolean, false) then
          raise exception 'Maker-checker approval required by workspace policy for material budget changes.';
        end if;
      end if;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists transactions_guard_approval_policy on public.transactions;
create trigger transactions_guard_approval_policy
  before insert or update on public.transactions
  for each row execute function private.guard_direct_policy_bypass();

drop trigger if exists budgets_guard_approval_policy on public.budgets;
create trigger budgets_guard_approval_policy
  before insert or update on public.budgets
  for each row execute function private.guard_direct_policy_bypass();

-- 9. Submit Approval Request RPC (Pending or Draft)
create or replace function public.submit_approval_request(
  p_workspace_id uuid,
  p_operation_type text,
  p_amount numeric,
  p_summary text,
  p_payload jsonb,
  p_as_draft boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_name text;
  v_cat text;
  v_eval jsonb;
  v_pol public.approval_policies;
  v_req_num text;
  v_req_id uuid;
  v_status text := case when p_as_draft then 'draft' else 'pending' end;
  v_required integer := 1;
  v_policy_id uuid := null;
  v_policy_ver integer := 1;
  v_snapshot jsonb;
  v_eligible_roles text[];
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  v_role := private.get_workspace_member_role(p_workspace_id, v_uid);
  if v_role is null or v_role = 'viewer' then
    raise exception 'You are not authorized to submit requests in this workspace';
  end if;

  if p_operation_type not in ('money_out', 'budget_create', 'budget_update') then
    raise exception 'Unsupported approval operation type: %', p_operation_type;
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Approval request amount must be greater than zero';
  end if;

  if nullif(coalesce(p_payload ->> 'amount', ''), '') is not null
     and round((p_payload ->> 'amount')::numeric, 2) is distinct from round(p_amount, 2) then
    raise exception 'Approval payload amount must match request amount';
  end if;

  -- Enforce workspace consistency on optional referenced IDs
  if nullif(p_payload ->> 'personId', '') is not null
     and not private.is_person_actively_associated_with_workspace((p_payload ->> 'personId')::uuid, p_workspace_id) then
    raise exception 'Selected person does not belong to target workspace';
  end if;
  if nullif(p_payload ->> 'projectId', '') is not null and not exists (
    select 1 from public.projects where id = (p_payload ->> 'projectId')::uuid and workspace_id = p_workspace_id
  ) then
    raise exception 'Selected project does not belong to target workspace';
  end if;
  if nullif(p_payload ->> 'obligationId', '') is not null and not exists (
    select 1 from public.payment_obligations where id = (p_payload ->> 'obligationId')::uuid and workspace_id = p_workspace_id
  ) then
    raise exception 'Selected obligation does not belong to target workspace';
  end if;
  if p_operation_type = 'budget_update' and (
    nullif(p_payload ->> 'budgetId', '') is null or not exists (
      select 1 from public.budgets where id = (p_payload ->> 'budgetId')::uuid and workspace_id = p_workspace_id
    )
  ) then
    raise exception 'Target budget does not belong to target workspace';
  end if;

  v_name := coalesce(private.resolve_audit_actor_name(v_uid), 'Member');
  v_cat := p_payload ->> 'category';

  v_eval := private.evaluate_workspace_approval_policy(p_workspace_id, p_operation_type, round(p_amount, 2), v_cat);

  if coalesce((v_eval ->> 'requires_approval')::boolean, false) then
    v_policy_id := (v_eval ->> 'policy_id')::uuid;
    v_policy_ver := (v_eval ->> 'policy_version')::integer;
    v_required := (v_eval ->> 'required_approvals')::integer;
    v_snapshot := v_eval -> 'policy_snapshot';
  else
    select * into v_pol
    from public.approval_policies
    where workspace_id = p_workspace_id
      and operation_type = case when p_operation_type = 'money_out' then 'money_out' else 'budget_change' end;

    v_policy_id := v_pol.id;
    v_policy_ver := coalesce(v_pol.policy_version, 1);
    v_required := coalesce(v_pol.required_approvals, 1);
    v_snapshot := jsonb_build_object(
      'policyId', v_policy_id,
      'policyVersion', v_policy_ver,
      'eligibleRoles', coalesce(to_jsonb(v_pol.eligible_roles), '["owner","admin"]'::jsonb),
      'requiredApprovals', v_required
    );
  end if;

  v_req_num := 'APR-' || lpad(nextval('public.approval_request_seq')::text, 5, '0');

  insert into public.approval_requests (
    request_number,
    workspace_id,
    requester_user_id,
    requester_name_snapshot,
    operation_type,
    status,
    amount,
    summary,
    payload,
    policy_id,
    policy_version,
    policy_snapshot,
    required_approvals,
    approvals_count
  )
  values (
    v_req_num,
    p_workspace_id,
    v_uid,
    v_name,
    p_operation_type,
    v_status,
    round(p_amount, 2),
    left(trim(p_summary), 240),
    jsonb_set(coalesce(p_payload, '{}'::jsonb), '{amount}', to_jsonb(round(p_amount, 2)), true),
    v_policy_id,
    v_policy_ver,
    v_snapshot,
    v_required,
    0
  )
  returning id into v_req_id;

  insert into public.approval_decisions (
    request_id, workspace_id, actor_user_id, actor_name_snapshot, actor_role, decision, comment
  )
  values (
    v_req_id,
    p_workspace_id,
    v_uid,
    v_name,
    v_role,
    case when p_as_draft then 'draft_saved' else 'submitted' end,
    case when p_as_draft then 'Saved draft approval request.' else 'Submitted for maker-checker approval.' end
  );

  if not p_as_draft then
    select coalesce(array_agg(r), array['owner', 'admin']::text[])
      into v_eligible_roles
    from jsonb_array_elements_text(coalesce(v_snapshot -> 'eligibleRoles', '["owner","admin"]'::jsonb)) as r;

    insert into public.notifications (
      workspace_id, user_id, category, event_type, severity, title, body,
      entity_type, entity_id, action_href, dedupe_key
    )
    select
      p_workspace_id,
      wm.user_id,
      'approval',
      'approval_pending',
      'warning',
      left(format('Approval needed (%s): %s', v_req_num, trim(p_summary)), 215),
      left(format('Requested by %s · %s', v_name, case when p_amount is not null then '₹' || trim(to_char(p_amount, 'FM999,999,990.00')) else p_operation_type end), 950),
      'approval_request',
      v_req_id,
      format('/approvals/%s', v_req_id::text),
      format('approval_pending:%s:%s', v_req_id::text, wm.user_id::text)
    from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.status = 'active'
      and wm.user_id <> v_uid
      and wm.role = any(v_eligible_roles)
    on conflict (user_id, dedupe_key) do nothing;
  end if;

  insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    p_workspace_id,
    v_uid,
    case when p_as_draft then 'approval_requests.draft_saved' else 'approval_requests.submitted' end,
    'approval_requests',
    v_req_id,
    jsonb_strip_nulls(
      jsonb_build_object(
        'actor_name', v_name,
        'entity_name', v_req_num || ' · ' || left(trim(p_summary), 120),
        'request_number', v_req_num,
        'operation_type', p_operation_type,
        'amount', p_amount,
        'required_approvals', v_required,
        'source', 'server_rpc'
      )
    )
  );

  return jsonb_build_object(
    'id', v_req_id,
    'request_number', v_req_num,
    'status', v_status
  );
end;
$$;

-- 10. Edit & Resubmit Draft Approval Request RPC (Strictly draft only, requester only)
create or replace function public.update_and_submit_draft_approval(
  p_request_id uuid,
  p_amount numeric,
  p_summary text,
  p_payload jsonb,
  p_submit_now boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_req public.approval_requests;
  v_role text;
  v_name text;
  v_next_status text := case when p_submit_now then 'pending' else 'draft' end;
  v_eligible_roles text[];
  v_eval jsonb;
  v_pol public.approval_policies;
  v_required integer := 1;
  v_policy_id uuid := null;
  v_policy_ver integer := 1;
  v_snapshot jsonb;
  v_clean_payload jsonb;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if p_amount is null or p_amount <= 0 then
    raise exception 'Approval request amount must be greater than zero';
  end if;

  if nullif(coalesce(p_payload ->> 'amount', ''), '') is not null
     and round((p_payload ->> 'amount')::numeric, 2) is distinct from round(p_amount, 2) then
    raise exception 'Approval payload amount must match request amount';
  end if;

  select * into v_req
  from public.approval_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Approval request not found';
  end if;
  if v_req.requester_user_id <> v_uid then
    raise exception 'Only the requester may modify their draft request';
  end if;
  if v_req.status <> 'draft' then
    raise exception 'Only draft requests can be edited after creation';
  end if;

  v_clean_payload := jsonb_set(coalesce(p_payload, '{}'::jsonb), '{amount}', to_jsonb(round(p_amount, 2)), true);

  if nullif(v_clean_payload ->> 'personId', '') is not null
     and not private.is_person_actively_associated_with_workspace((v_clean_payload ->> 'personId')::uuid, v_req.workspace_id) then
    raise exception 'Selected person does not belong to target workspace';
  end if;

  v_role := private.get_workspace_member_role(v_req.workspace_id, v_uid);
  v_name := coalesce(private.resolve_audit_actor_name(v_uid), v_req.requester_name_snapshot);

  -- Always re-evaluate policy rules against current workspace policy & new amount/category!
  v_eval := private.evaluate_workspace_approval_policy(
    v_req.workspace_id,
    v_req.operation_type,
    round(p_amount, 2),
    v_clean_payload ->> 'category'
  );

  if coalesce((v_eval ->> 'requires_approval')::boolean, false) then
    v_policy_id := (v_eval ->> 'policy_id')::uuid;
    v_policy_ver := (v_eval ->> 'policy_version')::integer;
    v_required := (v_eval ->> 'required_approvals')::integer;
    v_snapshot := v_eval -> 'policy_snapshot';
  else
    select * into v_pol
    from public.approval_policies
    where workspace_id = v_req.workspace_id
      and operation_type = case when v_req.operation_type = 'money_out' then 'money_out' else 'budget_change' end;

    v_policy_id := v_pol.id;
    v_policy_ver := coalesce(v_pol.policy_version, v_req.policy_version);
    v_required := coalesce(v_pol.required_approvals, v_req.required_approvals);
    v_snapshot := jsonb_build_object(
      'policyId', v_policy_id,
      'policyVersion', v_policy_ver,
      'eligibleRoles', coalesce(to_jsonb(v_pol.eligible_roles), '["owner","admin"]'::jsonb),
      'requiredApprovals', v_required
    );
  end if;

  update public.approval_requests
  set
    amount = round(p_amount, 2),
    summary = left(trim(p_summary), 240),
    payload = v_clean_payload,
    policy_id = v_policy_id,
    policy_version = v_policy_ver,
    policy_snapshot = v_snapshot,
    required_approvals = v_required,
    status = v_next_status
  where id = v_req.id;

  insert into public.approval_decisions (
    request_id, workspace_id, actor_user_id, actor_name_snapshot, actor_role, decision, comment
  )
  values (
    v_req.id,
    v_req.workspace_id,
    v_uid,
    v_name,
    coalesce(v_role, 'member'),
    case when p_submit_now then 'submitted' else 'draft_saved' end,
    case when p_submit_now then 'Draft submitted for approval.' else 'Draft updated.' end
  );

  if p_submit_now then
    select coalesce(array_agg(r), array['owner', 'admin']::text[])
      into v_eligible_roles
    from jsonb_array_elements_text(coalesce(v_snapshot -> 'eligibleRoles', '["owner","admin"]'::jsonb)) as r;

    insert into public.notifications (
      workspace_id, user_id, category, event_type, severity, title, body,
      entity_type, entity_id, action_href, dedupe_key
    )
    select
      v_req.workspace_id,
      wm.user_id,
      'approval',
      'approval_pending',
      'warning',
      left(format('Approval needed (%s): %s', v_req.request_number, trim(p_summary)), 215),
      left(format('Requested by %s', v_name), 950),
      'approval_request',
      v_req.id,
      format('/approvals/%s', v_req.id::text),
      format('approval_pending:%s:%s', v_req.id::text, wm.user_id::text)
    from public.workspace_members wm
    where wm.workspace_id = v_req.workspace_id
      and wm.status = 'active'
      and wm.user_id <> v_uid
      and wm.role = any(v_eligible_roles)
    on conflict (user_id, dedupe_key) do nothing;
  end if;

  return jsonb_build_object('id', v_req.id, 'request_number', v_req.request_number, 'status', v_next_status);
end;
$$;

-- 11. Atomic Maker-Checker Decision & Execution RPC (FOR UPDATE row lock + GUC guard + single execution guarantee)
create or replace function public.process_approval_decision(
  p_request_id uuid,
  p_decision text, -- 'approved' | 'rejected' | 'cancelled'
  p_comment text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_req public.approval_requests;
  v_actor_role text;
  v_actor_name text;
  v_eligible_roles text[];
  v_new_count integer;
  v_exec_type text := null;
  v_exec_id uuid := null;
  v_payload jsonb;
  v_ref_ws uuid;
  v_clean_comment text := nullif(trim(coalesce(p_comment, '')), '');
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  if p_decision not in ('approved', 'rejected', 'cancelled') then
    raise exception 'Invalid approval decision: %', p_decision;
  end if;

  select * into v_req
  from public.approval_requests
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Approval request not found';
  end if;

  v_actor_role := private.get_workspace_member_role(v_req.workspace_id, v_uid);
  if v_actor_role is null then
    raise exception 'You are not authorized for this workspace';
  end if;

  if v_req.status in ('approved', 'rejected', 'cancelled', 'expired') then
    raise exception 'This approval request has already been finalized (%)', v_req.status;
  end if;

  if v_req.expires_at is not null and now() > v_req.expires_at and p_decision <> 'cancelled' then
    update public.approval_requests set status = 'expired' where id = v_req.id;
    raise exception 'This approval request has expired';
  end if;

  v_actor_name := coalesce(private.resolve_audit_actor_name(v_uid), 'Member');

  -- Cancellation flow (Requester or Admin/Owner only)
  if p_decision = 'cancelled' then
    if v_req.requester_user_id <> v_uid and v_actor_role not in ('owner', 'admin') then
      raise exception 'Only the requester or a workspace admin/owner can cancel this request';
    end if;

    update public.approval_requests
    set
      status = 'cancelled',
      decision_reason = coalesce(v_clean_comment, 'Cancelled before approval'),
      decided_by = v_uid,
      decided_at = now()
    where id = v_req.id;

    insert into public.approval_decisions (
      request_id, workspace_id, actor_user_id, actor_name_snapshot, actor_role, decision, comment
    )
    values (
      v_req.id, v_req.workspace_id, v_uid, v_actor_name, v_actor_role, 'cancelled', coalesce(v_clean_comment, 'Cancelled')
    );

    if v_req.requester_user_id <> v_uid then
      insert into public.notifications (
        workspace_id, user_id, category, event_type, severity, title, body,
        entity_type, entity_id, action_href, dedupe_key
      )
      values (
        v_req.workspace_id, v_req.requester_user_id, 'approval', 'approval_cancelled', 'info',
        left(format('Request cancelled (%s): %s', v_req.request_number, v_req.summary), 215),
        v_clean_comment, 'approval_request', v_req.id,
        format('/approvals/%s', v_req.id::text),
        format('approval_cancelled:%s:%s', v_req.id::text, v_req.requester_user_id::text)
      )
      on conflict (user_id, dedupe_key) do nothing;
    end if;

    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      v_req.workspace_id, v_uid, 'approval_requests.cancelled', 'approval_requests', v_req.id,
      jsonb_strip_nulls(jsonb_build_object(
        'actor_name', v_actor_name,
        'entity_name', v_req.request_number || ' · ' || v_req.summary,
        'request_number', v_req.request_number,
        'reason', v_clean_comment,
        'source', 'server_rpc'
      ))
    );

    return jsonb_build_object('status', 'cancelled', 'request_id', v_req.id);
  end if;

  -- Remaining decisions apply strictly to PENDING requests with MAKER-CHECKER separation
  if v_req.status <> 'pending' then
    raise exception 'Draft requests must be submitted before approval or rejection';
  end if;

  if v_req.requester_user_id = v_uid then
    raise exception 'Maker-checker rule: requester cannot approve or reject their own request';
  end if;

  select coalesce(array_agg(r), array['owner', 'admin']::text[])
    into v_eligible_roles
  from jsonb_array_elements_text(coalesce(v_req.policy_snapshot -> 'eligibleRoles', '["owner","admin"]'::jsonb)) as r;

  if v_actor_role = 'viewer' or not (v_actor_role = any(v_eligible_roles)) then
    raise exception 'Your workspace role (%) is not eligible to approve this request', v_actor_role;
  end if;

  -- Rejection flow
  if p_decision = 'rejected' then
    if v_clean_comment is null or char_length(v_clean_comment) < 3 then
      raise exception 'A rejection reason (at least 3 characters) is required';
    end if;

    insert into public.approval_decisions (
      request_id, workspace_id, actor_user_id, actor_name_snapshot, actor_role, decision, comment
    )
    values (
      v_req.id, v_req.workspace_id, v_uid, v_actor_name, v_actor_role, 'rejected', v_clean_comment
    );

    update public.approval_requests
    set
      status = 'rejected',
      decision_reason = v_clean_comment,
      decided_by = v_uid,
      decided_at = now()
    where id = v_req.id;

    insert into public.notifications (
      workspace_id, user_id, category, event_type, severity, title, body,
      entity_type, entity_id, action_href, dedupe_key
    )
    values (
      v_req.workspace_id, v_req.requester_user_id, 'approval', 'approval_rejected', 'critical',
      left(format('Request rejected (%s): %s', v_req.request_number, v_req.summary), 215),
      left(format('Rejected by %s: %s', v_actor_name, v_clean_comment), 950),
      'approval_request', v_req.id,
      format('/approvals/%s', v_req.id::text),
      format('approval_rejected:%s:%s', v_req.id::text, v_req.requester_user_id::text)
    )
    on conflict (user_id, dedupe_key) do nothing;

    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      v_req.workspace_id, v_uid, 'approval_requests.rejected', 'approval_requests', v_req.id,
      jsonb_strip_nulls(jsonb_build_object(
        'actor_name', v_actor_name,
        'entity_name', v_req.request_number || ' · ' || v_req.summary,
        'request_number', v_req.request_number,
        'reason', v_clean_comment,
        'source', 'server_rpc'
      ))
    );

    return jsonb_build_object('status', 'rejected', 'request_id', v_req.id);
  end if;

  -- Approval flow (UNIQUE partial index guards duplicate approval by same actor!)
  insert into public.approval_decisions (
    request_id, workspace_id, actor_user_id, actor_name_snapshot, actor_role, decision, comment
  )
  values (
    v_req.id, v_req.workspace_id, v_uid, v_actor_name, v_actor_role, 'approved', v_clean_comment
  );

  v_new_count := v_req.approvals_count + 1;

  if v_new_count < v_req.required_approvals then
    update public.approval_requests
    set approvals_count = v_new_count
    where id = v_req.id;

    insert into public.notifications (
      workspace_id, user_id, category, event_type, severity, title, body,
      entity_type, entity_id, action_href, dedupe_key
    )
    select
      v_req.workspace_id,
      wm.user_id,
      'approval',
      'approval_step_needed',
      'warning',
      left(format('Additional approval needed (%s · %s/%s): %s', v_req.request_number, v_new_count::text, v_req.required_approvals::text, v_req.summary), 215),
      left(format('%s approved · Awaiting remaining approver(s)', v_actor_name), 950),
      'approval_request',
      v_req.id,
      format('/approvals/%s', v_req.id::text),
      format('approval_step:%s:%s:%s', v_req.id::text, v_new_count::text, wm.user_id::text)
    from public.workspace_members wm
    where wm.workspace_id = v_req.workspace_id
      and wm.status = 'active'
      and wm.user_id <> v_req.requester_user_id
      and wm.user_id <> v_uid
      and wm.role = any(v_eligible_roles)
    on conflict (user_id, dedupe_key) do nothing;

    insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
    values (
      v_req.workspace_id, v_uid, 'approval_requests.step_approved', 'approval_requests', v_req.id,
      jsonb_strip_nulls(jsonb_build_object(
        'actor_name', v_actor_name,
        'entity_name', v_req.request_number || ' · ' || v_req.summary,
        'approvals_count', v_new_count,
        'required_approvals', v_req.required_approvals,
        'source', 'server_rpc'
      ))
    );

    return jsonb_build_object(
      'status', 'pending',
      'request_id', v_req.id,
      'approvals_count', v_new_count,
      'required_approvals', v_req.required_approvals
    );
  end if;

  -- Final approval threshold met: atomically execute the underlying ERP operation!
  if v_req.executed_entity_id is not null then
    raise exception 'Operation has already been executed for this approval request';
  end if;

  v_payload := v_req.payload;
  if v_req.amount is not null
     and nullif(coalesce(v_payload ->> 'amount', ''), '') is not null
     and round((v_payload ->> 'amount')::numeric, 2) is distinct from round(v_req.amount, 2) then
    raise exception 'Approval payload amount integrity mismatch';
  end if;

  perform set_config('business_os.executing_approval', 'on', true);

  if v_req.operation_type = 'money_out' then
    -- Cross-verify optional references against exact target workspace & multi-workspace person links
    if nullif(v_payload ->> 'personId', '') is not null
       and not private.is_person_actively_associated_with_workspace((v_payload ->> 'personId')::uuid, v_req.workspace_id) then
      raise exception 'Linked person does not belong to target workspace';
    end if;
    if nullif(v_payload ->> 'projectId', '') is not null then
      select workspace_id into v_ref_ws from public.projects where id = (v_payload ->> 'projectId')::uuid;
      if v_ref_ws is distinct from v_req.workspace_id then
        raise exception 'Linked project does not belong to target workspace';
      end if;
    end if;
    if nullif(v_payload ->> 'obligationId', '') is not null then
      select workspace_id into v_ref_ws from public.payment_obligations where id = (v_payload ->> 'obligationId')::uuid;
      if v_ref_ws is distinct from v_req.workspace_id then
        raise exception 'Linked obligation does not belong to target workspace';
      end if;
    end if;

    insert into public.transactions (
      workspace_id,
      person_id,
      project_id,
      obligation_id,
      direction,
      amount,
      currency,
      transaction_date,
      purpose,
      category,
      payment_method,
      reference_number,
      status,
      notes,
      created_by
    )
    values (
      v_req.workspace_id,
      nullif(v_payload ->> 'personId', '')::uuid,
      nullif(v_payload ->> 'projectId', '')::uuid,
      nullif(v_payload ->> 'obligationId', '')::uuid,
      'out',
      coalesce(v_req.amount, (v_payload ->> 'amount')::numeric(14,2)),
      'INR',
      coalesce(nullif(v_payload ->> 'transactionDate', '')::timestamptz, now()),
      v_payload ->> 'purpose',
      coalesce(nullif(trim(v_payload ->> 'category'), ''), 'General'),
      coalesce(nullif(v_payload ->> 'paymentMethod', ''), 'upi'),
      nullif(v_payload ->> 'referenceNumber', ''),
      coalesce(nullif(v_payload ->> 'status', ''), 'recorded'),
      nullif(v_payload ->> 'notes', ''),
      v_req.requester_user_id
    )
    returning id into v_exec_id;

    v_exec_type := 'transaction';

  elsif v_req.operation_type = 'budget_create' then
    if nullif(v_payload ->> 'projectId', '') is not null then
      select workspace_id into v_ref_ws from public.projects where id = (v_payload ->> 'projectId')::uuid;
      if v_ref_ws is distinct from v_req.workspace_id then
        raise exception 'Linked project does not belong to target workspace';
      end if;
    end if;

    insert into public.budgets (
      workspace_id,
      name,
      budget_kind,
      scope_type,
      amount,
      currency,
      category,
      project_id,
      period_type,
      is_recurring,
      start_date,
      end_date,
      alert_thresholds,
      status,
      notes,
      created_by
    )
    values (
      v_req.workspace_id,
      v_payload ->> 'name',
      coalesce(v_payload ->> 'budgetKind', 'expense_limit'),
      coalesce(v_payload ->> 'scopeType', 'overall'),
      coalesce(v_req.amount, (v_payload ->> 'amount')::numeric(14,2)),
      'INR',
      nullif(v_payload ->> 'category', ''),
      nullif(v_payload ->> 'projectId', '')::uuid,
      coalesce(v_payload ->> 'periodType', 'monthly'),
      coalesce((v_payload ->> 'isRecurring')::boolean, false),
      (v_payload ->> 'startDate')::date,
      coalesce(nullif(v_payload ->> 'endDate', '')::date, (v_payload ->> 'startDate')::date),
      case
        when jsonb_typeof(v_payload -> 'alertThresholds') = 'array' then
          coalesce(array(select jsonb_array_elements_text(v_payload -> 'alertThresholds')::integer), array[50, 75, 90, 100, 120]::integer[])
        else array[50, 75, 90, 100, 120]::integer[]
      end,
      'active',
      nullif(v_payload ->> 'notes', ''),
      v_req.requester_user_id
    )
    returning id into v_exec_id;

    v_exec_type := 'budget';

  elsif v_req.operation_type = 'budget_update' then
    v_exec_id := (v_payload ->> 'budgetId')::uuid;
    if nullif(v_payload ->> 'projectId', '') is not null then
      select workspace_id into v_ref_ws from public.projects where id = (v_payload ->> 'projectId')::uuid;
      if v_ref_ws is distinct from v_req.workspace_id then
        raise exception 'Linked project does not belong to target workspace';
      end if;
    end if;

    update public.budgets
    set
      name = v_payload ->> 'name',
      scope_type = coalesce(v_payload ->> 'scopeType', scope_type),
      amount = coalesce(v_req.amount, (v_payload ->> 'amount')::numeric(14,2)),
      category = nullif(v_payload ->> 'category', ''),
      project_id = nullif(v_payload ->> 'projectId', '')::uuid,
      period_type = coalesce(v_payload ->> 'periodType', period_type),
      is_recurring = coalesce((v_payload ->> 'isRecurring')::boolean, is_recurring),
      start_date = (v_payload ->> 'startDate')::date,
      end_date = coalesce(nullif(v_payload ->> 'endDate', '')::date, (v_payload ->> 'startDate')::date),
      alert_thresholds = case
        when jsonb_typeof(v_payload -> 'alertThresholds') = 'array' then
          coalesce(array(select jsonb_array_elements_text(v_payload -> 'alertThresholds')::integer), alert_thresholds)
        else alert_thresholds
      end,
      notes = nullif(v_payload ->> 'notes', '')
    where id = v_exec_id
      and workspace_id = v_req.workspace_id;

    if not found then
      raise exception 'Target budget for approved update was not found';
    end if;

    v_exec_type := 'budget';
  end if;

  perform set_config('business_os.executing_approval', 'off', true);

  update public.approval_requests
  set
    status = 'approved',
    approvals_count = v_new_count,
    decided_by = v_uid,
    decided_at = now(),
    decision_reason = v_clean_comment,
    executed_entity_type = v_exec_type,
    executed_entity_id = v_exec_id
  where id = v_req.id;

  insert into public.notifications (
    workspace_id, user_id, category, event_type, severity, title, body,
    entity_type, entity_id, action_href, dedupe_key
  )
  values (
    v_req.workspace_id, v_req.requester_user_id, 'approval', 'approval_approved', 'success',
    left(format('Request approved (%s): %s', v_req.request_number, v_req.summary), 215),
    left(format('Approved by %s and executed.', v_actor_name), 950),
    'approval_request', v_req.id,
    case
      when v_exec_type = 'transaction' and v_exec_id is not null then format('/money/%s', v_exec_id::text)
      when v_exec_type = 'budget' and v_exec_id is not null then format('/budgets/%s', v_exec_id::text)
      else format('/approvals/%s', v_req.id::text)
    end,
    format('approval_approved:%s:%s', v_req.id::text, v_req.requester_user_id::text)
  )
  on conflict (user_id, dedupe_key) do nothing;

  insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    v_req.workspace_id, v_uid, 'approval_requests.approved', 'approval_requests', v_req.id,
    jsonb_strip_nulls(jsonb_build_object(
      'actor_name', v_actor_name,
      'entity_name', v_req.request_number || ' · ' || v_req.summary,
      'request_number', v_req.request_number,
      'executed_entity_type', v_exec_type,
      'executed_entity_id', v_exec_id,
      'source', 'server_rpc'
    ))
  );

  return jsonb_build_object(
    'status', 'approved',
    'request_id', v_req.id,
    'executed_entity_type', v_exec_type,
    'executed_entity_id', v_exec_id
  );
exception
  when others then
    perform set_config('business_os.executing_approval', 'off', true);
    raise;
end;
$$;

-- 12. RLS Policies & Strict Privileges
alter table public.approval_policies enable row level security;
alter table public.approval_requests enable row level security;
alter table public.approval_decisions enable row level security;

revoke all on public.approval_policies from public, anon, authenticated;
revoke all on public.approval_requests from public, anon, authenticated;
revoke all on public.approval_decisions from public, anon, authenticated;

grant select, insert, update on public.approval_policies to authenticated;
-- Strict SELECT-only on requests and decisions; mutations allowed ONLY via SECURITY DEFINER RPCs
grant select on public.approval_requests to authenticated;
grant select on public.approval_decisions to authenticated;

drop policy if exists "approval_policies_select_member" on public.approval_policies;
create policy "approval_policies_select_member"
  on public.approval_policies
  for select to authenticated
  using (private.is_workspace_member(workspace_id));

drop policy if exists "approval_policies_insert_admin" on public.approval_policies;
create policy "approval_policies_insert_admin"
  on public.approval_policies
  for insert to authenticated
  with check (private.is_workspace_admin_or_owner(workspace_id));

drop policy if exists "approval_policies_update_admin" on public.approval_policies;
create policy "approval_policies_update_admin"
  on public.approval_policies
  for update to authenticated
  using (private.is_workspace_admin_or_owner(workspace_id))
  with check (private.is_workspace_admin_or_owner(workspace_id));

drop policy if exists "approval_requests_select_member" on public.approval_requests;
create policy "approval_requests_select_member"
  on public.approval_requests
  for select to authenticated
  using (private.is_workspace_member(workspace_id));

drop policy if exists "approval_decisions_select_member" on public.approval_decisions;
create policy "approval_decisions_select_member"
  on public.approval_decisions
  for select to authenticated
  using (private.is_workspace_member(workspace_id));

-- Lock down internal helpers vs authorized RPCs
revoke all on function private.guard_approval_policy_write() from public, anon, authenticated;
revoke all on function private.evaluate_workspace_approval_policy(uuid, text, numeric, text) from public, anon, authenticated;
revoke all on function private.guard_direct_policy_bypass() from public, anon, authenticated;

revoke all on function public.submit_approval_request(uuid, text, numeric, text, jsonb, boolean) from public, anon;
grant execute on function public.submit_approval_request(uuid, text, numeric, text, jsonb, boolean) to authenticated;

revoke all on function public.update_and_submit_draft_approval(uuid, numeric, text, jsonb, boolean) from public, anon;
grant execute on function public.update_and_submit_draft_approval(uuid, numeric, text, jsonb, boolean) to authenticated;

revoke all on function public.process_approval_decision(uuid, text, text) from public, anon;
grant execute on function public.process_approval_decision(uuid, text, text) to authenticated;

