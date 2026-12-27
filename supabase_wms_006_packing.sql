-- ASO-TECH WMS, migration 006: packing, load manifests (shipments), dispatch and proof of delivery. Additive; run after 005.
-- Packing: stock that was picked for a delivery order is put into numbered packages (never more than was picked).
-- Dispatch: a shipment (vehicle and driver) carries closed packages. Dispatching moves the stock from the ISSUING BAY to the DISPATCH location
-- (ledger type 'load', exactly like the app's Load check) and sets the delivery order to 'loaded'.
-- The final Deliver step (invoice and accounting entries) stays in the app; this migration adds proof of delivery on top.
-- Rollback: supabase_wms_006_packing_down.sql

create table if not exists public.wms_package(
  id text primary key, no text not null, branch_id text not null, do_id text not null,
  status text not null default 'open' check (status in ('open','closed','loaded','cancelled')),
  weight_kg numeric check (weight_kg is null or (weight_kg > 0 and weight_kg <= 5000)), dims text default '',
  shipment_id text, created_by text, created_at timestamptz not null default now(), closed_at timestamptz);
create index if not exists wms_package_do_idx on public.wms_package(do_id);
create table if not exists public.wms_package_line(
  package_id text not null references public.wms_package(id) on delete cascade, product text not null, lot text not null default '',
  qty numeric not null check (qty > 0), primary key (package_id, product, lot));
create table if not exists public.wms_shipment(
  id text primary key, no text not null, branch_id text not null, status text not null default 'open' check (status in ('open','dispatched','cancelled')),
  vehicle text default '', driver text default '', carrier text default '', created_by text, created_at timestamptz not null default now(), dispatched_at timestamptz);
create table if not exists public.wms_pod(
  do_id text primary key, branch_id text not null, receiver text not null, note text default '', at timestamptz not null default now(), by_user text);
alter table public.wms_package enable row level security; alter table public.wms_package_line enable row level security;
alter table public.wms_shipment enable row level security; alter table public.wms_pod enable row level security;
revoke all on public.wms_package, public.wms_package_line, public.wms_shipment, public.wms_pod from anon, authenticated;

-- The final delivery (invoice and journal) is still posted by the app, so browsers keep the right to post 'delivery' moves.
update public.wms_flag set data = jsonb_set(data, '{types}', coalesce((select jsonb_agg(t) from jsonb_array_elements(data->'types') t where t <> '"delivery"'::jsonb), '[]'::jsonb))
  where module = 'ledger' and (data->'types') ? 'delivery';

create or replace function public.wms_pkg_json(p_id text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(k) || jsonb_build_object('lines', coalesce((select jsonb_agg(jsonb_build_object('product', l.product, 'lot', l.lot, 'qty', l.qty) order by l.product, l.lot) from wms_package_line l where l.package_id = k.id), '[]'::jsonb),
    'do_no', (select d.data->>'no' from records d where d.coll = 'dos' and d.id = k.do_id))
  from wms_package k where k.id = p_id $$;

create or replace function public.wms_pack_add(p_key text, p_actor text, p_role text, p_branch text, p_do text, p_pkg text, p_product text, p_lot text, p_qty numeric)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; d jsonb; pkr wms_package; v_pick numeric; v_packed numeric; v_id text; v_res jsonb; v_lot text := coalesce(p_lot, '');
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'pack') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  if p_qty is null or p_qty <= 0 then raise exception 'WMS_BAD_QTY: quantity must be above zero'; end if;
  select data into d from records where coll = 'dos' and id = p_do for update;
  if d is null or coalesce((d->>'del')::boolean, false) then raise exception 'WMS_NO_DO: delivery order does not exist'; end if;
  if coalesce(d->>'branchId','') <> coalesce(p_branch,'') then raise exception 'WMS_BRANCH: that order belongs to another branch'; end if;
  if d->>'status' <> 'picked' then raise exception 'WMS_DO_STATE: order % is % and cannot be packed (it must be picked, not yet loaded)', d->>'no', d->>'status'; end if;
  if p_pkg is not null then
    select * into pkr from wms_package where id = p_pkg for update;
    if pkr.id is null or pkr.branch_id <> p_branch or pkr.do_id <> p_do then raise exception 'WMS_NOT_FOUND: that package does not belong to this order'; end if;
    if pkr.status <> 'open' then raise exception 'WMS_PKG_STATE: package % is % and cannot be changed', pkr.no, pkr.status; end if;
  end if;
  select coalesce(sum((x->>'q')::numeric), 0) into v_pick from jsonb_array_elements(coalesce(d->'picks','[]'::jsonb)) x where x->>'p' = p_product and coalesce(x->>'lot','') = v_lot;
  if v_pick = 0 then raise exception 'WMS_NOT_PICKED: that product and lot was not picked for order %', d->>'no'; end if;
  select coalesce(sum(l.qty), 0) into v_packed from wms_package_line l join wms_package k on k.id = l.package_id where k.do_id = p_do and k.status <> 'cancelled' and l.product = p_product and l.lot = v_lot;
  if v_packed + p_qty > v_pick then raise exception 'WMS_OVER_PACK: only % of this item is left to pack (picked %, already packed %)', v_pick - v_packed, v_pick, v_packed; end if;
  if p_pkg is null then
    v_id := 'PK' || replace(gen_random_uuid()::text, '-', '');
    insert into wms_package(id, no, branch_id, do_id, created_by) values (v_id, 'PKG-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('PKG|' || p_branch)::text, 4, '0'), p_branch, p_do, p_actor);
  else
    v_id := p_pkg;
  end if;
  insert into wms_package_line(package_id, product, lot, qty) values (v_id, p_product, v_lot, p_qty) on conflict (package_id, product, lot) do update set qty = wms_package_line.qty + excluded.qty;
  v_res := wms_pkg_json(v_id) || jsonb_build_object('replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'pack_add', 'package', v_id, jsonb_build_object('do', p_do, 'p', p_product, 'lot', v_lot, 'q', p_qty));
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

create or replace function public.wms_pack_remove(p_actor text, p_role text, p_branch text, p_pkg text, p_product text, p_lot text, p_qty numeric)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare k wms_package; l wms_package_line;
begin
  select * into k from wms_package where id = p_pkg for update;
  if k.id is null or k.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: package does not exist'; end if;
  if k.status <> 'open' then raise exception 'WMS_PKG_STATE: package % is % and cannot be changed', k.no, k.status; end if;
  select * into l from wms_package_line where package_id = p_pkg and product = p_product and lot = coalesce(p_lot,'') for update;
  if l.package_id is null then raise exception 'WMS_NOT_FOUND: that item is not in the package'; end if;
  if p_qty is null or p_qty <= 0 or p_qty > l.qty then raise exception 'WMS_BAD_QTY: remove between 0 and % of this item', l.qty; end if;
  if p_qty = l.qty then delete from wms_package_line where package_id = p_pkg and product = p_product and lot = coalesce(p_lot,'');
  else update wms_package_line set qty = qty - p_qty where package_id = p_pkg and product = p_product and lot = coalesce(p_lot,''); end if;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'pack_remove', 'package', p_pkg, jsonb_build_object('p', p_product, 'lot', p_lot, 'q', p_qty));
  return wms_pkg_json(p_pkg);
end $$;

create or replace function public.wms_pack_close(p_actor text, p_role text, p_branch text, p_pkg text, p_weight numeric, p_dims text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare k wms_package;
begin
  select * into k from wms_package where id = p_pkg for update;
  if k.id is null or k.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: package does not exist'; end if;
  if k.status <> 'open' then raise exception 'WMS_PKG_STATE: package % is % and cannot be closed', k.no, k.status; end if;
  if not exists (select 1 from wms_package_line where package_id = p_pkg) then raise exception 'WMS_EMPTY_PACKAGE: add items before closing the package'; end if;
  if p_weight is not null and (p_weight <= 0 or p_weight > 5000) then raise exception 'WMS_BAD_WEIGHT: weight must be above 0 and at most 5000 kg'; end if;
  update wms_package set status = 'closed', weight_kg = p_weight, dims = left(coalesce(p_dims,''), 40), closed_at = now() where id = p_pkg;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'pack_close', 'package', p_pkg, jsonb_build_object('weight', p_weight));
  return wms_pkg_json(p_pkg);
end $$;

create or replace function public.wms_pack_cancel(p_actor text, p_role text, p_branch text, p_pkg text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare k wms_package;
begin
  select * into k from wms_package where id = p_pkg for update;
  if k.id is null or k.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: package does not exist'; end if;
  if k.status not in ('open','closed') then raise exception 'WMS_PKG_STATE: package % is % and cannot be cancelled', k.no, k.status; end if;
  if k.shipment_id is not null then update wms_package set shipment_id = null where id = p_pkg; end if;
  update wms_package set status = 'cancelled' where id = p_pkg;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'pack_cancel', 'package', p_pkg, '{}'::jsonb);
  return wms_pkg_json(p_pkg);
end $$;

create or replace function public.wms_shipment_create(p_actor text, p_role text, p_branch text, p_vehicle text, p_driver text, p_carrier text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := 'SH' || replace(gen_random_uuid()::text, '-', ''); r wms_shipment;
begin
  insert into wms_shipment(id, no, branch_id, vehicle, driver, carrier, created_by) values (v_id, 'SHP-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('SHP|' || p_branch)::text, 4, '0'),
    p_branch, left(coalesce(p_vehicle,''), 30), left(coalesce(p_driver,''), 60), left(coalesce(p_carrier,''), 60), p_actor) returning * into r;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'shipment_create', 'shipment', v_id, to_jsonb(r));
  return to_jsonb(r);
end $$;

create or replace function public.wms_shipment_add(p_actor text, p_role text, p_branch text, p_ship text, p_pkg text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare s wms_shipment; k wms_package;
begin
  select * into s from wms_shipment where id = p_ship for update;
  if s.id is null or s.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: shipment does not exist'; end if;
  if s.status <> 'open' then raise exception 'WMS_SHIP_STATE: shipment % is %', s.no, s.status; end if;
  select * into k from wms_package where id = p_pkg for update;
  if k.id is null or k.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: package does not exist'; end if;
  if k.status <> 'closed' then raise exception 'WMS_PKG_STATE: package % is % (only closed packages can be loaded)', k.no, k.status; end if;
  if k.shipment_id is not null then raise exception 'WMS_PKG_STATE: package % is already on another shipment', k.no; end if;
  if not exists (select 1 from records d where d.coll = 'dos' and d.id = k.do_id and d.data->>'status' = 'picked') then raise exception 'WMS_DO_STATE: the order of package % is no longer waiting to be loaded', k.no; end if;
  update wms_package set shipment_id = p_ship where id = p_pkg;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'shipment_add', 'shipment', p_ship, jsonb_build_object('package', p_pkg));
  return wms_shipment_json(p_ship);
end $$;

create or replace function public.wms_shipment_remove(p_actor text, p_role text, p_branch text, p_ship text, p_pkg text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare s wms_shipment;
begin
  select * into s from wms_shipment where id = p_ship for update;
  if s.id is null or s.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: shipment does not exist'; end if;
  if s.status <> 'open' then raise exception 'WMS_SHIP_STATE: shipment % is %', s.no, s.status; end if;
  update wms_package set shipment_id = null where id = p_pkg and shipment_id = p_ship;
  if not found then raise exception 'WMS_NOT_FOUND: that package is not on this shipment'; end if;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'shipment_remove', 'shipment', p_ship, jsonb_build_object('package', p_pkg));
  return wms_shipment_json(p_ship);
end $$;

create or replace function public.wms_shipment_json(p_id text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(s) || jsonb_build_object('packages', coalesce((select jsonb_agg(wms_pkg_json(k.id) order by k.no) from wms_package k where k.shipment_id = s.id and k.status <> 'cancelled'), '[]'::jsonb))
  from wms_shipment s where s.id = p_id $$;

create or replace function public.wms_shipment_dispatch(p_key text, p_actor text, p_role text, p_branch text, p_ship text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; s wms_shipment; v_iss text; v_dis text; d jsonb; x jsonb; k record; v_do text; v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint; v_res jsonb; v_dos jsonb := '[]'::jsonb;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'dispatch') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  select * into s from wms_shipment where id = p_ship for update;
  if s.id is null or s.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: shipment does not exist'; end if;
  if s.status <> 'open' then raise exception 'WMS_SHIP_STATE: shipment % is %', s.no, s.status; end if;
  if not exists (select 1 from wms_package where shipment_id = p_ship and status = 'closed') then raise exception 'WMS_EMPTY_SHIPMENT: load at least one package'; end if;
  select id into v_iss from records where coll = 'locations' and branch_id = p_branch and data->>'type' = 'issuing' and not coalesce((data->>'del')::boolean,false) order by id limit 1;
  select id into v_dis from records where coll = 'locations' and branch_id = p_branch and data->>'type' = 'dispatch' and not coalesce((data->>'del')::boolean,false) order by id limit 1;
  if v_iss is null then raise exception 'WMS_NO_ISSUING: there is no ISSUING BAY location for this branch'; end if;
  if v_dis is null then raise exception 'WMS_NO_DISPATCH: there is no DISPATCH location for this branch'; end if;
  for v_do in select distinct do_id from wms_package where shipment_id = p_ship and status = 'closed' order by 1 loop
    select data into d from records where coll = 'dos' and id = v_do for update;
    if d is null or d->>'status' <> 'picked' then raise exception 'WMS_DO_STATE: order % is no longer waiting to be loaded', coalesce(d->>'no', v_do); end if;
    if exists (select 1 from wms_package where do_id = v_do and status in ('open') ) then raise exception 'WMS_PARTIAL_DO: order % still has an open package; close or cancel it', d->>'no'; end if;
    if exists (select 1 from wms_package where do_id = v_do and status = 'closed' and shipment_id is distinct from p_ship) then raise exception 'WMS_PARTIAL_DO: order % has packages that are not on this shipment', d->>'no'; end if;
    if exists (select 1 from (select x2->>'p' p, coalesce(x2->>'lot','') lot, sum((x2->>'q')::numeric) q from jsonb_array_elements(coalesce(d->'picks','[]'::jsonb)) x2 group by 1, 2) a
               full join (select l.product p, l.lot, sum(l.qty) q from wms_package_line l join wms_package pk on pk.id = l.package_id where pk.do_id = v_do and pk.status = 'closed' group by 1, 2) b using (p, lot) where a.q is distinct from b.q) then
      raise exception 'WMS_NOT_FULLY_PACKED: order % is not fully packed (packed quantities must equal picked quantities)', d->>'no'; end if;
    for x in select * from jsonb_array_elements(coalesce(d->'picks','[]'::jsonb)) loop
      perform wms_post_move(null, p_actor, p_role, p_branch, x->>'p', v_iss, -(x->>'q')::numeric, 'load', d->>'no', 0, coalesce(x->>'lot',''), false);
      perform wms_post_move(null, p_actor, p_role, p_branch, x->>'p', v_dis, (x->>'q')::numeric, 'load', d->>'no', 0, coalesce(x->>'lot',''), false);
    end loop;
    update records set data = d || jsonb_build_object('status', 'loaded', 'u', v_now, 'shipment', s.no, 'vehicle', s.vehicle, 'driver', s.driver), u = v_now where coll = 'dos' and id = v_do;
    v_dos := v_dos || jsonb_build_array(jsonb_build_object('do', v_do, 'no', d->>'no'));
  end loop;
  update wms_package set status = 'loaded' where shipment_id = p_ship and status = 'closed';
  update wms_shipment set status = 'dispatched', dispatched_at = now() where id = p_ship;
  v_res := jsonb_build_object('shipment', s.no, 'orders', v_dos, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'dispatch', 'shipment', p_ship, v_res);
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

create or replace function public.wms_pod_record(p_actor text, p_role text, p_branch text, p_do text, p_receiver text, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb; v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if btrim(coalesce(p_receiver,'')) = '' or length(p_receiver) > 80 then raise exception 'WMS_BAD_NAME: enter the name of the person who received the goods'; end if;
  select data into d from records where coll = 'dos' and id = p_do for update;
  if d is null or coalesce(d->>'branchId','') <> coalesce(p_branch,'') then raise exception 'WMS_NO_DO: delivery order does not exist'; end if;
  if d->>'status' not in ('loaded','delivered') then raise exception 'WMS_DO_STATE: order % is % (proof of delivery needs a loaded order)', d->>'no', d->>'status'; end if;
  if exists (select 1 from wms_pod where do_id = p_do) then raise exception 'WMS_ALREADY_DONE: proof of delivery is already recorded for order %', d->>'no'; end if;
  insert into wms_pod(do_id, branch_id, receiver, note, by_user) values (p_do, p_branch, btrim(p_receiver), left(coalesce(p_note,''), 200), p_actor);
  update records set data = d || jsonb_build_object('podBy', btrim(p_receiver), 'podAt', to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'u', v_now), u = v_now where coll = 'dos' and id = p_do;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'pod', 'do', p_do, jsonb_build_object('receiver', p_receiver));
  return jsonb_build_object('do', p_do, 'no', d->>'no', 'receiver', btrim(p_receiver));
end $$;

-- Extend the picking guard: with the 'packing' flag ON browsers cannot mark an order loaded either.
create or replace function public.wms_dos_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare fp boolean; fk boolean;
begin
  if new.coll = 'dos' and current_setting('role', true) in ('authenticated', 'anon') then
    select enabled into fp from wms_flag where module = 'picking'; select enabled into fk from wms_flag where module = 'packing';
    if coalesce(fp, false) and ((new.data->>'status' = 'picked' and old.data->>'status' is distinct from 'picked')
         or (old.data->>'status' in ('picked','loaded','delivered') and new.data->>'status' = 'draft')) then
      raise exception 'WMS_SERVER_ONLY: orders are picked by the warehouse server now. Use the picking screen.';
    end if;
    if coalesce(fk, false) and ((new.data->>'status' = 'loaded' and old.data->>'status' is distinct from 'loaded')
         or (old.data->>'status' in ('loaded','delivered') and new.data->>'status' in ('draft','picked'))) then
      raise exception 'WMS_SERVER_ONLY: orders are loaded by the warehouse server now. Use the dispatch screen.';
    end if;
  end if;
  return new;
end $$;

revoke execute on function public.wms_pkg_json(text), public.wms_pack_add(text,text,text,text,text,text,text,text,numeric), public.wms_pack_remove(text,text,text,text,text,text,numeric),
  public.wms_pack_close(text,text,text,text,numeric,text), public.wms_pack_cancel(text,text,text,text), public.wms_shipment_create(text,text,text,text,text,text),
  public.wms_shipment_add(text,text,text,text,text), public.wms_shipment_remove(text,text,text,text,text), public.wms_shipment_json(text),
  public.wms_shipment_dispatch(text,text,text,text,text), public.wms_pod_record(text,text,text,text,text,text), public.wms_dos_guard() from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (6, 'packing') on conflict (version) do nothing;
