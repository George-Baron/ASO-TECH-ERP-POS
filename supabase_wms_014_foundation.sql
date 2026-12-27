-- Migration 014: shared enterprise foundation (slice 1): company scope, append-only audit log, request idempotency, document numbering.
-- Additive. The existing app is unaffected. Written and read only by the Render server (service credentials on the server), never by the browser.
-- Rollback: supabase_wms_014_foundation_down.sql (drops only erp_ objects and profiles.company_id).

create table if not exists public.erp_company(
  id text primary key, name text not null, legal_name text, currency text not null default 'NGN', active boolean not null default true, created_at timestamptz not null default now());
insert into public.erp_company(id, name, legal_name) values ('MAIN', 'Main company', null) on conflict do nothing;
-- every profile belongs to one company (default MAIN). Cross-company access is decided by this column on the server.
alter table public.profiles add column if not exists company_id text not null default 'MAIN';

-- Audit: who did what, to which record, with before and after values. Append-only: updates and deletes are refused, even for the table owner's own sessions.
create table if not exists public.erp_audit(
  id bigserial primary key, at timestamptz not null default now(),
  user_id uuid, user_name text, role text, company_id text, branch_id text,
  module text not null, entity text not null, record_id text, action text not null,
  before jsonb, after jsonb, request_id text, source text, reason text);
create index if not exists erp_audit_at_idx on public.erp_audit(at);
create index if not exists erp_audit_entity_idx on public.erp_audit(module, entity, record_id);
create index if not exists erp_audit_user_idx on public.erp_audit(user_id, at);
create or replace function public.erp_audit_lock() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin raise exception 'ERP_AUDIT_LOCKED: audit records cannot be changed or deleted'; end $$;
drop trigger if exists erp_audit_no_change on public.erp_audit;
create trigger erp_audit_no_change before update or delete on public.erp_audit for each row execute function public.erp_audit_lock();
drop trigger if exists erp_audit_no_truncate on public.erp_audit;
create trigger erp_audit_no_truncate before truncate on public.erp_audit for each statement execute function public.erp_audit_lock();

-- Idempotency: the same key from the same user on the same route returns the first answer instead of doing the work twice.
create table if not exists public.erp_idempotency(
  user_id uuid not null, route text not null, key text not null, request_hash text not null, status int, response jsonb, created_at timestamptz not null default now(),
  primary key (user_id, route, key));

-- Document numbering: one counter per company, branch (optional), key and period (optional). Atomic, never reused.
create table if not exists public.erp_sequence(
  company_id text not null, branch_id text not null default '', key text not null, period text not null default '', next_value bigint not null default 1,
  primary key (company_id, branch_id, key, period));
create or replace function public.erp_next_number(p_company text, p_branch text, p_key text, p_period text, p_prefix text, p_width int default 5) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v bigint;
begin
  if p_key !~ '^[A-Z][A-Z0-9_]{1,19}$' then raise exception 'ERP_BAD_INPUT: numbering key must be 2 to 20 capital letters, digits or underscores'; end if;
  insert into erp_sequence(company_id, branch_id, key, period, next_value) values (p_company, coalesce(p_branch,''), p_key, coalesce(p_period,''), 2)
  on conflict (company_id, branch_id, key, period) do update set next_value = erp_sequence.next_value + 1 returning next_value - 1 into v;
  return coalesce(p_prefix, p_key) || '-' || case when coalesce(p_period,'') <> '' then p_period || '-' else '' end || lpad(v::text, greatest(p_width, 1), '0');
end $$;

alter table public.erp_company enable row level security; alter table public.erp_audit enable row level security; alter table public.erp_idempotency enable row level security; alter table public.erp_sequence enable row level security;
revoke all on public.erp_company, public.erp_audit, public.erp_idempotency, public.erp_sequence from anon, authenticated;
revoke usage on sequence public.erp_audit_id_seq from anon, authenticated;
revoke execute on function public.erp_next_number(text,text,text,text,text,int), public.erp_audit_lock() from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (14, 'foundation') on conflict (version) do nothing;
