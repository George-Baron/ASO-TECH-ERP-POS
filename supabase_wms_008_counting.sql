-- ASO-TECH WMS, migration 008: stock counting, customer returns, quality hold. Additive; run after 007.
-- Counting: a count freezes a snapshot of the chosen bins, people count (blind or not), a manager/admin reviews and posts the differences as 'adjust' moves.
-- Returns: goods coming back are received into the receiving bay (restock), quarantine, or damaged, never straight into a pick bin.
-- Quality: hold moves stock from a bin to quarantine; a decision releases it to a bin, scraps it, or returns it to the supplier.
-- Rollback: supabase_wms_008_counting_down.sql

create table if not exists public.wms_count(
  id text primary key, no text not null, branch_id text not null, locs text[] not null, blind boolean not null default true,
  status text not null default 'open' check (status in ('open','review','posted','cancelled')),
  reason text, created_by text, created_at timestamptz not null default now(), closed_at timestamptz, posted_at timestamptz, posted_by text);
create table if not exists public.wms_count_line(
  id text primary key, count_id text not null references public.wms_count(id), loc text not null, product text not null, lot text not null default '',
  expected numeric not null, counted numeric check (counted is null or counted >= 0), counted_by text, recount boolean not null default false, delta_posted numeric,
  unique (count_id, loc, product, lot));
create table if not exists public.wms_return(
  id text primary key, no text not null, branch_id text not null, do_id text, product text not null, lot text not null default '', qty numeric not null check (qty > 0),
  reason text not null, disposition text not null check (disposition in ('restock','quarantine','damaged')), loc text not null, created_by text, created_at timestamptz not null default now());
alter table public.wms_count enable row level security; alter table public.wms_count_line enable row level security; alter table public.wms_return enable row level security;
revoke all on public.wms_count, public.wms_count_line, public.wms_return from anon, authenticated;

create or replace function public.wms_sys_loc(p_branch text, p_type text) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select id from records where coll = 'locations' and branch_id = p_branch and data->>'type' = p_type and not coalesce((data->>'del')::boolean, false) order by id limit 1 $$;

create or replace function public.wms_count_json(p_id text, p_hide boolean) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(c) || jsonb_build_object('lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'loc', l.loc, 'loc_name', lo.data->>'name', 'product', l.product, 'pname', p.data->>'name', 'lot', l.lot,
      'expected', case when p_hide then null else l.expected end, 'counted', l.counted, 'recount', l.recount, 'variance', case when p_hide or l.counted is null then null else l.counted - l.expected end)
      order by lo.data->>'name', p.data->>'name', l.lot)
    from wms_count_line l left join records lo on lo.coll = 'locations' and lo.id = l.loc left join records p on p.coll = 'products' and p.id = l.product where l.count_id = c.id), '[]'::jsonb))
  from wms_count c where c.id = p_id $$;

create or replace function public.wms_count_create(p_key text, p_actor text, p_role text, p_branch text, p_locs text[], p_blind boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; v_id text; v_no text; l text; lt jsonb; v_n int; v_res jsonb;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'count') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  if p_locs is null or cardinality(p_locs) = 0 then raise exception 'WMS_BAD_LINES: choose at least one bin to count'; end if;
  perform pg_advisory_xact_lock(hashtextextended('wms_count|' || p_branch, 0));
  foreach l in array p_locs loop
    select data into lt from records where coll = 'locations' and id = l and branch_id = p_branch;
    if lt is null or coalesce((lt->>'del')::boolean, false) then raise exception 'WMS_NO_LOCATION: location % does not exist', l; end if;
    if lt->>'type' in ('zone','aisle','rack','shelf') then raise exception 'WMS_CONTAINER: % is a %, choose its bins', lt->>'name', lt->>'type'; end if;
    if exists (select 1 from wms_count c where c.branch_id = p_branch and c.status in ('open','review') and l = any (c.locs)) then
      raise exception 'WMS_COUNT_OVERLAP: % is already in an unfinished count', lt->>'name'; end if;
  end loop;
  v_id := 'CT' || replace(gen_random_uuid()::text, '-', ''); v_no := 'CNT-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('CNT|' || p_branch)::text, 4, '0');
  insert into wms_count(id, no, branch_id, locs, blind, created_by) values (v_id, v_no, p_branch, p_locs, coalesce(p_blind, true), p_actor);
  insert into wms_count_line(id, count_id, loc, product, lot, expected)
    select 'CL' || replace(gen_random_uuid()::text, '-', ''), v_id, g.loc, g.product, g.lot, g.q from (
      select m.data->>'loc' as loc, m.data->>'p' as product, coalesce(m.data->>'lot','') as lot, sum((m.data->>'q')::numeric) as q
      from records m where m.coll = 'moves' and m.data->>'loc' = any (p_locs) group by 1, 2, 3 having sum((m.data->>'q')::numeric) > 0) g;
  get diagnostics v_n = row_count;
  v_res := jsonb_build_object('id', v_id, 'no', v_no, 'lines', v_n, 'blind', coalesce(p_blind, true), 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'count_create', 'count', v_id, v_res);
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

