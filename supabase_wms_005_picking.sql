-- ASO-TECH WMS, migration 005: stock reservation and picking (single orders and waves). Additive; run after 004.
-- Reservation = a hard hold on a specific bin and lot for one draft delivery order, taken first-expiry-first-out.
-- Picking moves the stock from the bin to the ISSUING BAY (ledger type 'pick', same as the app) and sets the delivery order to 'picked'.
-- Rollback: supabase_wms_005_picking_down.sql

create table if not exists public.wms_wave(
  id text primary key, no text not null, branch_id text not null,
  status text not null default 'open' check (status in ('open','picked','cancelled')),
  created_by text, created_at timestamptz not null default now());
create table if not exists public.wms_wave_do(
  wave_id text not null references public.wms_wave(id) on delete cascade, do_id text not null, primary key (wave_id, do_id));
create table if not exists public.wms_reservation(
  id text primary key, branch_id text not null, do_id text not null, wave_id text, product text not null, loc text not null, lot text not null default '',
  qty numeric not null check (qty > 0), picked_qty numeric not null default 0, short_qty numeric not null default 0,
  status text not null default 'active' check (status in ('active','picked','short','released')), resolved boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index if not exists wms_res_do_idx on public.wms_reservation(do_id);
create index if not exists wms_res_pl_idx on public.wms_reservation(product, loc) where status = 'active';
alter table public.wms_wave enable row level security; alter table public.wms_wave_do enable row level security; alter table public.wms_reservation enable row level security;
revoke all on public.wms_wave, public.wms_wave_do, public.wms_reservation from anon, authenticated;

-- Free stock per bin and lot for a product: on hand in live, active storage bins, minus holds of draft delivery orders. Expired lots are left out.
create or replace function public.wms_free(p_branch text, p_product text, p_skip_loc text default null)
returns table(loc text, lot text, free numeric, exp text) language sql stable security definer set search_path = public, pg_temp as $$
  with oh as (
    select m.data->>'loc' as loc, coalesce(m.data->>'lot','') as lot, sum((m.data->>'q')::numeric) as q from records m
    where m.coll = 'moves' and m.branch_id = p_branch and m.data->>'p' = p_product group by 1, 2 having sum((m.data->>'q')::numeric) > 0),
  hold as (
    select r.loc, r.lot, sum(r.qty) as q from wms_reservation r join records d on d.coll = 'dos' and d.id = r.do_id and d.data->>'status' = 'draft'
    where r.status = 'active' and r.branch_id = p_branch and r.product = p_product group by 1, 2)
  select oh.loc, oh.lot, oh.q - coalesce(hold.q, 0) as free, coalesce((select lt.data->>'exp' from records lt where lt.coll = 'lots' and lt.data->>'p' = p_product and lt.data->>'no' = oh.lot limit 1), '') as exp
  from oh join records l on l.coll = 'locations' and l.id = oh.loc and l.branch_id = p_branch
  left join hold on hold.loc = oh.loc and hold.lot = oh.lot
  where l.data->>'type' in ('bin','storage') and not coalesce((l.data->>'del')::boolean, false) and coalesce(l.data->>'status','active') = 'active'
    and oh.q - coalesce(hold.q, 0) > 0 and (p_skip_loc is null or oh.loc <> p_skip_loc)
    and not (coalesce((select lt.data->>'exp' from records lt where lt.coll = 'lots' and lt.data->>'p' = p_product and lt.data->>'no' = oh.lot limit 1), '') <> ''
             and (select lt.data->>'exp' from records lt where lt.coll = 'lots' and lt.data->>'p' = p_product and lt.data->>'no' = oh.lot limit 1) < to_char(now(), 'YYYY-MM-DD')) $$;

-- Take holds for one draft delivery order (caller holds the branch lock). All or nothing.
create or replace function public.wms_reserve_inner(p_branch text, p_do text, p_wave text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb; l jsonb; want jsonb := '{}'::jsonb; k text; need numeric; r record; take numeric; pr jsonb; v_n int := 0; tracked boolean;
begin
  select data into d from records where coll = 'dos' and id = p_do for update;
  if d is null or coalesce((d->>'del')::boolean, false) then raise exception 'WMS_NO_DO: delivery order % does not exist', p_do; end if;
  if coalesce(d->>'branchId','') <> coalesce(p_branch,'') then raise exception 'WMS_BRANCH: that order belongs to another branch'; end if;
  if d->>'status' <> 'draft' then raise exception 'WMS_DO_STATE: order % is % and cannot be reserved', d->>'no', d->>'status'; end if;
  if exists (select 1 from wms_reservation where do_id = p_do and status in ('active','short')) then raise exception 'WMS_ALREADY_RESERVED: order % already has stock held', d->>'no'; end if;
  if jsonb_typeof(d->'lines') <> 'array' or jsonb_array_length(d->'lines') = 0 then raise exception 'WMS_BAD_LINES: order % has no lines', d->>'no'; end if;
  for l in select * from jsonb_array_elements(d->'lines') loop
    want := jsonb_set(want, array[l->>'p'], to_jsonb(coalesce((want->>(l->>'p'))::numeric, 0) + coalesce((l->>'q')::numeric, 0)));
  end loop;
  for k in select jsonb_object_keys(want) loop
    need := (want->>k)::numeric; select data into pr from records where coll = 'products' and id = k;
    if pr is null then raise exception 'WMS_NO_PRODUCT: a product on order % no longer exists', d->>'no'; end if;
    tracked := coalesce(pr->>'track','') in ('lot','serial');
    for r in select f.loc, f.lot, f.free, f.exp from wms_free(p_branch, k) f
        order by case when tracked then coalesce(nullif(f.exp,''),'9999') else '' end, case when tracked then f.lot else '' end, f.free desc, f.loc loop
      exit when need <= 0;
      take := least(r.free, need);
      insert into wms_reservation(id, branch_id, do_id, wave_id, product, loc, lot, qty) values ('RS' || replace(gen_random_uuid()::text,'-',''), p_branch, p_do, p_wave, k, r.loc, r.lot, take);
      need := need - take; v_n := v_n + 1;
    end loop;
    if need > 0 then
      raise exception 'WMS_SHORT: not enough free stock for % on order % (short by %)', pr->>'name', d->>'no', need; end if;
  end loop;
  return jsonb_build_object('do', p_do, 'no', d->>'no', 'holds', v_n);
end $$;

create or replace function public.wms_reserve(p_key text, p_actor text, p_role text, p_branch text, p_do text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; v jsonb;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'reserve') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  perform pg_advisory_xact_lock(hashtextextended('wms_res|' || p_branch, 0));
  v := wms_reserve_inner(p_branch, p_do, null) || jsonb_build_object('replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'reserve', 'do', p_do, v);
  update wms_idempotency set result = v where key = p_key; return v;
end $$;

create or replace function public.wms_wave_create(p_key text, p_actor text, p_role text, p_branch text, p_dos text[])
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; v_id text; v_no text; x text; v jsonb := '[]'::jsonb;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'wave') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  if p_dos is null or cardinality(p_dos) = 0 or cardinality(p_dos) > 50 then raise exception 'WMS_BAD_LINES: choose 1 to 50 orders'; end if;
  if (select count(distinct u) from unnest(p_dos) u) <> cardinality(p_dos) then raise exception 'WMS_BAD_LINES: an order is listed twice'; end if;
  perform pg_advisory_xact_lock(hashtextextended('wms_res|' || p_branch, 0));
  v_id := 'WV' || replace(gen_random_uuid()::text, '-', '');
  v_no := 'WAVE-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('WAVE|' || p_branch)::text, 4, '0');
  insert into wms_wave(id, no, branch_id, created_by) values (v_id, v_no, p_branch, p_actor);
  foreach x in array p_dos loop
    insert into wms_wave_do(wave_id, do_id) values (v_id, x);
    v := v || jsonb_build_array(wms_reserve_inner(p_branch, x, v_id));
  end loop;
  v := jsonb_build_object('wave', v_id, 'no', v_no, 'orders', v, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'wave_create', 'wave', v_id, v);
  update wms_idempotency set result = v where key = p_key; return v;
end $$;

create or replace function public.wms_release(p_actor text, p_role text, p_branch text, p_do text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare n int; v_left jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('wms_res|' || p_branch, 0));
  if not exists (select 1 from wms_reservation where do_id = p_do and branch_id = p_branch and status in ('active','short','picked')) then raise exception 'WMS_NOT_FOUND: nothing is reserved for that order'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('p', product, 'lot', lot, 'q', picked_qty)), '[]'::jsonb) into v_left from wms_reservation where do_id = p_do and picked_qty > 0 and status in ('picked','short');
  if exists (select 1 from records where coll = 'dos' and id = p_do and data->>'status' <> 'draft') then raise exception 'WMS_DO_STATE: the order is already picked or beyond; nothing to release'; end if;
  update wms_reservation set status = 'released', updated_at = now() where do_id = p_do and status in ('active','short','picked');
  get diagnostics n = row_count;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'release', 'do', p_do, jsonb_build_object('holds', n, 'left_in_issuing', v_left));
  return jsonb_build_object('do', p_do, 'released', n, 'left_in_issuing', v_left);
