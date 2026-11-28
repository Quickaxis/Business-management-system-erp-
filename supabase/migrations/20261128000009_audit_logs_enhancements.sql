-- Phase 4 Migration 009: Comprehensive Audit Log Enhancements, Diffs, Indexes & Triggers
-- NOTE: Created locally for review; DO NOT auto-apply to production without explicit release sign-off.
-- Depends only on migrations 001-006 (works with or without 007/008 via safe JSONB inspection).

-- 1. Performance indexes for filtered & paginated audit log queries
create index if not exists audit_logs_entity_created_idx
  on public.audit_logs (entity_type, entity_id, created_at desc);

create index if not exists audit_logs_action_created_idx
  on public.audit_logs (action, created_at desc);

create index if not exists audit_logs_created_idx
  on public.audit_logs (created_at desc);

-- 2. Re-assert append-only immutability (client roles can strictly SELECT within authorized workspaces)
revoke all on public.audit_logs from public, anon, authenticated;
grant select on public.audit_logs to authenticated;

drop policy if exists "audit_logs_select_member" on public.audit_logs;
create policy "audit_logs_select_member"
  on public.audit_logs
  for select
  to authenticated
  using (
    (workspace_id is not null and private.is_workspace_member(workspace_id))
    or (workspace_id is null and actor_user_id = auth.uid())
  );

