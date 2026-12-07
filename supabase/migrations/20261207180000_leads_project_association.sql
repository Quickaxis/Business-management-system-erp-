-- Company-wise Project Association for Leads
-- Reuses existing public.projects (workspace_id-scoped) and public.transactions.project_id.
-- Adds optional project_id to public.leads with cross-workspace trigger guard & indexes.

alter table public.leads
  add column if not exists project_id uuid references public.projects(id) on delete set null;

create index if not exists leads_workspace_project_idx
  on public.leads (workspace_id, project_id)
  where project_id is not null;

create index if not exists leads_project_idx
  on public.leads (project_id)
  where project_id is not null;

-- Enforce that any project linked to a lead belongs to the same workspace (company)
create or replace function private.guard_lead_workspace_refs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  ref_ws uuid;
begin
  if tg_op = 'UPDATE' and new.workspace_id is distinct from old.workspace_id then
    raise exception 'Lead workspace_id cannot be changed';
  end if;

  if new.linked_person_id is not null then
    select workspace_id into ref_ws from public.people where id = new.linked_person_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked person does not belong to the target workspace';
    end if;
  end if;

  if new.project_id is not null then
    select workspace_id into ref_ws from public.projects where id = new.project_id;
    if ref_ws is null or ref_ws <> new.workspace_id then
      raise exception 'Linked project does not belong to the target workspace';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_leads_workspace_guard on public.leads;
create trigger trg_leads_workspace_guard
before insert or update on public.leads
for each row
execute function private.guard_lead_workspace_refs();

