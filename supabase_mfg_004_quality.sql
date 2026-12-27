-- ASO-TECH Manufacturing, migration 004: quality, costing variance, genealogy, maintenance and safety.  Additive and safe to re-run.  Run AFTER supabase_mfg_003_execution.sql.
-- Adds: quality plans per product; finished goods of a planned product must be received into quarantine and are released only by a DIFFERENT person after an inspection
-- (partial release allowed, the rest becomes a non-conformance with scrap / rework / use-as-is by a manager); corrective and preventive actions with independent verification;
-- batch genealogy (forward and backward) derived from the posted ledger; variance split into usage, price, efficiency, spending, subcontract, overhead and volume (always adds up);
-- maintenance plans and orders (the machine is unavailable while maintenance is open); safety incidents; and a check that tests the fifteen manufacturing control rules on the real data.
-- mfg_receive, mfg_order_complete and mfg_order_close are re-declared only to add the quality rules. Rollback: supabase_mfg_004_quality_down.sql

-- A quality inspector role.  Added to the allowed profile roles without touching the others (set a user's role to 'quality' in Supabase or the Users screen).
do $$ declare c record; v text; begin
  select conname, pg_get_constraintdef(oid) d into c from pg_constraint where conrelid = 'public.profiles'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%role%' limit 1;
  if c.conname is not null and c.d not like '%''quality''%' then
    execute format('alter table public.profiles drop constraint %I', c.conname);
    v := regexp_replace(c.d, '''auditor''', '''auditor'',''quality''');
    execute 'alter table public.profiles add constraint profiles_role_check ' || v;
  end if;
end $$;

-- ============================================================================================================
-- Tables
-- ============================================================================================================
create table if not exists public.mfg_qc_plan(
  id text primary key, branch_id text not null, product_id text not null, name text not null, kind text not null default 'number' check (kind in ('number','passfail')),
  min_v numeric, max_v numeric, mandatory boolean not null default true, active boolean not null default true, created_by text not null, created_at timestamptz not null default now(),
  check (min_v is null or max_v is null or min_v <= max_v), unique(branch_id, product_id, name));
create table if not exists public.mfg_inspection(
  id text primary key, no text not null unique, branch_id text not null, order_id text references public.mfg_order(id), product_id text not null, lot text, qty numeric not null check (qty > 0), loc text not null,
  receipt_tx text references public.mfg_order_tx(id), ncr_of text, status text not null default 'pending' check (status in ('pending','released','partial','rejected')),
  accepted_qty numeric not null default 0, rejected_qty numeric not null default 0, received_by text not null, decided_by text, decided_at timestamptz, concession boolean not null default false,
  dest_loc text, note text, results jsonb not null default '[]'::jsonb, unit_cost numeric not null default 0, created_at timestamptz not null default now());
create index if not exists mfg_inspection_order_idx on public.mfg_inspection(order_id);
create table if not exists public.mfg_ncr(
  id text primary key, no text not null unique, branch_id text not null, inspection_id text not null references public.mfg_inspection(id), order_id text, product_id text not null, lot text, qty numeric not null check (qty > 0),
  loc text not null, unit_cost numeric not null default 0, defect text not null, status text not null default 'open' check (status in ('open','reworking','closed')),
  disposition text check (disposition in ('scrap','rework','use_as_is')), disposed_by text, note text, created_by text not null, created_at timestamptz not null default now(), closed_at timestamptz);
create table if not exists public.mfg_capa(
  id text primary key, no text not null unique, branch_id text not null, ncr_id text references public.mfg_ncr(id), kind text not null default 'corrective' check (kind in ('corrective','preventive')),
  action text not null, owner text not null, due date, status text not null default 'open' check (status in ('open','done','verified')),
  done_by text, done_note text, done_at timestamptz, verified_by text, verified_at timestamptz, created_by text not null, created_at timestamptz not null default now());
create table if not exists public.mfg_maint_plan(
  id text primary key, branch_id text not null, machine_id text not null references public.mfg_machine(id), task text not null, interval_days int not null check (interval_days > 0),
  last_done date, active boolean not null default true, created_by text not null, created_at timestamptz not null default now());
create table if not exists public.mfg_maint_order(
  id text primary key, no text not null unique, branch_id text not null, machine_id text not null references public.mfg_machine(id), plan_id text references public.mfg_maint_plan(id),
  kind text not null check (kind in ('preventive','corrective')), description text not null, status text not null default 'open' check (status in ('open','done')), prev_status text,
  opened_by text not null, opened_at timestamptz not null default now(), done_by text, done_at timestamptz, note text);
create table if not exists public.mfg_incident(
  id text primary key, no text not null unique, branch_id text not null, workcentre_id text references public.mfg_workcentre(id), severity text not null check (severity in ('near-miss','minor','major')),
  description text not null, status text not null default 'open' check (status in ('open','closed')), reported_by text not null, reported_at timestamptz not null default now(), closed_by text, closed_at timestamptz, action text);

create or replace function public.mfg_q_lock() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then raise exception 'MFG_LOCKED: quality, maintenance and safety records are never deleted'; end if;
  if tg_table_name = 'mfg_inspection' and old.status <> 'pending' and current_setting('mfg.sys', true) is distinct from '1' then raise exception 'MFG_LOCKED: a decided inspection cannot be changed'; end if;
  return new;
end $$;
do $$ declare t text; begin foreach t in array array['mfg_inspection','mfg_ncr','mfg_capa','mfg_maint_order','mfg_incident'] loop
  execute format('drop trigger if exists %I on public.%I', t || '_lock', t);
  execute format('create trigger %I before update or delete on public.%I for each row execute function public.mfg_q_lock()', t || '_lock', t); end loop; end $$;

-- ============================================================================================================
-- Quality plans, inspection, release, non-conformance, corrective action
-- ============================================================================================================
create or replace function public.mfg_qc_required(p_branch text, p_product text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists(select 1 from mfg_qc_plan where branch_id = p_branch and product_id = p_product and active) $$;
create or replace function public.mfg_qc_plan_save(p_actor text, p_role text, p_branch text, p_product text, p_name text, p_kind text, p_min numeric, p_max numeric, p_mandatory boolean, p_active boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text;
begin
  if not mfg_product_ok(p_product) then raise exception 'MFG_NO_PRODUCT: that product does not exist'; end if;
  if btrim(coalesce(p_name, '')) = '' then raise exception 'MFG_BAD_INPUT: the check needs a name'; end if;
  if p_kind not in ('number','passfail') then raise exception 'MFG_BAD_INPUT: kind must be number or passfail'; end if;
  if p_min is not null and p_max is not null and p_min > p_max then raise exception 'MFG_BAD_INPUT: minimum is above maximum'; end if;
  insert into mfg_qc_plan(id, branch_id, product_id, name, kind, min_v, max_v, mandatory, active, created_by)
    values (mfg_new_id('QP'), p_branch, p_product, btrim(p_name), p_kind, case when p_kind = 'number' then p_min end, case when p_kind = 'number' then p_max end, coalesce(p_mandatory, true), coalesce(p_active, true), p_actor)
  on conflict (branch_id, product_id, name) do update set kind = excluded.kind, min_v = excluded.min_v, max_v = excluded.max_v, mandatory = excluded.mandatory, active = excluded.active
  returning id into v_id;
  perform mfg_log(p_actor, p_role, p_branch, 'qc.plan.save', 'qc_plan', v_id, jsonb_build_object('product', p_product, 'name', p_name, 'min', p_min, 'max', p_max));
  return (select to_jsonb(q) from mfg_qc_plan q where id = v_id);
end $$;
create or replace function public.mfg_qc_open(p_actor text, p_branch text, p_order text, p_product text, p_lot text, p_qty numeric, p_loc text, p_tx text, p_unit numeric, p_ncr_of text default null) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('QI');
begin
  insert into mfg_inspection(id, no, branch_id, order_id, product_id, lot, qty, loc, receipt_tx, ncr_of, received_by, unit_cost)
    values (v_id, mfg_code(p_branch, 'QC'), p_branch, p_order, p_product, nullif(p_lot, ''), p_qty, p_loc, p_tx, p_ncr_of, p_actor, p_unit);
  return v_id;
end $$;

-- Finished goods that need a quality check must land in a quarantine location and wait for a decision by a different person.
create or replace function public.mfg_qc_move(p_actor text, p_role text, p_branch text, p_product text, p_from text, p_to text, p_qty numeric, p_lot text, p_ref text, p_cost numeric) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform wms_post_move(null, p_actor, p_role, p_branch, p_product, p_from, -p_qty, 'transfer', p_ref, p_cost, coalesce(p_lot, ''), false);
  perform wms_post_move(null, p_actor, p_role, p_branch, p_product, p_to, p_qty, 'transfer', p_ref, p_cost, coalesce(p_lot, ''), false);
end $$;
create or replace function public.mfg_inspection_decide(p_actor text, p_role text, p_branch text, p_insp text, p_accept numeric, p_results jsonb, p_dest text, p_note text, p_defect text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare i mfg_inspection; pl record; r jsonb; bad int := 0; v numeric; rej numeric; ncr text; conc boolean := false; st text; seen boolean;
begin
  select * into i from mfg_inspection where id = p_insp and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: inspection not found'; end if;
  if i.status <> 'pending' then raise exception 'MFG_STATE: this inspection was already decided (%)', i.status; end if;
  if i.received_by = p_actor then raise exception 'MFG_SELF_APPROVAL: the person who produced or reworked these goods cannot release them'; end if;
  if p_accept is null or p_accept < 0 or p_accept > i.qty + 0.0000005 then raise exception 'MFG_BAD_INPUT: accepted quantity must be between 0 and %', i.qty; end if;
  if p_results is null or jsonb_typeof(p_results) <> 'array' then p_results := '[]'::jsonb; end if;
  for pl in select * from mfg_qc_plan where branch_id = p_branch and product_id = i.product_id and active order by name loop
    select x into r from jsonb_array_elements(p_results) x where x->>'name' = pl.name limit 1;
    if r is null then
      if pl.mandatory then raise exception 'MFG_QC_INCOMPLETE: the check "%" has no result', pl.name; end if; continue; end if;
    if pl.kind = 'number' then
      begin v := (r->>'value')::numeric; exception when others then raise exception 'MFG_BAD_INPUT: the result for "%" must be a number', pl.name; end;
      if v is null then raise exception 'MFG_BAD_INPUT: the result for "%" must be a number', pl.name; end if;
      if (pl.min_v is not null and v < pl.min_v) or (pl.max_v is not null and v > pl.max_v) then bad := bad + 1; end if;
    else
      if coalesce((r->>'pass')::boolean, false) is not true then bad := bad + 1; end if;
    end if;
  end loop;
  rej := i.qty - p_accept;
  if p_accept > 0 and bad > 0 then
    if p_role not in ('admin','manager') or btrim(coalesce(p_note, '')) = '' then raise exception 'MFG_QC_SPEC: % result(s) are outside the specification. Accepting goods anyway needs a manager and a written reason', bad; end if;
    conc := true; end if;
  if rej > 0 and btrim(coalesce(p_defect, '')) = '' then raise exception 'MFG_REASON_REQUIRED: describe the defect for the rejected quantity'; end if;
  if p_accept > 0 then
    perform mfg_loc_check(p_branch, p_dest, array['quarantine','damaged','dispatch']);
    perform mfg_qc_move(p_actor, p_role, p_branch, i.product_id, i.loc, p_dest, p_accept, i.lot, i.no, i.unit_cost);
  end if;
  if rej > 0 then
    ncr := mfg_new_id('NC');
    insert into mfg_ncr(id, no, branch_id, inspection_id, order_id, product_id, lot, qty, loc, unit_cost, defect, created_by)
      values (ncr, mfg_code(p_branch, 'NCR'), p_branch, i.id, i.order_id, i.product_id, i.lot, rej, i.loc, i.unit_cost, btrim(p_defect), p_actor);
  end if;
  st := case when rej = 0 then 'released' when p_accept = 0 then 'rejected' else 'partial' end;
  update mfg_inspection set status = st, accepted_qty = p_accept, rejected_qty = rej, decided_by = p_actor, decided_at = now(), concession = conc, dest_loc = nullif(p_dest, ''), note = nullif(p_note, ''), results = p_results where id = i.id;
  if i.ncr_of is not null then update mfg_ncr set status = 'closed', closed_at = now() where id = i.ncr_of and status = 'reworking'; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'qc.decide', 'inspection', i.id, jsonb_build_object('accepted', p_accept, 'rejected', rej, 'status', st, 'concession', conc, 'out_of_spec', bad));
  return jsonb_build_object('inspection', (select to_jsonb(x) from mfg_inspection x where id = i.id), 'ncr', ncr);
end $$;
create or replace function public.mfg_ncr_dispose(p_actor text, p_role text, p_branch text, p_ncr text, p_disp text, p_note text, p_dest text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare n mfg_ncr; j text; val numeric; new_i text; v_ref text;
begin
  select * into n from mfg_ncr where id = p_ncr and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: non-conformance not found'; end if;
  if n.status <> 'open' then raise exception 'MFG_STATE: this non-conformance is already %', n.status; end if;
  if p_disp not in ('scrap','rework','use_as_is') then raise exception 'MFG_BAD_INPUT: disposition must be scrap, rework or use_as_is'; end if;
  if btrim(coalesce(p_note, '')) = '' then raise exception 'MFG_REASON_REQUIRED: write a note for the disposition'; end if;
  if p_disp = 'scrap' then
    val := round(n.qty * n.unit_cost, 2);
    perform wms_post_move(null, p_actor, p_role, p_branch, n.product_id, n.loc, -n.qty, 'mfg-scrap', n.no, n.unit_cost, coalesce(n.lot, ''), false);
    j := mfg_post_journal(p_actor, p_branch, n.no, 'Scrapped finished goods, ' || n.no, jsonb_build_array(jsonb_build_object('acc', '5110', 'dr', val), jsonb_build_object('acc', '1200', 'cr', val)));
    update mfg_ncr set status = 'closed', disposition = 'scrap', disposed_by = p_actor, note = p_note, closed_at = now() where id = n.id;
  elsif p_disp = 'use_as_is' then
    if p_role not in ('admin','manager') then raise exception 'MFG_FORBIDDEN_ROLE: use-as-is is a concession and needs a manager'; end if;
    perform mfg_loc_check(p_branch, p_dest, array['quarantine','damaged','dispatch']);
    perform mfg_qc_move(p_actor, p_role, p_branch, n.product_id, n.loc, p_dest, n.qty, n.lot, n.no, n.unit_cost);
    update mfg_ncr set status = 'closed', disposition = 'use_as_is', disposed_by = p_actor, note = p_note, closed_at = now() where id = n.id;
  else
    new_i := mfg_qc_open(p_actor, p_branch, n.order_id, n.product_id, n.lot, n.qty, n.loc, null, n.unit_cost, n.id);
    update mfg_ncr set status = 'reworking', disposition = 'rework', disposed_by = p_actor, note = p_note where id = n.id;
  end if;
  perform mfg_log(p_actor, p_role, p_branch, 'ncr.dispose', 'ncr', n.id, jsonb_build_object('disposition', p_disp, 'qty', n.qty, 'note', p_note));
  return jsonb_build_object('ncr', (select to_jsonb(x) from mfg_ncr x where id = n.id), 'journal', j, 'retest', new_i);
end $$;
create or replace function public.mfg_capa_create(p_actor text, p_role text, p_branch text, p_ncr text, p_kind text, p_action text, p_owner text, p_due date)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('CA');
begin
  if btrim(coalesce(p_action, '')) = '' or btrim(coalesce(p_owner, '')) = '' then raise exception 'MFG_BAD_INPUT: an action and an owner are required'; end if;
  if p_kind not in ('corrective','preventive') then raise exception 'MFG_BAD_INPUT: kind must be corrective or preventive'; end if;
  if p_ncr is not null and not exists(select 1 from mfg_ncr where id = p_ncr and branch_id = p_branch) then raise exception 'MFG_NOT_FOUND: non-conformance not found'; end if;
  insert into mfg_capa(id, no, branch_id, ncr_id, kind, action, owner, due, created_by) values (v_id, mfg_code(p_branch, 'CAPA'), p_branch, p_ncr, p_kind, btrim(p_action), btrim(p_owner), p_due, p_actor);
  perform mfg_log(p_actor, p_role, p_branch, 'capa.create', 'capa', v_id, jsonb_build_object('ncr', p_ncr, 'owner', p_owner));
  return (select to_jsonb(c) from mfg_capa c where id = v_id);
end $$;
create or replace function public.mfg_capa_step(p_actor text, p_role text, p_branch text, p_id text, p_step text, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare c mfg_capa;
begin
  select * into c from mfg_capa where id = p_id and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: corrective action not found'; end if;
  if p_step = 'done' then
    if c.status <> 'open' then raise exception 'MFG_STATE: the action is already %', c.status; end if;
    if btrim(coalesce(p_note, '')) = '' then raise exception 'MFG_REASON_REQUIRED: say what was done'; end if;
    update mfg_capa set status = 'done', done_by = p_actor, done_note = p_note, done_at = now() where id = p_id;
  elsif p_step = 'verify' then
    if c.status <> 'done' then raise exception 'MFG_STATE: only a completed action can be verified (this one is %)', c.status; end if;
    if c.done_by = p_actor then raise exception 'MFG_SELF_APPROVAL: the person who did the action cannot verify it'; end if;
    if p_role not in ('admin','manager','quality') then raise exception 'MFG_FORBIDDEN_ROLE: verification needs quality or manager rights'; end if;
    update mfg_capa set status = 'verified', verified_by = p_actor, verified_at = now() where id = p_id;
  else raise exception 'MFG_BAD_INPUT: step must be done or verify'; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'capa.' || p_step, 'capa', p_id, jsonb_build_object('note', p_note));
  return (select to_jsonb(x) from mfg_capa x where id = p_id);
end $$;

-- ============================================================================================================
-- Batch genealogy: derived from the posted ledger, so it can never disagree with it.
-- ============================================================================================================
create or replace function public.mfg_trace(p_branch text, p_product text, p_lot text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare back jsonb; fwd jsonb; made jsonb;
begin
  -- backward: finished lot -> orders that produced it -> component lots issued to those orders
  select coalesce(jsonb_agg(jsonb_build_object('order', o.no, 'order_id', o.id, 'received', t.qty, 'date', t.at) order by t.at), '[]'::jsonb) into made
    from mfg_order_tx t join mfg_order o on o.id = t.order_id where t.branch_id = p_branch and t.kind = 'receipt' and t.product_id = p_product and coalesce(t.lot, '') = coalesce(p_lot, '') and t.reversal_of is null;
  select coalesce(jsonb_agg(jsonb_build_object('order', o.no, 'component', x.product_id, 'lot', x.lot, 'qty', x.q) order by o.no, x.product_id, x.lot), '[]'::jsonb) into back
    from (select t.order_id, t.product_id, t.lot, sum(case when t.kind = 'issue' then t.qty else -t.qty end) q from mfg_order_tx t
          where t.kind in ('issue','return') and t.order_id in (select order_id from mfg_order_tx where kind = 'receipt' and product_id = p_product and coalesce(lot, '') = coalesce(p_lot, '') and branch_id = p_branch)
          group by 1, 2, 3 having sum(case when t.kind = 'issue' then t.qty else -t.qty end) <> 0) x join mfg_order o on o.id = x.order_id;
  -- forward: this lot used as a component -> orders -> finished lots
  select coalesce(jsonb_agg(jsonb_build_object('order', o.no, 'product', o.product_id, 'lots', (select coalesce(jsonb_agg(distinct r.lot), '[]'::jsonb) from mfg_order_tx r where r.order_id = o.id and r.kind = 'receipt' and r.lot is not null), 'qty_used', x.q) order by o.no), '[]'::jsonb) into fwd
    from (select t.order_id, sum(case when t.kind = 'issue' then t.qty else -t.qty end) q from mfg_order_tx t where t.branch_id = p_branch and t.kind in ('issue','return') and t.product_id = p_product and coalesce(t.lot, '') = coalesce(p_lot, '') group by 1 having sum(case when t.kind = 'issue' then t.qty else -t.qty end) <> 0) x
    join mfg_order o on o.id = x.order_id;
  return jsonb_build_object('product', p_product, 'lot', p_lot, 'produced_by', made, 'made_from', back, 'used_in', fwd,
    'inspections', coalesce((select jsonb_agg(jsonb_build_object('no', i.no, 'status', i.status, 'accepted', i.accepted_qty, 'rejected', i.rejected_qty)) from mfg_inspection i where i.branch_id = p_branch and i.product_id = p_product and coalesce(i.lot, '') = coalesce(p_lot, '')), '[]'::jsonb));
end $$;

-- ============================================================================================================
-- Cost variance: actual against the frozen standard, split into usage, price, efficiency, spending and the rest.  Always adds up.
-- ============================================================================================================
create or replace function public.mfg_variance(p_branch text, p_order text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o mfg_order; l record; p record; usage numeric := 0; price numeric := 0; eff numeric := 0; spend numeric := 0; subc numeric := 0; reval numeric := 0; appl numeric := 0; vol numeric := 0;
  amt_net numeric; scr_amt numeric; qwip numeric; rate numeric; stdh numeric; act numeric; recv numeric; actual numeric; absorbed numeric; total numeric; std_conv_now numeric := 0; lines jsonb := '[]'::jsonb; ops jsonb := '[]'::jsonb; appl_act numeric;
begin
  select * into o from mfg_order where id = p_order and branch_id = p_branch;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  for l in select * from mfg_order_line where order_id = p_order order by seq loop
    select coalesce(sum(amount), 0) into amt_net from mfg_order_tx where order_id = p_order and product_id = l.component and kind in ('issue','return');
    select coalesce(sum(amount), 0) into scr_amt from mfg_order_tx where order_id = p_order and product_id = l.component and kind = 'scrap';
    qwip := l.issued_qty - l.returned_qty - l.scrapped_qty;
    usage := usage + round((qwip - l.req_qty) * l.std_cost, 2);
    price := price + round((amt_net + scr_amt) - qwip * l.std_cost, 2);
    lines := lines || jsonb_build_object('component', l.component, 'required', l.req_qty, 'used', qwip, 'std_cost', l.std_cost, 'usage', round((qwip - l.req_qty) * l.std_cost, 2), 'price', round((amt_net + scr_amt) - qwip * l.std_cost, 2));
  end loop;
  for p in select op.*, w.cost_h, w.kind wk from mfg_order_op op join mfg_workcentre w on w.id = op.workcentre_id where op.order_id = p_order order by op.seq loop
    rate := p.cost_h; stdh := p.planned_min / 60.0; std_conv_now := std_conv_now + stdh * rate;
    select coalesce(sum(t.amount), 0) into act from mfg_order_tx t where t.order_id = p_order and t.kind = 'conversion'
      and coalesce(t.detail->>'op', (select r.detail->>'op' from mfg_order_tx r where r.id = t.reversal_of)) = p.seq::text;
    if p.outside then
      select coalesce(sum(t.amount), 0) into act from mfg_order_tx t where t.order_id = p_order and t.kind = 'subcon'
        and coalesce(t.detail->>'op', (select r.detail->>'op' from mfg_order_tx r where r.id = t.reversal_of)) = p.seq::text;
      subc := subc + act - round(stdh * rate, 2);
      ops := ops || jsonb_build_object('op', p.seq, 'name', p.name, 'std_hours', round(stdh, 4), 'actual_hours', p.hours, 'std_amount', round(stdh * rate, 2), 'actual_amount', act, 'efficiency', 0, 'spending', 0, 'subcontract', act - round(stdh * rate, 2));
    else
      eff := eff + round((p.hours - stdh) * rate, 2); spend := spend + round(act - p.hours * rate, 2);
      ops := ops || jsonb_build_object('op', p.seq, 'name', p.name, 'std_hours', round(stdh, 4), 'actual_hours', p.hours, 'std_amount', round(stdh * rate, 2), 'actual_amount', act,
        'efficiency', round((p.hours - stdh) * rate, 2), 'spending', round(act - p.hours * rate, 2), 'subcontract', 0);
    end if;
  end loop;
  reval := round(o.std_conversion - std_conv_now, 2);
  select coalesce(sum(qty), 0), coalesce(-sum(amount), 0) into recv, absorbed from mfg_order_tx where order_id = p_order and kind = 'receipt';
  select coalesce(sum(amount), 0) into appl_act from mfg_order_tx where order_id = p_order and kind = 'applied';
  appl := round(appl_act - o.std_applied, 2);
  select coalesce(sum(amount), 0) into actual from mfg_order_tx where order_id = p_order and kind in ('issue','return','scrap','conversion','subcon','applied');
  total := round(actual - absorbed, 2);
  vol := round(o.std_total - o.std_unit * recv, 2);
  return jsonb_build_object('order', o.no, 'status', o.status, 'received', recv, 'std_total', o.std_total, 'actual_cost', round(actual, 2), 'absorbed_at_standard', round(absorbed, 2), 'total_variance', total,
    'material_usage', usage, 'material_price', price, 'labour_efficiency', eff, 'spending', spend, 'subcontract', subc, 'standard_revaluation', -reval, 'applied_overhead', appl, 'volume', vol,
    'unexplained', round(total - (usage + price + eff + spend + subc - reval + appl + vol), 2), 'materials', lines, 'operations', ops);
end $$;
create or replace function public.mfg_variance_report(p_branch text, p_from date, p_to date) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(v order by v->>'order'), '[]'::jsonb) from (select mfg_variance(p_branch, o.id) v from mfg_order o where o.branch_id = p_branch and o.status in ('completed','closed')
    and coalesce(o.closed_at, o.completed_at)::date between p_from and p_to) x $$;

-- ============================================================================================================
-- Maintenance and safety
-- ============================================================================================================
create or replace function public.mfg_maint_plan_save(p_actor text, p_role text, p_branch text, p_machine text, p_task text, p_days int)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('MP');
begin
  if not exists(select 1 from mfg_machine where id = p_machine and branch_id = p_branch) then raise exception 'MFG_NOT_FOUND: machine not found'; end if;
  if btrim(coalesce(p_task, '')) = '' or p_days is null or p_days < 1 or p_days > 3650 then raise exception 'MFG_BAD_INPUT: a task and an interval of 1 to 3650 days are required'; end if;
  insert into mfg_maint_plan(id, branch_id, machine_id, task, interval_days, created_by) values (v_id, p_branch, p_machine, btrim(p_task), p_days, p_actor);
  perform mfg_log(p_actor, p_role, p_branch, 'maint.plan', 'machine', p_machine, jsonb_build_object('task', p_task, 'days', p_days));
  return (select to_jsonb(x) from mfg_maint_plan x where id = v_id);
end $$;
create or replace function public.mfg_maint_open(p_actor text, p_role text, p_branch text, p_machine text, p_kind text, p_desc text, p_plan text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare m mfg_machine; v_id text := mfg_new_id('MT');
begin
  select * into m from mfg_machine where id = p_machine and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: machine not found'; end if;
  if p_kind not in ('preventive','corrective') then raise exception 'MFG_BAD_INPUT: kind must be preventive or corrective'; end if;
  if btrim(coalesce(p_desc, '')) = '' then raise exception 'MFG_BAD_INPUT: describe the work'; end if;
  if exists(select 1 from mfg_maint_order where machine_id = p_machine and status = 'open') then raise exception 'MFG_STATE: this machine already has open maintenance'; end if;
  insert into mfg_maint_order(id, no, branch_id, machine_id, plan_id, kind, description, prev_status, opened_by) values (v_id, mfg_code(p_branch, 'MT'), p_branch, p_machine, p_plan, p_kind, btrim(p_desc), m.status, p_actor);
  update mfg_machine set status = 'maintenance', restriction = 'Under maintenance' where id = p_machine;
  perform mfg_log(p_actor, p_role, p_branch, 'maint.open', 'machine', p_machine, jsonb_build_object('kind', p_kind, 'was', m.status));
  return (select to_jsonb(x) from mfg_maint_order x where id = v_id);
end $$;
create or replace function public.mfg_maint_done(p_actor text, p_role text, p_branch text, p_id text, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare t mfg_maint_order;
begin
  select * into t from mfg_maint_order where id = p_id and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: maintenance order not found'; end if;
  if t.status <> 'open' then raise exception 'MFG_STATE: this maintenance is already done'; end if;
  if btrim(coalesce(p_note, '')) = '' then raise exception 'MFG_REASON_REQUIRED: say what was done'; end if;
  update mfg_maint_order set status = 'done', done_by = p_actor, done_at = now(), note = p_note where id = p_id;
  update mfg_machine set status = case when t.prev_status = 'maintenance' then 'available' else t.prev_status end, restriction = case when t.prev_status in ('available','maintenance') then null else restriction end where id = t.machine_id and status = 'maintenance';
  if t.plan_id is not null then update mfg_maint_plan set last_done = current_date where id = t.plan_id; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'maint.done', 'machine', t.machine_id, jsonb_build_object('note', p_note));
  return (select to_jsonb(x) from mfg_maint_order x where id = p_id);
end $$;
create or replace function public.mfg_maint_due(p_branch text, p_ahead int) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('plan', p.id, 'machine', m.code, 'machine_id', m.id, 'task', p.task, 'interval_days', p.interval_days, 'last_done', p.last_done,
    'due', coalesce(p.last_done, p.created_at::date) + p.interval_days, 'overdue', coalesce(p.last_done, p.created_at::date) + p.interval_days < current_date) order by coalesce(p.last_done, p.created_at::date) + p.interval_days), '[]'::jsonb)
  from mfg_maint_plan p join mfg_machine m on m.id = p.machine_id where p.branch_id = p_branch and p.active and coalesce(p.last_done, p.created_at::date) + p.interval_days <= current_date + coalesce(p_ahead, 0)
    and not exists(select 1 from mfg_maint_order o where o.plan_id = p.id and o.status = 'open') $$;
create or replace function public.mfg_incident_create(p_actor text, p_role text, p_branch text, p_wc text, p_sev text, p_desc text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('IN');
begin
  if p_sev not in ('near-miss','minor','major') then raise exception 'MFG_BAD_INPUT: severity must be near-miss, minor or major'; end if;
  if btrim(coalesce(p_desc, '')) = '' then raise exception 'MFG_BAD_INPUT: describe what happened'; end if;
  if p_wc is not null and not exists(select 1 from mfg_workcentre where id = p_wc and branch_id = p_branch) then raise exception 'MFG_NOT_FOUND: work centre not found'; end if;
  insert into mfg_incident(id, no, branch_id, workcentre_id, severity, description, reported_by) values (v_id, mfg_code(p_branch, 'INC'), p_branch, p_wc, p_sev, btrim(p_desc), p_actor);
  perform mfg_log(p_actor, p_role, p_branch, 'incident.create', 'incident', v_id, jsonb_build_object('severity', p_sev));
  return (select to_jsonb(x) from mfg_incident x where id = v_id);
end $$;
create or replace function public.mfg_incident_close(p_actor text, p_role text, p_branch text, p_id text, p_action text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare i mfg_incident;
begin
  select * into i from mfg_incident where id = p_id and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: incident not found'; end if;
  if i.status <> 'open' then raise exception 'MFG_STATE: already closed'; end if;
  if btrim(coalesce(p_action, '')) = '' then raise exception 'MFG_REASON_REQUIRED: say what was done about it'; end if;
  if i.severity = 'major' and p_role not in ('admin','manager') then raise exception 'MFG_FORBIDDEN_ROLE: a major incident can only be closed by a manager'; end if;
  update mfg_incident set status = 'closed', closed_by = p_actor, closed_at = now(), action = p_action where id = p_id;
  perform mfg_log(p_actor, p_role, p_branch, 'incident.close', 'incident', p_id, jsonb_build_object('action', p_action));
  return (select to_jsonb(x) from mfg_incident x where id = p_id);
end $$;

-- ============================================================================================================
-- The fifteen control rules, checked against the real data.  Each returns the number of violations found (0 = rule holds).
-- ============================================================================================================
create or replace function public.mfg_control_check(p_branch text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare res jsonb := '[]'::jsonb; n int;
begin
  select count(*) into n from (select no from mfg_order_tx group by no having count(*) > 1) x; res := res || jsonb_build_object('rule', 1, 'name', 'Every transaction has a unique reference', 'violations', n);
  select count(*) into n from mfg_order_tx t join mfg_order o on o.id = t.order_id where t.branch_id = p_branch and t.kind = 'issue' and (o.released_by is null or o.status = 'draft'); res := res || jsonb_build_object('rule', 2, 'name', 'Every issue references a released order', 'violations', n);
  select count(*) into n from (select order_id, product_id from mfg_order_tx where branch_id = p_branch and kind in ('issue','return') group by 1, 2 having sum(case when kind = 'return' then qty else 0 end) > sum(case when kind = 'issue' then qty else 0 end)) x; res := res || jsonb_build_object('rule', 3, 'name', 'Returns never exceed what was issued', 'violations', n);
  select count(*) into n from mfg_order_tx t left join mfg_order o on o.id = t.order_id where t.branch_id = p_branch and t.kind = 'receipt' and (o.id is null or o.status in ('draft','cancelled') or o.product_id <> t.product_id); res := res || jsonb_build_object('rule', 4, 'name', 'Every finished-goods receipt references a valid order', 'violations', n);
  select count(*) into n from mfg_order_tx t where t.branch_id = p_branch and t.kind = 'receipt' and t.lot is null and (select data->>'track' from records where coll = 'products' and id = t.product_id) = 'lot'; res := res || jsonb_build_object('rule', 5, 'name', 'Batch genealogy is kept (lot-tracked receipts carry a lot)', 'violations', n);
  select count(*) into n from mfg_order o where o.branch_id = p_branch and (abs(o.std_material - (select coalesce(sum(round(l.req_qty * l.std_cost, 6)), 0) from mfg_order_line l where l.order_id = o.id)) > 0.05 or abs(o.std_total - (o.std_material + o.std_conversion + o.std_applied)) > 0.011); res := res || jsonb_build_object('rule', 6, 'name', 'Standard costs can be reproduced from the frozen order data', 'violations', n);
  select count(*) into n from records r where r.coll = 'journals' and r.data->>'src' = 'mfg' and coalesce(r.data->>'branchId', '') = p_branch and (select coalesce(sum((l->>'dr')::numeric - (l->>'cr')::numeric), 0) from jsonb_array_elements(r.data->'lines') l) <> 0; res := res || jsonb_build_object('rule', 7, 'name', 'Every journal balances', 'violations', n);
  select count(*) into n from mfg_order_tx t where t.branch_id = p_branch and t.reversal_of is not null and not exists(select 1 from mfg_order_tx o where o.id = t.reversal_of and o.amount = -t.amount and o.kind = t.kind); res := res || jsonb_build_object('rule', 8, 'name', 'Every reversal references and mirrors its original', 'violations', n);
  select count(*) into n from (select move_id from mfg_order_tx where move_id is not null group by 1 having count(*) > 1) x; n := n + (select count(*) from mfg_order_tx t where t.branch_id = p_branch and t.kind in ('issue','return','receipt') and t.reversal_of is null and t.move_id is null); res := res || jsonb_build_object('rule', 9, 'name', 'Stock is posted once per transaction', 'violations', n);
  select count(*) into n from (select data->>'p' p, data->>'loc' l from records where coll = 'moves' and data->>'type' like 'mfg-%' and coalesce(branch_id, data->>'branchId') = p_branch group by 1, 2) k
    where (select coalesce(sum((m.data->>'q')::numeric), 0) from records m where m.coll = 'moves' and m.data->>'p' = k.p and m.data->>'loc' = k.l and coalesce(m.branch_id, m.data->>'branchId') = p_branch) < 0; res := res || jsonb_build_object('rule', 10, 'name', 'No negative stock where manufacturing posted', 'violations', n);
  select count(*) into n from mfg_bom_ver v join mfg_bom b on b.id = v.bom_id where b.branch_id = p_branch and v.status in ('approved','superseded') and (v.checker is null or v.checker = v.maker and not v.imported); n := n + (select count(*) from (values ('mfg_bom_ver_lock'), ('mfg_bom_line_lock')) t(n) where not exists(select 1 from pg_trigger where tgname = t.n and not tgisinternal)); res := res || jsonb_build_object('rule', 11, 'name', 'Approved bills of materials are locked and approved by someone else', 'violations', n);
  select count(*) into n from mfg_order_tx t where t.branch_id = p_branch and t.kind = 'receipt' and t.reversal_of is null and mfg_qc_required(p_branch, t.product_id) and not exists(select 1 from mfg_inspection i where i.receipt_tx = t.id);
  n := n + (select count(*) from mfg_inspection i where i.branch_id = p_branch and i.status <> 'pending' and i.accepted_qty + i.rejected_qty <> i.qty);
  n := n + (select count(*) from mfg_inspection i where i.branch_id = p_branch and i.accepted_qty > 0 and i.decided_by = i.received_by);
  res := res || jsonb_build_object('rule', 12, 'name', 'Finished goods that need a quality check are released only after one', 'violations', n);
  select count(*) into n from mfg_order o where o.branch_id = p_branch and o.status in ('completed','closed') and exists(select 1 from mfg_order_op p where p.order_id = o.id and (p.status in ('pending','in_progress') or (p.status = 'skipped' and btrim(coalesce(p.skip_reason, '')) = ''))); res := res || jsonb_build_object('rule', 13, 'name', 'No order is completed or closed with open mandatory operations', 'violations', n);
  select count(*) into n from mfg_order o where o.branch_id = p_branch and o.status <> 'draft' and o.status <> 'cancelled' and not exists(select 1 from mfg_audit a where a.entity = 'order' and a.entity_id = o.id and a.action = 'order.release' and a.ok); res := res || jsonb_build_object('rule', 14, 'name', 'Every approval and state change is in the audit trail', 'violations', n);
  select count(*) into n from (values ('mfg_order_tx_lock'), ('mfg_order_lock_t')) t(n) where not exists(select 1 from pg_trigger where tgname = t.n and not tgisinternal); res := res || jsonb_build_object('rule', 15, 'name', 'Posted transactions cannot be deleted', 'violations', n);
  return jsonb_build_object('checked_at', now(), 'rules', res, 'all_pass', not exists(select 1 from jsonb_array_elements(res) r where (r->>'violations')::int > 0));
end $$;

create or replace function public.mfg_quality_lists(p_branch text, p_kind text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  return case p_kind
    when 'plans' then (select coalesce(jsonb_agg(to_jsonb(x) order by x.product_id, x.name), '[]'::jsonb) from mfg_qc_plan x where x.branch_id = p_branch)
    when 'inspections' then (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (select * from mfg_inspection where branch_id = p_branch order by created_at desc limit 300) x)
    when 'ncrs' then (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (select * from mfg_ncr where branch_id = p_branch order by created_at desc limit 300) x)
    when 'capas' then (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc), '[]'::jsonb) from (select * from mfg_capa where branch_id = p_branch order by created_at desc limit 300) x)
    when 'maint' then (select coalesce(jsonb_agg(to_jsonb(x) order by x.opened_at desc), '[]'::jsonb) from (select * from mfg_maint_order where branch_id = p_branch order by opened_at desc limit 300) x)
    when 'maintplans' then (select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at), '[]'::jsonb) from mfg_maint_plan x where x.branch_id = p_branch)
    when 'incidents' then (select coalesce(jsonb_agg(to_jsonb(x) order by x.reported_at desc), '[]'::jsonb) from (select * from mfg_incident where branch_id = p_branch order by reported_at desc limit 300) x)
    else '[]'::jsonb end;
end $$;


-- Re-declared with the quality rules
create or replace function public.mfg_receive(p_actor text, p_role text, p_branch text, p_order text, p_qty numeric, p_loc text, p_lot text, p_over text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; got numeric; unit numeric; val numeric; app numeric; oh numeric; oc numeric; bv mfg_bom_ver; mv jsonb; j text; tx text; trk text; life int; newcost numeric; qcreq boolean; lt text; insp text;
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
  qcreq := mfg_qc_required(p_branch, o.product_id);
  if qcreq then select data->>'type' into lt from records where coll = 'locations' and id = p_loc;
    if lt is distinct from 'quarantine' then raise exception 'MFG_QC_LOCATION: this product has a quality plan, so finished goods must be received into a quarantine location until they are inspected'; end if; end if;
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
  if qcreq then insp := mfg_qc_open(p_actor, p_branch, p_order, o.product_id, p_lot, p_qty, p_loc, tx, unit); end if;
  perform mfg_log(p_actor, p_role, p_branch, 'order.receive', 'order', p_order, jsonb_build_object('qty', p_qty, 'loc', p_loc, 'lot', p_lot, 'value', val, 'over', p_over));
  return jsonb_build_object('tx', tx, 'move', mv->>'id', 'value', val, 'received', got + p_qty, 'inspection', insp, 'wip', mfg_wip(p_order));
end $$;
create or replace function public.mfg_order_complete(p_actor text, p_role text, p_branch text, p_order text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare o mfg_order; open_ops text; got numeric;
begin
  select * into o from mfg_order where id = p_order and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: order not found'; end if;
  if o.status not in ('released','in_progress') then raise exception 'MFG_STATE: only an open order can be completed (this one is %)', o.status; end if;
  if exists(select 1 from mfg_inspection where order_id = p_order and status = 'pending') or exists(select 1 from mfg_ncr where order_id = p_order and status <> 'closed') then raise exception 'MFG_QC_PENDING: inspections or non-conformances for this order are still open'; end if;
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
  if exists(select 1 from mfg_inspection where order_id = p_order and status = 'pending') or exists(select 1 from mfg_ncr where order_id = p_order and status <> 'closed') then raise exception 'MFG_QC_PENDING: inspections or non-conformances for this order are still open'; end if;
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
-- Lock down
alter table public.mfg_qc_plan enable row level security; alter table public.mfg_inspection enable row level security; alter table public.mfg_ncr enable row level security; alter table public.mfg_capa enable row level security;
alter table public.mfg_maint_plan enable row level security; alter table public.mfg_maint_order enable row level security; alter table public.mfg_incident enable row level security;
revoke all on public.mfg_qc_plan, public.mfg_inspection, public.mfg_ncr, public.mfg_capa, public.mfg_maint_plan, public.mfg_maint_order, public.mfg_incident from anon, authenticated;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like 'mfg\_%' or p.proname = 'wms_post_move') loop
    execute 'revoke execute on function ' || f.sig || ' from public, anon, authenticated'; end loop; end $$;
insert into public.mfg_schema_version(version, name) values (4, 'quality') on conflict (version) do nothing;
