-- ASO-TECH WMS, migration 010: the remaining warehouse gaps. Additive; run after 009 (and after the manufacturing files if you use them).
--  1. Serial-number receiving and inspection receiving (goods that need a quality check go to quarantine and get an inspection record).
--  2. Pallets with SSCC numbers (GS1 check digit): build from closed packages, load whole pallets on a shipment, receive pallets by SSCC.
--  3. Carriers and tracking links on shipments (links only; no live carrier connection).
--  4. Alert inbox for serious assistant findings, with an optional signed webhook that the server delivers.
--  5. Draft credit notes from customer returns; a different person must approve before anything is posted.
-- Label printing is done by the server from existing data and needs no tables.
-- Rollback: supabase_wms_010_gaps_down.sql (restores the 003 and 008 versions of wms_receive and wms_return_receive).

alter table public.wms_return add column if not exists credit_id text;

create table if not exists public.wms_pallet(
  id text primary key, sscc text not null unique check (sscc ~ '^[0-9]{18}$'), branch_id text not null,
  status text not null default 'open' check (status in ('open','closed','loaded','cancelled')),
  shipment_id text, weight_kg numeric, created_by text, created_at timestamptz not null default now(), closed_at timestamptz);
create table if not exists public.wms_pallet_pkg(
  pallet_id text not null references public.wms_pallet(id) on delete cascade, package_id text not null unique, primary key (pallet_id, package_id));
create table if not exists public.wms_receipt_pallet(
  sscc text not null, branch_id text not null, grn_id text not null, product text not null, lot text not null default '', qty numeric not null check (qty > 0),
  received_at timestamptz not null default now(), primary key (sscc, branch_id));
create table if not exists public.wms_carrier(
  code text primary key check (code ~ '^[A-Z0-9_-]{2,20}$'), name text not null, tracking_url text not null check (tracking_url ~ '^https://[^ ]+$' and position('{tracking}' in tracking_url) > 0),
  active boolean not null default true, updated_at timestamptz not null default now());
alter table public.wms_shipment add column if not exists carrier_code text;
alter table public.wms_shipment add column if not exists tracking text;
create table if not exists public.wms_alert_rule(
  branch_id text primary key, min_severity text not null default 'high' check (min_severity in ('info','medium','high')), enabled boolean not null default true,
  webhook_url text check (webhook_url is null or webhook_url ~ '^https://[^ ]+$'), updated_at timestamptz not null default now());
create table if not exists public.wms_alert(
  id text primary key, branch_id text not null, finding_id text not null unique, severity text not null, title text not null, created_at timestamptz not null default now(),
  ack_by text, ack_at timestamptz, delivered_at timestamptz, tries int not null default 0, last_error text);
create index if not exists wms_alert_open_idx on public.wms_alert(branch_id, created_at desc) where ack_at is null;
create table if not exists public.wms_credit_note(
  id text primary key, no text not null, branch_id text not null, return_id text not null unique, do_id text not null, invoice_id text not null, partner_id text, product text not null,
  qty numeric not null check (qty > 0), net numeric not null, tax numeric not null, total numeric not null, cost_back numeric not null default 0, restock text not null,
  status text not null default 'draft' check (status in ('draft','approved','rejected')), created_by text, created_at timestamptz not null default now(),
  decided_by text, decided_at timestamptz, decision_note text, returns_id text);
alter table public.wms_pallet enable row level security; alter table public.wms_pallet_pkg enable row level security; alter table public.wms_receipt_pallet enable row level security;
alter table public.wms_carrier enable row level security; alter table public.wms_alert_rule enable row level security; alter table public.wms_alert enable row level security; alter table public.wms_credit_note enable row level security;
revoke all on public.wms_pallet, public.wms_pallet_pkg, public.wms_receipt_pallet, public.wms_carrier, public.wms_alert_rule, public.wms_alert, public.wms_credit_note from anon, authenticated;

-- ---------- SSCC ----------
-- 18 digits: extension digit 0, GS1 company prefix (7 to 10 digits, from Settings 'gs1Prefix'), a serial number, and the GS1 mod-10 check digit.
create or replace function public.wms_sscc_check(p_17 text) returns int language plpgsql immutable set search_path = public, pg_temp as $$
declare i int; s int := 0; d int;
begin
  if p_17 !~ '^[0-9]{17}$' then raise exception 'WMS_BAD_SSCC: 17 digits are needed to make the check digit'; end if;
  for i in 1..17 loop d := substr(p_17, i, 1)::int; s := s + d * case when i % 2 = 1 then 3 else 1 end; end loop;
  return (10 - s % 10) % 10;
