-- Migration Proposal: Advanced Document Management System (DMS)
-- Do NOT apply directly to production without review.
-- Relaxes document_metadata.category to allow workspace-scoped custom categories
-- and adds optional source_document_id for linking generated PDFs to original images.

alter table public.document_metadata
  drop constraint if exists document_metadata_category_check;

alter table public.document_metadata
  add constraint document_metadata_category_check
  check (char_length(trim(category)) between 1 and 80);

alter table public.document_metadata
  add column if not exists custom_category_id text;

alter table public.document_metadata
  add column if not exists source_document_id uuid references public.document_metadata(id) on delete set null;

create index if not exists document_metadata_source_doc_idx
  on public.document_metadata (source_document_id)
  where source_document_id is not null;

