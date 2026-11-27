-- Phase 3 Migration 004: People, UPI Accounts, Projects, Payment Obligations & Transactions
-- Builds on existing 001-003 migrations without altering historical tables or existing data.

-- 1. People Directory (Customers, Vendors, Contractors, Employees, Suppliers, Property Owners, etc.)
create table if not exists public.people (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  full_name text not null check (char_length(trim(full_name)) between 1 and 120),
  mobile text check (mobile is null or char_length(trim(mobile)) <= 30),
  normalized_mobile text check (normalized_mobile is null or char_length(normalized_mobile) <= 20),
  alternate_phone text check (alternate_phone is null or char_length(trim(alternate_phone)) <= 30),
  email text check (email is null or char_length(trim(email)) <= 160),
  roles text[] not null default array['other']::text[]
    check (
      cardinality(roles) >= 1
      and roles <@ array[
        'customer',
        'vendor',
        'contractor',
        'employee',
        'supplier',
        'property_owner',
        'broker',
        'labour',
        'business_partner',
        'other'
      ]::text[]
    ),
  address text check (address is null or char_length(address) <= 400),
  city text check (city is null or char_length(trim(city)) <= 80),
  notes text,
  tags text[] not null default array[]::text[],
  last_contacted_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists people_workspace_id_idx
  on public.people (workspace_id);

create index if not exists people_full_name_idx
  on public.people (workspace_id, lower(full_name));

-- Prevent accidental duplicate contacts with the same normalized phone inside a workspace
create unique index if not exists people_workspace_normalized_mobile_uidx
  on public.people (workspace_id, normalized_mobile)
  where normalized_mobile is not null and normalized_mobile <> '';

-- 2. Person UPI Accounts (multiple UPI IDs per person; QR document linked in migration 005)
create table if not exists public.person_upi_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  upi_id text not null check (char_length(trim(upi_id)) between 3 and 120),
  label text check (label is null or char_length(trim(label)) <= 60),
  is_active boolean not null default true,
  is_default boolean not null default false,
  qr_document_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists person_upi_accounts_person_idx
  on public.person_upi_accounts (person_id);

create unique index if not exists person_upi_accounts_one_default_uidx
  on public.person_upi_accounts (person_id)
  where is_default = true;

-- 3. Projects
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(trim(name)) between 1 and 140),
  location text check (location is null or char_length(trim(location)) <= 160),
  description text,
  status text not null default 'active' check (status in ('planning', 'active', 'on_hold', 'completed', 'cancelled')),
  start_date date,
  expected_completion_date date,
  budget numeric(14,2) check (budget is null or budget >= 0),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists projects_workspace_id_idx
  on public.projects (workspace_id, status);

-- 4. Project-to-Person Links
create table if not exists public.project_person_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  person_id uuid not null references public.people(id) on delete cascade,
  role_note text check (role_note is null or char_length(trim(role_note)) <= 80),
  created_at timestamptz not null default now(),
  constraint project_person_links_unique unique (project_id, person_id)
);

create index if not exists project_person_links_workspace_idx
  on public.project_person_links (workspace_id, project_id);

-- 5. Payment Obligations (Receivables & Payables supporting partial installments)
create table if not exists public.payment_obligations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid references public.people(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  direction text not null check (direction in ('receivable', 'payable')),
  title text not null check (char_length(trim(title)) between 1 and 160),
  expected_amount numeric(14,2) not null check (expected_amount > 0),
  settled_amount numeric(14,2) not null default 0 check (settled_amount >= 0),
  currency text not null default 'INR' check (char_length(currency) = 3),
  due_date date,
  status text not null default 'open' check (status in ('open', 'partial', 'settled', 'cancelled')),
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists payment_obligations_workspace_status_idx
  on public.payment_obligations (workspace_id, direction, status, due_date);

create index if not exists payment_obligations_person_idx
  on public.payment_obligations (person_id);

create index if not exists payment_obligations_project_idx
  on public.payment_obligations (project_id);

-- 6. Financial Transactions Ledger (Money In & Money Out)
create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_id uuid references public.people(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  obligation_id uuid references public.payment_obligations(id) on delete set null,
  direction text not null check (direction in ('in', 'out')),
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'INR' check (char_length(currency) = 3),
  transaction_date timestamptz not null default now(),
  purpose text not null check (char_length(trim(purpose)) between 1 and 200),
  category text not null default 'General' check (char_length(trim(category)) between 1 and 80),
  payment_method text not null default 'upi' check (payment_method in ('upi', 'bank_transfer', 'cash', 'cheque', 'card', 'other')),
  reference_number text check (reference_number is null or char_length(trim(reference_number)) <= 120),
  status text not null default 'recorded' check (status in ('pending', 'initiated', 'recorded', 'proof_attached', 'reconciled', 'cancelled')),
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists transactions_workspace_date_idx
  on public.transactions (workspace_id, transaction_date desc);

create index if not exists transactions_workspace_status_dir_date_idx
  on public.transactions (workspace_id, status, direction, transaction_date desc);

create index if not exists transactions_person_idx
  on public.transactions (person_id, transaction_date desc);

create index if not exists transactions_project_idx
  on public.transactions (project_id, transaction_date desc);

create index if not exists transactions_obligation_idx
  on public.transactions (obligation_id);