-- 3. Internal actor name & PII-masking helpers (never expose auth.users rows, tokens, or raw PII)
create or replace function private.resolve_audit_actor_name(target_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select nullif(trim(p.full_name), '')
  from public.profiles p
  where p.id = target_user_id;
$$;

create or replace function private.mask_audit_field_value(field_name text, raw_val jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  txt text;
  digits text;
  at_pos integer;
begin
  if raw_val is null or jsonb_typeof(raw_val) = 'null' then
    return 'null'::jsonb;
  end if;

  if field_name in ('notes', 'description', 'address', 'voucherBranding.address') then
    txt := nullif(trim(raw_val #>> '{}'), '');
    if txt is null then
      return 'null'::jsonb;
    end if;
    return to_jsonb('Recorded'::text);
  end if;

  if field_name in ('mobile', 'phone', 'alternate_phone', 'voucherBranding.phone') then
    digits := regexp_replace(coalesce(raw_val #>> '{}', ''), '[^0-9]', '', 'g');
    if length(digits) = 0 then
      return 'null'::jsonb;
    end if;
    if length(digits) <= 4 then
      return to_jsonb('••••'::text);
    end if;
    return to_jsonb(('••••••' || right(digits, 4))::text);
  end if;

  if field_name in ('email', 'voucherBranding.email') then
    txt := nullif(trim(raw_val #>> '{}'), '');
    if txt is null then
      return 'null'::jsonb;
    end if;
    at_pos := position('@' in txt);
    if at_pos <= 1 then
      return to_jsonb('***'::text);
    end if;
    return to_jsonb((left(txt, 1) || '***@' || substr(txt, at_pos + 1))::text);
  end if;

  return raw_val;
end;
$$;

-- 4. Retention purge helper (locked down to postgres/admin execution only)
create or replace function private.purge_expired_audit_logs(retention_days integer default 730)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  deleted_count bigint;
begin
  if retention_days < 30 then
    raise exception 'Audit retention period must be at least 30 days';
  end if;

  delete from public.audit_logs
  where created_at < (now() - make_interval(days => retention_days));

  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

-- 5. Upgraded workspace lifecycle audit triggers
create or replace function private.handle_workspace_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved_actor uuid := coalesce(auth.uid(), new.owner_user_id);
  actor_label text := private.resolve_audit_actor_name(coalesce(auth.uid(), new.owner_user_id));
begin
  insert into public.workspace_members (workspace_id, user_id, role, status)
  values (new.id, new.owner_user_id, 'owner', 'active')
  on conflict (workspace_id, user_id) do nothing;

  insert into public.workspace_settings (workspace_id)
  values (new.id)
  on conflict (workspace_id) do nothing;

  insert into public.audit_logs (
    workspace_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    metadata
  )
  values (
    new.id,
    resolved_actor,
    'workspace.created',
    'workspace',
    new.id,
    jsonb_strip_nulls(
      jsonb_build_object(
        'actor_name', actor_label,
        'entity_name', new.name,
        'name', new.name,
        'type', new.type,
        'business_type', new.business_type,
        'source', 'db_trigger'
      )
    )
  );

  return new;
end;
$$;

create or replace function private.handle_workspace_updated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved_actor uuid := auth.uid();
  actor_label text := private.resolve_audit_actor_name(auth.uid());
  diff_items jsonb := '[]'::jsonb;
begin
  if new.owner_user_id is distinct from old.owner_user_id then
    raise exception 'Workspace ownership cannot be modified through standard updates';
  end if;

  if new.type is distinct from old.type then
    raise exception 'Workspace type cannot be changed after creation';
  end if;

  if new.name is distinct from old.name then
    diff_items := diff_items || jsonb_build_array(
      jsonb_build_object('field', 'name', 'label', 'Workspace Name', 'previous', old.name, 'next', new.name)
    );
  end if;

  if new.business_type is distinct from old.business_type then
    diff_items := diff_items || jsonb_build_array(
      jsonb_build_object('field', 'business_type', 'label', 'Business Type', 'previous', old.business_type, 'next', new.business_type)
    );
  end if;

  if jsonb_array_length(diff_items) > 0 then
    insert into public.audit_logs (
      workspace_id,
      actor_user_id,
      action,
      entity_type,
      entity_id,
      metadata
    )
    values (
      new.id,
      resolved_actor,
      'workspace.updated',
      'workspace',
      new.id,
      jsonb_strip_nulls(
        jsonb_build_object(
          'actor_name', actor_label,
          'entity_name', new.name,
          'previous_name', old.name,
          'new_name', new.name,
          'previous_business_type', old.business_type,
          'new_business_type', new.business_type,
          'changes', diff_items,
          'source', 'db_trigger'
        )
      )
    );
  end if;

  return new;
end;
$$;

-- 6. Upgraded transaction audit trigger (Money In & Money Out + field-level diffs + delete snapshots)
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
       or old.status is distinct from new.status then
      if old.obligation_id is distinct from new.obligation_id then
        perform private.recompute_obligation_settlement(old.obligation_id);
      end if;
      perform private.recompute_obligation_settlement(new.obligation_id);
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
      resolved_actor := auth.uid();
      actor_label := private.resolve_audit_actor_name(resolved_actor);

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
          'source', 'db_trigger'
        )
      )
    );
    return old;
  end if;
  return null;
end;
$$;

-- 7. Upgraded generic entity audit trigger with field-level diffs, PII masking & deleted snapshots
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
begin
  row_data := to_jsonb(coalesce(new, old));
  old_data := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end;

  if tg_op = 'DELETE' then
    target_ws := old.workspace_id;
    target_id := old.id;
    action_name := tg_table_name || '.deleted';
    actor_id := auth.uid();
  elsif tg_op = 'UPDATE' then
    target_ws := new.workspace_id;
    target_id := new.id;
    action_name := tg_table_name || '.updated';
    actor_id := auth.uid();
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

  if tg_op = 'UPDATE' then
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
        'changes', case when tg_op = 'UPDATE' then diff_items else null end,
        'source', 'db_trigger'
      )
    )
  );

  return coalesce(new, old);
end;
$$;

-- 8. UPI Account audit trigger (JSONB-safe for optional columns like display_name across 004-007)
create or replace function private.handle_upi_account_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved_actor uuid := auth.uid();
  actor_label text := private.resolve_audit_actor_name(auth.uid());
  diff_items jsonb := '[]'::jsonb;
  action_name text;
  old_data jsonb;
  new_data jsonb;
  row_rec public.person_upi_accounts;
begin
  if tg_op = 'DELETE' then
    row_rec := old;
    action_name := 'person_upi_accounts.deleted';
  elsif tg_op = 'INSERT' then
    row_rec := new;
    action_name := 'person_upi_accounts.created';
  else
    row_rec := new;
    old_data := to_jsonb(old);
    new_data := to_jsonb(new);

    if old.is_active = false and new.is_active = true then
      action_name := 'person_upi_accounts.restored';
    else
      action_name := 'person_upi_accounts.updated';
    end if;

    if old.upi_id is distinct from new.upi_id then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'upi_id', 'label', 'UPI ID', 'previous', old.upi_id, 'next', new.upi_id));
    end if;
    if old.label is distinct from new.label then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'label', 'label', 'Label', 'previous', old.label, 'next', new.label));
    end if;
    if (old_data -> 'display_name') is distinct from (new_data -> 'display_name') then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'display_name', 'label', 'Beneficiary Name', 'previous', old_data -> 'display_name', 'next', new_data -> 'display_name'));
    end if;
    if old.is_default is distinct from new.is_default then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'is_default', 'label', 'Preferred Default', 'previous', old.is_default, 'next', new.is_default));
    end if;
    if old.is_active is distinct from new.is_active then
      diff_items := diff_items || jsonb_build_array(jsonb_build_object('field', 'is_active', 'label', 'Active', 'previous', old.is_active, 'next', new.is_active));
    end if;

    if jsonb_array_length(diff_items) = 0 then
      return new;
    end if;
  end if;

  insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    row_rec.workspace_id,
    resolved_actor,
    action_name,
    'person_upi_accounts',
    row_rec.id,
    jsonb_strip_nulls(
      jsonb_build_object(
        'actor_name', actor_label,
        'entity_name', row_rec.upi_id,
        'upi_id', row_rec.upi_id,
        'label', row_rec.label,
        'person_id', row_rec.person_id,
        'is_active', row_rec.is_active,
        'changes', case when tg_op = 'UPDATE' then diff_items else null end,
        'source', 'db_trigger'
      )
    )
  );

  return coalesce(new, old);