end $$;
create or replace function public.wms_sscc_valid(p text) returns boolean language sql immutable set search_path = public, pg_temp as $$
  select p ~ '^[0-9]{18}$' and wms_sscc_check(left(p, 17)) = right(p, 1)::int $$;
create or replace function public.wms_sscc_next(p_branch text) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_pre text; v_n bigint; v_w int; v_17 text;
begin
  select nullif(btrim(data->>'gs1Prefix'), '') into v_pre from records where coll = '_settings' and id = 'main';
  v_pre := coalesce(v_pre, '0000000');            -- 0000000 is only for testing; the owner sets the real GS1 company prefix in Settings
  if v_pre !~ '^[0-9]{7,10}$' then raise exception 'WMS_BAD_PREFIX: the GS1 company prefix in Settings must be 7 to 10 digits'; end if;
  v_w := 16 - length(v_pre); v_n := wms_next('SSCC');
  if v_n >= power(10, v_w)::bigint then raise exception 'WMS_SSCC_FULL: the pallet number range for this prefix is used up'; end if;
  v_17 := '0' || v_pre || lpad(v_n::text, v_w, '0');
  return v_17 || wms_sscc_check(v_17)::text;
end $$;

-- ---------- receiving pallets by SSCC (called by wms_receive) ----------
create or replace function public.wms_pallet_receive(p_branch text, p_grn text, p_pal jsonb) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare x jsonb;
begin
  for x in select * from jsonb_array_elements(coalesce(p_pal, '[]'::jsonb)) loop
    if not wms_sscc_valid(x->>'sscc') then raise exception 'WMS_BAD_SSCC: % is not a valid pallet number (check digit does not match)', x->>'sscc'; end if;
    begin
      insert into wms_receipt_pallet(sscc, branch_id, grn_id, product, lot, qty) values (x->>'sscc', p_branch, p_grn, x->>'p', coalesce(x->>'lot',''), (x->>'q')::numeric);
    exception when unique_violation then raise exception 'WMS_PALLET_USED: pallet % was already received', x->>'sscc'; end;
  end loop;
end $$;

