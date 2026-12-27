-- Migration 015: shared approval workflow engine and in-app notifications (foundation slice 2).
-- Additive. Used only by the Render server. Rollback: supabase_wms_015_approvals_down.sql.
-- Policies decide WHEN approval is needed (module, entity, amount range, branch) and WHO approves (levels of roles, limits, how many people).
-- Requests are single-use records of one decision process; every action is kept in an append-only history.

create table if not exists public.erp_approval_policy(
  id uuid primary key default gen_random_uuid(), company_id text not null references public.erp_company(id),
  module text not null, entity text not null, name text not null, active boolean not null default true,
  min_amount numeric not null default 0, max_amount numeric, branch_id text,           -- conditional: applies only inside this range and branch
  separation boolean not null default true,                                           -- the requester may not approve their own request
  expire_hours int, escalate_hours int, created_by uuid, created_at timestamptz not null default now());
create index if not exists erp_apol_idx on public.erp_approval_policy(company_id, module, entity) where active;
-- levels run in order (sequential). Rows with the same level run side by side (parallel): every row must be satisfied.
create table if not exists public.erp_approval_step(
  policy_id uuid not null references public.erp_approval_policy(id) on delete cascade, level int not null check (level >= 1), role text not null,
  required int not null default 1 check (required >= 1), approval_limit numeric,       -- null = no limit. Above the limit, the next level is needed
  primary key (policy_id, level, role));

create table if not exists public.erp_approval_request(
  id uuid primary key default gen_random_uuid(), company_id text not null, branch_id text, module text not null, entity text not null, record_id text not null,
  amount numeric not null default 0, status text not null default 'pending' check (status in ('pending','approved','rejected','cancelled','expired')),
  policy_id uuid references public.erp_approval_policy(id), levels int[] not null default '{}', current_level int, version int not null default 1, resubmit_of uuid,
  requested_by uuid not null, requested_by_name text, payload jsonb not null default '{}', reason text, separation boolean not null default true,
  escalated_level int, created_at timestamptz not null default now(), expires_at timestamptz, escalate_at timestamptz, decided_at timestamptz);
create index if not exists erp_areq_open_idx on public.erp_approval_request(company_id, status, current_level);
create index if not exists erp_areq_rec_idx on public.erp_approval_request(company_id, module, entity, record_id, created_at desc);
create index if not exists erp_areq_by_idx on public.erp_approval_request(requested_by, created_at desc);
-- one open request per record at a time
create unique index if not exists erp_areq_one_open on public.erp_approval_request(company_id, module, entity, record_id) where status = 'pending';

create table if not exists public.erp_approval_action(
  id bigserial primary key, request_id uuid not null references public.erp_approval_request(id), level int, at timestamptz not null default now(),
  user_id uuid, user_name text, role text, action text not null check (action in ('submit','approve','reject','delegate_used','escalate','cancel','resubmit','expire')),
  comment text, on_behalf_of uuid, request_id_http text);
create index if not exists erp_aact_req_idx on public.erp_approval_action(request_id, id);
create or replace function public.erp_approval_action_lock() returns trigger language plpgsql set search_path = public, pg_temp as $$
begin raise exception 'ERP_AUDIT_LOCKED: approval history cannot be changed or deleted'; end $$;
drop trigger if exists erp_approval_action_nochange on public.erp_approval_action;
create trigger erp_approval_action_nochange before update or delete on public.erp_approval_action for each row execute function public.erp_approval_action_lock();

create table if not exists public.erp_delegation(
  id uuid primary key default gen_random_uuid(), company_id text not null, from_user uuid not null, to_user uuid not null, valid_from timestamptz not null default now(), valid_to timestamptz not null,
  active boolean not null default true, created_at timestamptz not null default now(), check (from_user <> to_user), check (valid_to > valid_from));
create index if not exists erp_deleg_to_idx on public.erp_delegation(to_user) where active;

-- in-app notifications. `channel` and `status` leave room for email and SMS later: those stay 'queued' until a provider confirms delivery.
create table if not exists public.erp_notification(
  id uuid primary key default gen_random_uuid(), company_id text not null, user_id uuid not null, kind text not null, title text not null, body text,
  link jsonb, request_id uuid, channel text not null default 'in_app' check (channel in ('in_app','email','sms','push')),
  status text not null default 'delivered' check (status in ('delivered','queued','sent','failed')), attempts int not null default 0, provider_ref text,
  created_at timestamptz not null default now(), read_at timestamptz);
create index if not exists erp_notif_user_idx on public.erp_notification(user_id, created_at desc);
create index if not exists erp_notif_unread_idx on public.erp_notification(user_id) where read_at is null and channel = 'in_app';

alter table public.erp_approval_policy enable row level security; alter table public.erp_approval_step enable row level security; alter table public.erp_approval_request enable row level security;
alter table public.erp_approval_action enable row level security; alter table public.erp_delegation enable row level security; alter table public.erp_notification enable row level security;
revoke all on public.erp_approval_policy, public.erp_approval_step, public.erp_approval_request, public.erp_approval_action, public.erp_delegation, public.erp_notification from anon, authenticated;
revoke usage on sequence public.erp_approval_action_id_seq from anon, authenticated;
revoke execute on function public.erp_approval_action_lock() from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (15, 'approvals') on conflict (version) do nothing;
