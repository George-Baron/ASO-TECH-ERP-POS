-- Rolls back WMS migration 007. Moves already made stay in the ledger; open tasks and rules are dropped.
-- It restores the 003/005 versions of wms_putaway, wms_free and wms_reserve_inner.
-- Restore the 003/005 versions of the three functions that 007 re-declared (before the 007 helper is dropped).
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
create or replace function public.wms_free(p_branch text, p_product text, p_skip_loc text default null)
returns table(loc text, lot text, free numeric, exp text) language sql stable security definer set search_path = public, pg_temp as $$
  with oh as (
    select m.data->>'loc' as loc, coalesce(m.data->>'lot','') as lot, sum((m.data->>'q')::numeric) as q from records m
    where m.coll = 'moves' and m.branch_id = p_branch and m.data->>'p' = p_product group by 1, 2 having sum((m.data->>'q')::numeric) > 0),
  hold as (
    select r.loc, r.lot, sum(r.qty) as q from wms_reservation r join records d on d.coll = 'dos' and d.id = r.do_id and d.data->>'status' = 'draft'
    where r.status = 'active' and r.branch_id = p_branch and r.product = p_product group by 1, 2)
  select oh.loc, oh.lot, oh.q - coalesce(hold.q, 0) as free, coalesce((select lt.data->>'exp' from records lt where lt.coll = 'lots' and lt.data->>'p' = p_product and lt.data->>'no' = oh.lot limit 1), '') as exp
  from oh join records l on l.coll = 'locations' and l.id = oh.loc and l.branch_id = p_branch
  left join hold on hold.loc = oh.loc and hold.lot = oh.lot
  where l.data->>'type' in ('bin','storage') and not coalesce((l.data->>'del')::boolean, false) and coalesce(l.data->>'status','active') = 'active'
    and oh.q - coalesce(hold.q, 0) > 0 and (p_skip_loc is null or oh.loc <> p_skip_loc)
    and not (coalesce((select lt.data->>'exp' from records lt where lt.coll = 'lots' and lt.data->>'p' = p_product and lt.data->>'no' = oh.lot limit 1), '') <> ''
             and (select lt.data->>'exp' from records lt where lt.coll = 'lots' and lt.data->>'p' = p_product and lt.data->>'no' = oh.lot limit 1) < to_char(now(), 'YYYY-MM-DD')) $$;

-- Take holds for one draft delivery order (caller holds the branch lock). All or nothing.
create or replace function public.wms_reserve_inner(p_branch text, p_do text, p_wave text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb; l jsonb; want jsonb := '{}'::jsonb; k text; need numeric; r record; take numeric; pr jsonb; v_n int := 0; tracked boolean;
begin
  select data into d from records where coll = 'dos' and id = p_do for update;
  if d is null or coalesce((d->>'del')::boolean, false) then raise exception 'WMS_NO_DO: delivery order % does not exist', p_do; end if;
  if coalesce(d->>'branchId','') <> coalesce(p_branch,'') then raise exception 'WMS_BRANCH: that order belongs to another branch'; end if;
  if d->>'status' <> 'draft' then raise exception 'WMS_DO_STATE: order % is % and cannot be reserved', d->>'no', d->>'status'; end if;
  if exists (select 1 from wms_reservation where do_id = p_do and status in ('active','short')) then raise exception 'WMS_ALREADY_RESERVED: order % already has stock held', d->>'no'; end if;
  if jsonb_typeof(d->'lines') <> 'array' or jsonb_array_length(d->'lines') = 0 then raise exception 'WMS_BAD_LINES: order % has no lines', d->>'no'; end if;
  for l in select * from jsonb_array_elements(d->'lines') loop
    want := jsonb_set(want, array[l->>'p'], to_jsonb(coalesce((want->>(l->>'p'))::numeric, 0) + coalesce((l->>'q')::numeric, 0)));
  end loop;
  for k in select jsonb_object_keys(want) loop
    need := (want->>k)::numeric; select data into pr from records where coll = 'products' and id = k;
    if pr is null then raise exception 'WMS_NO_PRODUCT: a product on order % no longer exists', d->>'no'; end if;
    tracked := coalesce(pr->>'track','') in ('lot','serial');
    for r in select f.loc, f.lot, f.free, f.exp from wms_free(p_branch, k) f
        order by case when tracked then coalesce(nullif(f.exp,''),'9999') else '' end, case when tracked then f.lot else '' end, f.free desc, f.loc loop
      exit when need <= 0;
      take := least(r.free, need);
      insert into wms_reservation(id, branch_id, do_id, wave_id, product, loc, lot, qty) values ('RS' || replace(gen_random_uuid()::text,'-',''), p_branch, p_do, p_wave, k, r.loc, r.lot, take);
      need := need - take; v_n := v_n + 1;
    end loop;
    if need > 0 then
      raise exception 'WMS_SHORT: not enough free stock for % on order % (short by %)', pr->>'name', d->>'no', need; end if;
  end loop;
  return jsonb_build_object('do', p_do, 'no', d->>'no', 'holds', v_n);
end $$;
drop function if exists public.wms_repl_cancel(text,text,text,text);
drop function if exists public.wms_repl_confirm(text,text,text,text,text,text,text,numeric);
drop function if exists public.wms_repl_generate(text,text,text);
drop function if exists public.wms_repl_rule_save(text,text,text,text,text,text,numeric,numeric,boolean);
drop function if exists public.wms_xdock_apply(text,text,text,text,text,text);
drop function if exists public.wms_xdock_plan(text);
drop function if exists public.wms_free_t(text,text,text[],text);
drop table if exists public.wms_repl_task, public.wms_repl_rule;
delete from public.wms_schema_version where version = 7;