-- ---------- return receiving now drafts a credit note ----------
create or replace function public.wms_return_receive(p_key text, p_actor text, p_role text, p_branch text, p_do text, p_product text, p_lot text, p_qty numeric, p_reason text, p_disp text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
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
  v_loc := wms_sys_loc(p_branch, v_type);
  if v_loc is null then raise exception 'WMS_NO_LOCATION: this branch has no % location. Create one first', v_type; end if;
  select coalesce((data->>'cost')::numeric, 0) into v_cost from records where coll = 'products' and id = p_product;
  v_no := 'RET-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('RET|' || p_branch)::text, 4, '0'); v_id := 'RT' || replace(gen_random_uuid()::text, '-', '');
  perform wms_post_move(null, p_actor, p_role, p_branch, p_product, v_loc, p_qty, 'return', v_no, v_cost, coalesce(p_lot,''), false);
  insert into wms_return(id, no, branch_id, do_id, product, lot, qty, reason, disposition, loc, created_by) values (v_id, v_no, p_branch, p_do, p_product, coalesce(p_lot,''), p_qty, p_reason, p_disp, v_loc, p_actor);
  if p_do is not null then v_cn := wms_credit_draft(v_id, p_actor); update wms_return set credit_id = v_cn where id = v_id; end if;
  v_res := jsonb_build_object('return', v_no, 'qty', p_qty, 'disposition', p_disp, 'loc', v_loc, 'credit_note', (select no from wms_credit_note where id = v_cn), 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'return', 'return', v_id, v_res || jsonb_build_object('reason', p_reason, 'do', p_do));
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

-- ---------- goods receiving: serial numbers, inspection, pallets ----------
create or replace function public.wms_receive(p_key text, p_actor text, p_role text, p_branch text, p_po text, p_asn text, p_dn text, p_hdr jsonb, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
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
end $$;

create or replace function public.wms_credit_draft(p_return text, p_actor text) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare r wms_return; d jsonb; inv jsonb; v_inv text; il jsonb; v_up numeric; v_net numeric; v_tax numeric; v_cost numeric; v_id text; v_no text; v_rs text;
begin
  select * into r from wms_return where id = p_return;
  if r.id is null or r.do_id is null then return null; end if;
  select data into d from records where coll = 'dos' and id = r.do_id;
  if d is null or coalesce(d->>'invoiceId','') = '' then return null; end if;               -- not invoiced yet: nothing to credit
  select id, data into v_inv, inv from records where coll = 'invoices' and id = d->>'invoiceId';
  if inv is null then return null; end if;
  select x into il from jsonb_array_elements(coalesce(inv->'lines','[]'::jsonb)) x where x->>'p' = r.product limit 1;
  if il is null then return null; end if;
  v_up := (il->>'price')::numeric * (1 - coalesce((il->>'d')::numeric, 0) / 100);
  v_net := round(r.qty * v_up, 2); v_tax := round(v_net * coalesce((il->>'tr')::numeric, 0) / 100, 2);
  select coalesce((data->>'cost')::numeric, 0) into v_cost from records where coll = 'products' and id = r.product;
  v_rs := case r.disposition when 'restock' then 'resale' when 'quarantine' then 'inspect' else 'damaged' end;
  v_id := 'CN' || replace(gen_random_uuid()::text, '-', '');
  v_no := 'CN-' || wms_branch_code(r.branch_id) || '-W-' || lpad(wms_next('CN|' || r.branch_id)::text, 4, '0');
  insert into wms_credit_note(id, no, branch_id, return_id, do_id, invoice_id, partner_id, product, qty, net, tax, total, cost_back, restock, created_by)
    values (v_id, v_no, r.branch_id, r.id, r.do_id, v_inv, d->>'custId', r.product, r.qty, v_net, v_tax, v_net + v_tax, case when v_rs = 'damaged' then 0 else round(r.qty * v_cost, 2) end, v_rs, p_actor);
  return v_id;
end $$;

create or replace function public.wms_credit_decide(p_key text, p_actor text, p_role text, p_branch text, p_id text, p_decision text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; c wms_credit_note; inv jsonb; v_cred numeric; v_rid text; v_rno text; v_jid text; v_jl jsonb; v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint; v_today text := to_char(now(), 'YYYY-MM-DD'); v_res jsonb;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'credit') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  if p_decision not in ('approve','reject') then raise exception 'WMS_BAD_TARGET: choose approve or reject'; end if;
  select * into c from wms_credit_note where id = p_id for update;
  if c.id is null or c.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: that credit note does not exist'; end if;
  if c.status <> 'draft' then raise exception 'WMS_CN_STATE: credit note % is already %', c.no, c.status; end if;
  if c.created_by is not distinct from p_actor then raise exception 'WMS_SAME_PERSON: the person who took the goods back cannot approve the credit note'; end if;
  if p_decision = 'reject' then
    if length(trim(coalesce(p_reason,''))) < 3 then raise exception 'WMS_REASON_REQUIRED: say why the credit note is rejected'; end if;
    update wms_credit_note set status = 'rejected', decided_by = p_actor, decided_at = now(), decision_note = p_reason where id = p_id;
  else
    if exists (select 1 from records where coll = 'periods' and data->>'status' = 'closed' and v_today between data->>'start' and data->>'end') then
      raise exception 'WMS_PERIOD_CLOSED: the accounting period for today is closed'; end if;
    select data into inv from records where coll = 'invoices' and id = c.invoice_id for update;
    if inv is null then raise exception 'WMS_NOT_FOUND: the invoice no longer exists'; end if;
    select coalesce(sum((data->>'credit')::numeric), 0) into v_cred from records where coll = 'returns' and data->>'docKind' = 'inv' and data->>'docId' = c.invoice_id;
    if v_cred + c.total > (inv->>'total')::numeric + 0.005 then raise exception 'WMS_OVER_CREDIT: invoice % is for % and % is already credited', inv->>'no', inv->>'total', v_cred; end if;
    v_rid := 'R' || replace(gen_random_uuid()::text, '-', '');
    v_rno := 'RTN-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('RTN|' || p_branch)::text, 4, '0');
    insert into records(coll, id, data, u, branch_id) values ('returns', v_rid, jsonb_build_object('id', v_rid, 'no', v_rno, 'kind', 'cust', 'branchId', p_branch, 'date', v_today, 't', v_now,
      'srcType', 'inv', 'srcId', c.invoice_id, 'srcNo', inv->>'no', 'partnerId', c.partner_id,
      'lines', jsonb_build_array(jsonb_build_object('p', c.product, 'q', c.qty, 'net', c.net, 'tax', c.tax, 'cost', c.cost_back)),
      'net', c.net, 'tax', c.tax, 'total', c.total, 'reason', 'Goods returned to the warehouse (' || c.no || ')', 'restock', c.restock, 'method', 'credit',
      'by', p_actor, 'byName', p_actor, 'apprBy', p_actor, 'docKind', 'inv', 'docId', c.invoice_id, 'credit', c.total, 'u', v_now, 'wmsCn', c.no), v_now, p_branch);
    v_jl := jsonb_build_array(jsonb_build_object('acc','4020','dr', c.net, 'cr', 0), jsonb_build_object('acc','2200','dr', c.tax, 'cr', 0), jsonb_build_object('acc','1100','dr', 0, 'cr', c.total));
    if c.restock <> 'damaged' and c.cost_back > 0 then
      v_jl := v_jl || jsonb_build_array(jsonb_build_object('acc','1200','dr', c.cost_back, 'cr', 0), jsonb_build_object('acc','5000','dr', 0, 'cr', c.cost_back)); end if;
    v_jid := 'J' || replace(gen_random_uuid()::text, '-', '');
    insert into records(coll, id, data, u) values ('journals', v_jid, jsonb_build_object('id', v_jid, 'no', 'JE-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('JE|' || p_branch)::text, 4, '0'),
      'date', v_today, 't', v_now, 'branchId', p_branch, 'ref', v_rno, 'memo', 'Credit note ' || c.no || ' for invoice ' || (inv->>'no'), 'lines', v_jl, 'by', p_actor, 'src', 'wms'), v_now);
    update wms_credit_note set status = 'approved', decided_by = p_actor, decided_at = now(), decision_note = coalesce(p_reason,''), returns_id = v_rid where id = p_id;
  end if;
  v_res := jsonb_build_object('credit_note', c.no, 'decision', p_decision, 'total', c.total, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'credit_' || p_decision, 'credit_note', p_id, v_res || jsonb_build_object('reason', p_reason));
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

-- ---------- inspection decisions (goods received into quarantine) ----------
create or replace function public.wms_inspect_decide(p_key text, p_actor text, p_role text, p_branch text, p_qc text, p_accept numeric, p_reason text, p_disp text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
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
  v_q := wms_sys_loc(p_branch, 'quarantine'); v_rec := wms_sys_loc(p_branch, 'receiving');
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
end $$;

-- ---------- pallets ----------
create or replace function public.wms_pallet_json(p_id text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(p) || jsonb_build_object(
    'packages', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'no', k.no, 'do_no', (select d.data->>'no' from records d where d.coll = 'dos' and d.id = k.do_id), 'weight_kg', k.weight_kg, 'status', k.status) order by k.no)
      from wms_pallet_pkg pp join wms_package k on k.id = pp.package_id where pp.pallet_id = p.id), '[]'::jsonb),
    'contents', coalesce((select jsonb_agg(jsonb_build_object('product', t.product, 'name', t.pname, 'lot', t.lot, 'qty', t.qty) order by t.pname, t.lot) from (
      select l.product, pr.data->>'name' as pname, l.lot, sum(l.qty) as qty from wms_pallet_pkg pp join wms_package_line l on l.package_id = pp.package_id
        left join records pr on pr.coll = 'products' and pr.id = l.product where pp.pallet_id = p.id group by 1, 2, 3) t), '[]'::jsonb),
    'shipment_no', (select s.no from wms_shipment s where s.id = p.shipment_id))
  from wms_pallet p where p.id = p_id $$;