end;
$$;

drop trigger if exists person_upi_accounts_audit_change on public.person_upi_accounts;
create trigger person_upi_accounts_audit_change
  after insert or update or delete on public.person_upi_accounts
  for each row execute function private.handle_upi_account_audit();

-- 9. Workspace settings & Voucher branding audit trigger (never logs logo base64 strings or personal contact info)
create or replace function private.handle_workspace_settings_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  resolved_actor uuid := auth.uid();
  actor_label text := private.resolve_audit_actor_name(auth.uid());
  old_settings jsonb := case when tg_op = 'UPDATE' then coalesce(old.settings, '{}'::jsonb) else '{}'::jsonb end;
  new_settings jsonb := coalesce(new.settings, '{}'::jsonb);
  old_vb jsonb := coalesce(old_settings -> 'voucherBranding', '{}'::jsonb);
  new_vb jsonb := coalesce(new_settings -> 'voucherBranding', '{}'::jsonb);
  diff_items jsonb := '[]'::jsonb;
  fld text;
  field_key text;
begin
  if tg_op = 'UPDATE' and old_settings is not distinct from new_settings then
    return new;
  end if;

  foreach fld in array array['legalOrDisplayName', 'address', 'phone', 'email', 'gstin'] loop
    if (old_vb ->> fld) is distinct from (new_vb ->> fld) then
      field_key := 'voucherBranding.' || fld;
      diff_items := diff_items || jsonb_build_array(
        jsonb_build_object(
          'field', field_key,
          'label', 'Voucher ' || fld,
          'previous', private.mask_audit_field_value(field_key, old_vb -> fld),
          'next', private.mask_audit_field_value(field_key, new_vb -> fld)
        )
      );
    end if;
  end loop;

  if (old_vb ->> 'logoDataUrl') is distinct from (new_vb ->> 'logoDataUrl') then
    diff_items := diff_items || jsonb_build_array(
      jsonb_build_object(
        'field', 'voucherBranding.logo',
        'label', 'Voucher Logo',
        'previous', case when nullif(old_vb ->> 'logoDataUrl', '') is not null then 'Logo configured' else null end,
        'next', case when nullif(new_vb ->> 'logoDataUrl', '') is not null then 'Logo updated' else 'Logo removed' end
      )
    );
  end if;

  if (old_settings -> 'transactionCategories') is distinct from (new_settings -> 'transactionCategories') then
    diff_items := diff_items || jsonb_build_array(
      jsonb_build_object(
        'field', 'transactionCategories',
        'label', 'Custom Transaction Categories',
        'previous', jsonb_array_length(coalesce(old_settings -> 'transactionCategories', '[]'::jsonb)) || ' items',
        'next', jsonb_array_length(coalesce(new_settings -> 'transactionCategories', '[]'::jsonb)) || ' items'
      )
    );
  end if;

  -- Skip default initial settings creation noise if nothing custom was configured yet
  if tg_op = 'INSERT' and jsonb_array_length(diff_items) = 0 then
    return new;
  end if;

  insert into public.audit_logs (workspace_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (
    new.workspace_id,
    resolved_actor,
    'workspace_settings.updated',
    'workspace_settings',
    new.workspace_id,
    jsonb_strip_nulls(
      jsonb_build_object(
        'actor_name', actor_label,
        'entity_name', 'Workspace Settings & Branding',
        'changes', case when jsonb_array_length(diff_items) > 0 then diff_items else null end,
        'source', 'db_trigger'
      )
    )
  );

  return new;
end;
$$;

drop trigger if exists workspace_settings_audit_change on public.workspace_settings;
create trigger workspace_settings_audit_change
  after insert or update on public.workspace_settings
  for each row execute function private.handle_workspace_settings_audit();

-- Lock down execute privileges on all internal helpers & trigger functions
revoke all on function private.resolve_audit_actor_name(uuid) from public, anon, authenticated;
revoke all on function private.mask_audit_field_value(text, jsonb) from public, anon, authenticated;
revoke all on function private.purge_expired_audit_logs(integer) from public, anon, authenticated;
revoke all on function private.handle_workspace_created() from public, anon, authenticated;
revoke all on function private.handle_workspace_updated() from public, anon, authenticated;
revoke all on function private.handle_transaction_after_change() from public, anon, authenticated;
revoke all on function private.audit_workspace_entity() from public, anon, authenticated;
revoke all on function private.handle_upi_account_audit() from public, anon, authenticated;
revoke all on function private.handle_workspace_settings_audit() from public, anon, authenticated;
