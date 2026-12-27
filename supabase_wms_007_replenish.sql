-- ASO-TECH WMS, migration 007: cross-dock and replenishment. Additive; run after 006.
-- Cross-dock: goods that are still in the RECEIVING BAY can be held straight for a waiting delivery order and picked from there, skipping put-away.
-- Replenishment: min/max rules per pick-face bin create move tasks from bulk storage. Open tasks and cross-dock holds protect that stock from being picked or put away.
-- This file also replaces wms_free (now counts replenishment holds), wms_reserve_inner (a cross-docked line is skipped) and wms_putaway (refuses held stock).
-- Rollback: supabase_wms_007_replenish_down.sql

create table if not exists public.wms_repl_rule(
  id text primary key, branch_id text not null, product text not null, loc text not null,
  min_qty numeric not null check (min_qty >= 0), max_qty numeric not null check (max_qty > 0), active boolean not null default true,
  created_at timestamptz not null default now(), check (max_qty > min_qty));
create unique index if not exists wms_repl_rule_uq on public.wms_repl_rule(branch_id, product, loc);
create table if not exists public.wms_repl_task(
  id text primary key, no text not null, branch_id text not null, rule_id text not null, product text not null, from_loc text not null, to_loc text not null, lot text not null default '',
  qty numeric not null check (qty > 0), done_qty numeric, status text not null default 'open' check (status in ('open','done','cancelled')),
  created_at timestamptz not null default now(), done_at timestamptz, done_by text);
create index if not exists wms_repl_task_open_idx on public.wms_repl_task(product, from_loc) where status = 'open';
alter table public.wms_repl_rule enable row level security; alter table public.wms_repl_task enable row level security;
revoke all on public.wms_repl_rule, public.wms_repl_task from anon, authenticated;

-- Free stock per bin and lot in locations of the given types: on hand minus holds for draft orders minus open replenishment tasks; expired lots left out.
create or replace function public.wms_free_t(p_branch text, p_product text, p_types text[], p_skip_loc text default null)
returns table(loc text, lot text, free numeric, exp text) language sql stable security definer set search_path = public, pg_temp as $$
  with oh as (
    select m.data->>'loc' as loc, coalesce(m.data->>'lot','') as lot, sum((m.data->>'q')::numeric) as q from records m
    where m.coll = 'moves' and m.branch_id = p_branch and m.data->>'p' = p_product group by 1, 2 having sum((m.data->>'q')::numeric) > 0),
  hold as (
    select h.loc, h.lot, sum(h.q) as q from (
      select r.loc, r.lot, r.qty as q from wms_reservation r join records d on d.coll = 'dos' and d.id = r.do_id and d.data->>'status' = 'draft'
        where r.status = 'active' and r.branch_id = p_branch and r.product = p_product
      union all
      select t.from_loc, t.lot, t.qty from wms_repl_task t where t.status = 'open' and t.branch_id = p_branch and t.product = p_product) h group by 1, 2),
  e as (select lt.data->>'no' as no, lt.data->>'exp' as exp from records lt where lt.coll = 'lots' and lt.data->>'p' = p_product)
  select oh.loc, oh.lot, oh.q - coalesce(hold.q, 0) as free, coalesce((select e.exp from e where e.no = oh.lot limit 1), '') as exp
  from oh join records l on l.coll = 'locations' and l.id = oh.loc and l.branch_id = p_branch
  left join hold on hold.loc = oh.loc and hold.lot = oh.lot
  where l.data->>'type' = any (p_types) and not coalesce((l.data->>'del')::boolean, false) and coalesce(l.data->>'status','active') = 'active'
    and oh.q - coalesce(hold.q, 0) > 0 and (p_skip_loc is null or oh.loc <> p_skip_loc)
    and not (coalesce((select e.exp from e where e.no = oh.lot limit 1), '') <> '' and (select e.exp from e where e.no = oh.lot limit 1) < to_char(now(), 'YYYY-MM-DD')) $$;