create or replace function public.wms_count_submit(p_key text, p_actor text, p_role text, p_branch text, p_count text, p_loc text, p_product text, p_lot text, p_qty numeric)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; c wms_count; ln wms_count_line; v_res jsonb; v_lot text := coalesce(p_lot, '');
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'count_submit') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  select * into c from wms_count where id = p_count for update;
  if c.id is null or c.branch_id <> p_branch then raise exception 'WMS_NO_COUNT: that count does not exist'; end if;
  if c.status <> 'open' then raise exception 'WMS_COUNT_STATE: this count is %, no more counting', c.status; end if;
  if not (p_loc = any (c.locs)) then raise exception 'WMS_WRONG_LOCATION: that bin is not part of this count'; end if;
  if p_qty is null or p_qty < 0 then raise exception 'WMS_BAD_QTY: the counted quantity cannot be negative'; end if;
  if not exists (select 1 from records where coll = 'products' and id = p_product and not coalesce((data->>'del')::boolean, false)) then raise exception 'WMS_NO_PRODUCT: product does not exist'; end if;
  select * into ln from wms_count_line where count_id = p_count and loc = p_loc and product = p_product and lot = v_lot for update;
  if ln.id is null then
    insert into wms_count_line(id, count_id, loc, product, lot, expected, counted, counted_by) values ('CL' || replace(gen_random_uuid()::text, '-', ''), p_count, p_loc, p_product, v_lot, 0, p_qty, p_actor);
  else update wms_count_line set counted = p_qty, counted_by = p_actor, recount = false where id = ln.id; end if;
  v_res := jsonb_build_object('count', c.no, 'product', p_product, 'loc', p_loc, 'counted', p_qty, 'unexpected', ln.id is null, 'replay', false);
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

-- Close counting: every line must have a count. Moves the count to review.
create or replace function public.wms_count_close(p_actor text, p_role text, p_branch text, p_count text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare c wms_count; v_un int;
begin
  select * into c from wms_count where id = p_count for update;
  if c.id is null or c.branch_id <> p_branch then raise exception 'WMS_NO_COUNT: that count does not exist'; end if;
  if c.status <> 'open' then raise exception 'WMS_COUNT_STATE: this count is already %', c.status; end if;
  select count(*) into v_un from wms_count_line where count_id = p_count and counted is null;
  if v_un > 0 then raise exception 'WMS_UNCOUNTED: % line(s) have not been counted. Count them, or count them as 0 if the shelf is empty', v_un; end if;
  update wms_count set status = 'review', closed_at = now() where id = p_count;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'count_close', 'count', p_count, '{}'::jsonb);
  return jsonb_build_object('count', c.no, 'status', 'review');
end $$;

