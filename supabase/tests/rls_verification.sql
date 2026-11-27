-- Phase 2 Manual / CI SQL & RLS Verification Script
-- Run inside a rolled-back transaction in Supabase SQL Editor or local `psql` after applying migrations.

begin;

-- 1. Verify RLS is enabled on every public table
do $$
declare
  unprotected_count integer;
begin
  select count(*) into unprotected_count
  from pg_tables
  where schemaname = 'public'
    and tablename in ('profiles', 'workspaces', 'workspace_members', 'workspace_settings', 'audit_logs')
    and rowsecurity = false;

  if unprotected_count > 0 then
    raise exception 'One or more public tables do not have RLS enabled';
  end if;
end $$;

-- 2. Verify schema and function privileges for authenticated vs anon
do $$
begin
  if not has_schema_privilege('authenticated', 'private', 'USAGE') then
    raise exception 'FAIL: authenticated lacks USAGE on private schema';
  end if;

  if has_schema_privilege('anon', 'private', 'USAGE') then
    raise exception 'FAIL: anon unexpectedly has USAGE on private schema';
  end if;

  if not has_function_privilege('authenticated', 'private.is_workspace_member(uuid)', 'EXECUTE')
     or not has_function_privilege('authenticated', 'private.is_workspace_owner(uuid)', 'EXECUTE') then
    raise exception 'FAIL: authenticated lacks EXECUTE on RLS helper functions';
  end if;

  if has_function_privilege('anon', 'private.is_workspace_member(uuid)', 'EXECUTE')
     or has_function_privilege('anon', 'private.is_workspace_owner(uuid)', 'EXECUTE') then
    raise exception 'FAIL: anon unexpectedly has EXECUTE on RLS helper functions';
  end if;

  if has_function_privilege('authenticated', 'private.handle_new_user()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.handle_workspace_created()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.handle_workspace_updated()', 'EXECUTE') then
    raise exception 'FAIL: authenticated unexpectedly has EXECUTE on trigger functions';
  end if;

  if has_table_privilege('authenticated', 'public.workspace_members', 'INSERT, UPDATE, DELETE') then
    raise exception 'FAIL: authenticated has write privileges on workspace_members';
  end if;

  if has_table_privilege('authenticated', 'public.audit_logs', 'INSERT, UPDATE, DELETE') then
    raise exception 'FAIL: authenticated has write privileges on audit_logs';
  end if;
end $$;

-- 3. Verify partial unique index prevents duplicate personal workspaces for the same owner
do $$
declare
  sample_user uuid;
begin
  select id into sample_user from auth.users limit 1;
  if sample_user is null then
    raise notice 'No auth.users found yet; skipping duplicate personal workspace constraint check.';
    return;
  end if;

  begin
    insert into public.workspaces (name, type, owner_user_id)
    values ('Duplicate Personal', 'personal', sample_user);
    raise exception 'Expected unique constraint failure for duplicate personal workspace!';
  exception
    when unique_violation then
      raise notice 'PASS: Duplicate personal workspace rejected by unique index.';
  end;
end $$;

-- 4. Verify anonymous role has zero access to private tables
set local role anon;
do $$
declare
  tbl text;
begin
  foreach tbl in array array['profiles', 'workspaces', 'workspace_members', 'workspace_settings', 'audit_logs']
  loop
    begin
      execute format('select 1 from public.%I limit 1', tbl);
      raise exception 'FAIL: anon role was able to query public.%', tbl;
    exception
      when insufficient_privilege then
        raise notice 'PASS: anon role blocked from public.%', tbl;
    end;
  end loop;
end $$;
reset role;

rollback;
