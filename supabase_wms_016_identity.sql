-- Migration 016: sign-in history and temporary sign-in lock (foundation slice 3). Additive. Server-only tables.
-- Rollback: supabase_wms_016_identity_down.sql
create table if not exists public.erp_login_event(
  id bigserial primary key, at timestamptz not null default now(), user_id uuid, username text, kind text not null check (kind in ('success','failed','locked','unlocked')),
  ip text, user_agent text, request_id text);
create index if not exists erp_login_user_idx on public.erp_login_event(user_id, at desc);
create index if not exists erp_login_recent_idx on public.erp_login_event(at desc);
create table if not exists public.erp_user_lock(
  user_id uuid primary key, locked_until timestamptz not null, reason text, locked_at timestamptz not null default now());
alter table public.erp_login_event enable row level security; alter table public.erp_user_lock enable row level security;
revoke all on public.erp_login_event, public.erp_user_lock from anon, authenticated;
revoke usage on sequence public.erp_login_event_id_seq from anon, authenticated;
insert into public.wms_schema_version(version, name) values (16, 'identity') on conflict (version) do nothing;