create or replace function public.wms_pallet_create(p_actor text, p_role text, p_branch text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := 'PL' || replace(gen_random_uuid()::text, '-', '');
begin
  insert into wms_pallet(id, sscc, branch_id, created_by) values (v_id, wms_sscc_next(p_branch), p_branch, p_actor);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'pallet_create', 'pallet', v_id, '{}'::jsonb);
  return wms_pallet_json(v_id);
end $$;

create or replace function public.wms_pallet_add(p_actor text, p_role text, p_branch text, p_pallet text, p_pkg text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare p wms_pallet; k wms_package;
begin
  select * into p from wms_pallet where id = p_pallet for update;
  if p.id is null or p.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: pallet does not exist'; end if;
  if p.status <> 'open' then raise exception 'WMS_PALLET_STATE: pallet is %', p.status; end if;
  select * into k from wms_package where id = p_pkg for update;
  if k.id is null or k.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: package does not exist'; end if;
  if k.status <> 'closed' then raise exception 'WMS_PKG_STATE: package % is % (only closed packages go on a pallet)', k.no, k.status; end if;
  if k.shipment_id is not null then raise exception 'WMS_PKG_STATE: package % is already on a shipment', k.no; end if;
  begin insert into wms_pallet_pkg(pallet_id, package_id) values (p_pallet, p_pkg);
  exception when unique_violation then raise exception 'WMS_PKG_STATE: package % is already on a pallet', k.no; end;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'pallet_add', 'pallet', p_pallet, jsonb_build_object('package', p_pkg));
  return wms_pallet_json(p_pallet);
