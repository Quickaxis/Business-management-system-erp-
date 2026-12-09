-- BizFlow: Extend document_collections to support custom Vaults & Collections metadata
-- Additive, non-destructive migration. Reuses existing public.document_collections table.

alter table public.document_collections
  add column if not exists kind text not null default 'collection'
    check (kind in ('vault', 'collection')),
  add column if not exists vault_type text
    check (vault_type is null or vault_type in ('personal', 'company', 'project', 'other')),
  add column if not exists parent_scope text
    check (parent_scope is null or parent_scope in (
      'personal', 'company', 'project', 'property', 'audio', 'payment_proof', 'other'
    )),
  add column if not exists category text
    check (category is null or char_length(trim(category)) <= 80);

