-- Phase 2 Migration 001: Core tables, constraints, and indexes
-- Source of truth for authentication profiles, workspaces, memberships, settings, and audit logs.
-- Note: gen_random_uuid() is built into PostgreSQL 13+ (pg_catalog), so no extra extension is needed.

-- Non-exposed schema for internal trigger functions and RLS security helpers
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- 1. User Profiles
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '' check (char_length(full_name) <= 120),
  avatar_url text check (
    avatar_url is null
    or (avatar_url ~* '^https?://' and char_length(avatar_url) <= 500)
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Workspaces (company | personal)
create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  type text not null check (type in ('company', 'personal')),
  business_type text check (business_type is null or char_length(trim(business_type)) <= 80),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists workspaces_owner_user_id_idx
  on public.workspaces (owner_user_id);

-- Enforce at most ONE personal workspace per owner
create unique index if not exists workspaces_one_personal_per_owner_idx
  on public.workspaces (owner_user_id)
  where type = 'personal';

-- 3. Workspace Members (supports future employee/team access; owner-only in Phase 2)
create table if not exists public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'member', 'viewer')),
  status text not null default 'active' check (status in ('active', 'invited', 'suspended')),
  created_at timestamptz not null default now(),
  constraint workspace_members_workspace_user_unique unique (workspace_id, user_id)
);

create index if not exists workspace_members_user_id_idx
  on public.workspace_members (user_id);

-- 4. Workspace Settings
create table if not exists public.workspace_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  settings jsonb not null default '{"currency":"INR","fiscalYearStartMonth":4,"compactNumbers":false,"isolatePersonal":true}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 5. Audit Logs (append-only, immutable from user-facing clients)
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces(id) on delete set null,
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null check (char_length(trim(action)) > 0),
  entity_type text not null check (char_length(trim(entity_type)) > 0),
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists audit_logs_workspace_created_idx
  on public.audit_logs (workspace_id, created_at desc);

create index if not exists audit_logs_actor_created_idx
  on public.audit_logs (actor_user_id, created_at desc);

