-- ASO-TECH WMS, migration 001: foundation.  Additive and safe to re-run.  Run AFTER the numbered files 01-10.
-- Adds: version table, feature flags (all OFF), idempotency keys, WMS audit, stock-on-hand view,
-- one server-only posting function (wms_post_move) and an optional guard that, once the 'ledger' flag is ON,
-- stops browsers writing warehouse stock moves directly.  Nothing here changes the existing screens while flags are off.
-- Rollback: supabase_wms_001_foundation_down.sql

create table if not exists public.wms_schema_version(
  version int primary key, name text not null, applied_at timestamptz not null default now());

create table if not exists public.wms_flag(
  module text primary key,
  enabled boolean not null default false,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now());

create table if not exists public.wms_idempotency(
  key text primary key,
  scope text not null,
  request_hash text,
  result jsonb,
  created_at timestamptz not null default now());

create table if not exists public.wms_audit(
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text, role text, branch_id text,
  action text not null, entity text, entity_id text,
  detail jsonb not null default '{}'::jsonb,
  ok boolean not null default true);
create index if not exists wms_audit_at_idx on public.wms_audit(at);
create index if not exists wms_audit_entity_idx on public.wms_audit(entity, entity_id);

insert into public.wms_flag(module) values ('ledger'),('locations'),('inbound'),('mobile'),('picking'),('packing'),('counting')
  on conflict (module) do nothing;
-- Move types the browser may no longer post once the 'ledger' flag is ON (change in wms_flag.data->'types' if needed).
update public.wms_flag set data = jsonb_build_object('types', jsonb_build_array('receipt','transfer','adjust','pick','delivery','load','return','vreturn'))
  where module = 'ledger' and not (data ? 'types');

-- One row per (product, bin, lot) taken straight from the single ledger. There is no second stock table.
create or replace view public.wms_stock_on_hand as
  select data->>'p' as product, data->>'loc' as loc, coalesce(data->>'lot','') as lot, branch_id,
         sum((data->>'q')::numeric) as qty, count(*) as move_count
  from public.records where coll = 'moves'
  group by 1,2,3,4;

-- The ONLY writer of warehouse stock. Server (direct connection) only; browsers cannot execute it.
create or replace function public.wms_post_move(
  p_key text, p_actor text, p_role text, p_branch text,
  p_product text, p_loc text, p_qty numeric, p_type text,
  p_ref text default '', p_cost numeric default 0, p_lot text default '',
  p_allow_negative boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old jsonb; v_loc jsonb; v_prod jsonb; v_on numeric; v_id text; v_row jsonb; v_res jsonb;
  v_types text[] := array['receipt','transfer','adjust','pick','delivery','load','return','vreturn','sale','cancel','reversal','opening'];
begin
  if p_key is not null then
    insert into wms_idempotency(key, scope) values (p_key, 'post_move') on conflict (key) do nothing;
    if not found then
      select result into v_old from wms_idempotency where key = p_key;
      if v_old is null then raise exception 'WMS_IN_PROGRESS: request % is still being processed', p_key; end if;
      return v_old || jsonb_build_object('replay', true);
    end if;
  end if;
  if p_qty is null or p_qty = 0 then raise exception 'WMS_BAD_QTY: quantity must not be zero'; end if;
  if p_type is null or not (p_type = any (v_types)) then raise exception 'WMS_BAD_TYPE: unknown move type %', p_type; end if;
  select data into v_loc from records where coll = 'locations' and id = p_loc for share;
  if v_loc is null or coalesce((v_loc->>'del')::boolean, false) then raise exception 'WMS_NO_LOCATION: location % does not exist', p_loc; end if;
  if v_loc->>'type' in ('zone','aisle','rack','shelf') then
    raise exception 'WMS_CONTAINER: % is a %, not a bin. Choose a bin inside it.', v_loc->>'name', v_loc->>'type'; end if;
  if coalesce(v_loc->>'branchId','') <> coalesce(p_branch,'') then
    raise exception 'WMS_BRANCH: location % belongs to another branch', v_loc->>'name'; end if;
  select data into v_prod from records where coll = 'products' and id = p_product;
  if v_prod is null or coalesce((v_prod->>'del')::boolean, false) then raise exception 'WMS_NO_PRODUCT: product % does not exist', p_product; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_product || '|' || p_loc || '|' || coalesce(p_lot,''), 0));
  select coalesce(sum((data->>'q')::numeric), 0) into v_on from records
    where coll = 'moves' and data->>'p' = p_product and data->>'loc' = p_loc and coalesce(data->>'lot','') = coalesce(p_lot,'');
  if p_qty < 0 and v_on + p_qty < 0 and not p_allow_negative then
    raise exception 'WMS_NEGATIVE: only % on hand at %, cannot remove %', v_on, v_loc->>'name', -p_qty; end if;
  v_id := 'MW' || replace(gen_random_uuid()::text, '-', '');
  v_row := jsonb_build_object('id', v_id, 't', (extract(epoch from clock_timestamp()) * 1000)::bigint,
    'date', to_char(now(), 'YYYY-MM-DD'), 'branchId', p_branch, 'p', p_product, 'loc', p_loc, 'q', p_qty,
    'type', p_type, 'ref', coalesce(p_ref,''), 'cost', coalesce(p_cost,0), 'lot', coalesce(p_lot,''), 'by', coalesce(p_actor,''), 'src', 'wms');
  insert into records(coll, id, data, u) values ('moves', v_id, v_row, (extract(epoch from clock_timestamp()) * 1000)::bigint);
  v_res := jsonb_build_object('id', v_id, 'on_hand', v_on + p_qty, 'move', v_row, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail)
    values (p_actor, p_role, p_branch, 'post_move', 'move', v_id, jsonb_build_object('key', p_key, 'p', p_product, 'loc', p_loc, 'q', p_qty, 'type', p_type, 'ref', p_ref));
  if p_key is not null then update wms_idempotency set result = v_res where key = p_key; end if;
  return v_res;
end $$;

-- Guard: when the 'ledger' flag is ON, a signed-in browser cannot insert warehouse move types. POS 'sale' and the others stay open.
create or replace function public.wms_ledger_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare f record;
begin
  if new.coll = 'moves' and current_setting('role', true) in ('authenticated', 'anon') then
    select enabled, data into f from public.wms_flag where module = 'ledger';
    if f.enabled and (f.data->'types') ? (new.data->>'type') then
      raise exception 'WMS_SERVER_ONLY: % moves are posted by the warehouse server now. Use the warehouse screen.', new.data->>'type';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists records_wms_ledger on public.records;
create trigger records_wms_ledger before insert on public.records for each row execute function public.wms_ledger_guard();

-- Lock down: browsers get nothing on wms_ objects.
alter table public.wms_schema_version enable row level security;
alter table public.wms_flag enable row level security;
alter table public.wms_idempotency enable row level security;
alter table public.wms_audit enable row level security;
revoke all on public.wms_schema_version, public.wms_flag, public.wms_idempotency, public.wms_audit, public.wms_stock_on_hand from anon, authenticated;
revoke all on sequence public.wms_audit_id_seq from anon, authenticated;
revoke execute on function public.wms_ledger_guard() from public, anon, authenticated;
revoke execute on function public.wms_post_move(text,text,text,text,text,text,numeric,text,text,numeric,text,boolean) from public, anon, authenticated;

insert into public.wms_schema_version(version, name) values (1, 'foundation') on conflict (version) do nothing;
