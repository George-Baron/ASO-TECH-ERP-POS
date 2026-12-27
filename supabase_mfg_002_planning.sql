-- ASO-TECH Manufacturing, migration 002: planning and material.  Additive and safe to re-run.  Run AFTER supabase_mfg_001_engineering.sql.
-- Adds: planning parameters per product, demand, master production schedule (MPS, maker-checker), MRP runs with net requirements
-- (stock, open purchase orders, safety stock, lot sizes, lead times, multi-level, phantoms, surplus carried forward), requisition suggestions with
-- full traceability, material reservations (no over-reservation, even under parallel requests), finite-capacity backward scheduling with a working calendar,
-- machine availability checks, capacity report and rough-cut load.
-- MRP only SUGGESTS.  A requisition is created as 'pending' in the existing purchase requisition list; a person approves it there.  Nothing here posts stock or journals.
-- Rollback: supabase_mfg_002_planning_down.sql

create table if not exists public.mfg_plan_param(
  product_id text primary key, branch_id text not null,
  source text check (source in ('make','buy')), lead_days int not null default 0 check (lead_days >= 0 and lead_days <= 365),
  lot_multiple numeric not null default 0 check (lot_multiple >= 0), min_order numeric not null default 0 check (min_order >= 0),
  safety_stock numeric not null default 0 check (safety_stock >= 0), supplier text, updated_at timestamptz not null default now());

create table if not exists public.mfg_calendar_off(
  branch_id text not null, day date not null, reason text, primary key (branch_id, day));

create table if not exists public.mfg_demand(
  id text primary key, branch_id text not null, no text not null unique, product_id text not null,
  qty numeric not null check (qty > 0), due date not null, source text not null default 'manual' check (source in ('manual','order','forecast')),
  ref text, note text, status text not null default 'open' check (status in ('open','planned','cancelled')),
  created_by text not null, created_at timestamptz not null default now());

create table if not exists public.mfg_mps(
  id text primary key, branch_id text not null, no text not null unique, name text not null,
  status text not null default 'draft' check (status in ('draft','submitted','approved','rejected')),
  maker text not null, checker text, comment text, created_at timestamptz not null default now(), decided_at timestamptz);
create table if not exists public.mfg_mps_line(
  id text primary key, mps_id text not null references public.mfg_mps(id), seq int not null, product_id text not null,
  due date not null, qty numeric not null check (qty > 0), demand_id text references public.mfg_demand(id), note text,
  status text not null default 'open' check (status in ('open','cancelled')));

create table if not exists public.mfg_mrp_run(
  id text primary key, branch_id text not null, no text not null unique, run_by text not null, run_at timestamptz not null default now(),
  mps_id text, horizon_days int not null, summary jsonb not null default '{}'::jsonb);
create table if not exists public.mfg_mrp_line(
  id text primary key, run_id text not null references public.mfg_mrp_run(id), branch_id text not null, product_id text not null,
  kind text not null check (kind in ('make','buy')), source_line text, parent text, level int not null,
  gross numeric not null, net numeric not null, planned numeric not null, need_date date not null, release_date date not null,
  lead_days int not null default 0, late boolean not null default false, warning text, supplier text,
  status text not null default 'suggested' check (status in ('suggested','converted','dismissed','superseded')),
  preq_id text, note text);
create index if not exists mfg_mrp_line_run_idx on public.mfg_mrp_line(run_id);

create table if not exists public.mfg_reservation(
  id text primary key, branch_id text not null, mps_line_id text not null references public.mfg_mps_line(id), product_id text not null,
  qty numeric not null check (qty > 0), status text not null default 'active' check (status in ('active','released')),
  created_by text not null, created_at timestamptz not null default now(), released_at timestamptz);
create index if not exists mfg_resv_active_idx on public.mfg_reservation(branch_id, product_id) where status = 'active';

create table if not exists public.mfg_sched(
  id text primary key, branch_id text not null, mps_line_id text not null references public.mfg_mps_line(id), product_id text not null,
  qty numeric not null, due date not null, start_date date, end_date date, late boolean not null default false,
  status text not null default 'active' check (status in ('active','cancelled')), warnings jsonb not null default '[]'::jsonb,
  created_by text not null, created_at timestamptz not null default now());
create unique index if not exists mfg_sched_one_active on public.mfg_sched(mps_line_id) where status = 'active';
create table if not exists public.mfg_sched_op(
  id text primary key, sched_id text not null references public.mfg_sched(id), seq int not null, name text not null,
  workcentre_id text not null references public.mfg_workcentre(id), start_date date not null, end_date date not null, hours numeric not null,
  used_alt boolean not null default false);
create table if not exists public.mfg_sched_day(
  id bigserial primary key, sched_id text not null references public.mfg_sched(id), workcentre_id text not null references public.mfg_workcentre(id),
  day date not null, hours numeric not null check (hours > 0));
create index if not exists mfg_sched_day_wc_idx on public.mfg_sched_day(workcentre_id, day);

-- ---------- locks: a submitted or approved plan cannot be edited; only functions may change line status ----------
create or replace function public.mfg_lock_mps() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then if old.status <> 'draft' then raise exception 'MFG_LOCKED: a plan that was submitted cannot be deleted'; end if; return old; end if;
  if old.status <> 'draft' and current_setting('mfg.sys', true) is distinct from '1' then raise exception 'MFG_LOCKED: plan % is % and cannot be changed', old.no, old.status; end if;
  return new;
end $$;
create or replace function public.mfg_lock_mps_line() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare st text; mid text;
begin
  mid := case when tg_op = 'DELETE' then old.mps_id else new.mps_id end;
  select status into st from mfg_mps where id = mid;
  if st <> 'draft' and current_setting('mfg.sys', true) is distinct from '1' then raise exception 'MFG_LOCKED: this plan is % and its lines cannot be changed', st; end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists mfg_mps_lock on public.mfg_mps;
