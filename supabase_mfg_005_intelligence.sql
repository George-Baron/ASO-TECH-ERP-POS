-- ASO-TECH Manufacturing, migration 005: dashboard, reports pack, alerts and suggestions, consolidated view, indexes.  Additive, read-only functions, safe to re-run.  Run AFTER 004.
-- Everything here only READS.  The alerts and suggestions are plain rules over your own data (not machine learning) and never approve, post, release or change anything.
-- Rollback: supabase_mfg_005_intelligence_down.sql

create index if not exists mfg_order_branch_status_idx on public.mfg_order(branch_id, status);
create index if not exists mfg_order_tx_branch_kind_idx on public.mfg_order_tx(branch_id, kind, at);
create index if not exists mfg_order_tx_order_kind_idx on public.mfg_order_tx(order_id, kind);
create index if not exists mfg_order_tx_lot_idx on public.mfg_order_tx(product_id, lot) where lot is not null;
create index if not exists mfg_order_op_order_idx on public.mfg_order_op(order_id, status);
create index if not exists mfg_inspection_branch_status_idx on public.mfg_inspection(branch_id, status);
create index if not exists mfg_ncr_branch_status_idx on public.mfg_ncr(branch_id, status);
create index if not exists mfg_downtime_branch_start_idx on public.mfg_downtime(branch_id, start_at);

create or replace function public.mfg_workdays(p_from date, p_to date) returns int language sql immutable set search_path = public, pg_temp as $$
  select greatest(1, count(*)::int) from generate_series(p_from, p_to, interval '1 day') d where extract(isodow from d) < 6 $$;

-- Overall equipment effectiveness per work centre, estimated from REPORTED data: availability x performance x quality.
create or replace function public.mfg_oee(p_branch text, p_from date, p_to date) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('workcentre', w.code, 'name', w.name, 'availability', a.av, 'performance', a.pf, 'quality', a.ql, 'oee', round(a.av * a.pf * a.ql, 4), 'hours', a.h) order by w.code), '[]'::jsonb)
  from mfg_workcentre w
  cross join lateral (select
      greatest(0, 1 - coalesce((select sum(coalesce(d.minutes, 0)) from mfg_downtime d where d.workcentre_id = w.id and d.start_at::date between p_from and p_to), 0) / (w.capacity_h_day * 60 * mfg_workdays(p_from, p_to))) av,
      case when coalesce(sum(o.hours), 0) > 0 then least(1.5, round(sum(o.planned_min) / 60.0 / sum(o.hours), 4)) else 1 end pf,
      case when coalesce(sum(o.good_qty + o.scrap_qty), 0) > 0 then round(sum(o.good_qty) / sum(o.good_qty + o.scrap_qty), 4) else 1 end ql,
      coalesce(sum(o.hours), 0) h
    from mfg_order_op o where o.workcentre_id = w.id and o.status = 'done' and o.finished_at::date between p_from and p_to) a
  where w.branch_id = p_branch and w.active and w.kind <> 'outside' and a.h > 0 $$;

