-- Rollback of manufacturing migration 004.  Leaves 001-003, the WMS and app data alone. WARNING: drops quality, maintenance and safety records.
create or replace function public.mfg_receive(p_actor text, p_role text, p_branch text, p_order text, p_qty numeric, p_loc text, p_lot text, p_over text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; got numeric; unit numeric; val numeric; app numeric; oh numeric; oc numeric; bv mfg_bom_ver; mv jsonb; j text; tx text; trk text; life int; newcost numeric;
begin
  select * into o from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  if o.status not in ('released','in_progress') then raise exception 'MFG_STATE: finished goods can only be received on an open order (this one is %)', o.status; end if;
  if p_qty is null or p_qty <= 0 or p_qty > 100000000 then raise exception 'MFG_BAD_INPUT: quantity must be above zero'; end if;
  select coalesce(sum(qty), 0) into got from mfg_order_tx where order_id = p_order and kind = 'receipt';
  if got + p_qty > o.qty + 0.0000005 then
    if p_role not in ('admin','manager') or btrim(coalesce(p_over, '')) = '' then raise exception 'MFG_OVER_RECEIPT: the order is for % and % is already received. Receiving more needs a manager and a reason', o.qty, got; end if; end if;
  if not exists(select 1 from mfg_order_line where order_id = p_order and issued_qty - returned_qty > 0) then raise exception 'MFG_NO_MATERIAL: no material has been issued to this order, so nothing can be produced'; end if;
  if exists(select 1 from mfg_order_op where order_id = p_order) and not exists(select 1 from mfg_order_op where order_id = p_order and status = 'done') then raise exception 'MFG_NO_OPERATION: finish at least one operation before receiving finished goods'; end if;
  perform mfg_loc_check(p_branch, p_loc, array['dispatch']);
  select data->>'track', coalesce((data->>'life')::int, 0) into trk, life from records where coll = 'products' and id = o.product_id;
  if trk = 'lot' and btrim(coalesce(p_lot, '')) = '' then raise exception 'MFG_LOT_REQUIRED: the finished product is lot-tracked, enter a lot number'; end if;
  select * into bv from mfg_bom_ver where id = o.bom_ver;
  unit := o.std_unit; val := round(p_qty * unit, 2); app := round((bv.labour + bv.overhead) * (p_qty / bv.out_qty), 2);
  -- average cost of the finished product moves with the new batch (same rule as the earlier manufacturing screen)
  select coalesce(sum((data->>'q')::numeric), 0) into oh from records where coll = 'moves' and coalesce(branch_id, data->>'branchId') = p_branch and data->>'p' = o.product_id;
  oc := mfg_cost_of(o.product_id); newcost := case when oh + p_qty > 0 and oh > 0 then round((oh * oc + val) / (oh + p_qty), 4) else round(unit, 4) end;
  mv := wms_post_move(null, p_actor, p_role, p_branch, o.product_id, p_loc, p_qty, 'mfg-out', o.no, round(unit, 6), coalesce(p_lot, ''), false);
  if coalesce(p_lot, '') <> '' and not exists(select 1 from records where coll = 'lots' and data->>'p' = o.product_id and data->>'no' = p_lot) then
    insert into records(coll, id, data, u) values ('lots', 'LT' || replace(gen_random_uuid()::text, '-', ''), jsonb_build_object('id', 'LT' || replace(gen_random_uuid()::text, '-', ''), 'p', o.product_id, 'no', p_lot,
      'exp', case when life > 0 then to_char(current_date + life, 'YYYY-MM-DD') else '' end, 'recv', to_char(current_date, 'YYYY-MM-DD'), 'po', o.no, 'branchId', p_branch), (extract(epoch from clock_timestamp()) * 1000)::bigint);
  end if;
  update records set data = jsonb_set(data, '{cost}', to_jsonb(newcost)) where coll = 'products' and id = o.product_id;
  j := mfg_post_journal(p_actor, p_branch, o.no, 'Finished goods received from ' || o.no, jsonb_build_array(
    jsonb_build_object('acc', '1260', 'dr', app), jsonb_build_object('acc', '5500', 'cr', app),
    jsonb_build_object('acc', '1200', 'dr', val), jsonb_build_object('acc', '1260', 'cr', val)));
  if app > 0 then perform mfg_tx(p_order, p_branch, 'applied', null, p_qty, null, null, 0, app, null, j, p_actor, 'Labour and overhead from the bill of materials', '{}'::jsonb); end if;
  tx := mfg_tx(p_order, p_branch, 'receipt', o.product_id, p_qty, p_lot, p_loc, unit, -val, mv->>'id', j, p_actor, nullif(p_over, ''), jsonb_build_object('std_unit', unit, 'avg_cost_after', newcost));
  perform mfg_log(p_actor, p_role, p_branch, 'order.receive', 'order', p_order, jsonb_build_object('qty', p_qty, 'loc', p_loc, 'lot', p_lot, 'value', val, 'over', p_over));
  return jsonb_build_object('tx', tx, 'move', mv->>'id', 'value', val, 'received', got + p_qty, 'wip', mfg_wip(p_order));
end $$;
create or replace function public.mfg_order_complete(p_actor text, p_role text, p_branch text, p_order text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; open_ops text; got numeric;
begin
  select * into o from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  if o.status not in ('released','in_progress') then raise exception 'MFG_STATE: only an open order can be completed (this one is %)', o.status; end if;
  select string_agg(name, ', ') into open_ops from mfg_order_op where order_id = p_order and status in ('pending','in_progress');
  if open_ops is not null then raise exception 'MFG_OPEN_OPERATIONS: these operations are not finished: %', open_ops; end if;
  select coalesce(sum(qty), 0) into got from mfg_order_tx where order_id = p_order and kind = 'receipt';
  if got <= 0 then raise exception 'MFG_STATE: no finished goods have been received, so the order cannot be completed'; end if;
  update mfg_order set status = 'completed', completed_at = now() where id = p_order;
  perform mfg_log(p_actor, p_role, p_branch, 'order.complete', 'order', p_order, jsonb_build_object('received', got));
  return mfg_order_json(p_order);
end $$;
create or replace function public.mfg_order_close(p_actor text, p_role text, p_branch text, p_order text, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; w numeric; j text; sm jsonb; out_mat numeric; got numeric; absorbed numeric; actual numeric;
begin
  select * into o from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  if o.status <> 'completed' then raise exception 'MFG_STATE: only a completed order can be closed (this one is %). Complete it first', o.status; end if;
  if exists(select 1 from mfg_order_op where order_id = p_order and status in ('pending','in_progress')) then raise exception 'MFG_OPEN_OPERATIONS: the order still has open operations'; end if;
  w := mfg_wip(p_order);
  if w <> 0 then
    j := mfg_post_journal(p_actor, p_branch, o.no, 'Production variance on closing ' || o.no,
      case when w > 0 then jsonb_build_array(jsonb_build_object('acc', '5120', 'dr', w), jsonb_build_object('acc', '1260', 'cr', w))
           else jsonb_build_array(jsonb_build_object('acc', '1260', 'dr', -w), jsonb_build_object('acc', '5120', 'cr', -w)) end);
    perform mfg_tx(p_order, p_branch, 'variance', null, 0, null, null, 0, -w, null, j, p_actor, nullif(p_note, ''), jsonb_build_object('wip_before', w));
  end if;
  select coalesce(sum(qty), 0), coalesce(-sum(amount), 0) into got, absorbed from mfg_order_tx where order_id = p_order and kind = 'receipt';
  select coalesce(sum(amount), 0) into actual from mfg_order_tx where order_id = p_order and kind in ('issue','return','scrap','conversion','subcon','applied');
  sm := jsonb_build_object('received', got, 'absorbed_at_standard', absorbed, 'actual_cost', actual + coalesce(w, 0) * 0, 'variance', w, 'std_total', o.std_total, 'std_unit', o.std_unit,
    'actual_unit', case when got > 0 then round(actual / got, 6) else null end);
  perform set_config('mfg.sys', '1', true);
  update mfg_order set status = 'closed', closed_by = p_actor, closed_at = now(), close_summary = sm where id = p_order;
  perform mfg_log(p_actor, p_role, p_branch, 'order.close', 'order', p_order, sm);
  return mfg_order_json(p_order);
end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
     and p.proname in ('mfg_q_lock','mfg_qc_required','mfg_qc_plan_save','mfg_qc_open','mfg_qc_move','mfg_inspection_decide','mfg_ncr_dispose','mfg_capa_create','mfg_capa_step','mfg_trace','mfg_variance','mfg_variance_report',
       'mfg_maint_plan_save','mfg_maint_open','mfg_maint_done','mfg_maint_due','mfg_incident_create','mfg_incident_close','mfg_control_check','mfg_quality_lists') loop
    execute 'drop function if exists ' || f.sig || ' cascade'; end loop; end $$;
drop table if exists public.mfg_incident, public.mfg_maint_order, public.mfg_maint_plan, public.mfg_capa, public.mfg_ncr, public.mfg_inspection, public.mfg_qc_plan cascade;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('mfg_receive','mfg_order_complete','mfg_order_close') loop
    execute 'revoke execute on function ' || f.sig || ' from public, anon, authenticated'; end loop; end $$;
delete from public.mfg_schema_version where version = 4;
