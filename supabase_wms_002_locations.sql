-- ASO-TECH WMS, migration 002: warehouse and location management.  Additive; run after 001.
-- Locations stay in the existing `locations` records (same shape the app reads). The server-only function
-- wms_location_save enforces the hierarchy rules; wms_post_move now also refuses blocked locations and capacity overruns.
-- Rollback: supabase_wms_002_locations_down.sql

create or replace function public.wms_post_move(
  p_key text, p_actor text, p_role text, p_branch text,
  p_product text, p_loc text, p_qty numeric, p_type text,
  p_ref text default '', p_cost numeric default 0, p_lot text default '',
  p_allow_negative boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old jsonb; v_loc jsonb; v_prod jsonb; v_on numeric; v_tot numeric; v_id text; v_row jsonb; v_res jsonb;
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
  if p_qty > 0 and coalesce(v_loc->>'status','active') = 'blocked' then
    raise exception 'WMS_BLOCKED: location % is blocked (%)', v_loc->>'name', coalesce(v_loc->>'blockReason',''); end if;
  select data into v_prod from records where coll = 'products' and id = p_product;
  if v_prod is null or coalesce((v_prod->>'del')::boolean, false) then raise exception 'WMS_NO_PRODUCT: product % does not exist', p_product; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_product || '|' || p_loc || '|' || coalesce(p_lot,''), 0));
  select coalesce(sum((data->>'q')::numeric), 0) into v_on from records
    where coll = 'moves' and data->>'p' = p_product and data->>'loc' = p_loc and coalesce(data->>'lot','') = coalesce(p_lot,'');
  if p_qty < 0 and v_on + p_qty < 0 and not p_allow_negative then
    raise exception 'WMS_NEGATIVE: only % on hand at %, cannot remove %', v_on, v_loc->>'name', -p_qty; end if;
  if p_qty > 0 and coalesce((v_loc->>'capacity')::numeric, 0) > 0 then
    select coalesce(sum((data->>'q')::numeric), 0) into v_tot from records where coll = 'moves' and data->>'loc' = p_loc;
    if v_tot + p_qty > (v_loc->>'capacity')::numeric then
      raise exception 'WMS_CAPACITY: % holds % of a maximum %, cannot add %', v_loc->>'name', v_tot, v_loc->>'capacity', p_qty; end if;
  end if;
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


-- Create or change a location. Server only. p_data holds name, type, parentId, capacity, status, blockReason, barcode, pickSeq.
create or replace function public.wms_location_save(p_actor text, p_role text, p_branch text, p_id text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old jsonb; v_new jsonb; v_par jsonb; v_id text := p_id; v_lvl text[] := array['zone','aisle','rack','shelf','bin'];
  v_types text[] := array['zone','aisle','rack','shelf','bin','storage','shop','receiving','dispatch','issuing','quarantine','damaged'];
  v_name text; v_type text; v_pid text; v_cap numeric; v_st text; v_cur text; v_walk text; v_n int := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('wms_loc|' || coalesce(p_branch,''), 0));
  if v_id is not null then
    select data into v_old from records where coll = 'locations' and id = v_id for update;
    if v_old is null then raise exception 'WMS_NO_LOCATION: location % does not exist', v_id; end if;
    if coalesce(v_old->>'branchId','') <> coalesce(p_branch,'') then raise exception 'WMS_BRANCH: location belongs to another branch'; end if;
  else
    v_id := 'LW' || replace(gen_random_uuid()::text, '-', '');
  end if;
  v_new := coalesce(v_old, '{}'::jsonb) || (p_data - 'id' - 'branchId' - 'del' - 'u');
  v_name := btrim(coalesce(v_new->>'name', '')); v_type := v_new->>'type'; v_pid := nullif(v_new->>'parentId', '');
  if v_name = '' or length(v_name) > 60 then raise exception 'WMS_BAD_NAME: a name of 1 to 60 characters is required'; end if;
  if v_type is null or not (v_type = any (v_types)) then raise exception 'WMS_BAD_TYPE: unknown location type %', v_type; end if;
  if v_old is not null and v_old->>'type' is distinct from v_type and exists (select 1 from records where coll = 'moves' and data->>'loc' = v_id) then
    raise exception 'WMS_HAS_STOCK_HISTORY: the type of a location that has stock history cannot change'; end if;
  v_st := coalesce(v_new->>'status', 'active');
  if v_st not in ('active', 'blocked') then raise exception 'WMS_BAD_STATUS: status must be active or blocked'; end if;
  if v_st = 'blocked' and btrim(coalesce(v_new->>'blockReason','')) = '' then raise exception 'WMS_BAD_STATUS: give a reason for blocking'; end if;
  begin v_cap := nullif(v_new->>'capacity', '')::numeric; exception when others then raise exception 'WMS_BAD_CAPACITY: capacity must be a number'; end;
  if v_cap is not null and v_cap < 0 then raise exception 'WMS_BAD_CAPACITY: capacity cannot be negative'; end if;
  if v_cap > 0 and (select coalesce(sum((data->>'q')::numeric), 0) from records where coll = 'moves' and data->>'loc' = v_id) > v_cap then
    raise exception 'WMS_BAD_CAPACITY: the location already holds more than that'; end if;
  if v_pid is not null then
    if v_pid = v_id then raise exception 'WMS_BAD_PARENT: a location cannot be its own parent'; end if;
    select data into v_par from records where coll = 'locations' and id = v_pid;
    if v_par is null or coalesce((v_par->>'del')::boolean, false) then raise exception 'WMS_BAD_PARENT: parent does not exist'; end if;
    if coalesce(v_par->>'branchId','') <> coalesce(p_branch,'') then raise exception 'WMS_BRANCH: parent belongs to another branch'; end if;
    if not (v_par->>'type' = any (array['zone','aisle','rack','shelf'])) then raise exception 'WMS_BAD_PARENT: % is a %, which cannot contain locations', v_par->>'name', v_par->>'type'; end if;
    if v_type = any (v_lvl) and array_position(v_lvl, v_type) <= array_position(v_lvl, v_par->>'type') then
      raise exception 'WMS_BAD_PARENT: a % cannot sit inside a %', v_type, v_par->>'type'; end if;
    v_cur := v_pid;                                    -- walk up: the parent chain must never reach this location
    while v_cur is not null and v_n < 20 loop
      if v_cur = v_id then raise exception 'WMS_BAD_PARENT: this would make a loop'; end if;
      select nullif(data->>'parentId','') into v_cur from records where coll = 'locations' and id = v_cur; v_n := v_n + 1;
    end loop;
  end if;
  if exists (select 1 from records where coll = 'locations' and id <> v_id and branch_id = p_branch
      and not coalesce((data->>'del')::boolean, false) and coalesce(nullif(data->>'parentId',''), '') = coalesce(v_pid, '')
      and lower(btrim(data->>'name')) = lower(v_name)) then
    raise exception 'WMS_DUPLICATE: a location named % already exists here', v_name; end if;
  if nullif(v_new->>'barcode','') is not null and exists (select 1 from records where coll = 'locations' and id <> v_id and branch_id = p_branch
      and not coalesce((data->>'del')::boolean, false) and data->>'barcode' = v_new->>'barcode') then
    raise exception 'WMS_DUPLICATE: barcode % is already used', v_new->>'barcode'; end if;
  v_new := v_new || jsonb_build_object('id', v_id, 'branchId', p_branch, 'name', v_name, 'status', v_st, 'u', (extract(epoch from clock_timestamp()) * 1000)::bigint);
  insert into records(coll, id, data, u) values ('locations', v_id, v_new, (v_new->>'u')::bigint)
    on conflict (coll, id) do update set data = excluded.data, u = excluded.u;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail)
    values (p_actor, p_role, p_branch, case when v_old is null then 'location_create' else 'location_update' end, 'location', v_id, jsonb_build_object('before', v_old, 'after', v_new));
  return v_new;
