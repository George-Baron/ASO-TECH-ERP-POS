-- ASO-TECH WMS, migration 003: inbound (advance ship notices, dock doors and appointments, receiving against a purchase order, put-away).
-- Additive. Run after 001 and 002. Rollback: supabase_wms_003_inbound_down.sql
-- Receiving here does what the app's "Receive" form does (goods received note, stock into the RECEIVING BAY, purchase-order lines,
-- average cost, lot records, journal Dr 1200 Cr 2110) but in one database transaction on the server.
-- Not yet supported over the API (refused with WMS_UNSUPPORTED): serial-tracked products and products that need a quality check.

create table if not exists public.wms_seq(key text primary key, n bigint not null default 0);
create table if not exists public.wms_dock(
  id text primary key, branch_id text not null, name text not null, active boolean not null default true, created_at timestamptz not null default now());
create unique index if not exists wms_dock_name_idx on public.wms_dock(branch_id, lower(name));
create table if not exists public.wms_asn(
  id text primary key, no text not null, branch_id text not null, po_id text not null, vendor_id text, ref text default '',
  eta date, carrier text default '', vehicle text default '',
  status text not null default 'expected' check (status in ('expected','arrived','receiving','closed','cancelled')),
  dock_id text references public.wms_dock(id), window_start timestamptz, window_end timestamptz,
  created_by text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create index if not exists wms_asn_po_idx on public.wms_asn(po_id);
create index if not exists wms_asn_dock_idx on public.wms_asn(dock_id, window_start);
create table if not exists public.wms_asn_line(
  asn_id text not null references public.wms_asn(id) on delete cascade, line_idx int not null, product text not null,
  qty numeric not null check (qty > 0), lot text default '', expiry date, received numeric not null default 0,
  primary key (asn_id, line_idx));
alter table public.wms_seq enable row level security; alter table public.wms_dock enable row level security;
alter table public.wms_asn enable row level security; alter table public.wms_asn_line enable row level security;
revoke all on public.wms_seq, public.wms_dock, public.wms_asn, public.wms_asn_line from anon, authenticated;

create or replace function public.wms_next(p_key text) returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare v bigint; begin
  insert into wms_seq(key, n) values (p_key, 1) on conflict (key) do update set n = wms_seq.n + 1 returning n into v; return v; end $$;

create or replace function public.wms_branch_code(p_branch text) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(nullif(data->>'code',''), p_branch) from records where coll = 'branches' and id = p_branch $$;

-- ---------- docks ----------
create or replace function public.wms_dock_save(p_actor text, p_role text, p_branch text, p_id text, p_name text, p_active boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := p_id; r public.wms_dock;
begin
  if btrim(coalesce(p_name,'')) = '' or length(p_name) > 40 then raise exception 'WMS_BAD_NAME: a dock name of 1 to 40 characters is required'; end if;
  if v_id is null then
    v_id := 'DK' || replace(gen_random_uuid()::text, '-', '');
    begin insert into wms_dock(id, branch_id, name, active) values (v_id, p_branch, btrim(p_name), coalesce(p_active, true)) returning * into r;
    exception when unique_violation then raise exception 'WMS_DUPLICATE: a dock named % already exists', p_name; end;
  else
    if not exists (select 1 from wms_dock where id = v_id and branch_id = p_branch) then raise exception 'WMS_NOT_FOUND: dock does not exist'; end if;
    begin update wms_dock set name = btrim(p_name), active = coalesce(p_active, active) where id = v_id returning * into r;
    exception when unique_violation then raise exception 'WMS_DUPLICATE: a dock named % already exists', p_name; end;
  end if;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'dock_save', 'dock', v_id, to_jsonb(r));
  return to_jsonb(r);
end $$;

-- ---------- advance ship notice ----------
create or replace function public.wms_asn_create(p_actor text, p_role text, p_branch text, p_po text, p_ref text, p_eta date, p_carrier text, p_vehicle text, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare po jsonb; v_id text; v_no text; l jsonb; pl jsonb; v_open numeric; v_pend numeric; v_tol numeric;
begin
  select data into po from records where coll = 'po' and id = p_po for share;
  if po is null or coalesce((po->>'del')::boolean,false) then raise exception 'WMS_NO_PO: purchase order % does not exist', p_po; end if;
  if coalesce(po->>'branchId','') <> coalesce(p_branch,'') then raise exception 'WMS_BRANCH: that order belongs to another branch'; end if;
  if po->>'status' not in ('confirmed','partial') then raise exception 'WMS_PO_STATE: order % is % and cannot expect a delivery', po->>'no', po->>'status'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'WMS_BAD_LINES: add at least one line'; end if;
  select coalesce((data->>'overRecvPct')::numeric, 0) into v_tol from records where coll = '_settings' and id = 'main';
  v_id := 'ASN' || replace(gen_random_uuid()::text, '-', '');
  v_no := 'ASN-' || wms_branch_code(p_branch) || '-' || lpad(wms_next('ASN|' || p_branch)::text, 4, '0');
  insert into wms_asn(id, no, branch_id, po_id, vendor_id, ref, eta, carrier, vehicle, created_by)
    values (v_id, v_no, p_branch, p_po, po->>'vendorId', left(coalesce(p_ref,''), 60), p_eta, left(coalesce(p_carrier,''), 60), left(coalesce(p_vehicle,''), 30), p_actor);
  for l in select * from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(l->'line') <> 'number' or jsonb_typeof(l->'qty') <> 'number' then raise exception 'WMS_BAD_LINES: each line needs line (number) and qty (number)'; end if;
    pl := po->'lines'->((l->>'line')::int);
    if pl is null then raise exception 'WMS_BAD_LINES: the order has no line %', l->>'line'; end if;
    if (l->>'qty')::numeric <= 0 then raise exception 'WMS_BAD_QTY: quantity must be above zero'; end if;
    v_open := (pl->>'q')::numeric * (1 + v_tol / 100) - coalesce((pl->>'rec')::numeric, 0);
    select coalesce(sum(al.qty - al.received), 0) into v_pend from wms_asn_line al join wms_asn a on a.id = al.asn_id
      where a.po_id = p_po and a.status in ('expected','arrived','receiving') and al.line_idx = (l->>'line')::int and a.id <> v_id;
    if (l->>'qty')::numeric > v_open - v_pend + 1e-9 then
      raise exception 'WMS_ASN_OVER: only % of line % is still open (after other notices)', greatest(v_open - v_pend, 0), l->>'line'; end if;
    begin
      insert into wms_asn_line(asn_id, line_idx, product, qty, lot, expiry)
        values (v_id, (l->>'line')::int, pl->>'p', (l->>'qty')::numeric, left(coalesce(l->>'lot',''), 40), nullif(l->>'expiry','')::date);
    exception when unique_violation then raise exception 'WMS_BAD_LINES: line % appears twice', l->>'line'; end;
  end loop;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'asn_create', 'asn', v_id, jsonb_build_object('po', p_po, 'no', v_no));
  return wms_asn_json(v_id);
end $$;

create or replace function public.wms_asn_json(p_id text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(a) || jsonb_build_object('lines', coalesce((select jsonb_agg(to_jsonb(l) order by l.line_idx) from wms_asn_line l where l.asn_id = a.id), '[]'::jsonb))
  from wms_asn a where a.id = p_id $$;

-- Book a dock door and time window. No two live appointments may overlap on one door.
create or replace function public.wms_asn_schedule(p_actor text, p_role text, p_branch text, p_asn text, p_dock text, p_start timestamptz, p_end timestamptz)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a wms_asn; d wms_dock; c text;
begin
  perform pg_advisory_xact_lock(hashtextextended('wms_dock|' || p_dock, 0));
  select * into a from wms_asn where id = p_asn for update;
  if a.id is null or a.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: notice does not exist'; end if;
  if a.status not in ('expected','arrived') then raise exception 'WMS_ASN_STATE: a % notice cannot be rescheduled', a.status; end if;
  select * into d from wms_dock where id = p_dock and branch_id = p_branch;
  if d.id is null or not d.active then raise exception 'WMS_NOT_FOUND: dock does not exist or is switched off'; end if;
  if p_start is null or p_end is null or p_end <= p_start then raise exception 'WMS_BAD_WINDOW: the end must be after the start'; end if;
  if p_end - p_start > interval '12 hours' then raise exception 'WMS_BAD_WINDOW: an appointment can be at most 12 hours'; end if;
  select x.no into c from wms_asn x where x.dock_id = p_dock and x.id <> p_asn and x.status in ('expected','arrived','receiving')
    and x.window_start < p_end and x.window_end > p_start limit 1;
  if c is not null then raise exception 'WMS_DOCK_BUSY: % is already booked at that time by %', d.name, c; end if;
  update wms_asn set dock_id = p_dock, window_start = p_start, window_end = p_end, updated_at = now() where id = p_asn;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'asn_schedule', 'asn', p_asn, jsonb_build_object('dock', p_dock, 'start', p_start, 'end', p_end));
  return wms_asn_json(p_asn);
end $$;

create or replace function public.wms_asn_status(p_actor text, p_role text, p_branch text, p_asn text, p_status text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a wms_asn;
begin
  select * into a from wms_asn where id = p_asn for update;
  if a.id is null or a.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: notice does not exist'; end if;
  if not ((a.status = 'expected' and p_status in ('arrived','cancelled')) or (a.status = 'arrived' and p_status = 'cancelled')) then
    raise exception 'WMS_ASN_STATE: cannot go from % to %', a.status, p_status; end if;
  update wms_asn set status = p_status, updated_at = now() where id = p_asn;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'asn_' || p_status, 'asn', p_asn, '{}'::jsonb);
  return wms_asn_json(p_asn);
end $$;

-- ---------- receiving against a purchase order ----------
-- p_lines: [{line, accept, reject?, why?, lot?, expiry?}]. Whole call is one transaction and one idempotency key.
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

-- ---------- put-away ----------
-- Suggest a bin: product rule, then category rule, then a bin already holding the product, then an empty bin. Skips blocked or full bins.
create or replace function public.wms_putaway_suggest(p_branch text, p_product text, p_qty numeric default 1)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare pr jsonb; r record; v text;
begin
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
end $$;

create or replace function public.wms_has_room(p_loc text, p_qty numeric) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((l.data->>'capacity')::numeric, 0) = 0
      or coalesce((select sum((m.data->>'q')::numeric) from records m where m.coll = 'moves' and m.data->>'loc' = p_loc), 0) + p_qty <= (l.data->>'capacity')::numeric
  from records l where l.coll = 'locations' and l.id = p_loc $$;

-- Move stock from the receiving bay (or any bin) into a storage bin: two ledger rows, one transaction, one key.
create or replace function public.wms_putaway(p_key text, p_actor text, p_role text, p_branch text, p_product text, p_lot text, p_qty numeric, p_from text, p_to text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; v_from text := p_from; v_cost numeric; a jsonb; b jsonb; v_res jsonb; v_type text;
begin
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
end $$;

revoke execute on function public.wms_next(text), public.wms_branch_code(text), public.wms_dock_save(text,text,text,text,text,boolean),
  public.wms_asn_create(text,text,text,text,text,date,text,text,jsonb), public.wms_asn_json(text), public.wms_asn_schedule(text,text,text,text,text,timestamptz,timestamptz),
  public.wms_asn_status(text,text,text,text,text), public.wms_receive(text,text,text,text,text,text,text,jsonb,jsonb), public.wms_putaway_suggest(text,text,numeric),
  public.wms_has_room(text,numeric), public.wms_putaway(text,text,text,text,text,text,numeric,text,text) from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (3, 'inbound') on conflict (version) do nothing;
