-- Fix shared soft-delete trigger field access for table-specific records.
-- The previous function combined TG_TABLE_NAME checks and OLD/NEW field accesses
-- in a single boolean expression. PostgreSQL may evaluate those field accesses
-- for the wrong trigger row type, causing document_metadata updates to fail with
-- "record old has no field direction".
--
-- Keep the existing recycle-bin protection semantics, but branch by table before
-- reading table-specific fields.

create or replace function private.guard_soft_delete_transition()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if old.deleted_at is not null and new.deleted_at is not null then
    if tg_table_name = 'transactions' then
      if old.workspace_id is not distinct from new.workspace_id
         and old.direction is not distinct from new.direction
         and old.amount is not distinct from new.amount
         and old.currency is not distinct from new.currency
         and old.transaction_date is not distinct from new.transaction_date
         and old.purpose is not distinct from new.purpose
         and old.category is not distinct from new.category
         and old.payment_method is not distinct from new.payment_method
         and old.reference_number is not distinct from new.reference_number
         and old.status is not distinct from new.status
         and old.notes is not distinct from new.notes
         and (new.person_id is null or new.person_id is not distinct from old.person_id)
         and (new.project_id is null or new.project_id is not distinct from old.project_id)
         and (new.obligation_id is null or new.obligation_id is not distinct from old.obligation_id) then
        return new;
      end if;
    elsif tg_table_name = 'document_metadata' then
      if old.workspace_id is not distinct from new.workspace_id
         and old.category is not distinct from new.category
         and old.title is not distinct from new.title
         and old.file_name is not distinct from new.file_name
         and old.r2_object_key is not distinct from new.r2_object_key
         and (new.person_id is null or new.person_id is not distinct from old.person_id)
         and (new.transaction_id is null or new.transaction_id is not distinct from old.transaction_id)
         and (new.project_id is null or new.project_id is not distinct from old.project_id) then
        return new;
      end if;
    end if;

    raise exception 'Cannot modify a recycled record. Restore it first.';
  end if;

  if new.deleted_at is distinct from old.deleted_at then
    if auth.uid() is not null and not (
      private.is_workspace_owner(new.workspace_id)
      or private.is_platform_support_session_for_workspace(new.workspace_id)
    ) then
      raise exception 'Only the workspace owner may move records to or restore from the Recycle Bin';
    end if;

    if old.deleted_at is null and new.deleted_at is not null then
      new.deleted_by := auth.uid();
    elsif old.deleted_at is not null and new.deleted_at is null then
      new.deleted_by := null;
    end if;
  elsif new.deleted_by is distinct from old.deleted_by then
    raise exception 'deleted_by is system-maintained';
  end if;

  return new;
end;
$function$;
