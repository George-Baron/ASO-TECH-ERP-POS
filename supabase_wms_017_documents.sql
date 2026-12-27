-- Migration 017: shared document storage (foundation slice 4). Files are kept in the database (bytea) with a size cap;
-- Supabase Storage can replace this later without changing the API. Server-only table. Rollback: supabase_wms_017_documents_down.sql
create table if not exists public.erp_document(
  id uuid primary key default gen_random_uuid(), company_id text not null, branch_id text, module text not null, entity text not null, record_id text not null,
  filename text not null, content_type text not null, size_bytes int not null check (size_bytes > 0 and size_bytes <= 5242880), sha256 text not null,
  data bytea not null, uploaded_by uuid not null, uploaded_by_name text, created_at timestamptz not null default now(), deleted_at timestamptz, deleted_by uuid);
create index if not exists erp_doc_rec_idx on public.erp_document(company_id, module, entity, record_id) where deleted_at is null;
alter table public.erp_document enable row level security;
revoke all on public.erp_document from anon, authenticated;
insert into public.wms_schema_version(version, name) values (17, 'documents') on conflict (version) do nothing;