-- Ask for recounts of chosen lines (count goes back to open; those lines are cleared).
create or replace function public.wms_count_recount(p_actor text, p_role text, p_branch text, p_count text, p_lines text[])
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare c wms_count; v_n int;
begin
  select * into c from wms_count where id = p_count for update;
  if c.id is null or c.branch_id <> p_branch then raise exception 'WMS_NO_COUNT: that count does not exist'; end if;
  if c.status <> 'review' then raise exception 'WMS_COUNT_STATE: only a count in review can be sent back, this one is %', c.status; end if;
  update wms_count_line set counted = null, recount = true where count_id = p_count and id = any (p_lines); get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'WMS_NOT_FOUND: none of those lines belong to this count'; end if;
  update wms_count set status = 'open', closed_at = null where id = p_count;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'count_recount', 'count', p_count, jsonb_build_object('lines', v_n));
  return jsonb_build_object('count', c.no, 'status', 'open', 'recount_lines', v_n);
end $$;

create or replace function public.wms_count_post(p_key text, p_actor text, p_role text, p_branch text, p_count text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; c wms_count; ln record; v_cost numeric; v_adj int := 0; v_val numeric := 0; v_res jsonb; v_var int;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'count_post') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  select * into c from wms_count where id = p_count for update;
  if c.id is null or c.branch_id <> p_branch then raise exception 'WMS_NO_COUNT: that count does not exist'; end if;
  if c.status <> 'review' then raise exception 'WMS_COUNT_STATE: only a count in review can be posted, this one is %', c.status; end if;
  select count(*) into v_var from wms_count_line where count_id = p_count and counted <> expected;
  if v_var > 0 and length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'WMS_REASON_REQUIRED: give a reason for the stock differences'; end if;
  for ln in select * from wms_count_line where count_id = p_count and counted <> expected order by loc, product, lot loop
    select coalesce((data->>'cost')::numeric, 0) into v_cost from records where coll = 'products' and id = ln.product;
    perform wms_post_move(null, p_actor, p_role, p_branch, ln.product, ln.loc, ln.counted - ln.expected, 'adjust', c.no, v_cost, ln.lot, false);
    update wms_count_line set delta_posted = ln.counted - ln.expected where id = ln.id;
    v_adj := v_adj + 1; v_val := v_val + (ln.counted - ln.expected) * v_cost;
  end loop;
  update wms_count set status = 'posted', posted_at = now(), posted_by = p_actor, reason = p_reason where id = p_count;
  v_res := jsonb_build_object('count', c.no, 'adjusted', v_adj, 'value', v_val, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'count_post', 'count', p_count, v_res || jsonb_build_object('reason', p_reason));
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

create or replace function public.wms_count_cancel(p_actor text, p_role text, p_branch text, p_count text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare c wms_count;
begin
  select * into c from wms_count where id = p_count for update;
  if c.id is null or c.branch_id <> p_branch then raise exception 'WMS_NO_COUNT: that count does not exist'; end if;
  if c.status not in ('open','review') then raise exception 'WMS_COUNT_STATE: this count is already %', c.status; end if;
  update wms_count set status = 'cancelled' where id = p_count;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'count_cancel', 'count', p_count, '{}'::jsonb);
  return jsonb_build_object('count', c.no, 'status', 'cancelled');
end $$;

-- Customer return. Optional delivery order: the product must be on it and the total returned cannot exceed what was ordered.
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

