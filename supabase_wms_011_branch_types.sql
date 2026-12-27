-- WMS migration 011: branch types. Only a Warehouse branch has a receiving bay, zones, bins and put-away.
-- A Shop branch receives straight onto its SHOP FLOOR. A branch is a warehouse when its branches record has kind = 'warehouse'
-- (set in Settings, Branch type). Every other branch is a shop. Run after 001 to 010. Rollback: supabase_wms_011_branch_types_down.sql.
create or replace function public.wms_is_warehouse(p_branch text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from records where coll = 'branches' and id = p_branch and data->>'kind' = 'warehouse') $$;
create or replace function public.wms_recv_loc(p_branch text) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select case when wms_is_warehouse(p_branch) then wms_sys_loc(p_branch, 'receiving')
              else coalesce(wms_sys_loc(p_branch, 'shop'), wms_sys_loc(p_branch, 'receiving')) end $$;

CREATE OR REPLACE FUNCTION public.wms_receive(p_key text, p_actor text, p_role text, p_branch text, p_po text, p_asn text, p_dn text, p_hdr jsonb, p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_old jsonb; po jsonb; v_set jsonb; v_tol numeric; v_rec text; l jsonb; pl jsonb; pr jsonb; idx int; n numeric; rj numeric; c numeric; v_lot text;
  v_exp text; old_exp text; T numeric; v_val numeric := 0; v_gl jsonb := '[]'::jsonb; v_lines jsonb; v_grn jsonb; v_gid text; v_gno text;
  v_jid text; v_jl jsonb; v_status text; v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint; v_today text := to_char(now(), 'YYYY-MM-DD');
  v_any boolean := false; v_recs jsonb; v_pc numeric; v_seen int[] := '{}'; a wms_asn; v_dest text; v_sers text[]; v_s text; v_pal jsonb := '[]'::jsonb; v_qcn text;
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
  v_rec := wms_recv_loc(p_branch);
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
    if n > (pl->>'q')::numeric * (1 + v_tol / 100) - coalesce((pl->>'rec')::numeric, 0) + 1e-9 then
      raise exception 'WMS_OVER_RECEIPT: %: at most % more can be received (ordered %, already %, tolerance % percent)', pr->>'name',
        greatest(0, round((pl->>'q')::numeric * (1 + v_tol / 100) - coalesce((pl->>'rec')::numeric, 0), 3)), pl->>'q', coalesce(pl->>'rec','0'), v_tol; end if;
    if rj > 0 and btrim(coalesce(l->>'why','')) = '' then raise exception 'WMS_REASON_REQUIRED: give a reason for the rejected %', pr->>'name'; end if;
    v_any := true;
    c := (pl->>'c')::numeric * (1 - coalesce((pl->>'d')::numeric, 0) / 100);
    v_lot := '';
    v_sers := null;
    if n > 0 then
      v_dest := v_rec;
      if coalesce((pr->>'qc')::boolean, false) then      -- inspection receiving: goods go to quarantine and wait for a quality decision
        v_dest := wms_sys_loc(p_branch, 'quarantine');
        if v_dest is null then raise exception 'WMS_NO_LOCATION: this branch has no quarantine location. Create one first'; end if;
      end if;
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
      elsif pr->>'track' = 'serial' then
        if n <> trunc(n) then raise exception 'WMS_BAD_QTY: serial-tracked items must be whole numbers: %', pr->>'name'; end if;
        if jsonb_typeof(l->'serials') is distinct from 'array' or jsonb_array_length(l->'serials') <> n::int then
          raise exception 'WMS_SERIAL_COUNT: % needs exactly % serial numbers', pr->>'name', n::int; end if;
        select array_agg(btrim(regexp_replace(t.x, '[|''"<>&\\\r\n]', '-', 'g')) order by t.o) into v_sers from jsonb_array_elements_text(l->'serials') with ordinality as t(x, o);
        if exists (select 1 from unnest(v_sers) q where q = '' or length(q) > 40) then raise exception 'WMS_SERIAL_BAD: every serial number must be filled in and at most 40 characters'; end if;
        if (select count(distinct q) from unnest(v_sers) q) <> n::int then raise exception 'WMS_SERIAL_DUPLICATE: a serial number is repeated'; end if;
        select q into v_s from unnest(v_sers) q where exists (select 1 from records where coll = 'lots' and data->>'p' = pl->>'p' and data->>'no' = q) limit 1;
        if v_s is not null then raise exception 'WMS_SERIAL_EXISTS: serial number % already exists for %', v_s, pr->>'name'; end if;
        if exists (select 1 from records where coll = 'recalls' and not coalesce((data->>'del')::boolean,false) and data->>'status' = 'open' and data->>'p' = pl->>'p'
            and (jsonb_array_length(coalesce(data->'lots','[]'::jsonb)) = 0 or (data->'lots') ?| v_sers)) then
          raise exception 'WMS_RECALL: % is under an open recall and cannot be received', pr->>'name'; end if;
        v_exp := nullif(l->>'expiry','');
        foreach v_s in array v_sers loop
          insert into records(coll, id, data, u) values ('lots', 'LT' || replace(gen_random_uuid()::text,'-',''),
            jsonb_build_object('id','LT' || replace(gen_random_uuid()::text,'-',''), 'p', pl->>'p', 'no', v_s, 'exp', coalesce(v_exp,''), 'recv', v_today, 'po', po->>'no', 'u', v_now, 'branchId', p_branch), v_now);
        end loop;
        v_lot := array_to_string(v_sers, ', ');
      else
        if exists (select 1 from records where coll = 'recalls' and not coalesce((data->>'del')::boolean,false) and data->>'status' = 'open' and data->>'p' = pl->>'p'
            and jsonb_array_length(coalesce(data->'lots','[]'::jsonb)) = 0) then
          raise exception 'WMS_RECALL: % is under an open recall and cannot be received', pr->>'name'; end if;
      end if;
      if v_sers is not null then
        foreach v_s in array v_sers loop perform wms_post_move(null, p_actor, p_role, p_branch, pl->>'p', v_dest, 1, 'receipt', po->>'no', c, v_s, false); end loop;
      else
        perform wms_post_move(null, p_actor, p_role, p_branch, pl->>'p', v_dest, n, 'receipt', po->>'no', c, v_lot, false);
      end if;
      select coalesce(sum((data->>'q')::numeric), 0) into T from records where coll = 'moves' and data->>'p' = pl->>'p';
      T := greatest(T - n, 0);
      v_pc := round((T * coalesce((pr->>'cost')::numeric, 0) + n * c) / (T + n), 2);
      update records set data = data || jsonb_build_object('cost', v_pc, 'u', v_now), u = v_now where coll = 'products' and id = pl->>'p';
      v_val := v_val + n * c;
      if coalesce((pr->>'qc')::boolean, false) then      -- one inspection record per lot, or per serial number (same record the app's quality screen uses)
        foreach v_s in array coalesce(v_sers, array[v_lot]) loop
          v_qcn := 'QC-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('QC|' || p_branch)::text, 4, '0');
          insert into records(coll, id, data, u) values ('qcs', 'QC' || replace(gen_random_uuid()::text,'-',''),
            jsonb_build_object('id','QC' || replace(gen_random_uuid()::text,'-',''), 'no', v_qcn, 'branchId', p_branch, 'p', pl->>'p', 'q', case when v_sers is not null then 1 else n end, 'lot', v_s,
              'src', po->>'no', 'vendorId', po->>'vendorId', 'date', v_today, 'status', 'pending', 'cost', c, 'u', v_now, 'recvBy', p_actor, 'via', 'wms'), v_now);
        end loop;
      end if;
      if nullif(btrim(coalesce(l->>'sscc','')), '') is not null then v_pal := v_pal || jsonb_build_array(jsonb_build_object('sscc', btrim(l->>'sscc'), 'p', pl->>'p', 'lot', v_lot, 'q', n)); end if;
    end if;
    v_gl := v_gl || jsonb_build_array(jsonb_build_object('p', pl->>'p', 'ord', (pl->>'q')::numeric, 'prev', coalesce((pl->>'rec')::numeric,0), 'acc', n, 'rej', rj,
      'why', case when rj > 0 then l->>'why' else '' end, 'cost', c, 'lot', v_lot));
    v_recs := coalesce(pl->'recLots','[]'::jsonb);
    if n > 0 then v_recs := v_recs || case when v_sers is not null then (select jsonb_agg(jsonb_build_object('lot', q, 'q', 1)) from unnest(v_sers) q) else jsonb_build_array(jsonb_build_object('lot', v_lot, 'q', n)) end; end if;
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
  perform wms_pallet_receive(p_branch, v_gid, v_pal);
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
end $function$;

CREATE OR REPLACE FUNCTION public.wms_return_receive(p_key text, p_actor text, p_role text, p_branch text, p_do text, p_product text, p_lot text, p_qty numeric, p_reason text, p_disp text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_old jsonb; d jsonb; v_ord numeric; v_back numeric; v_loc text; v_cost numeric; v_no text; v_id text; v_res jsonb; v_type text; v_cn text;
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
  v_loc := case when p_disp = 'restock' then wms_recv_loc(p_branch) else wms_sys_loc(p_branch, v_type) end;
  if v_loc is null then raise exception 'WMS_NO_LOCATION: this branch has no % location. Create one first', v_type; end if;
  select coalesce((data->>'cost')::numeric, 0) into v_cost from records where coll = 'products' and id = p_product;
  v_no := 'RET-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('RET|' || p_branch)::text, 4, '0'); v_id := 'RT' || replace(gen_random_uuid()::text, '-', '');
  perform wms_post_move(null, p_actor, p_role, p_branch, p_product, v_loc, p_qty, 'return', v_no, v_cost, coalesce(p_lot,''), false);
  insert into wms_return(id, no, branch_id, do_id, product, lot, qty, reason, disposition, loc, created_by) values (v_id, v_no, p_branch, p_do, p_product, coalesce(p_lot,''), p_qty, p_reason, p_disp, v_loc, p_actor);
  if p_do is not null then v_cn := wms_credit_draft(v_id, p_actor); update wms_return set credit_id = v_cn where id = v_id; end if;
  v_res := jsonb_build_object('return', v_no, 'qty', p_qty, 'disposition', p_disp, 'loc', v_loc, 'credit_note', (select no from wms_credit_note where id = v_cn), 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'return', 'return', v_id, v_res || jsonb_build_object('reason', p_reason, 'do', p_do));
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $function$;

CREATE OR REPLACE FUNCTION public.wms_inspect_decide(p_key text, p_actor text, p_role text, p_branch text, p_qc text, p_accept numeric, p_reason text, p_disp text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_old jsonb; q jsonb; v_q text; v_rec text; v_rej numeric; v_cost numeric; v_ncr text; v_nno text; v_jid text; v_res jsonb; v_c numeric;
  v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint; v_today text := to_char(now(), 'YYYY-MM-DD');
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'inspect') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  select data into q from records where coll = 'qcs' and id = p_qc for update;
  if q is null or coalesce(q->>'branchId','') <> p_branch then raise exception 'WMS_NOT_FOUND: that inspection does not exist'; end if;
  if q->>'status' <> 'pending' then raise exception 'WMS_QC_STATE: inspection % is already decided', q->>'no'; end if;
  if p_accept is null or p_accept < 0 or p_accept > (q->>'q')::numeric then raise exception 'WMS_BAD_QTY: the accepted quantity must be between 0 and %', q->>'q'; end if;
  v_rej := (q->>'q')::numeric - p_accept;
  if v_rej > 0 and length(trim(coalesce(p_reason,''))) < 3 then raise exception 'WMS_REASON_REQUIRED: write the reason for rejecting %', v_rej; end if;
  if p_disp not in ('hold','scrap') then raise exception 'WMS_BAD_TARGET: choose hold or scrap for rejected goods'; end if;
  v_q := wms_sys_loc(p_branch, 'quarantine'); v_rec := wms_recv_loc(p_branch);
  if v_q is null or v_rec is null then raise exception 'WMS_NO_LOCATION: the branch needs a quarantine and a receiving location'; end if;
  if v_rej > 0 and p_disp = 'scrap' and exists (select 1 from records where coll = 'periods' and data->>'status' = 'closed' and v_today between data->>'start' and data->>'end') then
    raise exception 'WMS_PERIOD_CLOSED: the accounting period for today is closed'; end if;
  select coalesce((data->>'cost')::numeric, 0) into v_cost from records where coll = 'products' and id = q->>'p';
  if p_accept > 0 then
    perform wms_post_move(null, p_actor, p_role, p_branch, q->>'p', v_q, -p_accept, 'transfer', q->>'no', v_cost, coalesce(q->>'lot',''), false);
    perform wms_post_move(null, p_actor, p_role, p_branch, q->>'p', v_rec, p_accept, 'transfer', q->>'no', v_cost, coalesce(q->>'lot',''), false);
  end if;
  if v_rej > 0 then
    v_ncr := 'NC' || replace(gen_random_uuid()::text, '-', ''); v_nno := 'NCR-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('NCR|' || p_branch)::text, 4, '0');
    insert into records(coll, id, data, u) values ('ncrs', v_ncr, jsonb_build_object('id', v_ncr, 'no', v_nno, 'branchId', p_branch, 'qc', p_qc, 'p', q->>'p', 'q', v_rej, 'lot', coalesce(q->>'lot',''),
      'vendorId', q->>'vendorId', 'src', q->>'src', 'reason', p_reason, 'status', 'open', 'cause', '', 'corrective', '', 'preventive', '', 'date', v_today, 'by', p_actor, 'u', v_now, 'via', 'wms'), v_now);
    if p_disp = 'scrap' then
      v_c := round(v_rej * v_cost, 2);
      perform wms_post_move(null, p_actor, p_role, p_branch, q->>'p', v_q, -v_rej, 'adjust', v_nno, v_cost, coalesce(q->>'lot',''), false);
      if v_c > 0 then
        v_jid := 'J' || replace(gen_random_uuid()::text, '-', '');
        insert into records(coll, id, data, u) values ('journals', v_jid, jsonb_build_object('id', v_jid, 'no', 'JE-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('JE|' || p_branch)::text, 4, '0'),
          'date', v_today, 't', v_now, 'branchId', p_branch, 'ref', 'Scrap ' || v_nno, 'memo', 'Failed inspection', 'lines',
          jsonb_build_array(jsonb_build_object('acc','5100','dr', v_c, 'cr', 0), jsonb_build_object('acc','1200','dr', 0, 'cr', v_c)), 'by', p_actor, 'src', 'wms'), v_now);
      end if;
      update records set data = data || jsonb_build_object('disposition', 'scrap', 'u', v_now), u = v_now where coll = 'ncrs' and id = v_ncr;
    end if;
  end if;
  update records set data = data || jsonb_build_object('status', 'done', 'accepted', p_accept, 'rejected', v_rej, 'reason', coalesce(p_reason,''), 'ncr', coalesce(v_ncr,''), 'by', p_actor, 'decidedOn', v_today, 'u', v_now), u = v_now
    where coll = 'qcs' and id = p_qc;
  v_res := jsonb_build_object('inspection', q->>'no', 'accepted', p_accept, 'rejected', v_rej, 'ncr', v_nno, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'inspect', 'qc', p_qc, v_res || jsonb_build_object('reason', p_reason, 'disp', p_disp));
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $function$;

CREATE OR REPLACE FUNCTION public.wms_putaway(p_key text, p_actor text, p_role text, p_branch text, p_product text, p_lot text, p_qty numeric, p_from text, p_to text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_old jsonb; v_have numeric; v_free numeric; v_from text := p_from; v_cost numeric; a jsonb; b jsonb; v_res jsonb; v_type text;
begin
  if not wms_is_warehouse(p_branch) then raise exception 'WMS_NOT_WAREHOUSE: this branch is a shop. Put-away, zones and the receiving bay belong to the warehouse; stock goes straight to the shop floor.'; end if;
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'putaway') on conflict (key) do nothing;
  if not found then
    select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if;
    return v_old || jsonb_build_object('replay', true);
  end if;
  if p_qty is null or p_qty <= 0 then raise exception 'WMS_BAD_QTY: quantity must be above zero'; end if;
  if v_from is null then
    select id into v_from from records where coll = 'locations' and branch_id = p_branch and data->>'type' = 'receiving' and not coalesce((data->>'del')::boolean,false) order by id limit 1;
    if v_from is null then raise exception 'WMS_NO_RECEIVING: there is no RECEIVING BAY location for this branch'; end if;
  end if;
  select coalesce(sum((data->>'q')::numeric), 0) into v_have from records where coll = 'moves' and data->>'p' = p_product and data->>'loc' = v_from and coalesce(data->>'lot','') = coalesce(p_lot,'');
  select v_have - coalesce((select sum(r.qty) from wms_reservation r join records d on d.coll = 'dos' and d.id = r.do_id and d.data->>'status' = 'draft' where r.status = 'active' and r.product = p_product and r.loc = v_from and r.lot = coalesce(p_lot,'')), 0)
              - coalesce((select sum(t.qty) from wms_repl_task t where t.status = 'open' and t.product = p_product and t.from_loc = v_from and t.lot = coalesce(p_lot,'')), 0) into v_free;
  if p_qty > v_free and v_have >= p_qty then raise exception 'WMS_HELD: % of this stock is held for orders or replenishment; only % can be moved', v_have - v_free, greatest(v_free, 0); end if;
  select data->>'type' into v_type from records where coll = 'locations' and id = p_to;
  if v_type in ('receiving','dispatch','issuing','quarantine','shop') then raise exception 'WMS_BAD_TARGET: put-away goes to a storage bin, not %', v_type; end if;
  if v_from = p_to then raise exception 'WMS_SAME_LOCATION: choose a different destination'; end if;
  select coalesce((data->>'cost')::numeric, 0) into v_cost from records where coll = 'products' and id = p_product;
  a := wms_post_move(null, p_actor, p_role, p_branch, p_product, v_from, -p_qty, 'transfer', 'putaway', v_cost, coalesce(p_lot,''), false);
  b := wms_post_move(null, p_actor, p_role, p_branch, p_product, p_to, p_qty, 'transfer', 'putaway', v_cost, coalesce(p_lot,''), false);
  v_res := jsonb_build_object('out', a->>'id', 'in', b->>'id', 'from', v_from, 'to', p_to, 'qty', p_qty, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'putaway', 'move', b->>'id', v_res || jsonb_build_object('p', p_product, 'lot', p_lot));
  update wms_idempotency set result = v_res where key = p_key;
  return v_res;
end $function$;

CREATE OR REPLACE FUNCTION public.wms_putaway_suggest(p_branch text, p_product text, p_qty numeric DEFAULT 1)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare pr jsonb; r record; v text;
begin
  if not wms_is_warehouse(p_branch) then return null; end if;
  select data into pr from records where coll = 'products' and id = p_product;
  for r in select data from records where coll = 'putrules' and branch_id = p_branch and coalesce((data->>'active')::boolean, true) and not coalesce((data->>'del')::boolean,false)
      and ((data->>'kind' = 'product' and data->>'ref' = p_product) or (data->>'kind' = 'category' and lower(data->>'ref') = lower(coalesce(pr->>'category',''))))
      order by (data->>'kind' <> 'product'), coalesce((data->>'prio')::numeric, 0) loop
    if exists (select 1 from records l where l.coll = 'locations' and l.id = r.data->>'locId' and l.branch_id = p_branch and
         not coalesce((l.data->>'del')::boolean,false) and coalesce(l.data->>'status','active') = 'active' and l.data->>'type' not in ('zone','aisle','rack','shelf'))
       and (coalesce((r.data->>'cap')::numeric, 0) = 0 or (select coalesce(sum((m.data->>'q')::numeric),0) from records m where m.coll = 'moves' and m.data->>'p' = p_product and m.data->>'loc' = r.data->>'locId') < (r.data->>'cap')::numeric)
       and wms_has_room(r.data->>'locId', p_qty) then return r.data->>'locId'; end if;
  end loop;
  select l.id into v from records l join (select data->>'loc' loc, sum((data->>'q')::numeric) q from records where coll = 'moves' and data->>'p' = p_product group by 1 having sum((data->>'q')::numeric) > 0) s on s.loc = l.id
    where l.coll = 'locations' and l.branch_id = p_branch and l.data->>'type' in ('bin','storage') and not coalesce((l.data->>'del')::boolean,false)
      and coalesce(l.data->>'status','active') = 'active' and wms_has_room(l.id, p_qty) order by s.q desc, l.data->>'name' limit 1;
  if v is not null then return v; end if;
  select l.id into v from records l where l.coll = 'locations' and l.branch_id = p_branch and l.data->>'type' in ('bin','storage') and not coalesce((l.data->>'del')::boolean,false)
    and coalesce(l.data->>'status','active') = 'active' and wms_has_room(l.id, p_qty)
    and not exists (select 1 from records m where m.coll = 'moves' and m.data->>'loc' = l.id group by m.data->>'p', coalesce(m.data->>'lot','') having sum((m.data->>'q')::numeric) > 0)
    order by l.data->>'name' limit 1;
  return v;
end $function$;

CREATE OR REPLACE FUNCTION public.wms_location_save(p_actor text, p_role text, p_branch text, p_id text, p_data jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
  if v_old is null and v_type in ('zone','aisle','rack','shelf','bin','storage','receiving') and not wms_is_warehouse(p_branch) then raise exception 'WMS_NOT_WAREHOUSE: this branch is a shop. Put-away, zones and the receiving bay belong to the warehouse; stock goes straight to the shop floor.'; end if;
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
end $function$;

CREATE OR REPLACE FUNCTION public.wms_quality_decide(p_key text, p_actor text, p_role text, p_branch text, p_product text, p_lot text, p_qty numeric, p_decision text, p_to text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_old jsonb; v_q text; v_cost numeric; v_no text; v_res jsonb; v_t text;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'qdecide') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  if p_qty is null or p_qty <= 0 then raise exception 'WMS_BAD_QTY: quantity must be above zero'; end if;
  if p_decision not in ('release','scrap','supplier') then raise exception 'WMS_BAD_TARGET: choose release, scrap or supplier'; end if;
  if p_decision <> 'release' and length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'WMS_REASON_REQUIRED: give a reason'; end if;
  v_q := wms_sys_loc(p_branch, 'quarantine'); if v_q is null then raise exception 'WMS_NO_LOCATION: this branch has no quarantine location'; end if;
  select coalesce((data->>'cost')::numeric, 0) into v_cost from records where coll = 'products' and id = p_product;
  v_no := 'QD-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('QD|' || p_branch)::text, 4, '0');
  if p_decision = 'release' then
    select data->>'type' into v_t from records where coll = 'locations' and id = p_to and branch_id = p_branch;
    if v_t is null then raise exception 'WMS_NO_LOCATION: choose the bin to release the stock into'; end if;
    if v_t not in ('bin','storage','receiving','shop') then raise exception 'WMS_BAD_TARGET: release goes to a bin, the receiving bay or the shop floor, not %', v_t; end if;
    perform wms_post_move(null, p_actor, p_role, p_branch, p_product, v_q, -p_qty, 'transfer', v_no, v_cost, coalesce(p_lot,''), false);
    perform wms_post_move(null, p_actor, p_role, p_branch, p_product, p_to, p_qty, 'transfer', v_no, v_cost, coalesce(p_lot,''), false);
  else
    perform wms_post_move(null, p_actor, p_role, p_branch, p_product, v_q, -p_qty, case p_decision when 'scrap' then 'adjust' else 'vreturn' end, v_no, v_cost, coalesce(p_lot,''), false);
  end if;
  v_res := jsonb_build_object('decision', v_no, 'kind', p_decision, 'qty', p_qty, 'value', p_qty * v_cost, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'quality_decide', 'product', p_product, v_res || jsonb_build_object('reason', p_reason, 'to', p_to, 'lot', p_lot));
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $function$;

CREATE OR REPLACE FUNCTION public.wms_agent_run(p_actor text, p_role text, p_branch text, p_agent text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare ag text; lvl text; thr numeric; out jsonb := '{}'::jsonb; n int; r record; actor text; v_gen jsonb; v_seen text[];
begin
  perform pg_advisory_xact_lock(hashtextextended('wms_agents|' || p_branch, 0));
  foreach ag in array array['replenish','shortage','expiry','putaway','xdock','count','anomaly'] loop
    if p_agent is not null and p_agent <> ag then continue; end if;
    lvl := wms_agent_level(p_branch, ag); select coalesce((select threshold from wms_agent_setting where branch_id = p_branch and agent = ag), 50000) into thr;
    if lvl = 'off' then continue; end if;
    n := 0; v_seen := '{}'; actor := 'agent:' || ag;

    if ag = 'replenish' then
      for r in select ru.id, ru.product, ru.loc, ru.min_qty, ru.max_qty, p.data->>'name' as pname, l.data->>'name' as lname,
          coalesce((select sum((m.data->>'q')::numeric) from records m where m.coll = 'moves' and m.data->>'p' = ru.product and m.data->>'loc' = ru.loc), 0) as have,
          coalesce((select sum(t.qty) from wms_repl_task t where t.rule_id = ru.id and t.status = 'open'), 0) as inflow
        from wms_repl_rule ru left join records p on p.coll = 'products' and p.id = ru.product left join records l on l.coll = 'locations' and l.id = ru.loc where ru.branch_id = p_branch and ru.active loop
        if r.have + r.inflow < r.min_qty then
          v_seen := v_seen || ('rep|' || r.id); n := n + wms_find(p_branch, ag, 'rep|' || r.id, 'medium', r.pname || ' is low in ' || r.lname, jsonb_build_object('product', r.product, 'loc', r.loc, 'have', r.have, 'min', r.min_qty, 'max', r.max_qty), jsonb_build_object('kind', 'replen'));
        end if;
      end loop;
    elsif ag = 'shortage' then
      for r in select d.id, d.data->>'no' as no, x.p as product, sum(x.q) as need, p.data->>'name' as pname from records d,
          lateral (select e->>'p' as p, (e->>'q')::numeric as q from jsonb_array_elements(coalesce(d.data->'lines','[]'::jsonb)) e) x left join records p on p.coll = 'products' and p.id = x.p
        where d.coll = 'dos' and d.branch_id = p_branch and d.data->>'status' = 'draft' and not coalesce((d.data->>'del')::boolean, false) group by d.id, d.data->>'no', x.p, p.data->>'name' loop
        declare v_free numeric; v_mine numeric; begin
          select coalesce(sum(f.free), 0) into v_free from wms_free_t(p_branch, r.product, array['bin','storage','receiving']) f;
          select coalesce(sum(qty), 0) into v_mine from wms_reservation where do_id = r.id and product = r.product and status = 'active';
          if r.need - v_mine > v_free then
            v_seen := v_seen || ('sh|' || r.id || '|' || r.product);
            n := n + wms_find(p_branch, ag, 'sh|' || r.id || '|' || r.product, 'high', 'Order ' || r.no || ' cannot be filled: ' || r.pname, jsonb_build_object('do', r.id, 'no', r.no, 'product', r.product, 'need', r.need - v_mine, 'free', v_free), null);
          end if;
        end;
      end loop;
    elsif ag = 'expiry' then
      for r in select m.data->>'p' as product, m.data->>'loc' as loc, coalesce(m.data->>'lot','') as lot, sum((m.data->>'q')::numeric) as q, lt.data->>'exp' as exp, p.data->>'name' as pname, l.data->>'name' as lname
        from records m join records l on l.coll = 'locations' and l.id = m.data->>'loc' and l.branch_id = p_branch and l.data->>'type' in ('bin','storage')
          join records lt on lt.coll = 'lots' and lt.data->>'p' = m.data->>'p' and lt.data->>'no' = coalesce(m.data->>'lot','') and coalesce(lt.data->>'exp','') <> ''
          left join records p on p.coll = 'products' and p.id = m.data->>'p'
        where m.coll = 'moves' and lt.data->>'exp' <= to_char(now() + interval '30 days', 'YYYY-MM-DD') group by 1, 2, 3, 5, 6, 7 having sum((m.data->>'q')::numeric) > 0 loop
        v_seen := v_seen || ('ex|' || r.product || '|' || r.lot || '|' || r.loc);
        n := n + wms_find(p_branch, ag, 'ex|' || r.product || '|' || r.lot || '|' || r.loc, case when r.exp < to_char(now(), 'YYYY-MM-DD') then 'high' else 'medium' end,
          r.pname || ' lot ' || r.lot || (case when r.exp < to_char(now(), 'YYYY-MM-DD') then ' has expired' else ' expires ' || r.exp end) || ' in ' || r.lname,
          jsonb_build_object('product', r.product, 'lot', r.lot, 'loc', r.loc, 'qty', r.q, 'exp', r.exp), jsonb_build_object('kind', 'hold', 'product', r.product, 'lot', r.lot, 'from', r.loc, 'qty', r.q, 'reason', 'Expiry ' || r.exp));
      end loop;
    elsif ag = 'putaway' then
      for r in select m.data->>'p' as product, p.data->>'name' as pname, min((m.data->>'t')::bigint) as since from records m join records l on l.coll = 'locations' and l.id = m.data->>'loc' and l.branch_id = p_branch and l.data->>'type' = 'receiving' and wms_is_warehouse(p_branch)
          left join records p on p.coll = 'products' and p.id = m.data->>'p' where m.coll = 'moves' and m.data->>'type' in ('receipt','return') and (m.data->>'q')::numeric > 0
            and (m.data->>'t')::bigint < (extract(epoch from now() - interval '24 hours') * 1000)::bigint group by 1, 2 loop
        declare v_q numeric; begin
          select coalesce(sum(f.free), 0) into v_q from wms_free_t(p_branch, r.product, array['receiving']) f;
          if v_q > 0 then v_seen := v_seen || ('pa|' || r.product); n := n + wms_find(p_branch, ag, 'pa|' || r.product, 'medium', r.pname || ': ' || v_q || ' waiting in the receiving bay for over a day', jsonb_build_object('product', r.product, 'qty', v_q), null); end if;
        end;
      end loop;
    elsif ag = 'xdock' then
      for r in select (x->>'do') as d, (x->>'product') as product, (x->>'qty')::numeric as q, x->>'do_no' as no, x->>'pname' as pname from jsonb_array_elements(wms_xdock_plan(p_branch)) x loop
        v_seen := v_seen || ('xd|' || r.d || '|' || r.product);
        n := n + wms_find(p_branch, ag, 'xd|' || r.d || '|' || r.product, 'info', r.pname || ' in the receiving bay can go straight to order ' || r.no, jsonb_build_object('do', r.d, 'product', r.product, 'qty', r.q), jsonb_build_object('kind', 'xdock', 'do', r.d, 'product', r.product));
      end loop;
    elsif ag = 'count' then
      for r in select g.loc, g.lname, g.val, (select max(c.posted_at) from wms_count c where c.status = 'posted' and g.loc = any (c.locs)) as last from (
          select m.data->>'loc' as loc, l.data->>'name' as lname, sum((m.data->>'q')::numeric * coalesce((p.data->>'cost')::numeric, 0)) as val
          from records m join records l on l.coll = 'locations' and l.id = m.data->>'loc' and l.branch_id = p_branch and l.data->>'type' in ('bin','storage') left join records p on p.coll = 'products' and p.id = m.data->>'p'
          where m.coll = 'moves' and not exists (select 1 from wms_count c where c.status in ('open','review') and (m.data->>'loc') = any (c.locs)) group by 1, 2
          having sum((m.data->>'q')::numeric) > 0) g order by g.val desc limit 40 loop
        if r.last is null or r.last < now() - interval '90 days' then
          if n >= 10 then exit; end if;
          v_seen := v_seen || ('ct|' || r.loc);
          n := n + wms_find(p_branch, ag, 'ct|' || r.loc, 'info', 'Bin ' || r.lname || ' ' || (case when r.last is null then 'has never been counted' else 'was last counted over 90 days ago' end), jsonb_build_object('loc', r.loc, 'value', r.val, 'last', r.last), jsonb_build_object('kind', 'count', 'locs', jsonb_build_array(r.loc)));
        end if;
      end loop;
    elsif ag = 'anomaly' then
      for r in select m.id, m.data->>'ref' as ref, m.data->>'by' as who, m.data->>'p' as product, (m.data->>'q')::numeric as q, abs((m.data->>'q')::numeric * coalesce((m.data->>'cost')::numeric, 0)) as val, p.data->>'name' as pname
        from records m left join records p on p.coll = 'products' and p.id = m.data->>'p' where m.coll = 'moves' and m.branch_id = p_branch and m.data->>'type' = 'adjust'
          and (m.data->>'t')::bigint > (extract(epoch from now() - interval '7 days') * 1000)::bigint and abs((m.data->>'q')::numeric * coalesce((m.data->>'cost')::numeric, 0)) >= thr loop
        v_seen := v_seen || ('an|' || r.id);
        n := n + wms_find(p_branch, ag, 'an|' || r.id, 'high', 'Large stock adjustment: ' || r.pname || ' (' || r.q || ', value ' || round(r.val) || ')', jsonb_build_object('move', r.id, 'ref', r.ref, 'by', r.who, 'value', r.val), null);
      end loop;
      for r in select m.data->>'p' as product, p.data->>'name' as pname, sum((m.data->>'q')::numeric) as q from records m join records l on l.coll = 'locations' and l.id = m.data->>'loc' and l.branch_id = p_branch and l.data->>'type' = 'quarantine'
          left join records p on p.coll = 'products' and p.id = m.data->>'p' where m.coll = 'moves' group by 1, 2 having sum((m.data->>'q')::numeric) > 0
            and max((m.data->>'t')::bigint) < (extract(epoch from now() - interval '14 days') * 1000)::bigint loop
        v_seen := v_seen || ('qa|' || r.product);
        n := n + wms_find(p_branch, ag, 'qa|' || r.product, 'medium', r.pname || ': ' || r.q || ' has been in quarantine over 14 days. Release, scrap or return it.', jsonb_build_object('product', r.product, 'qty', r.q), null);
      end loop;
    end if;

    -- findings that no longer apply are cleared
    update wms_finding set status = 'cleared' where branch_id = p_branch and agent = ag and status = 'open' and not (dedupe = any (v_seen));

    -- auto level: only replenishment and cross-dock
    if lvl = 'auto' and ag = 'replenish' and exists (select 1 from wms_finding where branch_id = p_branch and agent = ag and status = 'open') then
      v_gen := wms_repl_generate(actor, 'agent', p_branch);
      update wms_finding set status = 'done', resolved_by = actor, resolved_at = now(), note = 'tasks created automatically'
        where branch_id = p_branch and agent = ag and status = 'open' and not exists (select 1 from jsonb_array_elements(v_gen->'no_source') s where s->>'product' = detail->>'product' and s->>'loc' = detail->>'loc');
    elsif lvl = 'auto' and ag = 'xdock' then
      for r in select id, detail from wms_finding where branch_id = p_branch and agent = ag and status = 'open' loop
        begin
          perform wms_xdock_apply('agent-xdock|' || r.id, actor, 'agent', p_branch, r.detail->>'do', r.detail->>'product');
          update wms_finding set status = 'done', resolved_by = actor, resolved_at = now(), note = 'held automatically' where id = r.id;
        exception when others then null; end;
      end loop;
    end if;
    out := out || jsonb_build_object(ag, jsonb_build_object('level', lvl, 'new', n));
  end loop;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'agents_run', 'branch', p_branch, out);
  return out;
end $function$;

revoke execute on function public.wms_is_warehouse(text), public.wms_recv_loc(text) from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (11, 'branch_types') on conflict (version) do nothing;