create or replace function public.wms_free(p_branch text, p_product text, p_skip_loc text default null)
returns table(loc text, lot text, free numeric, exp text) language sql stable security definer set search_path = public, pg_temp as $$
  select * from wms_free_t(p_branch, p_product, array['bin','storage'], p_skip_loc) $$;

-- Reserve a draft order. A product line that is already fully held (cross-dock) is skipped. All or nothing for the rest.
create or replace function public.wms_reserve_inner(p_branch text, p_do text, p_wave text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb; l jsonb; want jsonb := '{}'::jsonb; k text; need numeric; have numeric; r record; take numeric; pr jsonb; v_n int := 0; tracked boolean; v_skipped int := 0; v_prods int := 0;
begin
  select data into d from records where coll = 'dos' and id = p_do for update;
  if d is null or coalesce((d->>'del')::boolean, false) then raise exception 'WMS_NO_DO: delivery order % does not exist', p_do; end if;
  if coalesce(d->>'branchId','') <> coalesce(p_branch,'') then raise exception 'WMS_BRANCH: that order belongs to another branch'; end if;
  if d->>'status' <> 'draft' then raise exception 'WMS_DO_STATE: order % is % and cannot be reserved', d->>'no', d->>'status'; end if;
  if exists (select 1 from wms_reservation where do_id = p_do and status in ('picked','short')) then raise exception 'WMS_ALREADY_RESERVED: order % is already being picked', d->>'no'; end if;
  if jsonb_typeof(d->'lines') <> 'array' or jsonb_array_length(d->'lines') = 0 then raise exception 'WMS_BAD_LINES: order % has no lines', d->>'no'; end if;
  for l in select * from jsonb_array_elements(d->'lines') loop
    want := jsonb_set(want, array[l->>'p'], to_jsonb(coalesce((want->>(l->>'p'))::numeric, 0) + coalesce((l->>'q')::numeric, 0)));
  end loop;
  for k in select jsonb_object_keys(want) loop
    v_prods := v_prods + 1;
    select coalesce(sum(qty), 0) into have from wms_reservation where do_id = p_do and status = 'active' and product = k;
    need := (want->>k)::numeric - have;
    if need <= 0 then v_skipped := v_skipped + 1; continue; end if;
    select data into pr from records where coll = 'products' and id = k;
    if pr is null then raise exception 'WMS_NO_PRODUCT: a product on order % no longer exists', d->>'no'; end if;
    tracked := coalesce(pr->>'track','') in ('lot','serial');
    for r in select f.loc, f.lot, f.free, f.exp from wms_free(p_branch, k) f
        order by case when tracked then coalesce(nullif(f.exp,''),'9999') else '' end, case when tracked then f.lot else '' end, f.free desc, f.loc loop
      exit when need <= 0;
      take := least(r.free, need);
      insert into wms_reservation(id, branch_id, do_id, wave_id, product, loc, lot, qty) values ('RS' || replace(gen_random_uuid()::text,'-',''), p_branch, p_do, p_wave, k, r.loc, r.lot, take);
      need := need - take; v_n := v_n + 1;
    end loop;
    if need > 0 then raise exception 'WMS_SHORT: not enough free stock for % on order % (short by %)', pr->>'name', d->>'no', need; end if;
  end loop;
  if v_skipped = v_prods then raise exception 'WMS_ALREADY_RESERVED: order % already has stock held', d->>'no'; end if;
  return jsonb_build_object('do', p_do, 'no', d->>'no', 'holds', v_n, 'already_held_lines', v_skipped);
end $$;

create or replace function public.wms_putaway(p_key text, p_actor text, p_role text, p_branch text, p_product text, p_lot text, p_qty numeric, p_from text, p_to text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; v_have numeric; v_free numeric; v_from text := p_from; v_cost numeric; a jsonb; b jsonb; v_res jsonb; v_type text;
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
end $$;


-- ---------- cross-dock ----------
create or replace function public.wms_xdock_plan(p_branch text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare p record; r record; v_free numeric; out jsonb := '[]'::jsonb; need numeric; v_have numeric;
begin
  for p in select distinct data->>'p' as product from records where coll = 'moves' and branch_id = p_branch and data->>'loc' in (select id from records where coll = 'locations' and branch_id = p_branch and data->>'type' = 'receiving') loop
    select coalesce(sum(f.free), 0) into v_free from wms_free_t(p_branch, p.product, array['receiving']) f;
    if v_free <= 0 then continue; end if;
    for r in select d.id, d.data->>'no' as no, coalesce(c.data->>'name','') as customer,
               (select coalesce(sum((x->>'q')::numeric), 0) from jsonb_array_elements(d.data->'lines') x where x->>'p' = p.product) as want
             from records d left join records c on c.coll = 'partners' and c.id = d.data->>'custId'
             where d.coll = 'dos' and d.branch_id = p_branch and d.data->>'status' = 'draft' and not coalesce((d.data->>'del')::boolean, false)
               and exists (select 1 from jsonb_array_elements(d.data->'lines') x where x->>'p' = p.product)
             order by coalesce((d.data->>'t')::numeric, 0), d.data->>'no' loop
      select coalesce(sum(qty), 0) into v_have from wms_reservation where do_id = r.id and status in ('active','picked','short') and product = p.product;
      need := r.want - v_have;
      if need > 0 and need <= v_free then
        out := out || jsonb_build_array(jsonb_build_object('product', p.product, 'pname', (select data->>'name' from records where coll = 'products' and id = p.product), 'do', r.id, 'do_no', r.no, 'customer', r.customer, 'qty', need));
        v_free := v_free - need;
      end if;
    end loop;
  end loop;
  return out;
end $$;

create or replace function public.wms_xdock_apply(p_key text, p_actor text, p_role text, p_branch text, p_do text, p_product text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; d jsonb; want numeric; have numeric; need numeric; r record; take numeric; v_res jsonb; v_n int := 0; pr jsonb; tracked boolean;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'xdock') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  perform pg_advisory_xact_lock(hashtextextended('wms_res|' || p_branch, 0));
  select data into d from records where coll = 'dos' and id = p_do for update;
  if d is null or coalesce((d->>'del')::boolean, false) then raise exception 'WMS_NO_DO: delivery order does not exist'; end if;
  if coalesce(d->>'branchId','') <> coalesce(p_branch,'') then raise exception 'WMS_BRANCH: that order belongs to another branch'; end if;
  if d->>'status' <> 'draft' then raise exception 'WMS_DO_STATE: order % is % and cannot be reserved', d->>'no', d->>'status'; end if;
  if exists (select 1 from wms_reservation where do_id = p_do and status in ('picked','short')) then raise exception 'WMS_ALREADY_RESERVED: order % is already being picked', d->>'no'; end if;
  select coalesce(sum((x->>'q')::numeric), 0) into want from jsonb_array_elements(coalesce(d->'lines','[]'::jsonb)) x where x->>'p' = p_product;
  if want = 0 then raise exception 'WMS_NOT_FOUND: that product is not on order %', d->>'no'; end if;
  select coalesce(sum(qty), 0) into have from wms_reservation where do_id = p_do and status = 'active' and product = p_product;
  need := want - have; if need <= 0 then raise exception 'WMS_ALREADY_RESERVED: that line already has stock held'; end if;
  select data into pr from records where coll = 'products' and id = p_product; tracked := coalesce(pr->>'track','') in ('lot','serial');
  for r in select f.loc, f.lot, f.free, f.exp from wms_free_t(p_branch, p_product, array['receiving']) f
      order by case when tracked then coalesce(nullif(f.exp,''),'9999') else '' end, case when tracked then f.lot else '' end, f.free desc, f.loc loop
    exit when need <= 0; take := least(r.free, need);
    insert into wms_reservation(id, branch_id, do_id, product, loc, lot, qty) values ('RS' || replace(gen_random_uuid()::text,'-',''), p_branch, p_do, p_product, r.loc, r.lot, take);
    need := need - take; v_n := v_n + 1;
  end loop;
  if need > 0 then raise exception 'WMS_SHORT: only part of % is in the receiving bay (short by %)', pr->>'name', need; end if;
  v_res := jsonb_build_object('do', p_do, 'no', d->>'no', 'product', p_product, 'holds', v_n, 'qty', want - have, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'xdock', 'do', p_do, v_res);
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

-- ---------- replenishment ----------
create or replace function public.wms_repl_rule_save(p_actor text, p_role text, p_branch text, p_id text, p_product text, p_loc text, p_min numeric, p_max numeric, p_active boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare l jsonb; v_id text := p_id; r wms_repl_rule; cap numeric;
begin
  select data into l from records where coll = 'locations' and id = p_loc and branch_id = p_branch;
  if l is null or coalesce((l->>'del')::boolean, false) then raise exception 'WMS_NO_LOCATION: location does not exist'; end if;
  if l->>'type' not in ('bin','storage') then raise exception 'WMS_BAD_RULE: the pick face must be a bin'; end if;
  if not exists (select 1 from records where coll = 'products' and id = p_product and not coalesce((data->>'del')::boolean,false)) then raise exception 'WMS_NO_PRODUCT: product does not exist'; end if;
  if p_min is null or p_max is null or p_min < 0 or p_max <= p_min then raise exception 'WMS_BAD_RULE: the maximum must be above the minimum, and the minimum cannot be negative'; end if;
  cap := coalesce((l->>'capacity')::numeric, 0); if cap > 0 and p_max > cap then raise exception 'WMS_BAD_RULE: the maximum % is more than the bin capacity %', p_max, cap; end if;
  begin
    if v_id is null then v_id := 'RR' || replace(gen_random_uuid()::text, '-', '');
      insert into wms_repl_rule(id, branch_id, product, loc, min_qty, max_qty, active) values (v_id, p_branch, p_product, p_loc, p_min, p_max, coalesce(p_active, true)) returning * into r;
    else
      update wms_repl_rule set product = p_product, loc = p_loc, min_qty = p_min, max_qty = p_max, active = coalesce(p_active, active) where id = v_id and branch_id = p_branch returning * into r;
      if r.id is null then raise exception 'WMS_NOT_FOUND: rule does not exist'; end if;
    end if;
  exception when unique_violation then raise exception 'WMS_DUPLICATE: that product already has a rule for that bin'; end;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'repl_rule', 'rule', v_id, to_jsonb(r));
  return to_jsonb(r);
end $$;

create or replace function public.wms_repl_generate(p_actor text, p_role text, p_branch text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare ru record; have numeric; inflow numeric; need numeric; cap numeric; f record; take numeric; v_created int := 0; v_short jsonb := '[]'::jsonb; v_got numeric; tracked boolean; pr jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('wms_res|' || p_branch, 0));
  for ru in select * from wms_repl_rule where branch_id = p_branch and active order by created_at loop
    select coalesce(sum((data->>'q')::numeric), 0) into have from records where coll = 'moves' and data->>'p' = ru.product and data->>'loc' = ru.loc;
    select coalesce(sum(qty), 0) into inflow from wms_repl_task where status = 'open' and rule_id = ru.id;
    if have + inflow >= ru.min_qty then continue; end if;
    need := ru.max_qty - have - inflow;
    select coalesce((data->>'capacity')::numeric, 0) into cap from records where coll = 'locations' and id = ru.loc;
    if cap > 0 then need := least(need, cap - (select coalesce(sum((data->>'q')::numeric), 0) from records where coll = 'moves' and data->>'loc' = ru.loc) - inflow); end if;
    if need <= 0 then continue; end if;
    select data into pr from records where coll = 'products' and id = ru.product; tracked := coalesce(pr->>'track','') in ('lot','serial'); v_got := 0;
    for f in select * from wms_free(p_branch, ru.product, ru.loc) order by case when tracked then coalesce(nullif(exp,''),'9999') else '' end, case when tracked then lot else '' end, free desc, loc loop
      exit when need <= 0; take := least(f.free, need);
      insert into wms_repl_task(id, no, branch_id, rule_id, product, from_loc, to_loc, lot, qty) values ('RT' || replace(gen_random_uuid()::text,'-',''),
        'RPL-' || wms_branch_code(p_branch) || '-W-' || lpad(wms_next('RPL|' || p_branch)::text, 4, '0'), p_branch, ru.id, ru.product, f.loc, ru.loc, f.lot, take);
      need := need - take; v_got := v_got + take; v_created := v_created + 1;
    end loop;
    if v_got = 0 then v_short := v_short || jsonb_build_array(jsonb_build_object('product', ru.product, 'loc', ru.loc, 'have', have)); end if;
  end loop;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'repl_generate', 'branch', p_branch, jsonb_build_object('created', v_created, 'no_source', v_short));
  return jsonb_build_object('created', v_created, 'no_source', v_short);
end $$;

create or replace function public.wms_repl_confirm(p_key text, p_actor text, p_role text, p_branch text, p_task text, p_from text, p_to text, p_qty numeric)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_old jsonb; t wms_repl_task; v_cost numeric; v_res jsonb;
begin
  if p_key is null then raise exception 'WMS_NO_KEY: an idempotency key is required'; end if;
  insert into wms_idempotency(key, scope) values (p_key, 'repl') on conflict (key) do nothing;
  if not found then select result into v_old from wms_idempotency where key = p_key;
    if v_old is null then raise exception 'WMS_IN_PROGRESS: request is still being processed'; end if; return v_old || jsonb_build_object('replay', true); end if;
  select * into t from wms_repl_task where id = p_task for update;
  if t.id is null or t.branch_id <> p_branch then raise exception 'WMS_NO_TASK: that replenishment task does not exist'; end if;
  if t.status <> 'open' then raise exception 'WMS_TASK_STATE: this task is already %', t.status; end if;
  if p_from is distinct from t.from_loc or p_to is distinct from t.to_loc then raise exception 'WMS_WRONG_LOCATION: scan the bins named on the task'; end if;
  if p_qty is null or p_qty <= 0 or p_qty > t.qty then raise exception 'WMS_BAD_QTY: move between 0 and % (the task quantity)', t.qty; end if;
  select coalesce((data->>'cost')::numeric, 0) into v_cost from records where coll = 'products' and id = t.product;
  perform wms_post_move(null, p_actor, p_role, p_branch, t.product, t.from_loc, -p_qty, 'transfer', t.no, v_cost, t.lot, false);
  perform wms_post_move(null, p_actor, p_role, p_branch, t.product, t.to_loc, p_qty, 'transfer', t.no, v_cost, t.lot, false);
  update wms_repl_task set status = 'done', done_qty = p_qty, done_at = now(), done_by = p_actor where id = p_task;
  v_res := jsonb_build_object('task', t.no, 'moved', p_qty, 'short', t.qty - p_qty, 'replay', false);
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'repl_confirm', 'task', p_task, v_res);
  update wms_idempotency set result = v_res where key = p_key; return v_res;
end $$;

create or replace function public.wms_repl_cancel(p_actor text, p_role text, p_branch text, p_task text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t wms_repl_task;
begin
  select * into t from wms_repl_task where id = p_task for update;
  if t.id is null or t.branch_id <> p_branch then raise exception 'WMS_NO_TASK: that replenishment task does not exist'; end if;
  if t.status <> 'open' then raise exception 'WMS_TASK_STATE: this task is already %', t.status; end if;
  update wms_repl_task set status = 'cancelled' where id = p_task;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'repl_cancel', 'task', p_task, '{}'::jsonb);
  return jsonb_build_object('task', t.no, 'status', 'cancelled');
end $$;

revoke execute on function public.wms_free_t(text,text,text[],text), public.wms_free(text,text,text), public.wms_reserve_inner(text,text,text), public.wms_putaway(text,text,text,text,text,text,numeric,text,text),
  public.wms_xdock_plan(text), public.wms_xdock_apply(text,text,text,text,text,text), public.wms_repl_rule_save(text,text,text,text,text,text,numeric,numeric,boolean),
  public.wms_repl_generate(text,text,text), public.wms_repl_confirm(text,text,text,text,text,text,text,numeric), public.wms_repl_cancel(text,text,text,text) from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (7, 'replenish') on conflict (version) do nothing;
