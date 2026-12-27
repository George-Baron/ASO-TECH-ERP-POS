-- ASO-TECH Manufacturing, migration 003: execution.  Additive and safe to re-run.  Run AFTER supabase_mfg_002_planning.sql.
-- Adds: production orders (frozen BOM, routing and standard cost), release approval (maker-checker), material issue / return / scrap that move REAL stock through the
-- warehouse engine (wms_post_move) and post balanced journals to Work in Process, shop-floor operations with machine and downtime rules, labour and machine hours,
-- subcontracting, finished-goods receipt with average cost update and lot creation, completion and closing with variance, reversals, WIP and downtime reports.
-- Stock moves use the types mfg-use, mfg-return, mfg-out (and the earlier mfg-scrap).  wms_post_move is re-declared ONLY to allow those types; its rules are unchanged.
-- New accounts 1260 Work in Process and 5120 Production Variance are added to the chart of accounts if missing.
-- The earlier Manufacturing screens in index.html keep working and keep their own orders; the two do not share records.
-- Rollback: supabase_mfg_003_execution_down.sql

create or replace function public.wms_post_move(
  p_key text, p_actor text, p_role text, p_branch text,
  p_product text, p_loc text, p_qty numeric, p_type text,
  p_ref text default '', p_cost numeric default 0, p_lot text default '',
  p_allow_negative boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_old jsonb; v_loc jsonb; v_prod jsonb; v_on numeric; v_tot numeric; v_id text; v_row jsonb; v_res jsonb;
  v_types text[] := array['receipt','transfer','adjust','pick','delivery','load','return','vreturn','sale','cancel','reversal','opening','mfg-use','mfg-return','mfg-out','mfg-scrap'];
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

-- ============================================================================================================
-- Tables
-- ============================================================================================================
create table if not exists public.mfg_order(
  id text primary key, branch_id text not null, no text not null unique, product_id text not null,
  qty numeric not null check (qty > 0), due date not null, status text not null default 'draft'
    check (status in ('draft','released','in_progress','completed','closed','cancelled')),
  mps_line_id text references public.mfg_mps_line(id), bom_ver text not null references public.mfg_bom_ver(id), routing_ver text references public.mfg_routing_ver(id),
  std_material numeric not null default 0, std_conversion numeric not null default 0, std_applied numeric not null default 0, std_total numeric not null default 0, std_unit numeric not null default 0,
  note text, created_by text not null, created_at timestamptz not null default now(),
  released_by text, released_at timestamptz, started_at timestamptz, completed_at timestamptz, closed_by text, closed_at timestamptz, close_summary jsonb);
create unique index if not exists mfg_order_one_per_line on public.mfg_order(mps_line_id) where mps_line_id is not null and status <> 'cancelled';
create table if not exists public.mfg_order_line(
  id text primary key, order_id text not null references public.mfg_order(id), seq int not null, component text not null,
  req_qty numeric not null check (req_qty > 0), std_cost numeric not null default 0,
  issued_qty numeric not null default 0, returned_qty numeric not null default 0, scrapped_qty numeric not null default 0, unique(order_id, component));
create table if not exists public.mfg_order_op(
  id text primary key, order_id text not null references public.mfg_order(id), seq int not null, name text not null, workcentre_id text not null references public.mfg_workcentre(id),
  planned_min numeric not null default 0, outside boolean not null default false, inspection boolean not null default false, par_group text,
  status text not null default 'pending' check (status in ('pending','in_progress','done','skipped')),
  good_qty numeric not null default 0, scrap_qty numeric not null default 0, hours numeric not null default 0,
  started_at timestamptz, finished_at timestamptz, started_by text, skip_reason text, unique(order_id, seq));
-- Every event that changes what an order has cost, or moved stock for it.  Never edited, never deleted: corrections are new rows that point at the original.
create table if not exists public.mfg_order_tx(
  id text primary key, no text not null unique, order_id text not null references public.mfg_order(id), branch_id text not null, at timestamptz not null default now(),
  kind text not null check (kind in ('issue','return','scrap','conversion','subcon','subcon-send','receipt','applied','absorbed','variance')),
  product_id text, qty numeric not null default 0, lot text, loc text, unit_cost numeric not null default 0,
  amount numeric not null default 0, move_id text, journal_id text, reversal_of text unique references public.mfg_order_tx(id),
  actor text not null, reason text, detail jsonb not null default '{}'::jsonb);
create index if not exists mfg_order_tx_order_idx on public.mfg_order_tx(order_id, at);
create table if not exists public.mfg_labour(
  id text primary key, order_id text not null references public.mfg_order(id), op_seq int not null, employee text not null,
  hours numeric not null check (hours > 0 and hours <= 200), note text, by text not null, at timestamptz not null default now());
create table if not exists public.mfg_downtime(
  id text primary key, branch_id text not null, workcentre_id text not null references public.mfg_workcentre(id), machine_id text references public.mfg_machine(id),
  order_id text references public.mfg_order(id), op_seq int, kind text not null default 'unplanned' check (kind in ('planned','unplanned')),
  reason text not null, start_at timestamptz not null default now(), end_at timestamptz, minutes numeric, prev_status text, started_by text not null, ended_by text);
create unique index if not exists mfg_downtime_open_machine on public.mfg_downtime(machine_id) where end_at is null and machine_id is not null;

-- ============================================================================================================
-- Locks.  Posted history is not edited.  A closed order is frozen.
-- ============================================================================================================
create or replace function public.mfg_tx_lock() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin raise exception 'MFG_LOCKED: posted manufacturing transactions cannot be changed or deleted. Post a reversal or a return instead.'; end $$;
drop trigger if exists mfg_order_tx_lock on public.mfg_order_tx;
create trigger mfg_order_tx_lock before update or delete on public.mfg_order_tx for each row execute function public.mfg_tx_lock();
create or replace function public.mfg_order_lock() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then raise exception 'MFG_LOCKED: manufacturing orders are never deleted. Cancel the order instead.'; end if;
  if old.status = 'closed' and current_setting('mfg.sys', true) is distinct from '1' then raise exception 'MFG_LOCKED: order % is closed and cannot be changed', old.no; end if;
  if old.status = 'cancelled' and current_setting('mfg.sys', true) is distinct from '1' then raise exception 'MFG_LOCKED: order % is cancelled and cannot be changed', old.no; end if;
  return new;
end $$;
drop trigger if exists mfg_order_lock_t on public.mfg_order;
create trigger mfg_order_lock_t before update or delete on public.mfg_order for each row execute function public.mfg_order_lock();
create or replace function public.mfg_order_child_lock() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare st text; oid text;
begin
  oid := case when tg_op = 'DELETE' then to_jsonb(old)->>'order_id' else to_jsonb(new)->>'order_id' end;
  select status into st from mfg_order where id = oid;
  if st in ('closed','cancelled') and current_setting('mfg.sys', true) is distinct from '1' then raise exception 'MFG_LOCKED: the order is % and cannot be changed', st; end if;
  if tg_op = 'DELETE' then raise exception 'MFG_LOCKED: order lines and operations are never deleted'; end if;
  return new;
end $$;
drop trigger if exists mfg_order_line_lock on public.mfg_order_line;
create trigger mfg_order_line_lock before update or delete on public.mfg_order_line for each row execute function public.mfg_order_child_lock();
drop trigger if exists mfg_order_op_lock on public.mfg_order_op;
create trigger mfg_order_op_lock before update or delete on public.mfg_order_op for each row execute function public.mfg_order_child_lock();

-- ============================================================================================================
-- Accounting helpers (journals are written to the same records the app reads; always balanced, never in a closed period)
-- ============================================================================================================
create or replace function public.mfg_ensure_accounts() returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare a record; ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  for a in select * from (values ('1260','Work in Process','asset'), ('5120','Production Variance','expense')) v(id, name, type) loop
    if not exists(select 1 from records where coll = 'accounts' and id = a.id) then
      insert into records(coll, id, data, u) values ('accounts', a.id, jsonb_build_object('id', a.id, 'name', a.name, 'type', a.type, 'u', ms), ms); end if;
  end loop;
end $$;
select public.mfg_ensure_accounts();

create or replace function public.mfg_post_journal(p_actor text, p_branch text, p_ref text, p_memo text, p_lines jsonb) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := 'J' || replace(gen_random_uuid()::text, '-', ''); d numeric; c numeric; ls jsonb; ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  select coalesce(jsonb_agg(jsonb_build_object('acc', l->>'acc', 'dr', round(coalesce((l->>'dr')::numeric, 0), 2), 'cr', round(coalesce((l->>'cr')::numeric, 0), 2))), '[]'::jsonb),
         coalesce(sum(round(coalesce((l->>'dr')::numeric, 0), 2)), 0), coalesce(sum(round(coalesce((l->>'cr')::numeric, 0), 2)), 0)
    into ls, d, c from jsonb_array_elements(p_lines) l where round(coalesce((l->>'dr')::numeric, 0), 2) <> 0 or round(coalesce((l->>'cr')::numeric, 0), 2) <> 0;
  if d <> c then raise exception 'MFG_UNBALANCED: the journal does not balance (debits %, credits %)', d, c; end if;
  if jsonb_array_length(ls) = 0 then return null; end if;
  if exists(select 1 from records where coll = 'periods' and data->>'status' = 'closed' and to_char(current_date, 'YYYY-MM-DD') between data->>'start' and data->>'end') then
    raise exception 'MFG_PERIOD_CLOSED: the accounting period for today is closed. Reopen it in Accounting or post in an open period.'; end if;
  insert into records(coll, id, data, u) values ('journals', v_id, jsonb_build_object('id', v_id, 'no', 'MFG-JE-' || lpad(wms_next('MFG-JE-' || p_branch)::text, 5, '0'),
    'date', to_char(current_date, 'YYYY-MM-DD'), 't', ms, 'branchId', p_branch, 'ref', p_ref, 'memo', p_memo, 'lines', ls, 'by', p_actor, 'src', 'mfg'), ms);
  return v_id;
end $$;

-- one place that writes a transaction row
create or replace function public.mfg_tx(p_order text, p_branch text, p_kind text, p_product text, p_qty numeric, p_lot text, p_loc text, p_unit numeric, p_amount numeric,
  p_move text, p_journal text, p_actor text, p_reason text, p_detail jsonb, p_reversal text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('TX');
begin
  insert into mfg_order_tx(id, no, order_id, branch_id, kind, product_id, qty, lot, loc, unit_cost, amount, move_id, journal_id, actor, reason, detail, reversal_of)
  values (v_id, mfg_code(p_branch, 'TX'), p_order, p_branch, p_kind, p_product, p_qty, nullif(p_lot, ''), p_loc, p_unit, round(p_amount, 2), p_move, p_journal, p_actor, p_reason, coalesce(p_detail, '{}'::jsonb), p_reversal);
  return v_id;
end $$;
create or replace function public.mfg_wip(p_order text) returns numeric language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(sum(amount), 0) from mfg_order_tx where order_id = p_order $$;
create or replace function public.mfg_cost_of(p_product text) returns numeric language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((data->>'cost')::numeric, 0) from records where coll = 'products' and id = p_product $$;

-- ============================================================================================================
-- Orders: create, release, cancel
-- ============================================================================================================
-- One level of the approved BOM for the date; phantom items are replaced by what is inside them; alternatives use the primary choice.
create or replace function public.mfg_order_comps(p_branch text, p_product text, p_qty numeric, p_date date, p_level int)
returns table(component text, qty numeric) language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_id text; v mfg_bom_ver; l record; need numeric; sv text; ph boolean;
begin
  if p_level > 20 then raise exception 'MFG_TOO_DEEP: the bill of materials is more than 20 levels deep'; end if;
  v_id := mfg_bom_pick(p_branch, p_product, p_date); if v_id is null then return; end if;
  select * into v from mfg_bom_ver where id = v_id;
  for l in select bl.* from mfg_bom_line bl where bl.ver_id = v_id and (bl.alt_group is null or bl.alt_priority = (select min(x.alt_priority) from mfg_bom_line x where x.ver_id = bl.ver_id and x.alt_group = bl.alt_group)) order by bl.seq loop
    need := l.qty * (p_qty / v.out_qty) * (1 + l.loss_pct / 100) * (1 + v.scrap_pct / 100) * (100 / v.yield_pct);
    sv := mfg_bom_pick(p_branch, l.component, p_date); ph := false;
    if sv is not null then select b.phantom into ph from mfg_bom b join mfg_bom_ver vv on vv.bom_id = b.id where vv.id = sv; end if;
    if coalesce(ph, false) then return query select * from mfg_order_comps(p_branch, l.component, need, p_date, p_level + 1);
    else component := l.component; qty := need; return next; end if;
  end loop;
end $$;

create or replace function public.mfg_order_json(p_id text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('order', to_jsonb(o) || jsonb_build_object('product_name', (select data->>'name' from records where coll = 'products' and id = o.product_id),
      'received_qty', coalesce((select sum(qty) from mfg_order_tx t where t.order_id = o.id and t.kind = 'receipt'), 0), 'wip', mfg_wip(o.id)),
    'lines', coalesce((select jsonb_agg(to_jsonb(l) || jsonb_build_object('name', (select data->>'name' from records where coll = 'products' and id = l.component), 'net_issued', l.issued_qty - l.returned_qty) order by l.seq) from mfg_order_line l where l.order_id = o.id), '[]'::jsonb),
    'ops', coalesce((select jsonb_agg(to_jsonb(p) || jsonb_build_object('workcentre', (select code from mfg_workcentre w where w.id = p.workcentre_id)) order by p.seq) from mfg_order_op p where p.order_id = o.id), '[]'::jsonb),
    'tx', coalesce((select jsonb_agg(to_jsonb(t) order by t.at, t.no) from mfg_order_tx t where t.order_id = o.id), '[]'::jsonb))
  from mfg_order o where o.id = p_id $$;

create or replace function public.mfg_order_create(p_actor text, p_role text, p_branch text, p_product text, p_qty numeric, p_due date, p_line text, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('MO'); v_bom text; bv mfg_bom_ver; v_rt text; c record; o record; ml mfg_mps_line; mat numeric := 0; conv numeric := 0; applied numeric := 0; mins numeric; wc mfg_workcentre; n int := 0; i int := 0;
begin
  if not mfg_product_ok(p_product) then raise exception 'MFG_NO_PRODUCT: that product does not exist'; end if;
  if p_qty is null or p_qty <= 0 or p_qty > 100000000 then raise exception 'MFG_BAD_INPUT: quantity must be above zero'; end if;
  if p_due is null then raise exception 'MFG_BAD_INPUT: a due date is required'; end if;
  if (select data->>'track' from records where coll = 'products' and id = p_product) = 'serial' then raise exception 'MFG_UNSUPPORTED: serial-tracked finished goods are not supported in manufacturing yet'; end if;
  v_bom := mfg_bom_pick(p_branch, p_product, p_due);
  if v_bom is null then raise exception 'MFG_NO_BOM: no approved bill of materials applies to this product on the due date'; end if;
  select * into bv from mfg_bom_ver where id = v_bom;
  if p_line is not null then
    select l.* into ml from mfg_mps_line l join mfg_mps m on m.id = l.mps_id where l.id = p_line and m.branch_id = p_branch and m.status = 'approved' and l.status = 'open';
    if not found then raise exception 'MFG_NOT_FOUND: an open line of an approved plan was not found'; end if;
    if ml.product_id <> p_product then raise exception 'MFG_BAD_INPUT: that plan line is for a different product'; end if;
    if exists(select 1 from mfg_order where mps_line_id = p_line and status <> 'cancelled') then raise exception 'MFG_DUPLICATE: an order already exists for that plan line'; end if;
  end if;
  v_rt := mfg_routing_pick(p_branch, p_product, p_due);
  for c in select x.component, sum(x.qty) q from mfg_order_comps(p_branch, p_product, p_qty, p_due, 0) x group by 1 loop
    if (select data->>'track' from records where coll = 'products' and id = c.component) = 'serial' then raise exception 'MFG_UNSUPPORTED: component % is serial-tracked, which manufacturing does not support yet', c.component; end if; n := n + 1; end loop;
  if n = 0 then raise exception 'MFG_EMPTY: the bill of materials has no components'; end if;
  insert into mfg_order(id, branch_id, no, product_id, qty, due, mps_line_id, bom_ver, routing_ver, note, created_by)
    values (v_id, p_branch, mfg_code(p_branch, 'MO'), p_product, p_qty, p_due, p_line, v_bom, v_rt, nullif(p_note, ''), p_actor);
  for c in select x.component, sum(x.qty) q from mfg_order_comps(p_branch, p_product, p_qty, p_due, 0) x group by 1 order by 1 loop
    i := i + 1; insert into mfg_order_line(id, order_id, seq, component, req_qty, std_cost) values (mfg_new_id('OL'), v_id, i * 10, c.component, round(c.q, 6), mfg_cost_of(c.component));
    mat := mat + round(c.q, 6) * mfg_cost_of(c.component);
  end loop;
  if v_rt is not null then
    for o in select * from mfg_op where ver_id = v_rt order by seq loop
      select * into wc from mfg_workcentre where id = o.workcentre_id; mins := round((o.setup_min + o.run_min * p_qty) / (wc.efficiency / 100.0), 4);
      insert into mfg_order_op(id, order_id, seq, name, workcentre_id, planned_min, outside, inspection, par_group)
        values (mfg_new_id('OO'), v_id, o.seq, o.name, wc.id, mins, wc.kind = 'outside', o.inspection, o.par_group);
      conv := conv + mins / 60 * wc.cost_h;
    end loop;
  end if;
  applied := (bv.labour + bv.overhead) * (p_qty / bv.out_qty);
  update mfg_order set std_material = round(mat, 2), std_conversion = round(conv, 2), std_applied = round(applied, 2), std_total = round(mat, 2) + round(conv, 2) + round(applied, 2),
    std_unit = round((round(mat, 2) + round(conv, 2) + round(applied, 2)) / p_qty, 6) where id = v_id;
  perform mfg_log(p_actor, p_role, p_branch, 'order.create', 'order', v_id, jsonb_build_object('product', p_product, 'qty', p_qty, 'bom', v_bom, 'routing', v_rt));
  return mfg_order_json(v_id);
end $$;

create or replace function public.mfg_order_release(p_actor text, p_role text, p_branch text, p_id text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order;
begin
  select * into o from mfg_order where id = p_id and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  if o.status <> 'draft' then raise exception 'MFG_STATE: only a draft order can be released (this one is %)', o.status; end if;
  if o.created_by = p_actor then raise exception 'MFG_SELF_APPROVAL: the person who created an order cannot release it'; end if;
  perform mfg_ensure_accounts();
  update mfg_order set status = 'released', released_by = p_actor, released_at = now() where id = p_id;
  perform mfg_log(p_actor, p_role, p_branch, 'order.release', 'order', p_id, '{}'::jsonb);
  return mfg_order_json(p_id);
end $$;

create or replace function public.mfg_order_cancel(p_actor text, p_role text, p_branch text, p_id text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order;
begin
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'MFG_REASON_REQUIRED: say why the order is cancelled'; end if;
  select * into o from mfg_order where id = p_id and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  if o.status not in ('draft','released') then raise exception 'MFG_STATE: only a draft or released order that has not started can be cancelled (this one is %)', o.status; end if;
  if exists(select 1 from mfg_order_tx where order_id = p_id) then raise exception 'MFG_STATE: this order already has stock or cost transactions. Return the material first, or finish and close the order'; end if;
  perform set_config('mfg.sys', '1', true);
  update mfg_order set status = 'cancelled', note = coalesce(note, '') || ' [cancelled: ' || p_reason || ']' where id = p_id;
  perform mfg_log(p_actor, p_role, p_branch, 'order.cancel', 'order', p_id, jsonb_build_object('reason', p_reason));
  return mfg_order_json(p_id);
end $$;

-- ============================================================================================================
-- Material: issue, return, scrap
-- ============================================================================================================
create or replace function public.mfg_loc_check(p_branch text, p_loc text, p_forbid text[]) returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t text;
begin
  select data->>'type' into t from records where coll = 'locations' and id = p_loc and coalesce(data->>'branchId', '') = p_branch;
  if t is null then raise exception 'MFG_BAD_LOCATION: location % was not found in this branch', p_loc; end if;
  if t = any(p_forbid) then raise exception 'MFG_BAD_LOCATION: stock cannot be taken from a % location', t; end if;
end $$;

create or replace function public.mfg_lot_check(p_product text, p_lot text) returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
declare trk text; lt jsonb;
begin
  select data->>'track' into trk from records where coll = 'products' and id = p_product;
  if trk = 'lot' and btrim(coalesce(p_lot, '')) = '' then raise exception 'MFG_LOT_REQUIRED: product % is lot-tracked, enter the lot', p_product; end if;
  if coalesce(p_lot, '') <> '' then
    select data into lt from records where coll = 'lots' and data->>'p' = p_product and data->>'no' = p_lot limit 1;
    if lt is not null and coalesce(lt->>'exp', '') <> '' and (lt->>'exp') < to_char(current_date, 'YYYY-MM-DD') then raise exception 'MFG_EXPIRED: lot % of % expired on %', p_lot, p_product, lt->>'exp'; end if;
  end if;
end $$;

create or replace function public.mfg_issue(p_actor text, p_role text, p_branch text, p_order text, p_component text, p_qty numeric, p_loc text, p_lot text, p_over text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; l mfg_order_line; cost numeric; mv jsonb; amt numeric; j text; net numeric; tx text; remain numeric;
begin
  select * into o from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  if o.status not in ('released','in_progress') then raise exception 'MFG_STATE: material can only be issued to a released order (this one is %)', o.status; end if;
  if p_qty is null or p_qty <= 0 or p_qty > 100000000 then raise exception 'MFG_BAD_INPUT: quantity must be above zero'; end if;
  select * into l from mfg_order_line where order_id = p_order and component = p_component for update;
  if not found then raise exception 'MFG_NOT_IN_ORDER: % is not a component of this order', p_component; end if;
  net := l.issued_qty - l.returned_qty;
  if net + p_qty > l.req_qty + 0.0000005 then
    if p_role not in ('admin','manager') or btrim(coalesce(p_over, '')) = '' then raise exception 'MFG_OVER_ISSUE: the order needs % of % and % is already issued. Issuing more needs a manager and a reason', l.req_qty, p_component, net; end if;
  end if;
  perform mfg_loc_check(p_branch, p_loc, array['quarantine','damaged','dispatch']);
  perform mfg_lot_check(p_component, p_lot);
  cost := mfg_cost_of(p_component); amt := round(p_qty * cost, 2);
  mv := wms_post_move(null, p_actor, p_role, p_branch, p_component, p_loc, -p_qty, 'mfg-use', o.no, cost, coalesce(p_lot, ''), false);
  j := mfg_post_journal(p_actor, p_branch, o.no, 'Material issued to ' || o.no, jsonb_build_array(jsonb_build_object('acc', '1260', 'dr', amt), jsonb_build_object('acc', '1200', 'cr', amt)));
  tx := mfg_tx(p_order, p_branch, 'issue', p_component, p_qty, p_lot, p_loc, cost, amt, mv->>'id', j, p_actor, nullif(p_over, ''), jsonb_build_object('required', l.req_qty));
  update mfg_order_line set issued_qty = issued_qty + p_qty where id = l.id;
  -- stock reserved for this order's plan line is now used
  if o.mps_line_id is not null then
    remain := p_qty;
    update mfg_reservation r set qty = qty - least(qty, remain), status = case when qty - least(qty, remain) <= 0 then 'released' else status end, released_at = case when qty - least(qty, remain) <= 0 then now() else released_at end
      where r.mps_line_id = o.mps_line_id and r.product_id = p_component and r.status = 'active';
  end if;
  perform mfg_log(p_actor, p_role, p_branch, 'order.issue', 'order', p_order, jsonb_build_object('component', p_component, 'qty', p_qty, 'loc', p_loc, 'lot', p_lot, 'over', p_over));
  return jsonb_build_object('tx', tx, 'move', mv->>'id', 'amount', amt, 'net_issued', net + p_qty, 'required', l.req_qty, 'wip', mfg_wip(p_order));
end $$;

create or replace function public.mfg_return(p_actor text, p_role text, p_branch text, p_order text, p_component text, p_qty numeric, p_loc text, p_lot text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; l mfg_order_line; iq numeric; ia numeric; avg numeric; amt numeric; mv jsonb; j text; tx text; lot_net numeric;
begin
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'MFG_REASON_REQUIRED: say why the material is returned'; end if;
  select * into o from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  if o.status not in ('released','in_progress','completed') then raise exception 'MFG_STATE: material can only be returned on an open order (this one is %)', o.status; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'MFG_BAD_INPUT: quantity must be above zero'; end if;
  select * into l from mfg_order_line where order_id = p_order and component = p_component for update;
  if not found then raise exception 'MFG_NOT_IN_ORDER: % is not a component of this order', p_component; end if;
  if p_qty > l.issued_qty - l.returned_qty - l.scrapped_qty + 0.0000005 then raise exception 'MFG_OVER_RETURN: only % of % is out on this order (issued less returned and scrapped)', l.issued_qty - l.returned_qty - l.scrapped_qty, p_component; end if;
  select coalesce(sum(case when kind = 'issue' then qty else -qty end), 0) into lot_net from mfg_order_tx where order_id = p_order and product_id = p_component and kind in ('issue','return') and coalesce(lot, '') = coalesce(p_lot, '');
  if p_qty > lot_net + 0.0000005 then raise exception 'MFG_OVER_RETURN: lot "%" of % has only % out on this order. A return must refer to what was issued', coalesce(p_lot, ''), p_component, lot_net; end if;
  select coalesce(sum(case when kind = 'issue' then qty else -qty end), 0), coalesce(sum(amount), 0) into iq, ia from mfg_order_tx where order_id = p_order and product_id = p_component and kind in ('issue','return');
  avg := case when iq > 0 then ia / iq else mfg_cost_of(p_component) end;
  amt := case when abs(p_qty - iq) < 0.0000005 then ia else round(p_qty * avg, 2) end;
  mv := wms_post_move(null, p_actor, p_role, p_branch, p_component, p_loc, p_qty, 'mfg-return', o.no, round(avg, 6), coalesce(p_lot, ''), false);
  j := mfg_post_journal(p_actor, p_branch, o.no, 'Material returned from ' || o.no, jsonb_build_array(jsonb_build_object('acc', '1200', 'dr', amt), jsonb_build_object('acc', '1260', 'cr', amt)));
  tx := mfg_tx(p_order, p_branch, 'return', p_component, p_qty, p_lot, p_loc, avg, -amt, mv->>'id', j, p_actor, p_reason, '{}'::jsonb);
  update mfg_order_line set returned_qty = returned_qty + p_qty where id = l.id;
  perform mfg_log(p_actor, p_role, p_branch, 'order.return', 'order', p_order, jsonb_build_object('component', p_component, 'qty', p_qty, 'lot', p_lot));
  return jsonb_build_object('tx', tx, 'move', mv->>'id', 'amount', amt, 'net_issued', l.issued_qty - l.returned_qty - p_qty, 'wip', mfg_wip(p_order));
end $$;

-- Material spoiled on the floor: the stock already left at issue, so no stock move; the value is charged to Production Scrap.
create or replace function public.mfg_scrap(p_actor text, p_role text, p_branch text, p_order text, p_component text, p_qty numeric, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; l mfg_order_line; iq numeric; ia numeric; avg numeric; amt numeric; j text; tx text;
begin
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'MFG_REASON_REQUIRED: say what happened to the material'; end if;
  select * into o from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  if o.status not in ('released','in_progress') then raise exception 'MFG_STATE: scrap can only be recorded on an open order (this one is %)', o.status; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'MFG_BAD_INPUT: quantity must be above zero'; end if;
  select * into l from mfg_order_line where order_id = p_order and component = p_component for update;
  if not found then raise exception 'MFG_NOT_IN_ORDER: % is not a component of this order', p_component; end if;
  if p_qty > l.issued_qty - l.returned_qty - l.scrapped_qty + 0.0000005 then raise exception 'MFG_OVER_SCRAP: only % of % is out on this order', l.issued_qty - l.returned_qty - l.scrapped_qty, p_component; end if;
  select coalesce(sum(case when kind = 'issue' then qty when kind = 'return' then -qty else 0 end), 0), coalesce(sum(case when kind in ('issue','return') then amount else 0 end), 0) into iq, ia from mfg_order_tx where order_id = p_order and product_id = p_component;
  avg := case when iq > 0 then ia / iq else mfg_cost_of(p_component) end; amt := round(p_qty * avg, 2);
  j := mfg_post_journal(p_actor, p_branch, o.no, 'Material scrapped on ' || o.no, jsonb_build_array(jsonb_build_object('acc', '5110', 'dr', amt), jsonb_build_object('acc', '1260', 'cr', amt)));
  tx := mfg_tx(p_order, p_branch, 'scrap', p_component, p_qty, null, null, avg, -amt, null, j, p_actor, p_reason, '{}'::jsonb);
  update mfg_order_line set scrapped_qty = scrapped_qty + p_qty where id = l.id;
  perform mfg_log(p_actor, p_role, p_branch, 'order.scrap', 'order', p_order, jsonb_build_object('component', p_component, 'qty', p_qty, 'reason', p_reason));
  return jsonb_build_object('tx', tx, 'amount', amt, 'wip', mfg_wip(p_order));
end $$;

-- ============================================================================================================
-- Shop floor: operations, hours, subcontracting, downtime
-- ============================================================================================================
create or replace function public.mfg_op_start(p_actor text, p_role text, p_branch text, p_order text, p_seq int, p_machine text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; p mfg_order_op; m mfg_machine; prior text;
begin
  select * into o from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  if o.status not in ('released','in_progress') then raise exception 'MFG_STATE: an operation can only start on a released order (this one is %)', o.status; end if;
  select * into p from mfg_order_op where order_id = p_order and seq = p_seq for update;
  if not found then raise exception 'MFG_NOT_FOUND: operation not found'; end if;
  if p.status <> 'pending' then raise exception 'MFG_STATE: operation "%" is already %', p.name, p.status; end if;
  if p.outside then raise exception 'MFG_STATE: "%" is done by a subcontractor. Use send and receive instead', p.name; end if;
  select string_agg(q.name, ', ') into prior from mfg_order_op q where q.order_id = p_order and q.seq < p.seq and q.status in ('pending','in_progress') and (q.par_group is null or q.par_group is distinct from p.par_group);
  if prior is not null then raise exception 'MFG_SEQUENCE: finish the earlier operation(s) first: %', prior; end if;
  if exists(select 1 from mfg_downtime where workcentre_id = p.workcentre_id and machine_id is null and end_at is null) then raise exception 'MFG_DOWNTIME: the work centre has open downtime. End it first'; end if;
  if p_machine is not null then
    select * into m from mfg_machine where id = p_machine and branch_id = p_branch;
    if not found or m.workcentre_id <> p.workcentre_id then raise exception 'MFG_NOT_FOUND: that machine does not belong to this work centre'; end if;
    if not m.active or m.status <> 'available' then raise exception 'MFG_NO_MACHINE: machine % is % and cannot be used', m.code, case when not m.active then 'inactive' else m.status end; end if;
  elsif not mfg_wc_ready(p_branch, p.workcentre_id) then raise exception 'MFG_NO_MACHINE: no machine is available at this work centre (maintenance, breakdown or restriction)'; end if;
  update mfg_order_op set status = 'in_progress', started_at = now(), started_by = p_actor where id = p.id;
  if o.status = 'released' then update mfg_order set status = 'in_progress', started_at = now() where id = p_order; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'op.start', 'order', p_order, jsonb_build_object('seq', p_seq, 'machine', p_machine));
  return mfg_order_json(p_order);
end $$;

create or replace function public.mfg_op_report(p_actor text, p_role text, p_branch text, p_order text, p_seq int, p_good numeric, p_scrap numeric, p_hours numeric, p_people jsonb, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; p mfg_order_op; wc mfg_workcentre; amt numeric; j text; tx text; pe jsonb; n int := 0;
begin
  select * into o from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  select * into p from mfg_order_op where order_id = p_order and seq = p_seq for update;
  if not found then raise exception 'MFG_NOT_FOUND: operation not found'; end if;
  if p.status <> 'in_progress' then raise exception 'MFG_STATE: operation "%" is %. Start it first', p.name, p.status; end if;
  if coalesce(p_good, 0) < 0 or coalesce(p_scrap, 0) < 0 or coalesce(p_hours, 0) < 0 or coalesce(p_hours, 0) > 200 then raise exception 'MFG_BAD_INPUT: quantities and hours cannot be negative, hours up to 200 per report'; end if;
  if coalesce(p_good, 0) + coalesce(p_scrap, 0) + coalesce(p_hours, 0) = 0 then raise exception 'MFG_BAD_INPUT: report some good quantity, scrap or hours'; end if;
  if p.good_qty + p.scrap_qty + coalesce(p_good, 0) + coalesce(p_scrap, 0) > o.qty * 1.5 then raise exception 'MFG_BAD_INPUT: reported quantity is far above the order quantity of %', o.qty; end if;
  select * into wc from mfg_workcentre where id = p.workcentre_id;
  update mfg_order_op set good_qty = good_qty + coalesce(p_good, 0), scrap_qty = scrap_qty + coalesce(p_scrap, 0), hours = hours + coalesce(p_hours, 0) where id = p.id;
  amt := round(coalesce(p_hours, 0) * wc.cost_h, 2);
  if amt > 0 then
    j := mfg_post_journal(p_actor, p_branch, o.no, 'Conversion cost ' || p.name || ' on ' || o.no, jsonb_build_array(jsonb_build_object('acc', '1260', 'dr', amt), jsonb_build_object('acc', '5500', 'cr', amt)));
    tx := mfg_tx(p_order, p_branch, 'conversion', null, coalesce(p_hours, 0), null, null, wc.cost_h, amt, null, j, p_actor, nullif(p_note, ''), jsonb_build_object('op', p_seq, 'good', p_good, 'scrap', p_scrap));
  end if;
  if p_people is not null and jsonb_typeof(p_people) = 'array' then
    for pe in select * from jsonb_array_elements(p_people) loop
      if btrim(coalesce(pe->>'employee', '')) = '' or coalesce((pe->>'hours')::numeric, 0) <= 0 then raise exception 'MFG_BAD_INPUT: each person needs a name and hours above zero'; end if;
      insert into mfg_labour(id, order_id, op_seq, employee, hours, note, by) values (mfg_new_id('LB'), p_order, p_seq, pe->>'employee', (pe->>'hours')::numeric, nullif(p_note, ''), p_actor); n := n + 1; end loop;
  end if;
  perform mfg_log(p_actor, p_role, p_branch, 'op.report', 'order', p_order, jsonb_build_object('seq', p_seq, 'good', p_good, 'scrap', p_scrap, 'hours', p_hours, 'people', n));
  return jsonb_build_object('amount', amt, 'wip', mfg_wip(p_order), 'op', (select to_jsonb(x) from mfg_order_op x where x.id = p.id));
end $$;

create or replace function public.mfg_op_finish(p_actor text, p_role text, p_branch text, p_order text, p_seq int)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare p mfg_order_op;
begin
  perform 1 from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  select * into p from mfg_order_op where order_id = p_order and seq = p_seq for update;
  if not found then raise exception 'MFG_NOT_FOUND: operation not found'; end if;
  if p.status <> 'in_progress' then raise exception 'MFG_STATE: operation "%" is %, only a running operation can be finished', p.name, p.status; end if;
  update mfg_order_op set status = 'done', finished_at = now() where id = p.id;
  perform mfg_log(p_actor, p_role, p_branch, 'op.finish', 'order', p_order, jsonb_build_object('seq', p_seq));
  return mfg_order_json(p_order);
end $$;

create or replace function public.mfg_op_skip(p_actor text, p_role text, p_branch text, p_order text, p_seq int, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare p mfg_order_op;
begin
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'MFG_REASON_REQUIRED: say why the operation is skipped'; end if;
  perform 1 from mfg_order where id = p_order and branch_id = p_branch and status in ('released','in_progress') for update;
  if not found then raise exception 'MFG_NOT_FOUND: an open order was not found'; end if;
  select * into p from mfg_order_op where order_id = p_order and seq = p_seq for update;
  if not found then raise exception 'MFG_NOT_FOUND: operation not found'; end if;
  if p.status in ('done','skipped') then raise exception 'MFG_STATE: operation "%" is already %', p.name, p.status; end if;
  update mfg_order_op set status = 'skipped', skip_reason = p_reason, finished_at = now() where id = p.id;
  perform mfg_log(p_actor, p_role, p_branch, 'op.skip', 'order', p_order, jsonb_build_object('seq', p_seq, 'reason', p_reason));
  return mfg_order_json(p_order);
end $$;

-- Subcontracting: material goes out (recorded), the processed goods come back with the supplier's fee added to the order's cost.
create or replace function public.mfg_subcon_send(p_actor text, p_role text, p_branch text, p_order text, p_seq int, p_qty numeric, p_supplier text, p_ref text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; p mfg_order_op; prior text; tx text;
begin
  select * into o from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  if o.status not in ('released','in_progress') then raise exception 'MFG_STATE: the order is %', o.status; end if;
  select * into p from mfg_order_op where order_id = p_order and seq = p_seq for update;
  if not found or not p.outside then raise exception 'MFG_NOT_FOUND: that is not a subcontracted operation of this order'; end if;
  if p.status <> 'pending' then raise exception 'MFG_STATE: operation "%" is already %', p.name, p.status; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'MFG_BAD_INPUT: quantity sent must be above zero'; end if;
  if btrim(coalesce(p_supplier, '')) = '' then raise exception 'MFG_BAD_INPUT: say which supplier does the work'; end if;
  select string_agg(q.name, ', ') into prior from mfg_order_op q where q.order_id = p_order and q.seq < p.seq and q.status in ('pending','in_progress') and (q.par_group is null or q.par_group is distinct from p.par_group);
  if prior is not null then raise exception 'MFG_SEQUENCE: finish the earlier operation(s) first: %', prior; end if;
  update mfg_order_op set status = 'in_progress', started_at = now(), started_by = p_actor where id = p.id;
  if o.status = 'released' then update mfg_order set status = 'in_progress', started_at = now() where id = p_order; end if;
  tx := mfg_tx(p_order, p_branch, 'subcon-send', null, p_qty, null, null, 0, 0, null, null, p_actor, nullif(p_ref, ''), jsonb_build_object('op', p_seq, 'supplier', p_supplier));
  perform mfg_log(p_actor, p_role, p_branch, 'subcon.send', 'order', p_order, jsonb_build_object('seq', p_seq, 'qty', p_qty, 'supplier', p_supplier));
  return mfg_order_json(p_order);
end $$;

create or replace function public.mfg_subcon_receive(p_actor text, p_role text, p_branch text, p_order text, p_seq int, p_qty numeric, p_fee numeric, p_ref text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; p mfg_order_op; sent numeric; j text; tx text;
begin
  select * into o from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  select * into p from mfg_order_op where order_id = p_order and seq = p_seq for update;
  if not found or not p.outside then raise exception 'MFG_NOT_FOUND: that is not a subcontracted operation of this order'; end if;
  if p.status <> 'in_progress' then raise exception 'MFG_STATE: nothing was sent out for operation "%" (it is %)', p.name, p.status; end if;
  select coalesce(sum(qty), 0) into sent from mfg_order_tx where order_id = p_order and kind = 'subcon-send' and (detail->>'op')::int = p_seq;
  if p_qty is null or p_qty <= 0 or p_qty > sent then raise exception 'MFG_BAD_INPUT: quantity received must be above zero and not more than the % sent', sent; end if;
  if p_fee is null or p_fee < 0 then raise exception 'MFG_BAD_INPUT: the supplier fee cannot be negative'; end if;
  if p_fee > 0 then
    j := mfg_post_journal(p_actor, p_branch, o.no, 'Subcontract fee ' || p.name || ' on ' || o.no, jsonb_build_array(jsonb_build_object('acc', '1260', 'dr', p_fee), jsonb_build_object('acc', '2110', 'cr', p_fee)));
    tx := mfg_tx(p_order, p_branch, 'subcon', null, p_qty, null, null, round(p_fee / p_qty, 6), p_fee, null, j, p_actor, nullif(p_ref, ''), jsonb_build_object('op', p_seq));
  end if;
  update mfg_order_op set status = 'done', finished_at = now(), good_qty = p_qty where id = p.id;
  perform mfg_log(p_actor, p_role, p_branch, 'subcon.receive', 'order', p_order, jsonb_build_object('seq', p_seq, 'qty', p_qty, 'fee', p_fee));
  return mfg_order_json(p_order);
end $$;

create or replace function public.mfg_downtime_start(p_actor text, p_role text, p_branch text, p_wc text, p_machine text, p_kind text, p_reason text, p_order text, p_seq int)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('DT'); m mfg_machine;
begin
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'MFG_REASON_REQUIRED: say why the work centre stopped'; end if;
  if not exists(select 1 from mfg_workcentre where id = p_wc and branch_id = p_branch) then raise exception 'MFG_NOT_FOUND: work centre not found'; end if;
  begin
    if p_machine is not null then
      select * into m from mfg_machine where id = p_machine and branch_id = p_branch for update;
      if not found or m.workcentre_id <> p_wc then raise exception 'MFG_NOT_FOUND: that machine does not belong to this work centre'; end if;
      insert into mfg_downtime(id, branch_id, workcentre_id, machine_id, order_id, op_seq, kind, reason, prev_status, started_by) values (v_id, p_branch, p_wc, p_machine, p_order, p_seq, coalesce(p_kind, 'unplanned'), btrim(p_reason), m.status, p_actor);
      update mfg_machine set status = 'down' where id = p_machine;
    else
      insert into mfg_downtime(id, branch_id, workcentre_id, order_id, op_seq, kind, reason, started_by) values (v_id, p_branch, p_wc, p_order, p_seq, coalesce(p_kind, 'unplanned'), btrim(p_reason), p_actor);
    end if;
  exception when unique_violation then raise exception 'MFG_STATE: that machine already has open downtime';
            when check_violation then raise exception 'MFG_BAD_INPUT: kind must be planned or unplanned'; end;
  perform mfg_log(p_actor, p_role, p_branch, 'downtime.start', 'downtime', v_id, jsonb_build_object('wc', p_wc, 'machine', p_machine, 'reason', p_reason));
  return (select to_jsonb(x) from mfg_downtime x where id = v_id);
end $$;

create or replace function public.mfg_downtime_end(p_actor text, p_role text, p_branch text, p_id text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare d mfg_downtime;
begin
  select * into d from mfg_downtime where id = p_id and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: downtime record not found'; end if;
  if d.end_at is not null then raise exception 'MFG_STATE: this downtime has already ended'; end if;
  update mfg_downtime set end_at = now(), minutes = round(extract(epoch from now() - start_at) / 60.0, 2), ended_by = p_actor where id = p_id;
  if d.machine_id is not null and (select status from mfg_machine where id = d.machine_id) = 'down' then update mfg_machine set status = coalesce(d.prev_status, 'available') where id = d.machine_id; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'downtime.end', 'downtime', p_id, '{}'::jsonb);
  return (select to_jsonb(x) from mfg_downtime x where id = p_id);
end $$;

-- ============================================================================================================
-- Finished goods, completion, closing, reversals
-- ============================================================================================================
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

-- Closing clears the work-in-process balance of the order into Production Variance and freezes the order.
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

-- Reverse a labour, subcontract or scrap entry (never a stock movement: stock is corrected with a return).
create or replace function public.mfg_tx_reverse(p_actor text, p_role text, p_branch text, p_tx text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t mfg_order_tx; o mfg_order; j text; r text; ls jsonb; amt numeric;
begin
  if btrim(coalesce(p_reason, '')) = '' then raise exception 'MFG_REASON_REQUIRED: say why this entry is reversed'; end if;
  select * into t from mfg_order_tx where id = p_tx and branch_id = p_branch;
  if not found then raise exception 'MFG_NOT_FOUND: transaction not found'; end if;
  select * into o from mfg_order where id = t.order_id for update;
  if o.status not in ('released','in_progress','completed') then raise exception 'MFG_STATE: the order is %, its entries can no longer be reversed', o.status; end if;
  if t.kind not in ('conversion','subcon','scrap') then raise exception 'MFG_NOT_REVERSIBLE: only labour/machine hours, subcontract fees and scrap entries can be reversed here. Use a return for material'; end if;
  if t.reversal_of is not null then raise exception 'MFG_NOT_REVERSIBLE: that entry is itself a reversal'; end if;
  if exists(select 1 from mfg_order_tx where reversal_of = p_tx) then raise exception 'MFG_ALREADY_REVERSED: that entry was already reversed'; end if;
  amt := abs(t.amount);
  ls := case t.kind when 'conversion' then jsonb_build_array(jsonb_build_object('acc', '5500', 'dr', amt), jsonb_build_object('acc', '1260', 'cr', amt))
                    when 'subcon' then jsonb_build_array(jsonb_build_object('acc', '2110', 'dr', amt), jsonb_build_object('acc', '1260', 'cr', amt))
                    else jsonb_build_array(jsonb_build_object('acc', '1260', 'dr', amt), jsonb_build_object('acc', '5110', 'cr', amt)) end;
  j := mfg_post_journal(p_actor, p_branch, o.no, 'Reversal of ' || t.no, ls);
  r := mfg_tx(t.order_id, p_branch, t.kind, t.product_id, -t.qty, t.lot, t.loc, t.unit_cost, -t.amount, null, j, p_actor, p_reason, jsonb_build_object('reverses', t.no), p_tx);
  if t.kind = 'scrap' then update mfg_order_line set scrapped_qty = scrapped_qty - t.qty where order_id = t.order_id and component = t.product_id; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'tx.reverse', 'order', t.order_id, jsonb_build_object('tx', t.no, 'reason', p_reason));
  return jsonb_build_object('reversal', r, 'wip', mfg_wip(t.order_id));
end $$;

-- ============================================================================================================
-- Reports
-- ============================================================================================================
create or replace function public.mfg_wip_report(p_branch text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('orders', coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'no', o.no, 'product', o.product_id, 'status', o.status, 'qty', o.qty, 'due', o.due,
      'received', coalesce((select sum(qty) from mfg_order_tx t where t.order_id = o.id and t.kind = 'receipt'), 0),
      'wip', mfg_wip(o.id),
      'material', coalesce((select sum(amount) from mfg_order_tx t where t.order_id = o.id and t.kind in ('issue','return','scrap')), 0),
      'conversion', coalesce((select sum(amount) from mfg_order_tx t where t.order_id = o.id and t.kind in ('conversion','subcon','applied')), 0)) order by o.no), '[]'::jsonb),
    'total_wip', coalesce(sum(mfg_wip(o.id)), 0))
  from mfg_order o where o.branch_id = p_branch and o.status in ('released','in_progress','completed') $$;

create or replace function public.mfg_downtime_report(p_branch text, p_from date, p_to date) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('workcentre', w.code, 'events', x.n, 'minutes', round(x.m, 2), 'unplanned_minutes', round(x.u, 2), 'open', x.o) order by w.code), '[]'::jsonb)
  from mfg_workcentre w join (select workcentre_id, count(*) n, coalesce(sum(minutes), 0) m, coalesce(sum(minutes) filter (where kind = 'unplanned'), 0) u, count(*) filter (where end_at is null) o
      from mfg_downtime where branch_id = p_branch and start_at::date between p_from and p_to group by 1) x on x.workcentre_id = w.id $$;

-- ============================================================================================================
-- Lock down
-- ============================================================================================================
alter table public.mfg_order enable row level security; alter table public.mfg_order_line enable row level security; alter table public.mfg_order_op enable row level security;
alter table public.mfg_order_tx enable row level security; alter table public.mfg_labour enable row level security; alter table public.mfg_downtime enable row level security;
revoke all on public.mfg_order, public.mfg_order_line, public.mfg_order_op, public.mfg_order_tx, public.mfg_labour, public.mfg_downtime from anon, authenticated;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like 'mfg\_%' or p.proname = 'wms_post_move') loop
    execute 'revoke execute on function ' || f.sig || ' from public, anon, authenticated'; end loop; end $$;
insert into public.mfg_schema_version(version, name) values (3, 'execution') on conflict (version) do nothing;