-- Quality hold: bin -> quarantine. Held or reserved stock cannot be pulled out from under an order.
create or replace function public.wms_quality_hold(p_key text, p_actor text, p_role text, p_branch text, p_product text, p_lot text, p_from text, p_qty numeric, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; v_q text; v_cost numeric; v_free numeric; v_no text; v_res jsonb;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'qhold') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  if p_qty is null or p_qty <= 0 then raise exception 'WMS_BAD_QTY: quantity must be above zero'; end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'WMS_REASON_REQUIRED: say why the stock is being held'; end if;
  v_q := wms_sys_loc(p_branch, 'quarantine'); if v_q is null then raise exception 'WMS_NO_LOCATION: this branch has no quarantine location. Create one first'; end if;
  if p_from = v_q then raise exception 'WMS_SAME_LOCATION: that stock is already in quarantine'; end if;
  -- free = on hand minus holds for draft orders minus open replenishment tasks (expired lots are allowed here: they are exactly what needs holding)
  select coalesce((select sum((m.data->>'q')::numeric) from records m where m.coll = 'moves' and m.data->>'p' = p_product and m.data->>'loc' = p_from and coalesce(m.data->>'lot','') = coalesce(p_lot,'')), 0)
       - coalesce((select sum(r.qty) from wms_reservation r join records d on d.coll = 'dos' and d.id = r.do_id and d.data->>'status' = 'draft' where r.status = 'active' and r.product = p_product and r.loc = p_from and r.lot = coalesce(p_lot,'')), 0)
       - coalesce((select sum(t.qty) from wms_repl_task t where t.status = 'open' and t.product = p_product and t.from_loc = p_from and t.lot = coalesce(p_lot,'')), 0) into v_free;
  if p_qty > v_free and v_free + 0 < p_qty and exists (select 1 from records m where m.coll = 'moves' and m.data->>'p' = p_product and m.data->>'loc' = p_from and coalesce(m.data->>'lot','') = coalesce(p_lot,'') having sum((m.data->>'q')::numeric) >= p_qty)
    then raise exception 'WMS_HELD: only % of that stock is free, the rest is held for orders or replenishment', greatest(v_free, 0); end if;
  select coalesce((data->>'cost')::numeric, 0) into v_cost from records where coll = 'products' and id = p_product;
  v_no := 'QH-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('QH|' || p_branch)::text, 4, '0');
  perform wms_post_move(null, p_actor, p_role, p_branch, p_product, p_from, -p_qty, 'transfer', v_no, v_cost, coalesce(p_lot,''), false);
  perform wms_post_move(null, p_actor, p_role, p_branch, p_product, v_q, p_qty, 'transfer', v_no, v_cost, coalesce(p_lot,''), false);
  v_res := jsonb_build_object('hold', v_no, 'qty', p_qty, 'loc', v_q, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'quality_hold', 'product', p_product, v_res || jsonb_build_object('reason', p_reason, 'from', p_from, 'lot', p_lot));
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

-- Quality decision on stock sitting in quarantine: release to a bin, scrap (adjust), or send back to the supplier (vreturn).
create or replace function public.wms_quality_decide(p_key text, p_actor text, p_role text, p_branch text, p_product text, p_lot text, p_qty numeric, p_decision text, p_to text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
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
    if v_t not in ('bin','storage','receiving') then raise exception 'WMS_BAD_TARGET: release goes to a bin or the receiving bay, not %', v_t; end if;
    perform wms_post_move(null, p_actor, p_role, p_branch, p_product, v_q, -p_qty, 'transfer', v_no, v_cost, coalesce(p_lot,''), false);
    perform wms_post_move(null, p_actor, p_role, p_branch, p_product, p_to, p_qty, 'transfer', v_no, v_cost, coalesce(p_lot,''), false);
  else
    perform wms_post_move(null, p_actor, p_role, p_branch, p_product, v_q, -p_qty, case p_decision when 'scrap' then 'adjust' else 'vreturn' end, v_no, v_cost, coalesce(p_lot,''), false);
  end if;
  v_res := jsonb_build_object('decision', v_no, 'kind', p_decision, 'qty', p_qty, 'value', p_qty * v_cost, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'quality_decide', 'product', p_product, v_res || jsonb_build_object('reason', p_reason, 'to', p_to, 'lot', p_lot));
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

revoke execute on function public.wms_sys_loc(text,text), public.wms_count_json(text,boolean), public.wms_count_create(text,text,text,text,text[],boolean), public.wms_count_submit(text,text,text,text,text,text,text,text,numeric),
  public.wms_count_close(text,text,text,text), public.wms_count_recount(text,text,text,text,text[]), public.wms_count_post(text,text,text,text,text,text), public.wms_count_cancel(text,text,text,text),
  public.wms_return_receive(text,text,text,text,text,text,text,numeric,text,text), public.wms_quality_hold(text,text,text,text,text,text,text,numeric,text),
  public.wms_quality_decide(text,text,text,text,text,text,numeric,text,text,text) from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (8, 'counting') on conflict (version) do nothing;
