-- Migration 019: Inventory service tables (migration slice for module 1). Additive. Server-only.
-- Stock itself stays in the ONE ledger (records coll='moves', posted by wms_post_move). These tables hold reservations made by other modules
-- (sales orders, e-commerce, manufacturing) and adjustment requests that wait for approval. Rollback: supabase_wms_019_inventory_down.sql
create table if not exists public.erp_stock_reservation(
  id uuid primary key default gen_random_uuid(), company_id text not null, branch_id text not null, product text not null,
  qty numeric not null check (qty > 0), consumed_qty numeric not null default 0 check (consumed_qty >= 0 and consumed_qty <= qty),
  status text not null default 'active' check (status in ('active','consumed','released','expired')),
  source_module text not null, source_entity text not null, source_ref text not null, idem_key text, expires_at timestamptz,
  created_by uuid not null, created_by_name text, created_at timestamptz not null default now(), closed_at timestamptz);
create unique index if not exists erp_res_idem on public.erp_stock_reservation(company_id, idem_key) where idem_key is not null;
create index if not exists erp_res_active on public.erp_stock_reservation(branch_id, product) where status = 'active';
create index if not exists erp_res_src on public.erp_stock_reservation(company_id, source_module, source_entity, source_ref);

create table if not exists public.erp_stock_adjustment(
  id uuid primary key default gen_random_uuid(), company_id text not null, branch_id text not null, product text not null, loc text not null, lot text not null default '',
  qty numeric not null check (qty <> 0), unit_cost numeric not null default 0, reason text not null,
  status text not null default 'pending_approval' check (status in ('pending_approval','applied','cancelled')),
  approval_request uuid, move_id text, created_by uuid not null, created_by_name text, created_at timestamptz not null default now(), applied_by uuid, applied_at timestamptz);
create index if not exists erp_adj_idx on public.erp_stock_adjustment(company_id, branch_id, created_at desc);
alter table public.erp_stock_reservation enable row level security; alter table public.erp_stock_adjustment enable row level security;
revoke all on public.erp_stock_reservation, public.erp_stock_adjustment from anon, authenticated;
insert into public.wms_schema_version(version, name) values (19, 'inventory') on conflict (version) do nothing;
