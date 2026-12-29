// Repository layer: the only place that contains SQL. Services never see a connection string.
export function makeRepo(pool) {
  const q = (sql, p) => pool.query(sql, p);
  return {
    async profile(id) { const { rows } = await q('select role, branch_id, active, name from public.profiles where id = $1', [id]); return rows[0] || null; },
    async deniedOf(id) { try { const { rows } = await q('select module from public.erp_access_deny where user_id = $1', [id]); return rows.map((r) => r.module); } catch (e) { if (e.code === '42P01') return []; throw e; } },   // 42P01: migration 021 not applied yet
    async lockOf(id) { try { const { rows } = await q('select locked_until from public.erp_user_lock where user_id = $1 and locked_until > now()', [id]); return rows[0] || null; } catch (e) { if (e.code === '42P01') return null; throw e; } },   // 42P01: migration 016 not applied yet
    async branchExists(id) { const { rows } = await q("select 1 from public.records where coll='branches' and id=$1 and not coalesce((data->>'del')::boolean,false)", [id]); return rows.length > 0; },
    async flag(module) { const { rows } = await q('select enabled, data from public.wms_flag where module = $1', [module]); return rows[0] || { enabled: false, data: {} }; },
    async flags() { const { rows } = await q('select module, enabled from public.wms_flag order by module'); return rows; },
    async setFlag(module, enabled) { const { rowCount } = await q('update public.wms_flag set enabled = $2, updated_at = now() where module = $1', [module, !!enabled]); return rowCount; },
    async postMove(a) {
      const { rows } = await q('select public.wms_post_move($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) as r',
        [a.key || null, a.actor, a.role, a.branch, a.product, a.loc, a.qty, a.type, a.ref || '', a.cost || 0, a.lot || '', !!a.allowNegative]);
      return rows[0].r;
    },
    async onHand(branch, { product, loc } = {}) {
      const { rows } = await q(`select s.product, p.data->>'name' as pname, p.data->>'sku' as sku, s.loc, l.data->>'name' as loc_name, s.lot, s.qty::float8 as qty
        from public.wms_stock_on_hand s left join public.records p on p.coll='products' and p.id = s.product left join public.records l on l.coll='locations' and l.id = s.loc
        where s.branch_id = $1 and s.qty <> 0 and ($2::text is null or s.product = $2) and ($3::text is null or s.loc = $3) order by pname, l.data->>'name', s.lot limit 1000`, [branch, product || null, loc || null]);
      return rows;
    },
    // Reconciliation: view total per product vs a straight sum of the ledger. Both must agree.
    async reconcile(branch) {
      const { rows } = await q(`with a as (select product, sum(qty) s from public.wms_stock_on_hand where branch_id = $1 group by 1),
        b as (select data->>'p' product, sum((data->>'q')::numeric) s from public.records where coll='moves' and branch_id = $1 group by 1)
        select coalesce(a.product,b.product) product, a.s::float8 as view_qty, b.s::float8 as ledger_qty from a full join b using (product)
        where a.s is distinct from b.s`, [branch]);
      return rows;
    },
    async audit(e) {
      await q('insert into public.wms_audit(actor, role, branch_id, action, entity, entity_id, detail, ok) values ($1,$2,$3,$4,$5,$6,$7,$8)',
        [e.actor || null, e.role || null, e.branch || null, e.action, e.entity || null, e.entityId || null, JSON.stringify(e.detail || {}), e.ok !== false]);
    },
    async auditList(limit = 100) { const { rows } = await q('select id, at, actor, role, action, entity, entity_id, ok, detail from public.wms_audit order by id desc limit $1', [Math.min(+limit || 100, 500)]); return rows; },
    async version() { const { rows } = await q('select max(version) v from public.wms_schema_version'); return rows[0].v; },
    async locationSave(u, id, data) {
      const { rows } = await q('select public.wms_location_save($1,$2,$3,$4,$5) as r', [u.id, u.role, u.branch, id || null, JSON.stringify(data)]); return rows[0].r; },
    async locationRetire(u, id) { const { rows } = await q('select public.wms_location_retire($1,$2,$3,$4) as r', [u.id, u.role, u.branch, id]); return rows[0].r; },
    async locations(branch) {
      const { rows } = await q(`select l.data as loc, coalesce(s.qty,0)::float8 as qty, coalesce(s.skus,0)::int as skus from public.records l
        left join (select loc, sum(qty) qty, count(distinct product) skus from public.wms_stock_on_hand where branch_id = $1 and qty <> 0 group by loc) s on s.loc = l.id
        where l.coll = 'locations' and l.branch_id = $1 and not coalesce((l.data->>'del')::boolean,false) order by l.data->>'name'`, [branch]);
      return rows.map((r) => ({ ...r.loc, onHand: r.qty, skus: r.skus }));
    },
    async locationByBarcode(branch, code) {
      const { rows } = await q(`select id, data from public.records where coll='locations' and branch_id=$1 and not coalesce((data->>'del')::boolean,false) and (data->>'barcode' = $2 or id = $2 or upper(data->>'name') = upper($2)) limit 2`, [branch, code]);
      return rows.length === 1 ? { ...rows[0].data, id: rows[0].id } : null;
    },
    async dockSave(u, id, name, active) { const { rows } = await q('select public.wms_dock_save($1,$2,$3,$4,$5,$6) as r', [u.id, u.role, u.branch, id || null, name, active === undefined ? null : !!active]); return rows[0].r; },
    async docks(branch) { const { rows } = await q('select id, name, active from public.wms_dock where branch_id = $1 order by lower(name)', [branch]); return rows; },
    async asnCreate(u, b) { const { rows } = await q('select public.wms_asn_create($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [u.id, u.role, u.branch, b.po, b.ref || '', b.eta || null, b.carrier || '', b.vehicle || '', JSON.stringify(b.lines || [])]); return rows[0].r; },
    async asnSchedule(u, id, dock, start, end) { const { rows } = await q('select public.wms_asn_schedule($1,$2,$3,$4,$5,$6,$7) as r', [u.id, u.role, u.branch, id, dock, start, end]); return rows[0].r; },
    async asnStatus(u, id, status) { const { rows } = await q('select public.wms_asn_status($1,$2,$3,$4,$5) as r', [u.id, u.role, u.branch, id, status]); return rows[0].r; },
    async asnList(branch, status) {
      const { rows } = await q(`select public.wms_asn_json(id) as r from public.wms_asn where branch_id = $1 and ($2::text is null or status = $2) order by created_at desc limit 200`, [branch, status || null]); return rows.map((x) => x.r); },
    async asnGet(branch, id) { const { rows } = await q('select public.wms_asn_json(id) as r from public.wms_asn where id = $1 and branch_id = $2', [id, branch]); return rows[0] ? rows[0].r : null; },
    async openOrders(branch) {
      const { rows } = await q(`select id, data->>'no' as no, data->>'vendorId' as vendor, data->>'status' as status, data->'lines' as lines from public.records
        where coll = 'po' and branch_id = $1 and data->>'status' in ('confirmed','partial') and not coalesce((data->>'del')::boolean,false) order by data->>'no' limit 200`, [branch]); return rows; },
    async receive(u, key, b) {
      const { rows } = await q('select public.wms_receive($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [key, u.id, u.role, u.branch, b.po, b.asn || null, b.dn || '', JSON.stringify(b.header || {}), JSON.stringify(b.lines || [])]); return rows[0].r; },
    async putaway(u, key, b) {
      const { rows } = await q('select public.wms_putaway($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [key, u.id, u.role, u.branch, b.product, b.lot || '', b.qty, b.from || null, b.to]); return rows[0].r; },
    async putawaySuggest(branch, product, qty) { const { rows } = await q('select public.wms_putaway_suggest($1,$2,$3) as r', [branch, product, qty || 1]); return rows[0].r; },
    async waiting(branch) {   // stock still in the receiving bay
      const { rows } = await q(`select s.product, p.data->>'name' as pname, s.lot, s.qty::float8 as qty, s.loc from public.wms_stock_on_hand s join public.records l on l.coll = 'locations' and l.id = s.loc
        left join public.records p on p.coll = 'products' and p.id = s.product where s.branch_id = $1 and l.data->>'type' = 'receiving' and s.qty > 0 order by s.product, s.lot`, [branch]); return rows; },
    // Products matching a scanned code: main barcode, extra barcodes (each worth n units), pack barcodes, or the SKU.
    async productsByCode(codes) {
      const { rows } = await q(`select id, data->>'name' as name, data->>'sku' as sku, coalesce(data->>'track','') as track, 1::numeric as units, 'barcode' as via
          from public.records where coll='products' and not coalesce((data->>'del')::boolean,false) and data->>'barcode' = any($1)
        union all select r.id, r.data->>'name', r.data->>'sku', coalesce(r.data->>'track',''), coalesce((b->>'n')::numeric,1), 'extra'
          from public.records r, jsonb_array_elements(coalesce(r.data->'barcodes','[]'::jsonb)) b where r.coll='products' and not coalesce((r.data->>'del')::boolean,false) and b->>'code' = any($1)
        union all select r.id, r.data->>'name', r.data->>'sku', coalesce(r.data->>'track',''), coalesce((k->>'n')::numeric,1), 'pack'
          from public.records r, jsonb_array_elements(coalesce(r.data->'packs','[]'::jsonb)) k where r.coll='products' and not coalesce((r.data->>'del')::boolean,false) and k->>'barcode' = any($1)
        union all select id, data->>'name', data->>'sku', coalesce(data->>'track',''), 1, 'sku'
          from public.records where coll='products' and not coalesce((data->>'del')::boolean,false) and upper(data->>'sku') = any($2)`, [codes, codes.map((c) => c.toUpperCase())]);
      const seen = new Map(); for (const r of rows) if (!seen.has(r.id)) seen.set(r.id, { ...r, units: +r.units }); return [...seen.values()];
    },
    async scanLog(e) { await q('insert into public.wms_scan_log(device, user_id, branch_id, code, kind, ok, detail) values ($1,$2,$3,$4,$5,$6,$7)', [e.device || null, e.user, e.branch, String(e.code || '').slice(0, 200), e.kind, e.ok !== false, String(e.detail || '').slice(0, 200)]); },
    async deviceSeen(d) {
      await q(`insert into public.wms_device(id, branch_id, user_id, name, last_seen, ops_ok, ops_failed) values ($1,$2,$3,$4,now(),$5,$6)
        on conflict (id) do update set last_seen = now(), branch_id = excluded.branch_id, user_id = excluded.user_id, name = coalesce(nullif(excluded.name,''), wms_device.name),
        ops_ok = wms_device.ops_ok + excluded.ops_ok, ops_failed = wms_device.ops_failed + excluded.ops_failed`, [d.id, d.branch, d.user, String(d.name || '').slice(0, 40), d.ok || 0, d.failed || 0]);
    },
    async productNames(ids) { const { rows } = await q("select id, data->>'name' as name, data->>'sku' as sku, coalesce(data->>'track','') as track, coalesce((data->>'qc')::boolean,false) as qc from public.records where coll='products' and id = any($1)", [ids]); return rows; },
    // Picking
    async reserve(u, key, doId) { const { rows } = await q('select public.wms_reserve($1,$2,$3,$4,$5) as r', [key, u.id, u.role, u.branch, doId]); return rows[0].r; },
    async waveCreate(u, key, dos) { const { rows } = await q('select public.wms_wave_create($1,$2,$3,$4,$5) as r', [key, u.id, u.role, u.branch, dos]); return rows[0].r; },
    async release(u, doId) { const { rows } = await q('select public.wms_release($1,$2,$3,$4) as r', [u.id, u.role, u.branch, doId]); return rows[0].r; },
    async pickConfirm(u, key, b) { const { rows } = await q('select public.wms_pick_confirm($1,$2,$3,$4,$5,$6,$7) as r', [key, u.id, u.role, u.branch, b.reservation, b.loc, b.qty]); return rows[0].r; },
    // Cross-dock and replenishment
    async xdockPlan(branch) { const { rows } = await q('select public.wms_xdock_plan($1) as r', [branch]); return rows[0].r; },
    async xdockApply(u, key, doId, product) { const { rows } = await q('select public.wms_xdock_apply($1,$2,$3,$4,$5,$6) as r', [key, u.id, u.role, u.branch, doId, product]); return rows[0].r; },
    async replRuleSave(u, id, b) { const { rows } = await q('select public.wms_repl_rule_save($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [u.id, u.role, u.branch, id, b.product, b.loc, b.min, b.max, b.active]); return rows[0].r; },
    async replRules(branch) { const { rows } = await q(`select r.id, r.product, p.data->>'name' as pname, r.loc, l.data->>'name' as loc_name, r.min_qty::float8 as min_qty, r.max_qty::float8 as max_qty, r.active,
        coalesce((select sum((m.data->>'q')::numeric) from public.records m where m.coll='moves' and m.data->>'p'=r.product and m.data->>'loc'=r.loc),0)::float8 as on_hand
      from public.wms_repl_rule r left join public.records p on p.coll='products' and p.id=r.product left join public.records l on l.coll='locations' and l.id=r.loc where r.branch_id=$1 order by l.data->>'name'`, [branch]); return rows; },
    async replGenerate(u) { const { rows } = await q('select public.wms_repl_generate($1,$2,$3) as r', [u.id, u.role, u.branch]); return rows[0].r; },
    async replTasks(branch, status) { const { rows } = await q(`select t.id, t.no, t.product, p.data->>'name' as pname, t.from_loc, f.data->>'name' as from_name, t.to_loc, d.data->>'name' as to_name, t.lot, t.qty::float8 as qty, t.status, t.done_qty::float8 as done_qty
      from public.wms_repl_task t left join public.records p on p.coll='products' and p.id=t.product left join public.records f on f.coll='locations' and f.id=t.from_loc left join public.records d on d.coll='locations' and d.id=t.to_loc
      where t.branch_id=$1 and ($2::text is null or t.status=$2) order by f.data->>'name', t.created_at`, [branch, status || null]); return rows; },
    async replConfirm(u, key, b) { const { rows } = await q('select public.wms_repl_confirm($1,$2,$3,$4,$5,$6,$7,$8) as r', [key, u.id, u.role, u.branch, b.task, b.from, b.to, b.qty]); return rows[0].r; },
    async replCancel(u, task) { const { rows } = await q('select public.wms_repl_cancel($1,$2,$3,$4) as r', [u.id, u.role, u.branch, task]); return rows[0].r; },
    // Counting, returns, quality
    async countCreate(u, key, locs, blind) { const { rows } = await q('select public.wms_count_create($1,$2,$3,$4,$5,$6) as r', [key, u.id, u.role, u.branch, locs, blind]); return rows[0].r; },
    async countSubmit(u, key, b) { const { rows } = await q('select public.wms_count_submit($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [key, u.id, u.role, u.branch, b.count, b.loc, b.product, b.lot || '', b.qty]); return rows[0].r; },
    async countClose(u, id) { const { rows } = await q('select public.wms_count_close($1,$2,$3,$4) as r', [u.id, u.role, u.branch, id]); return rows[0].r; },
    async countRecount(u, id, lines) { const { rows } = await q('select public.wms_count_recount($1,$2,$3,$4,$5) as r', [u.id, u.role, u.branch, id, lines]); return rows[0].r; },
    async countPost(u, key, id, reason) { const { rows } = await q('select public.wms_count_post($1,$2,$3,$4,$5,$6) as r', [key, u.id, u.role, u.branch, id, reason]); return rows[0].r; },
    async countCancel(u, id) { const { rows } = await q('select public.wms_count_cancel($1,$2,$3,$4) as r', [u.id, u.role, u.branch, id]); return rows[0].r; },
    async counts(branch, status) { const { rows } = await q(`select c.id, c.no, c.status, c.blind, c.created_at, cardinality(c.locs) as bins,
        (select count(*) from public.wms_count_line l where l.count_id=c.id)::int as lines, (select count(*) from public.wms_count_line l where l.count_id=c.id and l.counted is null)::int as uncounted
      from public.wms_count c where c.branch_id=$1 and ($2::text is null or c.status=$2) order by c.created_at desc limit 100`, [branch, status || null]); return rows; },
    async countGet(branch, id, hide) { const { rows } = await q('select public.wms_count_json($1,$2) as r from public.wms_count where id=$1 and branch_id=$3', [id, hide, branch]); return rows[0] ? rows[0].r : null; },
    async countBlind(branch, id) { const { rows } = await q('select blind, status from public.wms_count where id=$1 and branch_id=$2', [id, branch]); return rows[0] || null; },
    async returnReceive(u, key, b) { const { rows } = await q('select public.wms_return_receive($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as r', [key, u.id, u.role, u.branch, b.do || null, b.product, b.lot || '', b.qty, b.reason, b.disposition]); return rows[0].r; },
    async returns(branch) { const { rows } = await q(`select r.id, r.no, r.do_id, p.data->>'name' as pname, r.lot, r.qty::float8 as qty, r.reason, r.disposition, r.created_at from public.wms_return r left join public.records p on p.coll='products' and p.id=r.product where r.branch_id=$1 order by r.created_at desc limit 100`, [branch]); return rows; },
    async qualityHold(u, key, b) { const { rows } = await q('select public.wms_quality_hold($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [key, u.id, u.role, u.branch, b.product, b.lot || '', b.from, b.qty, b.reason]); return rows[0].r; },
    async qualityDecide(u, key, b) { const { rows } = await q('select public.wms_quality_decide($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as r', [key, u.id, u.role, u.branch, b.product, b.lot || '', b.qty, b.decision, b.to || null, b.reason || null]); return rows[0].r; },
    async qualityHeld(branch) { const { rows } = await q(`select m.data->>'p' as product, p.data->>'name' as pname, coalesce(m.data->>'lot','') as lot, m.data->>'loc' as loc, l.data->>'name' as loc_name, sum((m.data->>'q')::numeric)::float8 as qty
      from public.records m join public.records l on l.coll='locations' and l.id=m.data->>'loc' and l.branch_id=$1 and l.data->>'type'='quarantine' left join public.records p on p.coll='products' and p.id=m.data->>'p'
      where m.coll='moves' group by 1,2,3,4,5 having sum((m.data->>'q')::numeric) > 0 order by 2`, [branch]); return rows; },
    // Command centre and assistants
    async command(branch) { const { rows } = await q('select public.wms_command($1) as r', [branch]); return rows[0].r; },
    async agentRun(u, agent) { const { rows } = await q('select public.wms_agent_run($1,$2,$3,$4) as r', [u.id, u.role, u.branch, agent || null]); return rows[0].r; },
    async agentSettings(branch) { const { rows } = await q('select agent, level, threshold::float8 as threshold from public.wms_agent_setting where branch_id=$1', [branch]); return rows; },
    async agentLevel(branch, agent) { const { rows } = await q('select public.wms_agent_level($1,$2) as r', [branch, agent]); return rows[0].r; },
    async agentLevelSave(u, b) { const { rows } = await q('select public.wms_agent_level_save($1,$2,$3,$4,$5,$6) as r', [u.id, u.role, u.branch, b.agent, b.level, b.threshold ?? null]); return rows[0].r; },
    async findings(branch, status, agent) { const { rows } = await q(`select id, agent, severity, title, detail, action, status, created_at, resolved_by, note from public.wms_finding where branch_id=$1 and ($2::text is null or status=$2) and ($3::text is null or agent=$3)
      order by case severity when 'high' then 0 when 'medium' then 1 else 2 end, created_at desc limit 200`, [branch, status || null, agent || null]); return rows; },
    async finding(branch, id) { const { rows } = await q('select id, agent, status, action from public.wms_finding where id=$1 and branch_id=$2', [id, branch]); return rows[0] || null; },
    async findingResolve(u, id, status, note) { const { rows } = await q('select public.wms_finding_resolve($1,$2,$3,$4,$5,$6) as r', [u.id, u.role, u.branch, id, status, note || null]); return rows[0].r; },
    async allBranches() { const { rows } = await q("select id from public.records where coll='branches' and not coalesce((data->>'del')::boolean,false)"); return rows.map((x) => x.id); },
    // Operations status for the administrator
    async opsStatus(branch) {
      const one = async (sql, p = []) => (await q(sql, p)).rows[0];
      const ver = await one('select max(version)::int as v from public.wms_schema_version');
      const flags = (await q('select module, enabled from public.wms_flag order by module')).rows;
      const stuck = await one("select count(*)::int as n from public.wms_idempotency where result is null and created_at < now() - interval '5 minutes'");
      const audit = await one("select count(*)::int as n from public.wms_audit where at > now() - interval '24 hours' and branch_id = $1", [branch]);
      const finds = await one("select count(*)::int as n from public.wms_finding where branch_id = $1 and status = 'open' and severity = 'high'", [branch]);
      const tasks = await one("select (select count(*) from public.wms_repl_task where branch_id=$1 and status='open')::int as repl, (select count(*) from public.wms_count where branch_id=$1 and status in ('open','review'))::int as counts", [branch]);
      return { schema_version: ver.v, flags, stuck_requests: stuck.n, audit_24h: audit.n, urgent_findings: finds.n, open_replen_tasks: tasks.repl, open_counts: tasks.counts };
    },
    async pickOrders(branch) {
      const { rows } = await q(`select d.id, d.data->>'no' as no, coalesce(c.data->>'name','') as customer, jsonb_array_length(coalesce(d.data->'lines','[]'::jsonb)) as lines,
          coalesce((select sum(r.qty) from public.wms_reservation r where r.do_id = d.id and r.status in ('active','short')),0)::float8 as held,
          (select w.no from public.wms_wave_do x join public.wms_wave w on w.id = x.wave_id where x.do_id = d.id and w.status = 'open' order by w.created_at desc limit 1) as wave
        from public.records d left join public.records c on c.coll = 'partners' and c.id = d.data->>'custId'
        where d.coll = 'dos' and d.branch_id = $1 and d.data->>'status' = 'draft' and not coalesce((d.data->>'del')::boolean,false) order by d.data->>'no' limit 300`, [branch]);
      return rows;
    },
    async waves(branch) {
      const { rows } = await q(`select w.id, w.no, w.status, w.created_at, (select count(*)::int from public.wms_wave_do x where x.wave_id = w.id) as orders from public.wms_wave w where w.branch_id = $1 and w.status = 'open' order by w.created_at desc limit 50`, [branch]);
      return rows;
    },
    async pickList(branch, { doId, waveId }) {
      const { rows } = await q(`select r.id, r.do_id, d.data->>'no' as do_no, r.wave_id, r.product, p.data->>'name' as pname, p.data->>'sku' as sku, r.loc, l.data->>'name' as loc_name, r.lot,
          r.qty::float8 as qty, r.picked_qty::float8 as picked_qty, r.short_qty::float8 as short_qty, r.status, r.resolved
        from public.wms_reservation r join public.records d on d.coll = 'dos' and d.id = r.do_id left join public.records p on p.coll = 'products' and p.id = r.product
        left join public.records l on l.coll = 'locations' and l.id = r.loc
        where r.branch_id = $1 and r.status <> 'released' and ($2::text is null or r.do_id = $2) and ($3::text is null or r.wave_id = $3) order by r.created_at limit 1000`, [branch, doId || null, waveId || null]);
      return rows;
    },
    async freeStock(branch, product) {
      const { rows } = await q(`select coalesce(sum(free),0)::float8 as free from public.wms_free($1, $2)`, [branch, product]);
      const h = await q(`select coalesce(sum(r.qty),0)::float8 as held from public.wms_reservation r join public.records d on d.coll='dos' and d.id = r.do_id and d.data->>'status'='draft' where r.status='active' and r.branch_id=$1 and r.product=$2`, [branch, product]);
      return { free: rows[0].free, held: h.rows[0].held };
    },
    // Packing, shipments, proof of delivery
    async packOrders(branch) {
      const { rows } = await q(`select d.id, d.data->>'no' as no, coalesce(c.data->>'name','') as customer,
          (select coalesce(sum((x->>'q')::numeric),0) from jsonb_array_elements(coalesce(d.data->'picks','[]'::jsonb)) x)::float8 as picked,
          coalesce((select sum(l.qty) from public.wms_package_line l join public.wms_package k on k.id = l.package_id where k.do_id = d.id and k.status <> 'cancelled'),0)::float8 as packed
        from public.records d left join public.records c on c.coll='partners' and c.id = d.data->>'custId'
        where d.coll='dos' and d.branch_id=$1 and d.data->>'status'='picked' and not coalesce((d.data->>'del')::boolean,false) order by d.data->>'no' limit 300`, [branch]);
      return rows;
    },
    async packItems(branch, doId) {   // what still needs packing for an order, with product names
      const { rows } = await q(`with pk as (select x->>'p' as product, coalesce(x->>'lot','') as lot, sum((x->>'q')::numeric) as picked
            from public.records d, jsonb_array_elements(coalesce(d.data->'picks','[]'::jsonb)) x where d.coll='dos' and d.id=$2 and d.branch_id=$1 group by 1, 2)
        select pk.product, p.data->>'name' as pname, pk.lot, pk.picked::float8 as picked,
          coalesce((select sum(l.qty) from public.wms_package_line l join public.wms_package k on k.id = l.package_id where k.do_id = $2 and k.status <> 'cancelled' and l.product = pk.product and l.lot = pk.lot),0)::float8 as packed
        from pk left join public.records p on p.coll='products' and p.id = pk.product order by pname, pk.lot`, [branch, doId]);
      return rows;
    },
    async packAdd(u, key, b) { const { rows } = await q('select public.wms_pack_add($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [key, u.id, u.role, u.branch, b.do, b.package || null, b.product, b.lot || '', b.qty]); return rows[0].r; },
    async packRemove(u, b) { const { rows } = await q('select public.wms_pack_remove($1,$2,$3,$4,$5,$6,$7) as r', [u.id, u.role, u.branch, b.package, b.product, b.lot || '', b.qty]); return rows[0].r; },
    async packClose(u, b) { const { rows } = await q('select public.wms_pack_close($1,$2,$3,$4,$5,$6) as r', [u.id, u.role, u.branch, b.package, b.weight == null ? null : b.weight, b.dims || '']); return rows[0].r; },
    async packCancel(u, id) { const { rows } = await q('select public.wms_pack_cancel($1,$2,$3,$4) as r', [u.id, u.role, u.branch, id]); return rows[0].r; },
    async packages(branch, doId) { const { rows } = await q(`select public.wms_pkg_json(id) as r from public.wms_package where branch_id=$1 and status <> 'cancelled' and ($2::text is null or do_id=$2) order by created_at desc limit 200`, [branch, doId || null]); return rows.map((x) => x.r); },
    async packageGet(branch, id) { const { rows } = await q('select public.wms_pkg_json(id) as r from public.wms_package where id=$1 and branch_id=$2', [id, branch]); return rows[0] ? rows[0].r : null; },
    async packageByNo(branch, no) { const { rows } = await q("select public.wms_pkg_json(id) as r from public.wms_package where branch_id=$1 and upper(no)=upper($2) and status <> 'cancelled'", [branch, no]); return rows[0] ? rows[0].r : null; },
    async shipmentCreate(u, b) { const { rows } = await q('select public.wms_shipment_create($1,$2,$3,$4,$5,$6) as r', [u.id, u.role, u.branch, b.vehicle || '', b.driver || '', b.carrier || '']); return rows[0].r; },
    async shipmentAdd(u, id, pkg) { const { rows } = await q('select public.wms_shipment_add($1,$2,$3,$4,$5) as r', [u.id, u.role, u.branch, id, pkg]); return rows[0].r; },
    async shipmentRemove(u, id, pkg) { const { rows } = await q('select public.wms_shipment_remove($1,$2,$3,$4,$5) as r', [u.id, u.role, u.branch, id, pkg]); return rows[0].r; },
    async shipmentDispatch(u, key, id) { const { rows } = await q('select public.wms_shipment_dispatch($1,$2,$3,$4,$5) as r', [key, u.id, u.role, u.branch, id]); return rows[0].r; },
    async shipments(branch, status) { const { rows } = await q(`select public.wms_shipment_json(id) as r from public.wms_shipment where branch_id=$1 and ($2::text is null or status=$2) order by created_at desc limit 100`, [branch, status || null]); return rows.map((x) => x.r); },
    async shipmentGet(branch, id) { const { rows } = await q('select public.wms_shipment_json(id) as r from public.wms_shipment where id=$1 and branch_id=$2', [id, branch]); return rows[0] ? rows[0].r : null; },
    async podOrders(branch) {
      const { rows } = await q(`select d.id, d.data->>'no' as no, coalesce(c.data->>'name','') as customer, d.data->>'shipment' as shipment, d.data->>'driver' as driver
        from public.records d left join public.records c on c.coll='partners' and c.id = d.data->>'custId'
        where d.coll='dos' and d.branch_id=$1 and d.data->>'status'='loaded' and not exists (select 1 from public.wms_pod p where p.do_id = d.id) order by d.data->>'no' limit 300`, [branch]);
      return rows;
    },
    async podRecord(u, b) { const { rows } = await q('select public.wms_pod_record($1,$2,$3,$4,$5,$6) as r', [u.id, u.role, u.branch, b.do, b.receiver, b.note || '']); return rows[0].r; },
    async location(id) { const { rows } = await q("select data from public.records where coll='locations' and id=$1", [id]); return rows[0] ? rows[0].data : null; },
  };
}
