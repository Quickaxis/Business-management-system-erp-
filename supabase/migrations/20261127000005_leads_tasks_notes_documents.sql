-- Phase 3 Migration 005: Leads, Lead Activities, Tasks, Notes & Cloudflare R2 Document Metadata

-- 1. Leads & Follow-ups
create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  linked_person_id uuid references public.people(id) on delete set null,
  lead_name text not null check (char_length(trim(lead_name)) between 1 and 120),
  mobile text check (mobile is null or char_length(trim(mobile)) <= 30),
  normalized_mobile text check (normalized_mobile is null or char_length(normalized_mobile) <= 20),
  email text check (email is null or char_length(trim(email)) <= 160),
  source text not null default 'phone' check (source in ('phone', 'whatsapp', 'instagram', 'facebook', 'website', 'referral', 'walk_in', 'other')),
  interest text check (interest is null or char_length(trim(interest)) <= 160),
  requirements text,
  location text check (location is null or char_length(trim(location)) <= 160),
  budget numeric(14,2) check (budget is null or budget >= 0),
  expected_value numeric(14,2) check (expected_value is null or expected_value >= 0),
  priority text not null default 'warm' check (priority in ('hot', 'warm', 'cold')),
  stage text not null default 'new' check (stage in ('new', 'contacted', 'follow_up', 'qualified', 'negotiation', 'converted', 'lost')),
  next_follow_up_at timestamptz,
  notes text,
  converted_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists leads_workspace_stage_idx
  on public.leads (workspace_id, stage, next_follow_up_at);

create index if not exists leads_linked_person_idx
  on public.leads (linked_person_id);

create index if not exists leads_workspace_mobile_idx
  on public.leads (workspace_id, normalized_mobile)
  where normalized_mobile is not null and normalized_mobile <> '';

-- 2. Lead Activity Timeline
create table if not exists public.lead_activities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  activity_type text not null check (activity_type in ('note', 'call', 'meeting', 'follow_up', 'status_change', 'quotation', 'conversion')),
  summary text not null check (char_length(trim(summary)) >= 1),
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists lead_activities_lead_created_idx
  on public.lead_activities (lead_id, created_at desc);

-- 3. Tasks
create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null check (char_length(trim(title)) between 1 and 200),
  description text,
  due_at timestamptz,
  priority text not null default 'medium' check (priority in ('high', 'medium', 'low')),
  status text not null default 'pending' check (status in ('pending', 'in_progress', 'completed')),
  completed_at timestamptz,
  person_id uuid references public.people(id) on delete set null,
  lead_id uuid references public.leads(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists tasks_workspace_due_idx
  on public.tasks (workspace_id, status, due_at);

create index if not exists tasks_person_idx
  on public.tasks (person_id);

create index if not exists tasks_lead_idx
  on public.tasks (lead_id);

create index if not exists tasks_project_idx
  on public.tasks (project_id);

-- 4. Notes
create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text check (title is null or char_length(trim(title)) <= 160),
  content text not null check (char_length(trim(content)) >= 1),
  person_id uuid references public.people(id) on delete set null,
  lead_id uuid references public.leads(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists notes_workspace_created_idx
  on public.notes (workspace_id, created_at desc);

-- 5. Document Metadata (files stored exclusively in private Cloudflare R2)
create table if not exists public.document_metadata (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  category text not null default 'other' check (
    category in (
      'bills',
      'invoices',
      'payment_proofs',
      'contracts',
      'agreements',
      'receipts',
      'property_documents',
      'gst_documents',
      'project_photos',
      'audio_notes',
      'other'
    )
  ),
  title text not null check (char_length(trim(title)) between 1 and 160),
  file_name text not null check (char_length(trim(file_name)) between 1 and 255),
  mime_type text not null check (char_length(trim(mime_type)) between 3 and 120),
  file_size_bytes bigint not null check (file_size_bytes > 0 and file_size_bytes <= 15728640),
  r2_object_key text not null unique check (
    char_length(trim(r2_object_key)) >= 8
    and r2_object_key like ('workspaces/' || workspace_id::text || '/%')
    and position('..' in r2_object_key) = 0
  ),
  person_id uuid references public.people(id) on delete set null,
  transaction_id uuid references public.transactions(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  uploaded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists document_metadata_workspace_cat_idx
  on public.document_metadata (workspace_id, category, created_at desc);

create index if not exists document_metadata_transaction_idx
  on public.document_metadata (transaction_id);

create index if not exists document_metadata_person_idx
  on public.document_metadata (person_id);

-- Link QR document reference on person_upi_accounts now that document_metadata exists
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'person_upi_accounts_qr_document_fk'
  ) then
    alter table public.person_upi_accounts
      add constraint person_upi_accounts_qr_document_fk
      foreign key (qr_document_id)
      references public.document_metadata(id)
      on delete set null;
  end if;
end $$;

