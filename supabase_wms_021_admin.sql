-- Migration 021: administration (module access limits, module cut-over flags, contact details, message outbox). Additive. Server-only tables.
-- Rollback: supabase_wms_021_admin_down.sql
create table if not exists public.erp_access_deny(
  user_id uuid not null, module text not null check (module ~ '^[a-z]{2,10}$'), reason text, set_by uuid, at timestamptz not null default now(),
  primary key (user_id, module));
create table if not exists public.erp_cutover(
  company_id text not null, module text not null check (module ~ '^[a-z]{2,10}$'), active boolean not null default false, set_by uuid, at timestamptz not null default now(),
  primary key (company_id, module));
create table if not exists public.erp_contact(
  user_id uuid primary key, email text, phone text, updated_at timestamptz not null default now());
create table if not exists public.erp_outbox(
  id bigserial primary key, company_id text not null default 'MAIN', channel text not null check (channel in ('email','sms')), to_addr text not null, subject text, body text not null,
  status text not null default 'queued' check (status in ('queued','sent','failed')), tries int not null default 0, last_error text, ref text,
  created_at timestamptz not null default now(), sent_at timestamptz);
create index if not exists erp_outbox_status_idx on public.erp_outbox(status, id);
alter table public.erp_access_deny enable row level security; alter table public.erp_cutover enable row level security; alter table public.erp_contact enable row level security; alter table public.erp_outbox enable row level security;
revoke all on public.erp_access_deny, public.erp_cutover, public.erp_contact, public.erp_outbox from anon, authenticated;
revoke usage on sequence public.erp_outbox_id_seq from anon, authenticated;
insert into public.wms_schema_version(version, name) values (21, 'admin') on conflict (version) do nothing;