create or replace function public.mfg_dashboard(p_branch text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare f date := current_date - 30; t date := current_date; r jsonb; ot numeric; yl numeric; fp numeric; oee numeric; sc numeric; vr numeric; dm numeric;
begin
  select round(100.0 * count(*) filter (where completed_at::date <= due) / nullif(count(*), 0), 1) into ot from mfg_order where branch_id = p_branch and status in ('completed','closed') and completed_at::date between f and t;
  select round(100.0 * sum(rc) / nullif(sum(q), 0), 1) into yl from (select o.qty q, coalesce((select sum(qty) from mfg_order_tx x where x.order_id = o.id and x.kind = 'receipt'), 0) rc from mfg_order o where o.branch_id = p_branch and o.status in ('completed','closed') and o.completed_at::date between f and t) z;
  select round(100.0 * sum(accepted_qty) / nullif(sum(qty), 0), 1) into fp from mfg_inspection where branch_id = p_branch and status <> 'pending' and ncr_of is null and decided_at::date between f and t;
  select round(100.0 * sum((x->>'oee')::numeric * (x->>'hours')::numeric) / nullif(sum((x->>'hours')::numeric), 0), 1) into oee from jsonb_array_elements(mfg_oee(p_branch, f, t)) x;
  select coalesce(-sum(amount), 0) into sc from mfg_order_tx where branch_id = p_branch and kind = 'scrap' and at::date between f and t;
  select coalesce(sum(coalesce(minutes, 0)), 0) into dm from mfg_downtime where branch_id = p_branch and start_at::date between f and t;
  select coalesce(sum(case when o.status = 'closed' then (o.close_summary->>'variance')::numeric else (mfg_variance(p_branch, o.id)->>'total_variance')::numeric end), 0) into vr from mfg_order o where o.branch_id = p_branch and o.status in ('completed','closed') and coalesce(o.closed_at, o.completed_at)::date between f and t;
  r := jsonb_build_object(
    'branch', p_branch, 'period_days', 30,
    'orders', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from mfg_order where branch_id = p_branch group by 1) s),
    'open_orders', (select count(*) from mfg_order where branch_id = p_branch and status in ('draft','released','in_progress')),
    'late_orders', (select count(*) from mfg_order where branch_id = p_branch and status in ('released','in_progress') and due < current_date),
    'wip_value', (select coalesce(sum(mfg_wip(id)), 0) from mfg_order where branch_id = p_branch and status in ('released','in_progress','completed')),
    'completed_30d', (select count(*) from mfg_order where branch_id = p_branch and status in ('completed','closed') and completed_at::date between f and t),
    'on_time_pct', ot, 'yield_pct', yl, 'first_pass_yield_pct', fp, 'oee_pct', oee,
    'scrap_value_30d', round(sc, 2), 'downtime_minutes_30d', round(dm, 1), 'variance_30d', round(vr, 2),
    'open_ncr', (select count(*) from mfg_ncr where branch_id = p_branch and status <> 'closed'),
    'pending_inspections', (select count(*) from mfg_inspection where branch_id = p_branch and status = 'pending'),
    'capa_overdue', (select count(*) from mfg_capa where branch_id = p_branch and status <> 'verified' and due < current_date),
    'maintenance_overdue', (select count(*) from jsonb_array_elements(mfg_maint_due(p_branch, 0)) x where (x->>'overdue')::boolean),
    'open_incidents', (select count(*) from mfg_incident where branch_id = p_branch and status = 'open'),
    'machines', (select jsonb_build_object('total', count(*), 'available', count(*) filter (where status = 'available'), 'down', count(*) filter (where status = 'down'), 'maintenance', count(*) filter (where status = 'maintenance'), 'restricted', count(*) filter (where status = 'restricted')) from mfg_machine where branch_id = p_branch and active),
    'oee_by_workcentre', mfg_oee(p_branch, f, t),
    'basis', 'Figures come from what has been reported in the system. OEE is an estimate: availability from recorded stoppages, performance from standard against actual hours, quality from good against scrap.');
  return r;
end $$;

