-- Rollback of WMS migration 010. Restores the 003 receiving and 008 returns functions and removes everything 010 added.
-- WARNING: it drops the pallet, carrier, alert and credit-note tables. Export them first if they hold data you need.
drop trigger if exists wms_pkg_pallet_guard on public.wms_package;
create or replace function public.wms_receive(p_key text, p_actor text, p_role text, p_branch text, p_po text, p_asn text, p_dn text, p_hdr jsonb, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old jsonb; po jsonb; v_set jsonb; v_tol numeric; v_rec text; l jsonb; pl jsonb; pr jsonb; idx int; n numeric; rj numeric; c numeric; v_lot text;
  v_exp text; old_exp text; T numeric; v_val numeric := 0; v_gl jsonb := '[]'::jsonb; v_lines jsonb; v_grn jsonb; v_gid text; v_gno text;
  v_jid text; v_jl jsonb; v_status text; v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint; v_today text := to_char(now(), 'YYYY-MM-DD');
  v_any boolean := false; v_recs jsonb; v_pc numeric; v_seen int[] := '{}'; a wms_asn;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'receive') on conflict (key) do nothing;
  if not found then
    select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if;
    return v_old || jsonb_build_object('replay', true);
  end if;
  select data into po from records where coll = 'po' and id = p_po for update;
  if po is null or coalesce((po->>'del')::boolean,false) then raise exception 'WMS_NO_PO: purchase order % does not exist', p_po; end if;
  if coalesce(po->>'branchId','') <> coalesce(p_branch,'') then raise exception 'WMS_BRANCH: that order belongs to another branch'; end if;
  if po->>'status' not in ('confirmed','partial') then raise exception 'WMS_PO_STATE: order % is % and cannot be received', po->>'no', po->>'status'; end if;
  select data into v_set from records where coll = '_settings' and id = 'main';
  v_tol := greatest(0, coalesce((v_set->>'overRecvPct')::numeric, 0));
  if coalesce((v_set->>'dnRequired')::boolean, false) and btrim(coalesce(p_dn,'')) = '' then raise exception 'WMS_DN_REQUIRED: enter the supplier delivery note number'; end if;
  select id into v_rec from records where coll = 'locations' and branch_id = p_branch and data->>'type' = 'receiving' and not coalesce((data->>'del')::boolean,false) order by id limit 1;
  if v_rec is null then raise exception 'WMS_NO_RECEIVING: there is no RECEIVING BAY location for this branch'; end if;
  if exists (select 1 from records where coll = 'periods' and data->>'status' = 'closed' and v_today between data->>'start' and data->>'end') then
    raise exception 'WMS_PERIOD_CLOSED: the accounting period for today is closed'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'WMS_BAD_LINES: add at least one line'; end if;
  v_lines := po->'lines';
  for l in select * from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(l->'line') <> 'number' then raise exception 'WMS_BAD_LINES: each line needs a line number'; end if;
    idx := (l->>'line')::int;
    if idx = any (v_seen) then raise exception 'WMS_BAD_LINES: line % appears twice', idx; end if;
    v_seen := v_seen || idx;
    pl := v_lines->idx; if pl is null then raise exception 'WMS_BAD_LINES: the order has no line %', idx; end if;
    n := coalesce((l->>'accept')::numeric, 0); rj := coalesce((l->>'reject')::numeric, 0);
    if n < 0 or rj < 0 then raise exception 'WMS_BAD_QTY: quantities cannot be negative'; end if;
    if n + rj <= 0 then continue; end if;
    select data into pr from records where coll = 'products' and id = pl->>'p';
    if pr is null then raise exception 'WMS_NO_PRODUCT: product on line % no longer exists', idx; end if;
    if pr->>'track' = 'serial' or coalesce((pr->>'qc')::boolean, false) then
      raise exception 'WMS_UNSUPPORTED: % is serial-tracked or needs a quality check; receive it in the app for now', pr->>'name'; end if;
    if n > (pl->>'q')::numeric * (1 + v_tol / 100) - coalesce((pl->>'rec')::numeric, 0) + 1e-9 then
      raise exception 'WMS_OVER_RECEIPT: %: at most % more can be received (ordered %, already %, tolerance % percent)', pr->>'name',
        greatest(0, round((pl->>'q')::numeric * (1 + v_tol / 100) - coalesce((pl->>'rec')::numeric, 0), 3)), pl->>'q', coalesce(pl->>'rec','0'), v_tol; end if;
    if rj > 0 and btrim(coalesce(l->>'why','')) = '' then raise exception 'WMS_REASON_REQUIRED: give a reason for the rejected %', pr->>'name'; end if;
    v_any := true;
    c := (pl->>'c')::numeric * (1 - coalesce((pl->>'d')::numeric, 0) / 100);
    v_lot := '';
    if n > 0 then
      if pr->>'track' = 'lot' then
        v_lot := btrim(regexp_replace(coalesce(l->>'lot',''), '[|''"<>&\\\r\n]', '-', 'g'));
        if v_lot = '' then raise exception 'WMS_LOT_REQUIRED: enter a lot number for %', pr->>'name'; end if;
        v_exp := nullif(l->>'expiry','');
        select data->>'exp' into old_exp from records where coll = 'lots' and data->>'p' = pl->>'p' and data->>'no' = v_lot limit 1;
        if found and v_exp is not null and coalesce(old_exp,'') <> '' and old_exp <> v_exp then
          raise exception 'WMS_LOT_CONFLICT: lot % already exists with expiry %', v_lot, old_exp; end if;
        if exists (select 1 from records where coll = 'recalls' and not coalesce((data->>'del')::boolean,false) and data->>'status' = 'open' and data->>'p' = pl->>'p'
            and (jsonb_array_length(coalesce(data->'lots','[]'::jsonb)) = 0 or (data->'lots') ? v_lot)) then
          raise exception 'WMS_RECALL: % lot % is under an open recall and cannot be received', pr->>'name', v_lot; end if;
        if not found then
          insert into records(coll, id, data, u) values ('lots', 'LT' || replace(gen_random_uuid()::text,'-',''),
            jsonb_build_object('id','LT' || replace(gen_random_uuid()::text,'-',''), 'p', pl->>'p', 'no', v_lot, 'exp', coalesce(v_exp,''), 'recv', v_today, 'po', po->>'no', 'u', v_now, 'branchId', p_branch), v_now);
        end if;
      else
        if exists (select 1 from records where coll = 'recalls' and not coalesce((data->>'del')::boolean,false) and data->>'status' = 'open' and data->>'p' = pl->>'p'
            and jsonb_array_length(coalesce(data->'lots','[]'::jsonb)) = 0) then
          raise exception 'WMS_RECALL: % is under an open recall and cannot be received', pr->>'name'; end if;
      end if;
      perform wms_post_move(null, p_actor, p_role, p_branch, pl->>'p', v_rec, n, 'receipt', po->>'no', c, v_lot, false);
      select coalesce(sum((data->>'q')::numeric), 0) into T from records where coll = 'moves' and data->>'p' = pl->>'p';
      T := greatest(T - n, 0);                                           -- stock before this receipt, same as the app: max(totalQty, 0)
      v_pc := round((T * coalesce((pr->>'cost')::numeric, 0) + n * c) / (T + n), 2);
      update records set data = data || jsonb_build_object('cost', v_pc, 'u', v_now), u = v_now where coll = 'products' and id = pl->>'p';
      v_val := v_val + n * c;
    end if;
    v_gl := v_gl || jsonb_build_array(jsonb_build_object('p', pl->>'p', 'ord', (pl->>'q')::numeric, 'prev', coalesce((pl->>'rec')::numeric,0), 'acc', n, 'rej', rj,
      'why', case when rj > 0 then l->>'why' else '' end, 'cost', c, 'lot', v_lot));
    v_recs := coalesce(pl->'recLots','[]'::jsonb);
    if n > 0 then v_recs := v_recs || jsonb_build_array(jsonb_build_object('lot', v_lot, 'q', n)); end if;
    v_lines := jsonb_set(v_lines, array[idx::text], pl || jsonb_build_object('rec', coalesce((pl->>'rec')::numeric,0) + n, 'recLots', v_recs));
  end loop;
  if not v_any then raise exception 'WMS_BAD_LINES: enter a received or rejected quantity'; end if;
  v_status := case when not exists (select 1 from jsonb_array_elements(v_lines) x where (x->>'rec')::numeric < (x->>'q')::numeric) then 'received' else 'partial' end;
  po := po || jsonb_build_object('lines', v_lines, 'status', v_status, 'u', v_now);
  update records set data = po, u = v_now where coll = 'po' and id = p_po;
  if round(v_val, 2) > 0 then
    v_jid := 'J' || replace(gen_random_uuid()::text, '-', '');
    v_jl := jsonb_build_array(jsonb_build_object('acc','1200','dr', round(v_val,2), 'cr', 0), jsonb_build_object('acc','2110','dr', 0, 'cr', round(v_val,2)));
    insert into records(coll, id, data, u) values ('journals', v_jid, jsonb_build_object('id', v_jid, 'no', 'JE-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('JE|' || p_branch)::text, 4, '0'),
      'date', v_today, 't', v_now, 'branchId', p_branch, 'ref', 'Receipt ' || (po->>'no'), 'memo', 'Goods received', 'lines', v_jl, 'by', p_actor, 'src', 'wms'), v_now);
  end if;
  v_gid := 'GRN' || replace(gen_random_uuid()::text, '-', '');
  v_gno := 'GRN-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('GRN|' || p_branch)::text, 4, '0');
  v_grn := jsonb_build_object('id', v_gid, 'no', v_gno, 'poId', p_po, 'po', po->>'no', 'vendorId', po->>'vendorId', 'branchId', p_branch, 'date', v_today, 't', v_now,
    'by', p_actor, 'lines', v_gl, 'u', v_now, 'dn', btrim(coalesce(p_dn,'')), 'driver', left(coalesce(p_hdr->>'driver',''), 60), 'vehicle', left(coalesce(p_hdr->>'vehicle',''), 30),
    'note', left(coalesce(p_hdr->>'note',''), 200), 'asn', p_asn, 'src', 'wms');
  insert into records(coll, id, data, u) values ('grns', v_gid, v_grn, v_now);
  if p_asn is not null then
    select * into a from wms_asn where id = p_asn for update;
    if a.id is null or a.branch_id <> p_branch or a.po_id <> p_po then raise exception 'WMS_ASN_MISMATCH: that notice does not belong to this order'; end if;
    update wms_asn_line al set received = least(al.qty, al.received + coalesce((select (x->>'accept')::numeric from jsonb_array_elements(p_lines) x where (x->>'line')::int = al.line_idx), 0)) where al.asn_id = p_asn;
    update wms_asn set status = case when not exists (select 1 from wms_asn_line where asn_id = p_asn and received < qty) then 'closed' else 'receiving' end, updated_at = now() where id = p_asn;
  end if;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail)
    values (p_actor, p_role, p_branch, 'receive', 'grn', v_gid, jsonb_build_object('po', po->>'no', 'grn', v_gno, 'value', round(v_val,2), 'status', v_status, 'asn', p_asn));
  v_old := jsonb_build_object('grn', v_grn, 'po_status', v_status, 'value', round(v_val, 2), 'replay', false);
  update wms_idempotency set result = v_old where key = p_key;
  return v_old;
