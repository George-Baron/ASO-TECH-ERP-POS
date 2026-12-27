-- ASO-TECH WMS, migration 009: command centre numbers and seven rule-based warehouse assistants. Additive; run after 008.
-- The assistants are plain rules over your own data (no language model, no outside service). Each one writes "findings".
-- Levels per branch and assistant: off (does nothing), observe (reports only), suggest (a person can accept the suggested action), auto (acts by itself; only replenishment and cross-dock may).
-- Rollback: supabase_wms_009_command_down.sql

create table if not exists public.wms_agent_setting(
  branch_id text not null, agent text not null, level text not null default 'observe' check (level in ('off','observe','suggest','auto')),
  threshold numeric not null default 50000 check (threshold >= 0), updated_at timestamptz not null default now(), primary key (branch_id, agent));
create table if not exists public.wms_finding(
  id text primary key, branch_id text not null, agent text not null, dedupe text not null, severity text not null check (severity in ('info','medium','high')),
  title text not null, detail jsonb not null default '{}'::jsonb, action jsonb, status text not null default 'open' check (status in ('open','done','dismissed','cleared')),
  created_at timestamptz not null default now(), resolved_by text, resolved_at timestamptz, note text);
create unique index if not exists wms_finding_open_uq on public.wms_finding(branch_id, dedupe) where status = 'open';
alter table public.wms_agent_setting enable row level security; alter table public.wms_finding enable row level security;
revoke all on public.wms_agent_setting, public.wms_finding from anon, authenticated;

create or replace function public.wms_agent_level(p_branch text, p_agent text) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select level from wms_agent_setting where branch_id = p_branch and agent = p_agent), 'observe') $$;

create or replace function public.wms_agent_level_save(p_actor text, p_role text, p_branch text, p_agent text, p_level text, p_threshold numeric)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_agent not in ('replenish','shortage','expiry','putaway','xdock','count','anomaly') then raise exception 'WMS_NOT_FOUND: no such assistant'; end if;
  if p_level not in ('off','observe','suggest','auto') then raise exception 'WMS_BAD_STATUS: level must be off, observe, suggest or auto'; end if;
  if p_level = 'auto' and p_agent not in ('replenish','xdock') then raise exception 'WMS_BAD_STATUS: this assistant can only suggest, it is not allowed to act by itself'; end if;
  insert into wms_agent_setting(branch_id, agent, level, threshold) values (p_branch, p_agent, p_level, coalesce(p_threshold, 50000))
    on conflict (branch_id, agent) do update set level = excluded.level, threshold = coalesce(p_threshold, wms_agent_setting.threshold), updated_at = now();
  if p_level = 'off' then update wms_finding set status = 'cleared' where branch_id = p_branch and agent = p_agent and status = 'open'; end if;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'agent_level', 'agent', p_agent, jsonb_build_object('level', p_level, 'threshold', p_threshold));
  return jsonb_build_object('agent', p_agent, 'level', p_level);
end $$;

-- Replaces the 008 version: an expired lot can now be put on quality hold (the old check treated expired stock as not free).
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

create or replace function public.wms_find(p_branch text, p_agent text, p_dedupe text, p_sev text, p_title text, p_detail jsonb, p_action jsonb) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into wms_finding(id, branch_id, agent, dedupe, severity, title, detail, action) values ('FD' || replace(gen_random_uuid()::text, '-', ''), p_branch, p_agent, p_dedupe, p_sev, p_title, coalesce(p_detail,'{}'::jsonb), p_action)
    on conflict (branch_id, dedupe) where status = 'open' do nothing;
  return case when found then 1 else 0 end;
end $$;