create or replace function public.mfg_alerts(p_branch text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a jsonb := '[]'::jsonb; x record;
begin
  for x in select no, due, current_date - due d from mfg_order where branch_id = p_branch and status in ('released','in_progress') and due < current_date order by due loop
    a := a || jsonb_build_object('severity', case when x.d > 7 then 'high' else 'medium' end, 'type', 'late_order', 'ref', x.no, 'message', 'Order ' || x.no || ' is ' || x.d || ' day(s) late.', 'suggestion', 'Check the schedule and the capacity tab, or agree a new date with the customer.'); end loop;
  for x in select no, created_at from mfg_order where branch_id = p_branch and status = 'draft' and created_at < now() - interval '2 days' loop
    a := a || jsonb_build_object('severity', 'low', 'type', 'awaiting_release', 'ref', x.no, 'message', 'Order ' || x.no || ' has been waiting for release for more than 2 days.', 'suggestion', 'A manager other than the creator can release it.'); end loop;
  for x in select o.no, l.component, l.req_qty - (l.issued_qty - l.returned_qty) rem, mfg_usable(p_branch, l.component) u from mfg_order o join mfg_order_line l on l.order_id = o.id
     where o.branch_id = p_branch and o.status in ('released','in_progress') and l.req_qty - (l.issued_qty - l.returned_qty) > 0 loop
    if x.u < x.rem then a := a || jsonb_build_object('severity', 'high', 'type', 'material_shortage', 'ref', x.no, 'message', 'Order ' || x.no || ' still needs ' || trim_scale(round(x.rem, 4)) || ' of ' || x.component || ' but only ' || trim_scale(round(greatest(x.u, 0), 4)) || ' is usable.', 'suggestion', 'Run material planning and raise a purchase requisition.'); end if; end loop;
  for x in select no, std_total, mfg_wip(id) w from mfg_order where branch_id = p_branch and status in ('released','in_progress') and std_total > 0 and mfg_wip(id) > std_total * 1.1 loop
    a := a || jsonb_build_object('severity', 'medium', 'type', 'cost_overrun', 'ref', x.no, 'message', 'Order ' || x.no || ' has cost ' || round(x.w, 2) || ' against a standard of ' || round(x.std_total, 2) || '.', 'suggestion', 'Review material usage and hours on the order before more is issued.'); end loop;
  for x in select no, product_id, created_at from mfg_order o where branch_id = p_branch and status = 'released' and not exists(select 1 from mfg_order_tx t where t.order_id = o.id) and released_at < now() - interval '7 days' loop
    a := a || jsonb_build_object('severity', 'low', 'type', 'stalled_order', 'ref', x.no, 'message', 'Order ' || x.no || ' was released over 7 days ago and nothing has been posted.', 'suggestion', 'Start it or cancel it.'); end loop;
  for x in select no, product_id, now() - created_at age from mfg_inspection where branch_id = p_branch and status = 'pending' and created_at < now() - interval '2 days' loop
    a := a || jsonb_build_object('severity', 'medium', 'type', 'inspection_waiting', 'ref', x.no, 'message', 'Goods of ' || x.product_id || ' have waited in quarantine for over 2 days (' || x.no || ').', 'suggestion', 'Ask quality to inspect them.'); end loop;
  for x in select no, qty, defect, created_at from mfg_ncr where branch_id = p_branch and status = 'open' and created_at < now() - interval '7 days' loop
    a := a || jsonb_build_object('severity', 'medium', 'type', 'ncr_open', 'ref', x.no, 'message', 'Non-conformance ' || x.no || ' (' || trim_scale(round(x.qty, 4)) || ' units) has been open for over 7 days.', 'suggestion', 'Decide scrap, rework or use-as-is.'); end loop;
  for x in select no, owner, due from mfg_capa where branch_id = p_branch and status <> 'verified' and due < current_date loop
    a := a || jsonb_build_object('severity', 'medium', 'type', 'capa_overdue', 'ref', x.no, 'message', 'Corrective action ' || x.no || ' owned by ' || x.owner || ' is overdue.', 'suggestion', 'Ask the owner for an update.'); end loop;
  for x in select m.code, p.task, (x2->>'due') due from mfg_maint_plan p join mfg_machine m on m.id = p.machine_id, lateral (select jsonb_build_object('due', coalesce(p.last_done, p.created_at::date) + p.interval_days) x2) q
     where p.branch_id = p_branch and p.active and coalesce(p.last_done, p.created_at::date) + p.interval_days < current_date and not exists(select 1 from mfg_maint_order o where o.plan_id = p.id and o.status = 'open') loop
    a := a || jsonb_build_object('severity', 'medium', 'type', 'maintenance_overdue', 'ref', x.code, 'message', 'Maintenance "' || x.task || '" on ' || x.code || ' was due ' || x.due || '.', 'suggestion', 'Open a maintenance order when the machine is free.'); end loop;
  for x in select w.code, d.reason, d.start_at from mfg_downtime d join mfg_workcentre w on w.id = d.workcentre_id where d.branch_id = p_branch and d.end_at is null and d.start_at < now() - interval '4 hours' loop
    a := a || jsonb_build_object('severity', 'high', 'type', 'long_stoppage', 'ref', x.code, 'message', x.code || ' has been stopped for over 4 hours: ' || x.reason, 'suggestion', 'Move work to another work centre or escalate the repair.'); end loop;
  for x in select no, severity from mfg_incident where branch_id = p_branch and status = 'open' and severity = 'major' loop
    a := a || jsonb_build_object('severity', 'high', 'type', 'major_incident', 'ref', x.no, 'message', 'Major safety incident ' || x.no || ' is still open.', 'suggestion', 'A manager must close it with the action taken.'); end loop;
  return jsonb_build_object('alerts', a, 'count', jsonb_array_length(a), 'basis', 'Rule-based checks of your own data. They suggest, they never approve, post, release or change anything.');
end $$;

create or replace function public.mfg_consolidated() returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(mfg_dashboard(b) order by b), '[]'::jsonb) from (select branch_id b from mfg_workcentre union select branch_id from mfg_order) x $$;