end $$;
create or replace function public.wms_return_receive(p_key text, p_actor text, p_role text, p_branch text, p_do text, p_product text, p_lot text, p_qty numeric, p_reason text, p_disp text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; d jsonb; v_ord numeric; v_back numeric; v_loc text; v_cost numeric; v_no text; v_id text; v_res jsonb; v_type text;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'return') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  if p_qty is null or p_qty <= 0 then raise exception 'WMS_BAD_QTY: the returned quantity must be above zero'; end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'WMS_REASON_REQUIRED: say why the goods came back'; end if;
  if p_disp not in ('restock','quarantine','damaged') then raise exception 'WMS_BAD_TARGET: choose restock, quarantine or damaged'; end if;
  if p_do is not null then
    select data into d from records where coll = 'dos' and id = p_do;
    if d is null or coalesce(d->>'branchId','') <> p_branch then raise exception 'WMS_NO_DO: delivery order does not exist'; end if;
    if d->>'status' not in ('loaded','delivered') then raise exception 'WMS_DO_STATE: order % has not left the warehouse yet', d->>'no'; end if;
    select coalesce(sum((x->>'q')::numeric), 0) into v_ord from jsonb_array_elements(coalesce(d->'lines','[]'::jsonb)) x where x->>'p' = p_product;
    if v_ord = 0 then raise exception 'WMS_NOT_FOUND: that product is not on order %', d->>'no'; end if;
    select coalesce(sum(qty), 0) into v_back from wms_return where do_id = p_do and product = p_product;
    if v_back + p_qty > v_ord then raise exception 'WMS_OVER_RETURN: order % had %, % already returned, cannot take % more', d->>'no', v_ord, v_back, p_qty; end if;
  end if;
  v_type := case p_disp when 'restock' then 'receiving' when 'quarantine' then 'quarantine' else 'damaged' end;
  v_loc := wms_sys_loc(p_branch, v_type);
  if v_loc is null then raise exception 'WMS_NO_LOCATION: this branch has no % location. Create one first', v_type; end if;
  select coalesce((data->>'cost')::numeric, 0) into v_cost from records where coll = 'products' and id = p_product;
  v_no := 'RET-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('RET|' || p_branch)::text, 4, '0'); v_id := 'RT' || replace(gen_random_uuid()::text, '-', '');
  perform wms_post_move(null, p_actor, p_role, p_branch, p_product, v_loc, p_qty, 'return', v_no, v_cost, coalesce(p_lot,''), false);
  insert into wms_return(id, no, branch_id, do_id, product, lot, qty, reason, disposition, loc, created_by) values (v_id, v_no, p_branch, p_do, p_product, coalesce(p_lot,''), p_qty, p_reason, p_disp, v_loc, p_actor);
  v_res := jsonb_build_object('return', v_no, 'qty', p_qty, 'disposition', p_disp, 'loc', v_loc, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'return', 'return', v_id, v_res || jsonb_build_object('reason', p_reason, 'do', p_do));
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;
drop function if exists public.wms_credit_draft(text,text), public.wms_credit_decide(text,text,text,text,text,text,text), public.wms_inspect_decide(text,text,text,text,text,numeric,text,text),
  public.wms_pallet_receive(text,text,jsonb), public.wms_shipment_add_pallet(text,text,text,text,text), public.wms_shipment_remove_pallet(text,text,text,text,text),
  public.wms_pallet_json(text), public.wms_pallet_create(text,text,text), public.wms_pallet_add(text,text,text,text,text), public.wms_pallet_remove(text,text,text,text,text),
  public.wms_pallet_close(text,text,text,text,numeric), public.wms_pallet_cancel(text,text,text,text), public.wms_pkg_pallet_guard(), public.wms_sscc_next(text), public.wms_sscc_valid(text), public.wms_sscc_check(text),
  public.wms_carrier_save(text,text,text,text,text,boolean), public.wms_tracking_link(text), public.wms_shipment_track(text,text,text,text,text,text),
  public.wms_alert_rule_save(text,text,text,text,boolean,text), public.wms_alert_collect(text), public.wms_alert_ack(text,text,text,text);
drop table if exists public.wms_credit_note, public.wms_alert, public.wms_alert_rule, public.wms_receipt_pallet, public.wms_pallet_pkg, public.wms_pallet, public.wms_carrier;
alter table public.wms_shipment drop column if exists carrier_code, drop column if exists tracking;
alter table public.wms_return drop column if exists credit_id;
revoke execute on function public.wms_receive(text,text,text,text,text,text,text,jsonb,jsonb), public.wms_return_receive(text,text,text,text,text,text,text,numeric,text,text) from public, anon, authenticated;
delete from public.wms_schema_version where version = 10;
