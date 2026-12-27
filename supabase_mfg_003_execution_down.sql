-- Rollback of manufacturing migration 003 (execution).  Leaves 001, 002, the WMS and all app data alone.
-- WARNING: drops production orders, their transactions and downtime history.  Stock moves and journals already posted stay in the ledger and the books
-- (they are app records); reverse them through the app if the orders are being abandoned.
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
revoke execute on function public.wms_post_move(text,text,text,text,text,text,numeric,text,text,numeric,text,boolean) from public, anon, authenticated;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
     and p.proname in ('mfg_tx_lock','mfg_order_lock','mfg_order_child_lock','mfg_ensure_accounts','mfg_post_journal','mfg_tx','mfg_wip','mfg_cost_of','mfg_order_comps','mfg_order_json','mfg_order_create','mfg_order_release','mfg_order_cancel',
       'mfg_loc_check','mfg_lot_check','mfg_issue','mfg_return','mfg_scrap','mfg_op_start','mfg_op_report','mfg_op_finish','mfg_op_skip','mfg_subcon_send','mfg_subcon_receive','mfg_downtime_start','mfg_downtime_end',
       'mfg_receive','mfg_order_complete','mfg_order_close','mfg_tx_reverse','mfg_wip_report','mfg_downtime_report') loop
    execute 'drop function if exists ' || f.sig || ' cascade'; end loop; end $$;
drop table if exists public.mfg_downtime, public.mfg_labour, public.mfg_order_tx, public.mfg_order_op, public.mfg_order_line, public.mfg_order cascade;
delete from public.mfg_schema_version where version = 3;