-- ============================================================================================================
-- Reports pack.  The report text is chosen from this list only (never from user input).  $1 branch, $2 from, $3 to.
-- ============================================================================================================
create or replace function public.mfg_report_defs() returns table(name text, title text, grp text, q text) language sql immutable set search_path = public, pg_temp as $$
 values
 ('orders_by_status','Orders by status','Production','select status, count(*) orders, sum(qty) quantity from mfg_order where branch_id = $1 and created_at::date between $2 and $3 group by status order by status'),
 ('order_register','Order register','Production','select no, product_id product, qty, due, status, std_unit, created_at::date created from mfg_order where branch_id = $1 and created_at::date between $2 and $3 order by created_at desc limit 5000'),
 ('production_by_product','Finished goods produced by product','Production','select product_id product, sum(qty) produced, count(*) receipts from mfg_order_tx where branch_id = $1 and kind = ''receipt'' and reversal_of is null and at::date between $2 and $3 group by 1 order by 2 desc'),
 ('late_orders','Late open orders','Production','select no, product_id product, due, current_date - due days_late, status from mfg_order where branch_id = $1 and status in (''released'',''in_progress'') and due < current_date order by due'),
 ('on_time_delivery','On-time completion','Production','select count(*) completed, count(*) filter (where completed_at::date <= due) on_time, round(100.0 * count(*) filter (where completed_at::date <= due) / nullif(count(*), 0), 1) pct_on_time from mfg_order where branch_id = $1 and status in (''completed'',''closed'') and completed_at::date between $2 and $3'),
 ('yield_by_product','Yield by product','Production','select o.product_id product, sum(o.qty) ordered, sum(r.q) received, round(100.0 * sum(r.q) / nullif(sum(o.qty), 0), 1) yield_pct from mfg_order o cross join lateral (select coalesce(sum(qty), 0) q from mfg_order_tx t where t.order_id = o.id and t.kind = ''receipt'') r where o.branch_id = $1 and o.status in (''completed'',''closed'') and o.completed_at::date between $2 and $3 group by 1 order by 1'),
 ('wip_by_order','Work in process by order','Production','select no, product_id product, status, mfg_wip(id) wip from mfg_order where branch_id = $1 and status in (''released'',''in_progress'',''completed'') order by no'),
 ('material_consumption','Material consumption','Materials','select product_id component, sum(qty) filter (where kind = ''issue'') issued, sum(qty) filter (where kind = ''return'') returned, sum(qty) filter (where kind = ''scrap'') scrapped, sum(amount) filter (where kind in (''issue'',''return'')) net_value from mfg_order_tx where branch_id = $1 and kind in (''issue'',''return'',''scrap'') and at::date between $2 and $3 group by 1 order by 1'),
 ('material_scrap','Material scrapped','Materials','select t.at::date date, o.no order_no, t.product_id component, t.qty, -t.amount value, t.reason from mfg_order_tx t join mfg_order o on o.id = t.order_id where t.branch_id = $1 and t.kind = ''scrap'' and t.reversal_of is null and t.at::date between $2 and $3 order by t.at desc limit 5000'),
 ('receipts_ledger','Finished goods receipts','Materials','select t.no, o.no order_no, t.product_id product, t.lot, t.qty, t.loc location, -t.amount value, t.at::date date from mfg_order_tx t join mfg_order o on o.id = t.order_id where t.branch_id = $1 and t.kind = ''receipt'' and t.at::date between $2 and $3 order by t.at desc limit 5000'),
 ('subcontract_fees','Subcontracting fees','Materials','select o.no order_no, t.detail->>''op'' op, t.qty, t.amount fee, t.reason, t.at::date date from mfg_order_tx t join mfg_order o on o.id = t.order_id where t.branch_id = $1 and t.kind = ''subcon'' and t.at::date between $2 and $3 order by t.at desc limit 5000'),
 ('demand_register','Demand','Planning','select no, product_id product, qty, due, source, status from mfg_demand where branch_id = $1 and due between $2 and $3 order by due'),
 ('mrp_suggestions','Latest MRP suggestions','Planning','select l.product_id product, l.kind, l.planned, l.need_date, l.release_date, l.late, l.status from mfg_mrp_line l where l.run_id = (select id from mfg_mrp_run where branch_id = $1 order by run_at desc limit 1) order by l.release_date, l.product_id'),
 ('workcentre_utilisation','Work centre utilisation','Capacity','select w.code, w.name, round(coalesce(sum(o.hours), 0), 2) hours_worked, round(w.capacity_h_day * mfg_workdays($2, $3), 2) capacity_hours, round(100.0 * coalesce(sum(o.hours), 0) / (w.capacity_h_day * mfg_workdays($2, $3)), 1) utilisation_pct from mfg_workcentre w left join mfg_order_op o on o.workcentre_id = w.id and o.finished_at::date between $2 and $3 where w.branch_id = $1 group by w.id order by w.code'),
 ('oee','Overall equipment effectiveness (estimated)','Capacity','select x->>''workcentre'' workcentre, (x->>''availability'')::numeric availability, (x->>''performance'')::numeric performance, (x->>''quality'')::numeric quality, (x->>''oee'')::numeric oee from jsonb_array_elements(mfg_oee($1, $2, $3)) x'),
 ('downtime_by_workcentre','Downtime by work centre','Capacity','select w.code, count(*) events, round(coalesce(sum(d.minutes), 0), 1) minutes, round(coalesce(sum(d.minutes) filter (where d.kind = ''unplanned''), 0), 1) unplanned_minutes from mfg_downtime d join mfg_workcentre w on w.id = d.workcentre_id where d.branch_id = $1 and d.start_at::date between $2 and $3 group by w.code order by 3 desc'),
 ('downtime_by_reason','Downtime by reason','Capacity','select reason, count(*) events, round(coalesce(sum(minutes), 0), 1) minutes from mfg_downtime where branch_id = $1 and start_at::date between $2 and $3 group by 1 order by 3 desc'),
 ('downtime_by_machine','Downtime by machine','Capacity','select coalesce(m.code, ''(whole work centre)'') machine, count(*) events, round(coalesce(sum(d.minutes), 0), 1) minutes from mfg_downtime d left join mfg_machine m on m.id = d.machine_id where d.branch_id = $1 and d.start_at::date between $2 and $3 group by 1 order by 3 desc'),
 ('labour_by_employee','Labour hours by person','Labour','select l.employee, round(sum(l.hours), 2) hours, count(distinct l.order_id) orders from mfg_labour l join mfg_order o on o.id = l.order_id where o.branch_id = $1 and l.at::date between $2 and $3 group by 1 order by 2 desc'),
 ('labour_by_order','Labour hours by order','Labour','select o.no order_no, o.product_id product, round(sum(l.hours), 2) hours, count(distinct l.employee) people from mfg_labour l join mfg_order o on o.id = l.order_id where o.branch_id = $1 and l.at::date between $2 and $3 group by 1, 2 order by 3 desc'),
 ('cost_by_order','Cost by order (standard against actual)','Costing','select o.no order_no, o.product_id product, o.status, o.std_total, (mfg_variance($1, o.id)->>''actual_cost'')::numeric actual_cost, (mfg_variance($1, o.id)->>''total_variance'')::numeric variance from mfg_order o where o.branch_id = $1 and o.status in (''completed'',''closed'') and coalesce(o.closed_at, o.completed_at)::date between $2 and $3 order by o.no limit 500'),
 ('variance_by_order','Variance breakdown by order','Costing','select o.no order_no, o.product_id product, v->>''material_usage'' material_usage, v->>''material_price'' material_price, v->>''labour_efficiency'' labour_efficiency, v->>''spending'' spending, v->>''subcontract'' subcontract, v->>''volume'' volume, v->>''total_variance'' total from mfg_order o cross join lateral (select mfg_variance($1, o.id) v) z where o.branch_id = $1 and o.status in (''completed'',''closed'') and coalesce(o.closed_at, o.completed_at)::date between $2 and $3 order by o.no limit 500'),
 ('variance_by_product','Variance by product','Costing','select o.product_id product, count(*) orders, round(sum((v->>''material_usage'')::numeric), 2) material_usage, round(sum((v->>''material_price'')::numeric), 2) material_price, round(sum((v->>''labour_efficiency'')::numeric), 2) labour_efficiency, round(sum((v->>''total_variance'')::numeric), 2) total from mfg_order o cross join lateral (select mfg_variance($1, o.id) v) z where o.branch_id = $1 and o.status in (''completed'',''closed'') and coalesce(o.closed_at, o.completed_at)::date between $2 and $3 group by 1 order by 1'),
 ('unit_cost','Unit cost, standard against actual','Costing','select o.product_id product, o.no order_no, o.std_unit, o.close_summary->>''actual_unit'' actual_unit from mfg_order o where o.branch_id = $1 and o.status = ''closed'' and o.closed_at::date between $2 and $3 order by o.closed_at desc limit 1000'),
 ('inspections_summary','Inspections','Quality','select status, count(*) inspections, sum(qty) quantity, sum(accepted_qty) accepted, sum(rejected_qty) rejected from mfg_inspection where branch_id = $1 and created_at::date between $2 and $3 group by 1 order by 1'),
 ('first_pass_yield','First-pass yield by product','Quality','select product_id product, sum(qty) inspected, sum(accepted_qty) accepted, round(100.0 * sum(accepted_qty) / nullif(sum(qty), 0), 1) first_pass_pct from mfg_inspection where branch_id = $1 and status <> ''pending'' and ncr_of is null and decided_at::date between $2 and $3 group by 1 order by 1'),
 ('quarantine_waiting','Goods waiting for inspection','Quality','select no, product_id product, lot, qty, loc location, extract(day from now() - created_at)::int days_waiting from mfg_inspection where branch_id = $1 and status = ''pending'' order by created_at'),
 ('ncr_by_defect','Non-conformances by defect','Quality','select defect, count(*) ncrs, sum(qty) quantity from mfg_ncr where branch_id = $1 and created_at::date between $2 and $3 group by 1 order by 3 desc'),
 ('ncr_ageing','Open non-conformances','Quality','select no, product_id product, qty, defect, status, extract(day from now() - created_at)::int days_open from mfg_ncr where branch_id = $1 and status <> ''closed'' order by created_at'),
 ('capa_status','Corrective and preventive actions','Quality','select no, kind, action, owner, due, status, case when status <> ''verified'' and due < current_date then current_date - due end days_overdue from mfg_capa where branch_id = $1 order by due nulls last limit 2000'),
 ('maintenance_history','Maintenance history','Maintenance','select o.no, m.code machine, o.kind, o.description, o.status, o.opened_at::date opened, o.done_at::date done from mfg_maint_order o join mfg_machine m on m.id = o.machine_id where o.branch_id = $1 and o.opened_at::date between $2 and $3 order by o.opened_at desc'),
 ('maintenance_due','Maintenance due in 30 days','Maintenance','select x->>''machine'' machine, x->>''task'' task, x->>''due'' due, x->>''overdue'' overdue from jsonb_array_elements(mfg_maint_due($1, 30)) x'),
 ('incidents','Safety incidents','Maintenance','select no, severity, description, status, reported_at::date reported, closed_at::date closed from mfg_incident where branch_id = $1 and reported_at::date between $2 and $3 order by reported_at desc'),
 ('engineering_changes','Engineering changes','Engineering','select no, kind, product_id product, status, maker, checker, created_at::date created from mfg_change where branch_id = $1 and created_at::date between $2 and $3 order by created_at desc'),
 ('bom_status','Bills of materials and their latest version','Engineering','select b.no, b.product_id product, b.name, v.ver, v.status, v.eff_from from mfg_bom b join lateral (select * from mfg_bom_ver x where x.bom_id = b.id order by x.ver desc limit 1) v on true where b.branch_id = $1 order by b.no')