end $$;

create or replace function public.wms_pallet_remove(p_actor text, p_role text, p_branch text, p_pallet text, p_pkg text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare p wms_pallet;
begin
  select * into p from wms_pallet where id = p_pallet for update;
  if p.id is null or p.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: pallet does not exist'; end if;
  if p.status <> 'open' then raise exception 'WMS_PALLET_STATE: pallet is %', p.status; end if;
  delete from wms_pallet_pkg where pallet_id = p_pallet and package_id = p_pkg;
  if not found then raise exception 'WMS_NOT_FOUND: that package is not on this pallet'; end if;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'pallet_remove', 'pallet', p_pallet, jsonb_build_object('package', p_pkg));
  return wms_pallet_json(p_pallet);
end $$;

create or replace function public.wms_pallet_close(p_actor text, p_role text, p_branch text, p_pallet text, p_weight numeric) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare p wms_pallet; v_w numeric;
begin
  select * into p from wms_pallet where id = p_pallet for update;
  if p.id is null or p.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: pallet does not exist'; end if;
  if p.status <> 'open' then raise exception 'WMS_PALLET_STATE: pallet is %', p.status; end if;
  if not exists (select 1 from wms_pallet_pkg where pallet_id = p_pallet) then raise exception 'WMS_EMPTY_PALLET: put at least one package on the pallet'; end if;
  if p_weight is not null and (p_weight <= 0 or p_weight > 5000) then raise exception 'WMS_BAD_QTY: weight must be above 0 and at most 5000 kg'; end if;
  select coalesce(p_weight, nullif(sum(k.weight_kg), 0)) into v_w from wms_pallet_pkg pp join wms_package k on k.id = pp.package_id where pp.pallet_id = p_pallet;
  update wms_pallet set status = 'closed', weight_kg = v_w, closed_at = now() where id = p_pallet;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'pallet_close', 'pallet', p_pallet, jsonb_build_object('sscc', p.sscc, 'weight', v_w));
  return wms_pallet_json(p_pallet);
end $$;

create or replace function public.wms_pallet_cancel(p_actor text, p_role text, p_branch text, p_pallet text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare p wms_pallet;
begin
  select * into p from wms_pallet where id = p_pallet for update;
  if p.id is null or p.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: pallet does not exist'; end if;
  if p.status not in ('open','closed') then raise exception 'WMS_PALLET_STATE: pallet is %', p.status; end if;
  delete from wms_pallet_pkg where pallet_id = p_pallet; update wms_pallet set status = 'cancelled' where id = p_pallet;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'pallet_cancel', 'pallet', p_pallet, '{}'::jsonb);
  return wms_pallet_json(p_pallet);
end $$;

-- A package on a pallet can only be loaded or unloaded together with its pallet.
create or replace function public.wms_pkg_pallet_guard() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.shipment_id is distinct from old.shipment_id and exists (select 1 from wms_pallet_pkg pp join wms_pallet p on p.id = pp.pallet_id where pp.package_id = new.id and p.status in ('closed','loaded'))
     and coalesce(current_setting('wms.via_pallet', true), '') <> 'on' then
    raise exception 'WMS_PKG_STATE: package % is on a pallet; load or unload the whole pallet', new.no; end if;
  return new;
