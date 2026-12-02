-- ============================================================================
-- Migration 008: Friend Person Role + Workspace Custom Categories Support
-- Additive, non-destructive migration preserving existing 001-007 objects.
-- Do not push without owner approval.
-- ============================================================================

-- 1. Allow optional (zero) roles and extend public.people.roles check constraint to include 'friend'.
do $$
declare
  c_name text;
begin
  for c_name in
    select conname
    from pg_constraint
    where conrelid = 'public.people'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%roles%'
  loop
    execute format('alter table public.people drop constraint if exists %I', c_name);
  end loop;
end $$;

alter table public.people
  alter column roles set default array[]::text[];

alter table public.people
  add constraint people_roles_allowed_chk check (
    roles <@ array[
      'customer',
      'vendor',
      'contractor',
      'employee',
      'supplier',
      'property_owner',
      'broker',
      'labour',
      'business_partner',
      'friend',
      'other'
    ]::text[]
  );

-- 2. If public.person_workspace_links exists (migration 007), extend its roles check too.
do $$
declare
  c_name text;
begin
  if to_regclass('public.person_workspace_links') is not null then
    for c_name in
      select conname
      from pg_constraint
      where conrelid = 'public.person_workspace_links'::regclass
        and contype = 'c'
        and pg_get_constraintdef(oid) ilike '%roles%'
    loop
      execute format(
        'alter table public.person_workspace_links drop constraint if exists %I',
        c_name
      );
    end loop;

    alter table public.person_workspace_links
      add constraint person_workspace_links_roles_allowed_chk check (
        roles <@ array[
          'customer',
          'vendor',
          'contractor',
          'employee',
          'supplier',
          'property_owner',
          'broker',
          'labour',
          'business_partner',
          'friend',
          'other'
        ]::text[]
      );
  end if;
end $$;

-- 3. Document workspace_settings.settings JSONB namespace for custom Money In / Money Out categories.
comment on column public.workspace_settings.settings is
  'Workspace-scoped JSONB configuration including transactionCategories: [{id, name, direction, archived, createdAt}]';

