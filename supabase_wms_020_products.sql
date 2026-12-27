-- Migration 020: product master history (inventory slice 2). Additive. Server-only.
-- Products stay in records(coll='products') so there is one product store; the server becomes the validated writer.
-- This table keeps every cost and price change (piece and packs), who made it and why. Rollback: supabase_wms_020_products_down.sql
create table if not exists public.erp_price_history(
  id bigserial primary key, company_id text not null, product text not null, field text not null,            -- cost | price | pack:<units>
  old_value numeric, new_value numeric, changed_by uuid, changed_by_name text, at timestamptz not null default now(), source text not null default 'api', reason text, request_id text);
create index if not exists erp_phist_idx on public.erp_price_history(company_id, product, at desc);
create or replace function public.erp_phist_lock() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin raise exception 'ERP_AUDIT_LOCKED: price history cannot be changed or deleted'; end $$;
drop trigger if exists erp_phist_nochange on public.erp_price_history;
create trigger erp_phist_nochange before update or delete on public.erp_price_history for each row execute function public.erp_phist_lock();
alter table public.erp_price_history enable row level security;
revoke all on public.erp_price_history from anon, authenticated;
revoke usage on sequence public.erp_price_history_id_seq from anon, authenticated;
revoke execute on function public.erp_phist_lock() from public, anon, authenticated;
create index if not exists records_products_sku on public.records ((lower(data->>'sku'))) where coll = 'products';
insert into public.wms_schema_version(version, name) values (20, 'products') on conflict (version) do nothing;