end $$;

-- Retire a location (soft delete). Refused while it holds stock, has live children, or is a system location.
create or replace function public.wms_location_retire(p_actor text, p_role text, p_branch text, p_id text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; v_on numeric; v_new jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('wms_loc|' || coalesce(p_branch,''), 0));
  select data into v_old from records where coll = 'locations' and id = p_id for update;
  if v_old is null or coalesce((v_old->>'del')::boolean, false) then raise exception 'WMS_NO_LOCATION: location % does not exist', p_id; end if;
  if coalesce(v_old->>'branchId','') <> coalesce(p_branch,'') then raise exception 'WMS_BRANCH: location belongs to another branch'; end if;
  if v_old->>'type' in ('receiving','dispatch','issuing','quarantine','shop') then raise exception 'WMS_SYSTEM_LOCATION: % is a system location and cannot be retired', v_old->>'name'; end if;
  if exists (select 1 from records where coll = 'locations' and data->>'parentId' = p_id and not coalesce((data->>'del')::boolean, false)) then
    raise exception 'WMS_NOT_EMPTY: remove or move the locations inside % first', v_old->>'name'; end if;
  select coalesce(sum(abs(q)), 0) into v_on from (select sum((data->>'q')::numeric) q from records where coll = 'moves' and data->>'loc' = p_id group by data->>'p', coalesce(data->>'lot','')) t where q <> 0;
  if v_on > 0 then raise exception 'WMS_HAS_STOCK: % still holds stock; move it out first', v_old->>'name'; end if;
  v_new := v_old || jsonb_build_object('del', true, 'u', (extract(epoch from clock_timestamp()) * 1000)::bigint);
  update records set data = v_new, u = (v_new->>'u')::bigint where coll = 'locations' and id = p_id;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'location_retire', 'location', p_id, jsonb_build_object('before', v_old));
  return v_new;
end $$;

-- Guard: when the 'locations' flag is ON, browsers cannot create or change racks, bins and zones directly.
-- System locations (receiving, dispatch, issuing, quarantine, shop) stay open because the till and receiving screens create them on demand.
create or replace function public.wms_locations_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare f boolean;
begin
  if new.coll = 'locations' and current_setting('role', true) in ('authenticated', 'anon') then
    select enabled into f from public.wms_flag where module = 'locations';
    if coalesce(f, false) and (new.data->>'type') not in ('receiving','dispatch','issuing','quarantine','shop')
       and not (tg_op = 'UPDATE' and new.data is not distinct from old.data) then
      raise exception 'WMS_SERVER_ONLY: locations are managed by the warehouse server now. Use the location screen.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists records_wms_locations on public.records;
create trigger records_wms_locations before insert or update on public.records for each row execute function public.wms_locations_guard();
revoke execute on function public.wms_locations_guard() from public, anon, authenticated;

revoke execute on function public.wms_post_move(text,text,text,text,text,text,numeric,text,text,numeric,text,boolean) from public, anon, authenticated;
revoke execute on function public.wms_location_save(text,text,text,text,jsonb) from public, anon, authenticated;
revoke execute on function public.wms_location_retire(text,text,text,text) from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (2, 'locations') on conflict (version) do nothing;