-- Run one or all assistants for a branch. Safe to run again at any time: open findings are not duplicated, findings that no longer apply are cleared.
create or replace function public.wms_agent_run(p_actor text, p_role text, p_branch text, p_agent text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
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
      for r in select m.data->>'p' as product, p.data->>'name' as pname, min((m.data->>'t')::bigint) as since from records m join records l on l.coll = 'locations' and l.id = m.data->>'loc' and l.branch_id = p_branch and l.data->>'type' = 'receiving'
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
end $$;

create or replace function public.wms_finding_resolve(p_actor text, p_role text, p_branch text, p_id text, p_status text, p_note text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare f wms_finding;
begin
  if p_status not in ('done','dismissed') then raise exception 'WMS_BAD_STATUS: status must be done or dismissed'; end if;
  select * into f from wms_finding where id = p_id for update;
  if f.id is null or f.branch_id <> p_branch then raise exception 'WMS_NOT_FOUND: that finding does not exist'; end if;
  if f.status <> 'open' then raise exception 'WMS_TASK_STATE: this finding is already %', f.status; end if;
  update wms_finding set status = p_status, resolved_by = p_actor, resolved_at = now(), note = p_note where id = p_id;
  insert into wms_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, 'finding_' || p_status, 'finding', p_id, jsonb_build_object('agent', f.agent, 'note', p_note));
  return jsonb_build_object('id', p_id, 'status', p_status);
end $$;

create or replace function public.wms_command(p_branch text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'stock_value', (select coalesce(sum((m.data->>'q')::numeric * coalesce((p.data->>'cost')::numeric, 0)), 0) from records m left join records p on p.coll = 'products' and p.id = m.data->>'p' where m.coll = 'moves' and m.branch_id = p_branch),
    'receiving_units', (select coalesce(sum((m.data->>'q')::numeric), 0) from records m join records l on l.coll = 'locations' and l.id = m.data->>'loc' and l.data->>'type' = 'receiving' where m.coll = 'moves' and m.branch_id = p_branch),
    'quarantine_units', (select coalesce(sum((m.data->>'q')::numeric), 0) from records m join records l on l.coll = 'locations' and l.id = m.data->>'loc' and l.data->>'type' = 'quarantine' where m.coll = 'moves' and m.branch_id = p_branch),
    'orders_waiting', (select count(*) from records d where d.coll = 'dos' and d.branch_id = p_branch and d.data->>'status' = 'draft' and not coalesce((d.data->>'del')::boolean, false)),
    'orders_picked', (select count(*) from records d where d.coll = 'dos' and d.branch_id = p_branch and d.data->>'status' = 'picked' and not coalesce((d.data->>'del')::boolean, false)),
    'orders_loaded', (select count(*) from records d where d.coll = 'dos' and d.branch_id = p_branch and d.data->>'status' = 'loaded' and not coalesce((d.data->>'del')::boolean, false)),
    'open_packages', (select count(*) from wms_package k where k.branch_id = p_branch and k.status = 'open'),
    'open_shipments', (select count(*) from wms_shipment s where s.branch_id = p_branch and s.status = 'open'),
    'open_replen_tasks', (select count(*) from wms_repl_task t where t.branch_id = p_branch and t.status = 'open'),
    'open_counts', (select count(*) from wms_count c where c.branch_id = p_branch and c.status in ('open','review')),
    'returns_7d', (select count(*) from wms_return r where r.branch_id = p_branch and r.created_at > now() - interval '7 days'),
    'asn_open', (select count(*) from wms_asn a where a.branch_id = p_branch and a.status in ('expected','arrived','receiving')),
    'findings_high', (select count(*) from wms_finding f where f.branch_id = p_branch and f.status = 'open' and f.severity = 'high'),
    'findings_open', (select count(*) from wms_finding f where f.branch_id = p_branch and f.status = 'open')) $$;

revoke execute on function public.wms_quality_hold(text,text,text,text,text,text,text,numeric,text), public.wms_agent_level(text,text), public.wms_agent_level_save(text,text,text,text,text,numeric), public.wms_find(text,text,text,text,text,jsonb,jsonb),
  public.wms_agent_run(text,text,text,text), public.wms_finding_resolve(text,text,text,text,text,text), public.wms_command(text) from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (9, 'command') on conflict (version) do nothing;