$$;
create or replace function public.mfg_report_list() returns jsonb language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('name', name, 'title', title, 'group', grp) order by grp, title), '[]'::jsonb) from mfg_report_defs() $$;
create or replace function public.mfg_report(p_branch text, p_name text, p_from date, p_to date) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare d record; res jsonb;
begin
  select * into d from mfg_report_defs() where name = p_name;
  if not found then raise exception 'MFG_NOT_FOUND: no such report'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 3660 then raise exception 'MFG_BAD_INPUT: choose a valid date range (up to 10 years)'; end if;
  execute 'select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from (' || d.q || ') x' into res using p_branch, p_from, p_to;
  return jsonb_build_object('name', d.name, 'title', d.title, 'from', p_from, 'to', p_to, 'rows', res,
    'columns', coalesce((select jsonb_agg(k order by ord) from (select k, min(ord) ord from (select (jsonb_object_keys(r)) k, 1 ord from jsonb_array_elements(res) r limit 1) q group by k) z), '[]'::jsonb));
end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and (p.proname like 'mfg\_%' or p.proname = 'wms_post_move') loop
    execute 'revoke execute on function ' || f.sig || ' from public, anon, authenticated'; end loop; end $$;
insert into public.mfg_schema_version(version, name) values (5, 'intelligence') on conflict (version) do nothing;