end $$;
drop trigger if exists wms_pkg_pallet_guard on public.wms_package;
create trigger wms_pkg_pallet_guard before update of shipment_id on public.wms_package for each row execute function public.wms_pkg_pallet_guard();

create or replace function public.wms_shipment_add_pallet(p_actor text, p_role text, p_branch text, p_ship text, p_pallet text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare p wms_pallet; k text;
begin
  select * into p from wms_pallet where id = p_pallet for update;
  if p.id is null or p.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: pallet does not exist'; end if;
  if p.status <> 'closed' then raise exception 'WMS_PALLET_STATE: pallet is % (only a closed pallet can be loaded)', p.status; end if;
  perform set_config('wms.via_pallet', 'on', true);
  for k in select package_id from wms_pallet_pkg where pallet_id = p_pallet order by 1 loop perform wms_shipment_add(p_actor, p_role, p_branch, p_ship, k); end loop;
  update wms_pallet set status = 'loaded', shipment_id = p_ship where id = p_pallet;
  perform set_config('wms.via_pallet', 'off', true);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'shipment_add_pallet', 'shipment', p_ship, jsonb_build_object('pallet', p_pallet, 'sscc', p.sscc));
  return wms_shipment_json(p_ship);
end $$;

create or replace function public.wms_shipment_remove_pallet(p_actor text, p_role text, p_branch text, p_ship text, p_pallet text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare p wms_pallet; k text;
begin
  select * into p from wms_pallet where id = p_pallet for update;
  if p.id is null or p.branch_id <> p_branch or p.shipment_id is distinct from p_ship then raise exception 'WMS_NOT_FOUND: that pallet is not on this shipment'; end if;
  perform set_config('wms.via_pallet', 'on', true);
  for k in select package_id from wms_pallet_pkg where pallet_id = p_pallet order by 1 loop perform wms_shipment_remove(p_actor, p_role, p_branch, p_ship, k); end loop;
  update wms_pallet set status = 'closed', shipment_id = null where id = p_pallet;
  perform set_config('wms.via_pallet', 'off', true);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'shipment_remove_pallet', 'shipment', p_ship, jsonb_build_object('pallet', p_pallet));
  return wms_shipment_json(p_ship);
end $$;

-- ---------- carriers and tracking links ----------
create or replace function public.wms_carrier_save(p_actor text, p_role text, p_code text, p_name text, p_url text, p_active boolean) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare c wms_carrier;
begin
  if p_code !~ '^[A-Z0-9_-]{2,20}$' then raise exception 'WMS_BAD_INPUT: the carrier code is 2 to 20 capital letters, digits, - or _'; end if;
  if length(btrim(coalesce(p_name,''))) < 2 then raise exception 'WMS_BAD_INPUT: enter the carrier name'; end if;
  if p_url !~ '^https://[^ ]+$' or position('{tracking}' in p_url) = 0 then raise exception 'WMS_BAD_INPUT: the tracking link must start with https:// and contain {tracking} where the number goes'; end if;
  insert into wms_carrier(code, name, tracking_url, active) values (p_code, left(btrim(p_name), 80), p_url, coalesce(p_active, true))
    on conflict (code) do update set name = excluded.name, tracking_url = excluded.tracking_url, active = excluded.active, updated_at = now() returning * into c;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, null, 'carrier_save', 'carrier', p_code, to_jsonb(c));
  return to_jsonb(c);
end $$;

create or replace function public.wms_tracking_link(p_ship text) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select replace(c.tracking_url, '{tracking}', s.tracking) from wms_shipment s join wms_carrier c on c.code = s.carrier_code where s.id = p_ship and s.tracking is not null and c.active $$;

create or replace function public.wms_shipment_track(p_actor text, p_role text, p_branch text, p_ship text, p_carrier text, p_tracking text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare s wms_shipment; c wms_carrier;
begin
  select * into s from wms_shipment where id = p_ship for update;
  if s.id is null or s.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: shipment does not exist'; end if;
  if s.status = 'cancelled' then raise exception 'WMS_SHIP_STATE: shipment % is cancelled', s.no; end if;
  select * into c from wms_carrier where code = p_carrier and active;
  if c.code is null then raise exception 'WMS_NO_CARRIER: choose a carrier from the list'; end if;
  if p_tracking !~ '^[A-Za-z0-9._-]{3,40}$' then raise exception 'WMS_BAD_INPUT: the tracking number is 3 to 40 letters, digits, dots, dashes or underscores'; end if;
  update wms_shipment set carrier_code = p_carrier, tracking = p_tracking, carrier = c.name where id = p_ship;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'shipment_track', 'shipment', p_ship, jsonb_build_object('carrier', p_carrier, 'tracking', p_tracking));
  return jsonb_build_object('shipment', s.no, 'carrier', c.name, 'tracking', p_tracking, 'link', wms_tracking_link(p_ship));
