-- Phase 2 Migration 002: Transactional functions and triggers
-- Uses fixed search_path = '' and SECURITY DEFINER inside private schema.

-- 1. Standard updated_at timestamp trigger
create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row execute function private.set_updated_at();

drop trigger if exists workspaces_set_updated_at on public.workspaces;
create trigger workspaces_set_updated_at
  before update on public.workspaces
  for each row execute function private.set_updated_at();

drop trigger if exists workspace_settings_set_updated_at on public.workspace_settings;
create trigger workspace_settings_set_updated_at
  before update on public.workspace_settings
  for each row execute function private.set_updated_at();

-- 2. Workspace creation trigger: creates owner membership, default settings, and audit entry transactionally
create or replace function private.handle_workspace_created()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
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
    coalesce(auth.uid(), new.owner_user_id),
    'workspace.created',
    'workspace',
    new.id,
    jsonb_build_object(
      'name', new.name,
      'type', new.type,
      'business_type', new.business_type
    )
  );

  return new;
end;
$$;

drop trigger if exists on_workspace_created on public.workspaces;
create trigger on_workspace_created
  after insert on public.workspaces
  for each row execute function private.handle_workspace_created();

-- 3. Workspace update guard & audit log trigger
create or replace function private.handle_workspace_updated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.owner_user_id is distinct from old.owner_user_id then
    raise exception 'Workspace ownership cannot be modified through standard updates';
  end if;

  if new.type is distinct from old.type then
    raise exception 'Workspace type cannot be changed after creation';
  end if;

  if new.name is distinct from old.name or new.business_type is distinct from old.business_type then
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
      coalesce(auth.uid(), new.owner_user_id),
      'workspace.updated',
      'workspace',
      new.id,
      jsonb_build_object(
        'previous_name', old.name,
        'new_name', new.name,
        'previous_business_type', old.business_type,
        'new_business_type', new.business_type
      )
    );
  end if;

  return new;
end;
$$;

drop trigger if exists on_workspace_updated on public.workspaces;
create trigger on_workspace_updated
  before update on public.workspaces
  for each row execute function private.handle_workspace_updated();

-- 4. New auth user trigger: creates profile + exactly one personal workspace (which fires on_workspace_created)
-- Security: ignores untrusted signup metadata fields (roles, workspace IDs, avatar_url) and bounds full_name length.
create or replace function private.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  derived_name text;
begin
  derived_name := left(
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
      nullif(split_part(coalesce(new.email, ''), '@', 1), ''),
      'Owner'
    ),
    80
  );

  insert into public.profiles (id, full_name, avatar_url)
  values (
    new.id,
    derived_name,
    null
  )
  on conflict (id) do nothing;

  insert into public.workspaces (name, type, business_type, owner_user_id)
  values ('Personal', 'personal', 'Personal Workspace', new.id)
  on conflict (owner_user_id) where (type = 'personal') do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function private.handle_new_user();

-- Lock down execute privileges on internal trigger functions
revoke all on function private.set_updated_at() from public, anon, authenticated;
revoke all on function private.handle_workspace_created() from public, anon, authenticated;
revoke all on function private.handle_workspace_updated() from public, anon, authenticated;
revoke all on function private.handle_new_user() from public, anon, authenticated;