end $$;

-- Confirm one pick line. The bin scanned must be the reserved bin. A short pick releases the missing part and tries other bins for it.
create or replace function public.wms_pick_confirm(p_key text, p_actor text, p_role text, p_branch text, p_res text, p_loc text, p_qty numeric)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old jsonb; r wms_reservation; d jsonb; v_iss text; v_short numeric; v_realloc boolean := true; v_res jsonb; f record; take numeric; need numeric;
  v_done boolean; v_picks jsonb; v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint; v_open int;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'pick') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  select * into r from wms_reservation where id = p_res for update;
  if r.id is null or r.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: that pick line does not exist'; end if;
  if r.status <> 'active' then raise exception 'WMS_RES_STATE: this pick line is already %', r.status; end if;
  select data into d from records where coll = 'dos' and id = r.do_id for update;
  if d is null or d->>'status' <> 'draft' then raise exception 'WMS_DO_STATE: the delivery order is no longer waiting to be picked'; end if;
  if p_loc is distinct from r.loc then raise exception 'WMS_WRONG_LOCATION: this line is picked from a different bin'; end if;
  if p_qty is null or p_qty < 0 or p_qty > r.qty then raise exception 'WMS_BAD_QTY: pick between 0 and % (the reserved quantity)', r.qty; end if;
  select id into v_iss from records where coll = 'locations' and branch_id = p_branch and data->>'type' = 'issuing' and not coalesce((data->>'del')::boolean,false) order by id limit 1;
  if v_iss is null then raise exception 'WMS_NO_ISSUING: there is no ISSUING BAY location for this branch'; end if;
  if p_qty > 0 then
    perform wms_post_move(null, p_actor, p_role, p_branch, r.product, r.loc, -p_qty, 'pick', d->>'no', 0, r.lot, false);
    perform wms_post_move(null, p_actor, p_role, p_branch, r.product, v_iss, p_qty, 'pick', d->>'no', 0, r.lot, false);
  end if;
  v_short := r.qty - p_qty;
  update wms_reservation set picked_qty = p_qty, short_qty = v_short, status = case when p_qty = 0 then 'short' else 'picked' end, updated_at = now() where id = r.id;
  if v_short > 0 then
    perform pg_advisory_xact_lock(hashtextextended('wms_res|' || p_branch, 0));
    need := v_short;
    for f in select * from wms_free(p_branch, r.product, r.loc) order by case when coalesce(nullif(exp,''),'') = '' then '9999' else exp end, lot, free desc loop
      exit when need <= 0; take := least(f.free, need);
      insert into wms_reservation(id, branch_id, do_id, wave_id, product, loc, lot, qty) values ('RS' || replace(gen_random_uuid()::text,'-',''), p_branch, r.do_id, r.wave_id, r.product, f.loc, f.lot, take);
      need := need - take;
    end loop;
    v_realloc := need <= 0;
    if not v_realloc then update wms_reservation set status = 'short', resolved = false where id = r.id; end if;
  end if;
  select count(*) into v_open from wms_reservation where do_id = r.do_id and (status = 'active' or (status = 'short' and not resolved));
  v_done := false;
  if v_open = 0 then
    -- every line picked: totals must still equal the order lines, then the order becomes 'picked' exactly like the app does
    select jsonb_agg(jsonb_build_object('p', product, 'loc', loc, 'lot', lot, 'q', picked_qty) order by created_at) into v_picks from wms_reservation where do_id = r.do_id and status = 'picked' and picked_qty > 0;
    if exists (select 1 from (select l->>'p' p, sum((l->>'q')::numeric) q from jsonb_array_elements(d->'lines') l group by 1) a
               full join (select product p, sum(picked_qty) q from wms_reservation where do_id = r.do_id and status = 'picked' group by 1) b using (p) where a.q is distinct from b.q) then
      raise exception 'WMS_DO_CHANGED: the order lines changed after stock was held; release the order and reserve again'; end if;
    update records set data = d || jsonb_build_object('picks', coalesce(v_picks, '[]'::jsonb), 'status', 'picked', 'u', v_now), u = v_now where coll = 'dos' and id = r.do_id;
    v_done := true;
    if r.wave_id is not null and not exists (select 1 from wms_wave_do w join records x on x.coll = 'dos' and x.id = w.do_id where w.wave_id = r.wave_id and x.data->>'status' = 'draft') then
      update wms_wave set status = 'picked' where id = r.wave_id; end if;
  end if;
  v_res := jsonb_build_object('reservation', r.id, 'picked', p_qty, 'short', v_short, 'reallocated', v_short > 0 and v_realloc, 'order_complete', v_done, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'pick', 'reservation', r.id, v_res || jsonb_build_object('do', r.do_id, 'p', r.product, 'loc', r.loc));
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

-- Browsers may not mark an order picked, or turn a picked order back into a draft, once the 'picking' flag is ON.
create or replace function public.wms_dos_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare f boolean;
begin
  if new.coll = 'dos' and current_setting('role', true) in ('authenticated', 'anon') then
    select enabled into f from wms_flag where module = 'picking';
    if coalesce(f, false) and ((new.data->>'status' = 'picked' and old.data->>'status' is distinct from 'picked')
         or (old.data->>'status' in ('picked','loaded','delivered') and new.data->>'status' = 'draft')) then
      raise exception 'WMS_SERVER_ONLY: orders are picked by the warehouse server now. Use the picking screen.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists records_wms_dos on public.records;
create trigger records_wms_dos before update on public.records for each row when (old.coll = 'dos') execute function public.wms_dos_guard();

revoke execute on function public.wms_free(text,text,text), public.wms_reserve_inner(text,text,text), public.wms_reserve(text,text,text,text,text),
  public.wms_wave_create(text,text,text,text,text[]), public.wms_release(text,text,text,text), public.wms_pick_confirm(text,text,text,text,text,text,numeric), public.wms_dos_guard()
  from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (5, 'picking') on conflict (version) do nothing;