create trigger mfg_mps_lock before update or delete on public.mfg_mps for each row execute function public.mfg_lock_mps();
drop trigger if exists mfg_mps_line_lock on public.mfg_mps_line;
create trigger mfg_mps_line_lock before insert or update or delete on public.mfg_mps_line for each row execute function public.mfg_lock_mps_line();

-- ---------- calendar and parameters ----------
create or replace function public.mfg_is_workday(p_branch text, p_day date) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select extract(isodow from p_day) < 6 and not exists(select 1 from mfg_calendar_off where branch_id = p_branch and day = p_day) $$;
-- the n-th working day before p_day (n = 0 gives the last working day on or before p_day)
create or replace function public.mfg_workday_before(p_branch text, p_day date, p_n int) returns date language plpgsql stable security definer set search_path = public, pg_temp as $$
declare d date := p_day; k int := p_n; guard int := 0;
begin
  while not mfg_is_workday(p_branch, d) loop d := d - 1; guard := guard + 1; if guard > 400 then raise exception 'MFG_NO_CAPACITY: no working day found in the calendar'; end if; end loop;
  while k > 0 loop d := d - 1; if mfg_is_workday(p_branch, d) then k := k - 1; end if; guard := guard + 1; if guard > 800 then raise exception 'MFG_NO_CAPACITY: no working day found in the calendar'; end if; end loop;
  return d;
end $$;

