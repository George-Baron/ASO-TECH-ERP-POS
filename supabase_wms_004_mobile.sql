-- ASO-TECH WMS, migration 004: mobile scanning support (device list and scan log). Additive; run after 003.
-- Rollback: supabase_wms_004_mobile_down.sql
create table if not exists public.wms_device(
  id text primary key, branch_id text not null, user_id text not null, name text default '', last_seen timestamptz not null default now(),
  ops_ok bigint not null default 0, ops_failed bigint not null default 0);
create table if not exists public.wms_scan_log(
  id bigserial primary key, at timestamptz not null default now(), device text, user_id text, branch_id text,
  code text, kind text, ok boolean not null default true, detail text default '');
create index if not exists wms_scan_log_at_idx on public.wms_scan_log(at);
alter table public.wms_device enable row level security; alter table public.wms_scan_log enable row level security;
revoke all on public.wms_device, public.wms_scan_log from anon, authenticated;
revoke all on sequence public.wms_scan_log_id_seq from anon, authenticated;
insert into public.wms_schema_version(version, name) values (4, 'mobile') on conflict (version) do nothing;