end $$;

-- ---------- alert inbox ----------
create or replace function public.wms_alert_rule_save(p_actor text, p_role text, p_branch text, p_min text, p_enabled boolean, p_url text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r wms_alert_rule;
begin
  if p_min not in ('info','medium','high') then raise exception 'WMS_BAD_INPUT: choose info, medium or high'; end if;
  if p_url is not null and p_url !~ '^https://[^ @/]+(/[^ ]*)?$' then raise exception 'WMS_BAD_INPUT: the webhook address must start with https:// and contain no sign-in details'; end if;
  insert into wms_alert_rule(branch_id, min_severity, enabled, webhook_url) values (p_branch, p_min, coalesce(p_enabled, true), p_url)
    on conflict (branch_id) do update set min_severity = excluded.min_severity, enabled = excluded.enabled, webhook_url = excluded.webhook_url, updated_at = now() returning * into r;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'alert_rule', 'alert_rule', p_branch, jsonb_build_object('min', p_min, 'enabled', r.enabled, 'webhook', r.webhook_url is not null));
  return jsonb_build_object('branch', p_branch, 'min_severity', r.min_severity, 'enabled', r.enabled, 'webhook_set', r.webhook_url is not null);
end $$;

-- Turns open findings of the chosen severity into alerts (once per finding). Safe to run as often as you like.
create or replace function public.wms_alert_collect(p_branch text) returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare r wms_alert_rule; n int;
begin
  select * into r from wms_alert_rule where branch_id = p_branch;
  if r.branch_id is null or not r.enabled then return 0; end if;
  insert into wms_alert(id, branch_id, finding_id, severity, title)
    select 'AL' || replace(gen_random_uuid()::text, '-', ''), f.branch_id, f.id, f.severity, f.title from wms_finding f
    where f.branch_id = p_branch and f.status = 'open'
      and (case f.severity when 'high' then 3 when 'medium' then 2 else 1 end) >= (case r.min_severity when 'high' then 3 when 'medium' then 2 else 1 end)
    on conflict (finding_id) do nothing;
  get diagnostics n = row_count; return n;
end $$;

create or replace function public.wms_alert_ack(p_actor text, p_role text, p_branch text, p_id text) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update wms_alert set ack_by = p_actor, ack_at = now() where id = p_id and branch_id = p_branch and ack_at is null;
  if not found then raise exception 'WMS_NOT_FOUND: no open alert with that number'; end if;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'alert_ack', 'alert', p_id, '{}'::jsonb);
  return jsonb_build_object('id', p_id, 'acknowledged', true);
end $$;

revoke execute on function public.wms_sscc_check(text), public.wms_sscc_valid(text), public.wms_sscc_next(text), public.wms_pallet_receive(text,text,jsonb), public.wms_credit_draft(text,text),
  public.wms_credit_decide(text,text,text,text,text,text,text), public.wms_inspect_decide(text,text,text,text,text,numeric,text,text), public.wms_pallet_json(text), public.wms_pallet_create(text,text,text),
  public.wms_pallet_add(text,text,text,text,text), public.wms_pallet_remove(text,text,text,text,text), public.wms_pallet_close(text,text,text,text,numeric), public.wms_pallet_cancel(text,text,text,text),
  public.wms_pkg_pallet_guard(), public.wms_shipment_add_pallet(text,text,text,text,text), public.wms_shipment_remove_pallet(text,text,text,text,text), public.wms_carrier_save(text,text,text,text,text,boolean),
  public.wms_tracking_link(text), public.wms_shipment_track(text,text,text,text,text,text), public.wms_alert_rule_save(text,text,text,text,boolean,text), public.wms_alert_collect(text), public.wms_alert_ack(text,text,text,text),
  public.wms_receive(text,text,text,text,text,text,text,jsonb,jsonb), public.wms_return_receive(text,text,text,text,text,text,text,numeric,text,text) from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (10, 'gaps') on conflict (version) do nothing;