create or replace function public.mfg_calendar_save(p_actor text, p_role text, p_branch text, p_day date, p_reason text, p_remove boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_day is null then raise exception 'MFG_BAD_INPUT: a date is required'; end if;
  if coalesce(p_remove, false) then delete from mfg_calendar_off where branch_id = p_branch and day = p_day;
  else insert into mfg_calendar_off(branch_id, day, reason) values (p_branch, p_day, nullif(btrim(coalesce(p_reason,'')), '')) on conflict (branch_id, day) do update set reason = excluded.reason; end if;
  perform mfg_log(p_actor, p_role, p_branch, case when coalesce(p_remove,false) then 'calendar.on' else 'calendar.off' end, 'calendar', p_day::text, jsonb_build_object('reason', p_reason));
  return jsonb_build_object('day', p_day, 'off', not coalesce(p_remove, false));
end $$;

create or replace function public.mfg_param_save(p_actor text, p_role text, p_branch text, p_product text, p_d jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not mfg_product_ok(p_product) then raise exception 'MFG_NO_PRODUCT: that product does not exist'; end if;
  begin
    insert into mfg_plan_param(product_id, branch_id, source, lead_days, lot_multiple, min_order, safety_stock, supplier)
    values (p_product, p_branch, nullif(p_d->>'source',''), coalesce(nullif(p_d->>'lead_days','')::int, 0), coalesce(nullif(p_d->>'lot_multiple','')::numeric, 0),
            coalesce(nullif(p_d->>'min_order','')::numeric, 0), coalesce(nullif(p_d->>'safety_stock','')::numeric, 0), nullif(p_d->>'supplier',''))
    on conflict (product_id) do update set source = nullif(p_d->>'source',''), lead_days = coalesce(nullif(p_d->>'lead_days','')::int, 0), lot_multiple = coalesce(nullif(p_d->>'lot_multiple','')::numeric, 0),
      min_order = coalesce(nullif(p_d->>'min_order','')::numeric, 0), safety_stock = coalesce(nullif(p_d->>'safety_stock','')::numeric, 0), supplier = nullif(p_d->>'supplier',''), updated_at = now();
  exception when check_violation then raise exception 'MFG_BAD_INPUT: source must be make or buy; lead time, lot size, minimum order and safety stock cannot be negative';
            when invalid_text_representation then raise exception 'MFG_BAD_INPUT: a number has the wrong format'; end;
  perform mfg_log(p_actor, p_role, p_branch, 'param.save', 'product', p_product, p_d);
  return (select to_jsonb(x) from mfg_plan_param x where product_id = p_product);
end $$;

-- Usable stock: on hand outside receiving, dispatch, issuing, quarantine and damaged locations, less customer reservations and active manufacturing reservations.
create or replace function public.mfg_usable(p_branch text, p_product text) returns numeric language sql stable security definer set search_path = public, pg_temp as $$
  select greatest(0,
    coalesce((select sum(s.q) from (select m.data->>'loc' loc, sum((m.data->>'q')::numeric) q from records m where m.coll = 'moves' and m.branch_id = p_branch and m.data->>'p' = p_product group by 1) s
              left join records l on l.coll = 'locations' and l.id = s.loc
              where coalesce(l.data->>'type', 'storage') not in ('receiving','dispatch','issuing','quarantine','damaged')), 0)
    - coalesce((select sum(r.qty) from wms_reservation r where r.branch_id = p_branch and r.product = p_product and r.status = 'active'), 0)
    - coalesce((select sum(r.qty) from mfg_reservation r where r.branch_id = p_branch and r.product_id = p_product and r.status = 'active'), 0)) $$;

-- ---------- demand ----------
create or replace function public.mfg_demand_create(p_actor text, p_role text, p_branch text, p_product text, p_qty numeric, p_due date, p_source text, p_ref text, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('DM');
begin
  if not mfg_product_ok(p_product) then raise exception 'MFG_NO_PRODUCT: that product does not exist'; end if;
  if p_qty is null or p_qty <= 0 or p_qty > 100000000 then raise exception 'MFG_BAD_INPUT: quantity must be above zero'; end if;
  if p_due is null then raise exception 'MFG_BAD_INPUT: a due date is required'; end if;
  begin insert into mfg_demand(id, branch_id, no, product_id, qty, due, source, ref, note, created_by)
    values (v_id, p_branch, mfg_code(p_branch, 'DMD'), p_product, p_qty, p_due, coalesce(nullif(p_source,''), 'manual'), nullif(p_ref,''), nullif(p_note,''), p_actor);
  exception when check_violation then raise exception 'MFG_BAD_INPUT: source must be manual, order or forecast'; end;
  perform mfg_log(p_actor, p_role, p_branch, 'demand.create', 'demand', v_id, jsonb_build_object('product', p_product, 'qty', p_qty, 'due', p_due));
  return (select to_jsonb(x) from mfg_demand x where id = v_id);
end $$;
create or replace function public.mfg_demand_cancel(p_actor text, p_role text, p_branch text, p_id text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare d mfg_demand;
begin
  select * into d from mfg_demand where id = p_id and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: demand not found'; end if;
  if d.status <> 'open' then raise exception 'MFG_STATE: only open demand can be cancelled'; end if;
  update mfg_demand set status = 'cancelled' where id = p_id;
  perform mfg_log(p_actor, p_role, p_branch, 'demand.cancel', 'demand', p_id, '{}'::jsonb);
  return (select to_jsonb(x) from mfg_demand x where id = p_id);
end $$;

-- ---------- master production schedule ----------
create or replace function public.mfg_mps_json(p_id text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('mps', to_jsonb(m), 'lines', coalesce((select jsonb_agg(to_jsonb(l) order by l.seq) from mfg_mps_line l where l.mps_id = m.id), '[]'::jsonb))
  from mfg_mps m where m.id = p_id $$;

create or replace function public.mfg_mps_create(p_actor text, p_role text, p_branch text, p_name text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('MP');
begin
  if btrim(coalesce(p_name,'')) = '' or length(p_name) > 120 then raise exception 'MFG_BAD_INPUT: a name of up to 120 characters is required'; end if;
  insert into mfg_mps(id, branch_id, no, name, maker) values (v_id, p_branch, mfg_code(p_branch, 'MPS'), btrim(p_name), p_actor);
  perform mfg_log(p_actor, p_role, p_branch, 'mps.create', 'mps', v_id, '{}'::jsonb);
  return mfg_mps_json(v_id);
end $$;

create or replace function public.mfg_mps_save(p_actor text, p_role text, p_branch text, p_id text, p_lines jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare m mfg_mps; l jsonb; i int := 0; d mfg_demand;
begin
  select * into m from mfg_mps where id = p_id and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: plan not found'; end if;
  if m.status <> 'draft' then raise exception 'MFG_LOCKED: only a draft plan can be edited'; end if;
  if m.maker <> p_actor and p_role not in ('admin','manager') then raise exception 'MFG_NOT_OWNER: this draft belongs to %', m.maker; end if;
  if jsonb_typeof(coalesce(p_lines,'[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_lines,'[]'::jsonb)) > 300 then raise exception 'MFG_BAD_LINES: lines must be a list of up to 300'; end if;
  begin
    delete from mfg_mps_line where mps_id = p_id;
    for l in select * from jsonb_array_elements(coalesce(p_lines,'[]'::jsonb)) loop
      i := i + 1;
      if not mfg_product_ok(l->>'product') then raise exception 'MFG_NO_PRODUCT: product % does not exist', l->>'product'; end if;
      if (l->>'due')::date < current_date then raise exception 'MFG_BAD_INPUT: line % has a due date in the past', i; end if;
      if nullif(l->>'demand_id','') is not null then
        select * into d from mfg_demand where id = l->>'demand_id' and branch_id = p_branch;
        if not found or d.status = 'cancelled' then raise exception 'MFG_NOT_FOUND: demand % is missing or cancelled', l->>'demand_id'; end if;
        if d.product_id <> l->>'product' then raise exception 'MFG_BAD_LINES: demand % is for a different product', l->>'demand_id'; end if; end if;
      insert into mfg_mps_line(id, mps_id, seq, product_id, due, qty, demand_id, note)
        values (mfg_new_id('ML'), p_id, i * 10, l->>'product', (l->>'due')::date, (l->>'qty')::numeric, nullif(l->>'demand_id',''), nullif(l->>'note',''));
    end loop;
  exception when check_violation then raise exception 'MFG_BAD_INPUT: quantity must be above zero';
            when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'MFG_BAD_INPUT: a number or date has the wrong format';
            when not_null_violation then raise exception 'MFG_BAD_LINES: every line needs a product, a quantity and a due date'; end;
  perform mfg_log(p_actor, p_role, p_branch, 'mps.save', 'mps', p_id, jsonb_build_object('lines', i));
  return mfg_mps_json(p_id);
end $$;

create or replace function public.mfg_mps_step(p_actor text, p_role text, p_branch text, p_id text, p_step text, p_comment text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare m mfg_mps; n int; bad text;
begin
  select * into m from mfg_mps where id = p_id and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: plan not found'; end if;
  perform set_config('mfg.sys', '1', true);
  if p_step = 'submit' then
    if m.status <> 'draft' then raise exception 'MFG_STATE: only a draft can be submitted'; end if;
    select count(*) into n from mfg_mps_line where mps_id = p_id;
    if n = 0 then raise exception 'MFG_EMPTY: a plan needs at least one line'; end if;
    update mfg_mps set status = 'submitted' where id = p_id;
  elsif p_step in ('approve','reject') then
    if m.status <> 'submitted' then raise exception 'MFG_STATE: only a submitted plan can be decided'; end if;
    if m.maker = p_actor then raise exception 'MFG_SELF_APPROVAL: the person who prepared a plan cannot approve it'; end if;
    if p_step = 'reject' then
      if btrim(coalesce(p_comment,'')) = '' then raise exception 'MFG_REASON_REQUIRED: say why it is rejected'; end if;
      update mfg_mps set status = 'rejected', checker = p_actor, comment = p_comment, decided_at = now() where id = p_id;
    else
      select string_agg(distinct l.product_id, ', ') into bad from mfg_mps_line l where l.mps_id = p_id and mfg_bom_pick(p_branch, l.product_id, l.due) is null;
      if bad is not null then raise exception 'MFG_NO_BOM: no approved bill of materials applies on the due date for: %', bad; end if;
      update mfg_mps set status = 'approved', checker = p_actor, comment = p_comment, decided_at = now() where id = p_id;
      update mfg_demand set status = 'planned' where id in (select demand_id from mfg_mps_line where mps_id = p_id and demand_id is not null) and status = 'open';
    end if;
  else raise exception 'MFG_BAD_INPUT: unknown step'; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'mps.' || p_step, 'mps', p_id, jsonb_build_object('comment', p_comment));
  return mfg_mps_json(p_id);
end $$;

-- A line of an approved plan can be withdrawn, but only when nothing is reserved or scheduled for it.
create or replace function public.mfg_mps_line_cancel(p_actor text, p_role text, p_branch text, p_line text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare l mfg_mps_line; m mfg_mps;
begin
  select l2.* into l from mfg_mps_line l2 join mfg_mps m2 on m2.id = l2.mps_id where l2.id = p_line and m2.branch_id = p_branch for update of l2;
  if not found then raise exception 'MFG_NOT_FOUND: plan line not found'; end if;
  select * into m from mfg_mps where id = l.mps_id;
  if m.status <> 'approved' then raise exception 'MFG_STATE: only a line of an approved plan can be withdrawn (edit a draft instead)'; end if;
  if l.status <> 'open' then raise exception 'MFG_STATE: the line is already withdrawn'; end if;
  if exists(select 1 from mfg_reservation where mps_line_id = p_line and status = 'active') then raise exception 'MFG_STATE: release the material reservation first'; end if;
  if exists(select 1 from mfg_sched where mps_line_id = p_line and status = 'active') then raise exception 'MFG_STATE: cancel the schedule first'; end if;
  perform set_config('mfg.sys', '1', true);
  update mfg_mps_line set status = 'cancelled' where id = p_line;
  perform mfg_log(p_actor, p_role, p_branch, 'mps.line.cancel', 'mps_line', p_line, '{}'::jsonb);
  return jsonb_build_object('line', p_line, 'status', 'cancelled');
end $$;

-- ---------- MRP ----------
create or replace function public.mfg_mrp_need(p_run text, p_branch text, p_product text, p_qty numeric, p_due date, p_parent text, p_root text, p_level int, p_today date)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare q numeric := p_qty; t numeric; pp mfg_plan_param; v_ver text; b mfg_bom; v mfg_bom_ver; planned numeric; surplus numeric; src text; lead int := 0; rel date; rc jsonb; l record; need numeric;
        warn text := null; po record; resv numeric;
begin
  if p_level > 20 then raise exception 'MFG_TOO_DEEP: the bill of materials is more than 20 levels deep'; end if;
  v_ver := mfg_bom_pick(p_branch, p_product, p_due);
  if v_ver is not null then
    select b2.* into b from mfg_bom b2 join mfg_bom_ver vv on vv.bom_id = b2.id where vv.id = v_ver;
    if b.phantom then   -- phantom: pass straight through to its components, no stock, no order
      select * into v from mfg_bom_ver where id = v_ver;
      for l in select bl.* from mfg_bom_line bl where bl.ver_id = v_ver and (bl.alt_group is null or bl.alt_priority = (select min(x.alt_priority) from mfg_bom_line x where x.ver_id = bl.ver_id and x.alt_group = bl.alt_group)) order by bl.seq loop
        need := l.qty * (q / v.out_qty) * (1 + l.loss_pct / 100) * (1 + v.scrap_pct / 100) * (100 / v.yield_pct);
        perform mfg_mrp_need(p_run, p_branch, l.component, need, p_due, p_parent, p_root, p_level + 1, p_today);
      end loop;
      return;
    end if;
  end if;
  -- stock reserved specifically for the plan line being exploded
  select qty into resv from _mrp_resv where root = p_root and product = p_product;
  if resv is not null and resv > 0 then t := least(q, resv); update _mrp_resv set qty = qty - t where root = p_root and product = p_product; q := q - t; end if;
  -- free stock, then open purchase orders arriving by the need date
  select avail into t from _mrp_stock where product = p_product;
  if t is not null and t > 0 and q > 0 then t := least(q, t); update _mrp_stock set avail = avail - t where product = p_product; q := q - t; end if;
  if q > 0 then
    for po in select rowid, qty from _mrp_po where product = p_product and due <= p_due and qty > 0 order by due, rowid loop
      exit when q <= 0; t := least(q, po.qty); update _mrp_po set qty = qty - t where rowid = po.rowid; q := q - t; end loop;
  end if;
  if q <= 0.0000001 then return; end if;
  select * into pp from mfg_plan_param where product_id = p_product and branch_id = p_branch;
  planned := q;
  if pp.min_order is not null and pp.min_order > 0 then planned := greatest(planned, pp.min_order); end if;
  if pp.lot_multiple is not null and pp.lot_multiple > 0 then planned := ceil(planned / pp.lot_multiple) * pp.lot_multiple; end if;
  surplus := planned - q;
  if surplus > 0 then insert into _mrp_stock(product, avail) values (p_product, surplus) on conflict (product) do update set avail = _mrp_stock.avail + surplus; end if;
  src := coalesce(pp.source, case when v_ver is not null then 'make' else 'buy' end);
  lead := coalesce(pp.lead_days, 0);
  if src = 'make' then
    if v_ver is null then warn := 'No approved bill of materials on the need date, so its components could not be planned';
    else begin rc := mfg_routing_calc(p_branch, p_product, planned, p_due); lead := greatest(lead, ceil((rc->>'lead_min')::numeric / 480)::int);
         exception when others then if sqlerrm not like 'MFG_NO_ROUTING%' then raise; end if; end; end if;
  end if;
  rel := p_due - lead;
  insert into mfg_mrp_line(id, run_id, branch_id, product_id, kind, source_line, parent, level, gross, net, planned, need_date, release_date, lead_days, late, warning, supplier)
    values (mfg_new_id('RL'), p_run, p_branch, p_product, src, p_root, p_parent, p_level, p_qty, q, planned, p_due, rel, lead, rel < p_today, warn, pp.supplier);
  if src = 'make' and v_ver is not null then
    select * into v from mfg_bom_ver where id = v_ver;
    for l in select bl.* from mfg_bom_line bl where bl.ver_id = v_ver and (bl.alt_group is null or bl.alt_priority = (select min(x.alt_priority) from mfg_bom_line x where x.ver_id = bl.ver_id and x.alt_group = bl.alt_group)) order by bl.seq loop
      need := l.qty * (planned / v.out_qty) * (1 + l.loss_pct / 100) * (1 + v.scrap_pct / 100) * (100 / v.yield_pct);
      perform mfg_mrp_need(p_run, p_branch, l.component, need, rel, p_product, p_root, p_level + 1, p_today);
    end loop;
  end if;
end $$;

create or replace function public.mfg_mrp_run(p_actor text, p_role text, p_branch text, p_mps text, p_horizon int)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_run text := mfg_new_id('MR'); n int := 0; ml record; r record; sm jsonb; v_hz int := coalesce(p_horizon, 90);
begin
  if v_hz < 1 or v_hz > 730 then raise exception 'MFG_BAD_INPUT: horizon must be 1 to 730 days'; end if;
  perform pg_advisory_xact_lock(hashtext('mfg-mrp:' || p_branch));
  if p_mps is not null and not exists(select 1 from mfg_mps where id = p_mps and branch_id = p_branch and status = 'approved') then raise exception 'MFG_NOT_FOUND: approved plan not found'; end if;
  create temp table _mrp_stock(product text primary key, avail numeric not null) on commit drop;
  create temp table _mrp_po(rowid serial, product text, due date, qty numeric) on commit drop;
  create temp table _mrp_resv(root text, product text, qty numeric, primary key(root, product)) on commit drop;
  insert into _mrp_resv select mps_line_id, product_id, sum(qty) from mfg_reservation where branch_id = p_branch and status = 'active' group by 1, 2;
  insert into mfg_mrp_run(id, branch_id, no, run_by, mps_id, horizon_days) values (v_run, p_branch, mfg_code(p_branch, 'MRP'), p_actor, p_mps, v_hz);
  -- stock and open purchase orders are loaded once per product, the first time the product is needed
  for ml in select l.* from mfg_mps_line l join mfg_mps m on m.id = l.mps_id
            where m.branch_id = p_branch and m.status = 'approved' and l.status = 'open' and l.due <= current_date + v_hz and (p_mps is null or m.id = p_mps)
            order by l.due, l.id loop
    n := n + 1;
    perform mfg_mrp_load(p_branch, ml.product_id, 0);
    perform mfg_mrp_need(v_run, p_branch, ml.product_id, ml.qty, ml.due, null, ml.id, 1, current_date);
  end loop;
  update mfg_mrp_line set status = 'superseded' where branch_id = p_branch and status = 'suggested' and run_id <> v_run;
  select jsonb_build_object('plan_lines', n, 'make', count(*) filter (where kind = 'make'), 'buy', count(*) filter (where kind = 'buy'),
      'late', count(*) filter (where late), 'warnings', count(*) filter (where warning is not null)) into sm from mfg_mrp_line where run_id = v_run;
  update mfg_mrp_run set summary = sm where id = v_run;
  perform mfg_log(p_actor, p_role, p_branch, 'mrp.run', 'mrp', v_run, sm);
  return jsonb_build_object('run', v_run, 'no', (select no from mfg_mrp_run where id = v_run), 'summary', sm);
end $$;

-- loads stock and PO receipts for a product and every component below it (once)
create or replace function public.mfg_mrp_load(p_branch text, p_product text, p_depth int) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare pp mfg_plan_param; c text; vs text;
begin
  if p_depth > 20 then raise exception 'MFG_TOO_DEEP: the bill of materials is more than 20 levels deep'; end if;
  if exists(select 1 from _mrp_stock where product = p_product) then return; end if;
  select * into pp from mfg_plan_param where product_id = p_product and branch_id = p_branch;
  insert into _mrp_stock(product, avail) values (p_product, greatest(0, mfg_usable(p_branch, p_product) - coalesce(pp.safety_stock, 0)));
  insert into _mrp_po(product, due, qty)
    select p_product, coalesce(nullif(po.data->>'eta','')::date, nullif(po.data->>'date','')::date, current_date), greatest(0, (l->>'q')::numeric - coalesce((l->>'rec')::numeric, 0))
    from records po cross join lateral jsonb_array_elements(po.data->'lines') l
    where po.coll = 'po' and coalesce(po.branch_id, po.data->>'branchId') = p_branch and po.data->>'status' in ('confirmed','partial') and l->>'p' = p_product
      and (l->>'q')::numeric - coalesce((l->>'rec')::numeric, 0) > 0;
  for c in select distinct bl.component from mfg_bom b join mfg_bom_ver v on v.bom_id = b.id and v.status = 'approved' join mfg_bom_line bl on bl.ver_id = v.id where b.product_id = p_product and b.branch_id = p_branch loop
    perform mfg_mrp_load(p_branch, c, p_depth + 1); end loop;
end $$;

create or replace function public.mfg_mrp_line_dismiss(p_actor text, p_role text, p_branch text, p_line text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare s text;
begin
  if btrim(coalesce(p_reason,'')) = '' then raise exception 'MFG_REASON_REQUIRED: say why this suggestion is dismissed'; end if;
  select status into s from mfg_mrp_line where id = p_line and branch_id = p_branch for update;
  if s is null then raise exception 'MFG_NOT_FOUND: suggestion not found'; end if;
  if s <> 'suggested' then raise exception 'MFG_STATE: only an open suggestion can be dismissed (this one is %)', s; end if;
  update mfg_mrp_line set status = 'dismissed', note = p_reason where id = p_line;
  perform mfg_log(p_actor, p_role, p_branch, 'mrp.dismiss', 'mrp_line', p_line, jsonb_build_object('reason', p_reason));
  return jsonb_build_object('line', p_line, 'status', 'dismissed');
end $$;

-- Purchase suggestions become ONE pending requisition in the existing list. A person approves it there. Traceable both ways.
create or replace function public.mfg_mrp_to_requisition(p_actor text, p_role text, p_branch text, p_run text, p_lines text[])
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('PR'); v_no text; arr jsonb; n int; r mfg_mrp_run; nm text;
begin
  select * into r from mfg_mrp_run where id = p_run and branch_id = p_branch;
  if not found then raise exception 'MFG_NOT_FOUND: MRP run not found'; end if;
  perform pg_advisory_xact_lock(hashtext('mfg-mrp:' || p_branch));
  select jsonb_agg(jsonb_build_object('p', product_id, 'q', q) order by product_id), count(*) into arr, n
    from (select product_id, sum(planned) q from mfg_mrp_line where run_id = p_run and kind = 'buy' and status = 'suggested' and (p_lines is null or id = any(p_lines)) group by product_id) z;
  if coalesce(n, 0) = 0 then raise exception 'MFG_STATE: there are no open purchase suggestions to turn into a requisition'; end if;
  v_no := 'PRQ-MRP-' || lpad(wms_next('MFG-PRQ-' || p_branch)::text, 4, '0'); nm := r.no;
  insert into records(coll, id, branch_id, data, u) values ('preqs', v_id, p_branch,
    jsonb_build_object('id', v_id, 'no', v_no, 'branchId', p_branch, 'date', to_char(current_date, 'YYYY-MM-DD'), 't', (extract(epoch from now()) * 1000)::bigint, 'by', p_actor, 'byName', 'Manufacturing planning',
      'lines', arr, 'note', 'Suggested by ' || nm || '. Needs approval before any order is placed.', 'status', 'pending', 'mrpRun', p_run, 'mrpNo', nm, 'u', (extract(epoch from now()) * 1000)::bigint),
    (extract(epoch from now()) * 1000)::bigint);
  update mfg_mrp_line set status = 'converted', preq_id = v_id where run_id = p_run and kind = 'buy' and status = 'suggested' and (p_lines is null or id = any(p_lines));
  perform mfg_log(p_actor, p_role, p_branch, 'mrp.requisition', 'mrp', p_run, jsonb_build_object('requisition', v_id, 'no', v_no, 'products', n));
  return jsonb_build_object('requisition', v_id, 'no', v_no, 'products', n, 'status', 'pending');
end $$;

create or replace function public.mfg_mrp_get(p_branch text, p_run text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r mfg_mrp_run;
begin
  select * into r from mfg_mrp_run where id = p_run and branch_id = p_branch;
  if not found then raise exception 'MFG_NOT_FOUND: MRP run not found'; end if;
  return jsonb_build_object('run', to_jsonb(r), 'lines', coalesce((select jsonb_agg(to_jsonb(l) order by l.need_date, l.level, l.product_id) from mfg_mrp_line l where l.run_id = p_run), '[]'::jsonb));
end $$;

-- ---------- reservations ----------
create or replace function public.mfg_reserve(p_actor text, p_role text, p_branch text, p_line text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare l mfg_mps_line; ex jsonb; f jsonb; free numeric; take numeric; res jsonb := '[]'::jsonb; short boolean := false;
begin
  select l2.* into l from mfg_mps_line l2 join mfg_mps m on m.id = l2.mps_id where l2.id = p_line and m.branch_id = p_branch and m.status = 'approved' and l2.status = 'open';
  if not found then raise exception 'MFG_NOT_FOUND: an open line of an approved plan was not found'; end if;
  if exists(select 1 from mfg_reservation where mps_line_id = p_line and status = 'active') then raise exception 'MFG_ALREADY_RESERVED: material is already reserved for this line; release it first'; end if;
  ex := mfg_explode(p_branch, l.product_id, l.qty, l.due);
  for f in select * from jsonb_array_elements(ex->'flat') order by f->>'product' loop
    perform pg_advisory_xact_lock(hashtext('mfg-resv:' || p_branch || ':' || (f->>'product')));   -- one reservation at a time per product
    free := mfg_usable(p_branch, f->>'product'); take := least(free, (f->>'qty')::numeric);
    if take > 0 then insert into mfg_reservation(id, branch_id, mps_line_id, product_id, qty, created_by) values (mfg_new_id('RS'), p_branch, p_line, f->>'product', take, p_actor); end if;
    if take < (f->>'qty')::numeric then short := true; end if;
    res := res || jsonb_build_object('product', f->>'product', 'needed', (f->>'qty')::numeric, 'reserved', take, 'short', (f->>'qty')::numeric - take);
  end loop;
  perform mfg_log(p_actor, p_role, p_branch, 'reserve', 'mps_line', p_line, jsonb_build_object('short', short));
  return jsonb_build_object('line', p_line, 'complete', not short, 'items', res);
end $$;

create or replace function public.mfg_reserve_release(p_actor text, p_role text, p_branch text, p_line text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  update mfg_reservation set status = 'released', released_at = now() where mps_line_id = p_line and branch_id = p_branch and status = 'active';
  get diagnostics n = row_count;
  if n = 0 then raise exception 'MFG_NOT_FOUND: nothing is reserved for that line'; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'reserve.release', 'mps_line', p_line, jsonb_build_object('rows', n));
  return jsonb_build_object('line', p_line, 'released', n);
end $$;

-- ---------- scheduling: backward from the due date, finite capacity, working calendar, machine availability ----------
create or replace function public.mfg_wc_ready(p_branch text, p_wc text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select not exists(select 1 from mfg_machine where workcentre_id = p_wc and branch_id = p_branch and active)      -- no machines recorded: not tracked
      or exists(select 1 from mfg_machine where workcentre_id = p_wc and branch_id = p_branch and active and status = 'available') $$;

create or replace function public.mfg_schedule(p_actor text, p_role text, p_branch text, p_line text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare l mfg_mps_line; v_rv text; v_id text := mfg_new_id('SC'); op record; wc mfg_workcentre; used_alt boolean; hours numeric; remaining numeric; free numeric; alloc numeric; d date;
        end_day date; first_start date; prev_min date; cur_grp text; grp_end date; grp_min date; guard int; warns jsonb := '[]'::jsonb; sched_start date; q_days int; started boolean := false; last_grp_min date;
begin
  select l2.* into l from mfg_mps_line l2 join mfg_mps m on m.id = l2.mps_id where l2.id = p_line and m.branch_id = p_branch and m.status = 'approved' and l2.status = 'open';
  if not found then raise exception 'MFG_NOT_FOUND: an open line of an approved plan was not found'; end if;
  if exists(select 1 from mfg_sched where mps_line_id = p_line and status = 'active') then raise exception 'MFG_ALREADY_SCHEDULED: this line is already scheduled; cancel the schedule first'; end if;
  v_rv := mfg_routing_pick(p_branch, l.product_id, l.due);
  if v_rv is null then raise exception 'MFG_NO_ROUTING: no approved routing applies to this product on the due date'; end if;
  perform pg_advisory_xact_lock(hashtext('mfg-sched:' || p_branch));
  insert into mfg_sched(id, branch_id, mps_line_id, product_id, qty, due, created_by) values (v_id, p_branch, p_line, l.product_id, l.qty, l.due, p_actor);
  end_day := mfg_workday_before(p_branch, l.due, 0); cur_grp := null; grp_min := null; last_grp_min := null;
  for op in select * from mfg_op where ver_id = v_rv order by seq desc loop
    -- same parallel group: same finish day. A new (earlier) step must finish before the later step starts, less the waiting and moving time.
    if op.par_group is not null and op.par_group = cur_grp then null;
    else
      if started then
        q_days := ceil((op.wait_min + op.transfer_min) / 480.0)::int;
        end_day := mfg_workday_before(p_branch, last_grp_min, 1 + q_days);
      end if;
      cur_grp := op.par_group; grp_end := end_day; grp_min := null;
    end if;
    select * into wc from mfg_workcentre where id = op.workcentre_id; used_alt := false;
    if not mfg_wc_ready(p_branch, wc.id) then
      if op.alt_workcentre_id is not null and mfg_wc_ready(p_branch, op.alt_workcentre_id) then select * into wc from mfg_workcentre where id = op.alt_workcentre_id; used_alt := true;
        warns := warns || to_jsonb('Operation ' || op.name || ': no machine available at the main work centre, used the alternative ' || wc.code);
      else raise exception 'MFG_NO_MACHINE: no machine is available for operation "%" (maintenance, breakdown or restriction)', op.name; end if;
    end if;
    hours := round(((op.setup_min + op.run_min * l.qty) / (wc.efficiency / 100.0)) / 60.0, 6); remaining := hours; d := mfg_workday_before(p_branch, grp_end, 0); first_start := d; guard := 0;
    if hours = 0 then insert into mfg_sched_op(id, sched_id, seq, name, workcentre_id, start_date, end_date, hours, used_alt) values (mfg_new_id('SO'), v_id, op.seq, op.name, wc.id, d, d, 0, used_alt);
      grp_min := least(coalesce(grp_min, d), d); last_grp_min := grp_min; started := true; continue; end if;
    loop
      select wc.capacity_h_day - coalesce(sum(sd.hours), 0) into free from mfg_sched_day sd join mfg_sched s on s.id = sd.sched_id and s.status = 'active' where sd.workcentre_id = wc.id and sd.day = d;
      alloc := least(remaining, greatest(free, 0));
      if alloc > 0.0000005 then insert into mfg_sched_day(sched_id, workcentre_id, day, hours) values (v_id, wc.id, d, alloc); remaining := remaining - alloc; first_start := d; end if;
      exit when remaining <= 0.0000005;
      d := mfg_workday_before(p_branch, d - 1, 0); guard := guard + 1;
      if guard > 400 then raise exception 'MFG_NO_CAPACITY: operation "%" cannot be placed within 400 days before the due date', op.name; end if;
    end loop;
    insert into mfg_sched_op(id, sched_id, seq, name, workcentre_id, start_date, end_date, hours, used_alt) values (mfg_new_id('SO'), v_id, op.seq, op.name, wc.id, first_start, mfg_workday_before(p_branch, grp_end, 0), hours, used_alt);
    grp_min := least(coalesce(grp_min, first_start), first_start); last_grp_min := grp_min; started := true;
  end loop;
  select min(start_date) into sched_start from mfg_sched_op where sched_id = v_id;
  if sched_start < current_date then warns := warns || to_jsonb('The schedule would have to start on ' || sched_start || ', which is in the past. The due date cannot be met with this capacity.'); end if;
  update mfg_sched set start_date = sched_start, end_date = (select max(end_date) from mfg_sched_op where sched_id = v_id), late = sched_start < current_date, warnings = warns where id = v_id;
  perform mfg_log(p_actor, p_role, p_branch, 'schedule', 'mps_line', p_line, jsonb_build_object('sched', v_id, 'start', sched_start));
  return mfg_sched_json(v_id);
end $$;

create or replace function public.mfg_sched_json(p_id text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('sched', to_jsonb(s),
    'ops', coalesce((select jsonb_agg(jsonb_build_object('seq', o.seq, 'name', o.name, 'workcentre', w.code, 'start', o.start_date, 'end', o.end_date, 'hours', o.hours, 'used_alt', o.used_alt,
        'days', coalesce((select jsonb_agg(jsonb_build_object('day', d.day, 'hours', d.hours) order by d.day) from mfg_sched_day d where d.sched_id = s.id and d.workcentre_id = o.workcentre_id and d.day between o.start_date and o.end_date), '[]'::jsonb)) order by o.seq)
      from mfg_sched_op o join mfg_workcentre w on w.id = o.workcentre_id where o.sched_id = s.id), '[]'::jsonb))
  from mfg_sched s where s.id = p_id $$;

create or replace function public.mfg_sched_cancel(p_actor text, p_role text, p_branch text, p_id text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare s mfg_sched;
begin
  select * into s from mfg_sched where id = p_id and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: schedule not found'; end if;
  if s.status <> 'active' then raise exception 'MFG_STATE: the schedule is already cancelled'; end if;
  update mfg_sched set status = 'cancelled' where id = p_id;
  perform mfg_log(p_actor, p_role, p_branch, 'schedule.cancel', 'sched', p_id, '{}'::jsonb);
  return mfg_sched_json(p_id);
end $$;

create or replace function public.mfg_workdays_between(p_branch text, p_from date, p_to date) returns int language sql stable security definer set search_path = public, pg_temp as $$
  select count(*)::int from generate_series(p_from, p_to, interval '1 day') g where mfg_is_workday(p_branch, g::date) $$;

create or replace function public.mfg_capacity(p_branch text, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare wd int;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'MFG_BAD_INPUT: choose a date range of up to one year'; end if;
  wd := mfg_workdays_between(p_branch, p_from, p_to);
  return jsonb_build_object('from', p_from, 'to', p_to, 'workdays', wd, 'workcentres', coalesce((
    select jsonb_agg(jsonb_build_object('id', w.id, 'code', w.code, 'name', w.name, 'capacity_h_day', w.capacity_h_day, 'capacity_hours', round(wd * w.capacity_h_day, 2),
      'scheduled_hours', round(coalesce(x.h, 0), 2), 'free_hours', round(wd * w.capacity_h_day - coalesce(x.h, 0), 2),
      'utilisation_pct', case when wd = 0 then null else round(100 * coalesce(x.h, 0) / (wd * w.capacity_h_day), 1) end,
      'days', coalesce(x.days, '[]'::jsonb)) order by w.code)
    from mfg_workcentre w left join lateral (select sum(sd.hours) h, jsonb_agg(jsonb_build_object('day', sd.day, 'hours', sd.h2) order by sd.day) days
        from (select d.day, sum(d.hours) as hours, sum(d.hours) h2 from mfg_sched_day d join mfg_sched s on s.id = d.sched_id and s.status = 'active' where d.workcentre_id = w.id and d.day between p_from and p_to group by d.day) sd) x on true
    where w.branch_id = p_branch and w.active), '[]'::jsonb));
end $$;

-- Rough-cut: hours the approved plan needs at each work centre (from the approved routings) against capacity in the same period.
create or replace function public.mfg_rough_cut(p_branch text, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare l record; rc jsonb; o jsonb; need jsonb := '{}'::jsonb; noroute jsonb := '[]'::jsonb; wd int; out jsonb := '[]'::jsonb; w record; h numeric;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'MFG_BAD_INPUT: choose a date range of up to one year'; end if;
  wd := mfg_workdays_between(p_branch, p_from, p_to);
  for l in select ml.* from mfg_mps_line ml join mfg_mps m on m.id = ml.mps_id where m.branch_id = p_branch and m.status = 'approved' and ml.status = 'open' and ml.due between p_from and p_to loop
    begin rc := mfg_routing_calc(p_branch, l.product_id, l.qty, l.due);
      for o in select * from jsonb_array_elements(rc->'ops') loop
        need := jsonb_set(need, array[o->>'workcentre'], to_jsonb(coalesce((need->>(o->>'workcentre'))::numeric, 0) + (o->>'work_min')::numeric / 60)); end loop;
    exception when others then if sqlerrm like 'MFG_NO_ROUTING%' then noroute := noroute || to_jsonb(l.product_id); else raise; end if; end;
  end loop;
  for w in select * from mfg_workcentre where branch_id = p_branch and active order by code loop
    h := coalesce((need->>w.code)::numeric, 0);
    out := out || jsonb_build_object('code', w.code, 'required_hours', round(h, 2), 'capacity_hours', round(wd * w.capacity_h_day, 2),
       'utilisation_pct', case when wd = 0 then null else round(100 * h / (wd * w.capacity_h_day), 1) end, 'over', h > wd * w.capacity_h_day);
  end loop;
  return jsonb_build_object('from', p_from, 'to', p_to, 'workdays', wd, 'workcentres', out, 'no_routing', noroute);
end $$;

-- ---------- lock down ----------
alter table public.mfg_plan_param enable row level security; alter table public.mfg_calendar_off enable row level security; alter table public.mfg_demand enable row level security;
alter table public.mfg_mps enable row level security; alter table public.mfg_mps_line enable row level security; alter table public.mfg_mrp_run enable row level security; alter table public.mfg_mrp_line enable row level security;
alter table public.mfg_reservation enable row level security; alter table public.mfg_sched enable row level security; alter table public.mfg_sched_op enable row level security; alter table public.mfg_sched_day enable row level security;
revoke all on public.mfg_plan_param, public.mfg_calendar_off, public.mfg_demand, public.mfg_mps, public.mfg_mps_line, public.mfg_mrp_run, public.mfg_mrp_line,
  public.mfg_reservation, public.mfg_sched, public.mfg_sched_op, public.mfg_sched_day from anon, authenticated;
revoke all on sequence public.mfg_sched_day_id_seq from anon, authenticated;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'mfg\_%' loop
    execute 'revoke execute on function ' || f.sig || ' from public, anon, authenticated'; end loop; end $$;
insert into public.mfg_schema_version(version, name) values (2, 'planning') on conflict (version) do nothing;
