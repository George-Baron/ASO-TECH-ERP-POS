// Run: node --test test/mfg_intelligence.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_mfg5?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_mfg5' } });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg5 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_001_engineering.sql`, { stdio: 'ignore' });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg5 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_002_planning.sql`, { stdio: 'ignore' });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg5 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_003_execution.sql`, { stdio: 'ignore' });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg5 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_004_quality.sql`, { stdio: 'ignore' });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg5 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_005_intelligence.sql`, { stdio: 'ignore' });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', prod: '00000000-0000-0000-0000-0000000000b1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4', gone: '00000000-0000-0000-0000-0000000000e5', qa: '00000000-0000-0000-0000-0000000000f1', qa2: '00000000-0000-0000-0000-0000000000f2', b2: '00000000-0000-0000-0000-0000000000c3' };
await sql(`insert into auth.users(id) select unnest($1::uuid[])`, [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'m','Mg','manager','B1',true),($3,'p','Pr','production','B1',true),($4,'w','Wh','warehouse','B1',true),($5,'s','Sa','sales','B1',true),($6,'g','Go','production','B1',false),($7,'q1','Qa','quality','B1',true),($8,'q2','Qb','quality','B1',true),($9,'b2','Bb','manager','B2',true)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,branch_id,data,u) values ($1,$2,'B1',$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' });
await sql(`insert into records(coll,id,branch_id,data,u) values ('branches','B2','B2',$1,1)`, [JSON.stringify({ name: 'Second', code: 'B2' })]);
for (const [id, c] of [['FG', 0], ['SC', 0], ['RM1', 5], ['RM2', 2], ['RM9', 0]]) await rec('products', id, { name: id, sku: id, cost: c });
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, key, branch = 'B1') => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (branch) h['x-branch'] = branch; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)); if (key) h['idempotency-key'] = key;
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const onHand = async (p, l, lot) => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2 and ($3::text is null or coalesce(data->>'lot','')=$3)`, [p, l, lot ?? null])).rows[0].s);
const dos = async (id) => (await sql(`select data from records where coll='dos' and id=$1`, [id])).rows[0].data;
const M = (method, path, who, body, key) => call(method, '/mfg/v1' + path, who, body, key);
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b);

const ymd = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const stock = (p, loc, q, lot) => sql(`insert into records(coll,id,branch_id,data,u) values ('moves',$1,'B1',$2,1)`, ['mv' + Math.random().toString(36).slice(2), JSON.stringify({ branchId: 'B1', p, loc, q, type: 'opening', date: ymd(0), cost: 1, lot: lot || '' })]);
const S = {};
const bal = async (acc) => +(await sql(`select coalesce(sum((l->>'dr')::numeric - (l->>'cr')::numeric),0) s from records r, jsonb_array_elements(r.data->'lines') l where r.coll='journals' and l->>'acc'=$1`, [acc])).rows[0].s;
const wip = async (id) => +(await sql('select public.mfg_wip($1) w', [id])).rows[0].w;
const bomOf = async (product, name, head, lines) => {
  const c = ok(await M('POST', '/boms', 'prod', { product, name }));
  ok(await M('POST', `/boms/versions/${c.ver}/save`, 'prod', { head, lines }));
  ok(await M('POST', `/boms/versions/${c.ver}/submit`, 'prod', {})); ok(await M('POST', `/boms/versions/${c.ver}/approve`, 'mgr', {})); return c;
};
const routeOf = async (product, ops) => {
  const r = ok(await M('POST', '/routings', 'prod', { product, name: product + ' route' }));
  ok(await M('POST', `/routings/versions/${r.ver}/save`, 'prod', { ops }));
  ok(await M('POST', `/routings/versions/${r.ver}/submit`, 'prod', {})); ok(await M('POST', `/routings/versions/${r.ver}/approve`, 'mgr', {}));
};


const TODAY = (await sql("select to_char(current_date,'YYYY-MM-DD') d")).rows[0].d;
const dayOf = (n) => { const d = new Date(TODAY + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d; };
const workdays = (f, t) => { let n = 0; for (let d = new Date(f); d <= t; d.setUTCDate(d.getUTCDate() + 1)) { const w = d.getUTCDay(); if (w >= 1 && w <= 5) n++; } return Math.max(1, n); };
const range = `from=${ymd(-30)}&to=${ymd(1)}`;
const run = async (id, qty, hp, hk) => {
  ok(await M('POST', `/orders/${id}/release`, 'mgr', {}));
  ok(await M('POST', `/orders/${id}/issue`, 'prod', { component: 'RM1', qty: qty * 2, loc: 'BIN1' })); ok(await M('POST', `/orders/${id}/issue`, 'prod', { component: 'RM2', qty: qty * 3, loc: 'BIN1' }));
  ok(await M('POST', `/orders/${id}/ops/10/start`, 'prod', {})); ok(await M('POST', `/orders/${id}/ops/10/report`, 'prod', { good: qty, hours: hp })); ok(await M('POST', `/orders/${id}/ops/10/finish`, 'prod', {}));
  ok(await M('POST', `/orders/${id}/ops/20/start`, 'prod', {})); ok(await M('POST', `/orders/${id}/ops/20/report`, 'prod', { good: qty, hours: hk })); ok(await M('POST', `/orders/${id}/ops/20/finish`, 'prod', {}));
  ok(await M('POST', `/orders/${id}/receive`, 'prod', { qty, loc: 'RECV' })); ok(await M('POST', `/orders/${id}/complete`, 'prod', {})); ok(await M('POST', `/orders/${id}/close`, 'mgr', {}));
};
const counts = async () => (await sql(`select (select count(*) from mfg_order_tx)::int tx, (select count(*) from records where coll='journals')::int j, (select count(*) from records where coll='moves')::int mv, (select count(*) from mfg_order where status <> 'draft')::int o`)).rows[0];

test('setup: a closed 1,000-unit order, a late order short of material, an old draft, stoppages', async () => {
  for (const [id, type] of [['BIN1', 'bin'], ['RECV', 'receiving']]) await rec('locations', id, { name: id, type });
  await stock('RM1', 'BIN1', 5000); await stock('RM2', 'BIN1', 3100);
  for (const p of ['FG', 'RM1', 'RM2']) ok(await M('POST', `/products/${p}`, 'prod', { kind: p.startsWith('RM') ? 'raw' : 'finished' }));
  await bomOf('FG', 'Finished', { out_qty: 1, labour: 0.5, overhead: 0.25 }, [{ component: 'RM1', qty: 2 }, { component: 'RM2', qty: 3 }]);
  S.wc1 = ok(await M('POST', '/workcentres', 'mgr', { code: 'WC1', name: 'Press', capacity_h_day: 16, cost_h: 60, efficiency: 80 })).id;
  S.wc2 = ok(await M('POST', '/workcentres', 'mgr', { code: 'WC2', name: 'Pack', capacity_h_day: 8, cost_h: 30 })).id;
  await routeOf('FG', [{ seq: 10, name: 'Press', workcentre_id: S.wc1, setup_min: 30, run_min: 2 }, { seq: 20, name: 'Pack', workcentre_id: S.wc2, setup_min: 0, run_min: 1 }]);
  S.mc = ok(await M('POST', '/machines', 'mgr', { code: 'PR1', name: 'Press 1', workcentre_id: S.wc1 })).id;
  const a = ok(await M('POST', '/orders', 'prod', { product: 'FG', qty: 1000, due: ymd(5) })); S.a = a.order.id; await run(S.a, 1000, 42.5, 16.5);
  const b = ok(await M('POST', '/orders', 'prod', { product: 'FG', qty: 100, due: ymd(0) })); S.b = b.order.id; await sql(`update mfg_order set due = current_date - 10 where id = $1`, [S.b]); ok(await M('POST', `/orders/${S.b}/release`, 'mgr', {}));
  ok(await M('POST', `/orders/${S.b}/issue`, 'prod', { component: 'RM1', qty: 50, loc: 'BIN1' }));
  const c = ok(await M('POST', '/orders', 'prod', { product: 'FG', qty: 20, due: ymd(9) })); S.c = c.order.id; await sql(`update mfg_order set created_at = now() - interval '3 days' where id = $1`, [S.c]);
  // a 2-hour stoppage on the press, finished; and one open for 5 hours
  const d1 = ok(await M('POST', '/downtime/start', 'prod', { workcentre: S.wc1, machine: S.mc, kind: 'unplanned', reason: 'belt broke' }));
  await sql(`update mfg_downtime set start_at = now() - interval '2 hours' where id = $1`, [d1.id]); ok(await M('POST', `/downtime/${d1.id}/end`, 'prod', {}));
  const d2 = ok(await M('POST', '/downtime/start', 'prod', { workcentre: S.wc2, kind: 'unplanned', reason: 'no power' })); await sql(`update mfg_downtime set start_at = now() - interval '5 hours' where id = $1`, [d2.id]);
});

test('dashboard: exact figures from the data', async () => {
  const d = ok(await M('GET', '/dashboard', 'wh'));
  assert.deepEqual(d.orders, { closed: 1, released: 1, draft: 1 }); assert.equal(d.open_orders, 2); assert.equal(d.late_orders, 1); assert.equal(d.completed_30d, 1);
  near(d.on_time_pct, 100); near(d.yield_pct, 100); near(d.variance_30d, 7.5); near(d.scrap_value_30d, 0);
  near(d.wip_value, 250, 'order B holds 50 x RM1 at 5');
  assert.ok(Math.abs(d.downtime_minutes_30d - 120) < 1, 'the finished 2-hour stoppage counts; the open one has no end yet');
  assert.deepEqual(d.machines, { total: 1, available: 1, down: 0, maintenance: 0, restricted: 0 });
  const press = d.oee_by_workcentre.find((x) => x.workcentre === 'WC1');
  const av = 1 - 120 / (16 * 60 * workdays(dayOf(-30), dayOf(0)));
  assert.ok(Math.abs(press.availability - av) < 0.002, press.availability + ' vs ' + av); near(press.performance, Math.round(2537.5 / 60 / 42.5 * 1e4) / 1e4); near(press.quality, 1);
  assert.ok(Math.abs(press.oee - av * press.performance) < 0.0006);
  assert.match(d.basis, /estimate/i);
  assert.equal(d.pending_inspections, 0); assert.equal(d.open_ncr, 0);
});

test('alerts: rule-based, specific, and they change nothing', async () => {
  const before = await counts();
  const a = ok(await M('GET', '/alerts', 'wh')); const by = (t) => a.alerts.filter((x) => x.type === t);
  assert.equal(by('late_order').length, 1); assert.equal(by('late_order')[0].severity, 'high'); assert.match(by('late_order')[0].message, /10 day\(s\) late/);
  assert.equal(by('awaiting_release').length, 1);
  const sh = by('material_shortage'); assert.equal(sh.length, 1); assert.match(sh[0].message, /RM2/); assert.match(sh[0].message, /still needs 300 .* only 100/);
  assert.equal(by('long_stoppage').length, 1); assert.match(by('long_stoppage')[0].message, /WC2/);
  assert.equal(by('cost_overrun').length, 0);
  assert.ok(a.alerts.every((x) => x.suggestion && x.severity && x.ref)); assert.match(a.basis, /never approve/);
  assert.deepEqual(await counts(), before, 'reading alerts posts nothing');
});

test('reports pack: 35 reports all run; exact figures on the main ones; bad requests refused', async () => {
  const list = ok(await M('GET', '/reports', 'wh')); assert.equal(list.length, 35);
  const get = async (n) => ok(await M('GET', `/reports/${n}?${range}`, 'wh'));
  for (const r of list) { const x = await get(r.name); assert.ok(Array.isArray(x.rows) && Array.isArray(x.columns), r.name); if (x.rows.length) assert.ok(x.columns.length > 0, r.name); }
  const prod = await get('production_by_product'); near(+prod.rows[0].produced, 1000);
  const mat = await get('material_consumption'); near(+mat.rows.find((r) => r.component === 'RM1').issued, 2050); near(+mat.rows.find((r) => r.component === 'RM2').issued, 3000);
  const vo = await get('variance_by_order'); const va = vo.rows.find((r) => r.total != null && Math.abs(+r.total - 7.5) < 1e-6); assert.ok(va); near(+va.labour_efficiency, 7.5); near(+va.material_usage, 0);
  const co = await get('cost_by_order'); near(+co.rows[0].actual_cost, 19795); near(+co.rows[0].std_total, 19787.5);
  near(+(await get('unit_cost')).rows[0].actual_unit, 19.795); assert.equal((await get('order_register')).rows.length, 3);
  const dw = await get('downtime_by_workcentre'); assert.equal(dw.rows[0].code, 'WC1'); assert.ok(Math.abs(+dw.rows[0].minutes - 120) < 1);
  assert.equal((await get('downtime_by_reason')).rows[0].reason, 'belt broke'); assert.equal((await get('late_orders')).rows.length, 1);
  const ut = await get('workcentre_utilisation'); near(+ut.rows.find((r) => r.code === 'WC1').hours_worked, 42.5);
  near(+(await get('on_time_delivery')).rows[0].pct_on_time, 100); near(+(await get('yield_by_product')).rows[0].yield_pct, 100);
  assert.equal((await get('wip_by_order')).rows.length, 1);
  assert.equal((await M('GET', `/reports/nothing?${range}`, 'wh')).status, 404);
  assert.equal((await M('GET', `/reports/${encodeURIComponent("orders_by_status';drop table mfg_order;--")}?${range}`, 'wh')).status, 404);
  assert.equal((await M('GET', `/reports/order_register?from=2026-01-05&to=2026-01-01`, 'wh')).status, 422);
  assert.equal((await M('GET', `/reports/order_register?from=2000-01-01&to=2026-01-01`, 'wh')).status, 422, 'more than ten years');
  assert.equal((await M('GET', `/reports/order_register`, 'wh')).status, 422);
  assert.equal((await sql(`select count(*)::int n from mfg_order`)).rows[0].n, 3, 'nothing was dropped');
  assert.equal((await M('GET', `/reports/order_register?${range}`, 'sales')).status, 403);
});

test('consolidated view and the API index', async () => {
  assert.equal((await M('GET', '/consolidated', 'mgr')).status, 403); assert.equal((await M('GET', '/consolidated', 'prod')).status, 403);
  const c = ok(await M('GET', '/consolidated', 'admin')); assert.ok(c.some((x) => x.branch === 'B1' && x.completed_30d === 1));
  const api = ok(await M('GET', '/api', 'wh')); assert.ok(api.groups.length >= 15 && api.groups.every((g) => g.path && g.permission));
});

test('security: branches are separate, anonymous and oversized requests refused, browsers locked out', async () => {
  const d = ok(await M('GET', '/dashboard', 'b2', null, null)); // user of another branch
  assert.equal(d.branch, 'B2'); assert.deepEqual(d.orders, {}); assert.equal(d.completed_30d, 0);
  assert.equal(ok(await M('GET', '/orders', 'b2')).length, 0);
  assert.equal((await M('GET', `/orders/${S.a}`, 'b2')).status, 404); assert.equal((await M('GET', `/orders/${S.a}/variance`, 'b2')).status, 404);
  assert.equal((await M('POST', `/orders/${S.a}/issue`, 'b2', { component: 'RM1', qty: 1, loc: 'BIN1' })).status, 404);
  assert.equal(ok(await M('GET', `/reports/order_register?${range}`, 'b2')).rows.length, 0);
  assert.equal(ok(await M('GET', '/trace?product=FG&lot=', 'b2')).produced_by.length, 0);
  assert.equal(ok(await M('GET', '/alerts', 'b2')).count, 0);
  assert.equal((await M('GET', '/dashboard', null)).status, 401);
  assert.equal((await M('GET', '/dashboard', 'gone')).status, 403, 'inactive users are refused');
  const big = await new Promise((resolve) => {
    const body = JSON.stringify({ product: 'FG', qty: 1, due: ymd(3), note: 'x'.repeat(1.2e6) });
    const rq = http.request({ host: '127.0.0.1', port: srv.address().port, path: '/mfg/v1/orders', method: 'POST', agent: false, headers: { 'content-type': 'application/json', authorization: 'Bearer tok-prod' + '-'.repeat(18), 'content-length': Buffer.byteLength(body) } },
      (r) => { r.resume(); resolve(r.statusCode); });
    rq.on('error', () => resolve('refused')); rq.end(body);
  });
  assert.ok([400, 413, 'refused'].includes(big), 'oversized body is refused: ' + big);
  assert.equal((await sql("select count(*)::int n from mfg_order where note like 'xxxx%'")).rows[0].n, 0);
  const fn = await sql(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'mfg\\_%' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`);
  assert.equal(fn.rows[0].n, 0, 'no manufacturing function is open to browsers');
});

test('performance: 400 more closed orders and 30,000 ledger rows', async () => {
  const cl = await pool.connect();
  try {
    await cl.query('begin'); await cl.query('set local session_replication_role = replica');
    await cl.query(`insert into mfg_order(id,branch_id,no,product_id,qty,due,status,bom_ver,routing_ver,std_material,std_conversion,std_applied,std_total,std_unit,created_by,released_by,released_at,completed_at,closed_by,closed_at,close_summary)
      select 'PERF'||g,'B1','MO-PERF-'||g,product_id,qty,due,'closed',bom_ver,routing_ver,std_material,std_conversion,std_applied,std_total,std_unit,created_by,released_by,released_at,now()-(g%25||' days')::interval,closed_by,now()-(g%25||' days')::interval,close_summary from mfg_order, generate_series(1,400) g where id = $1`, [S.a]);
    await cl.query(`insert into mfg_order_line(id,order_id,seq,component,req_qty,std_cost,issued_qty,returned_qty,scrapped_qty) select 'PL'||g||l.seq,'PERF'||g,l.seq,l.component,l.req_qty,l.std_cost,l.issued_qty,l.returned_qty,l.scrapped_qty from mfg_order_line l, generate_series(1,400) g where l.order_id = $1`, [S.a]);
    await cl.query(`insert into mfg_order_op(id,order_id,seq,name,workcentre_id,planned_min,outside,inspection,status,good_qty,scrap_qty,hours,started_at,finished_at,started_by) select 'PO'||g||o.seq,'PERF'||g,o.seq,o.name,o.workcentre_id,o.planned_min,o.outside,o.inspection,'done',o.good_qty,o.scrap_qty,o.hours,now()-(g%25||' days')::interval,now()-(g%25||' days')::interval,o.started_by from mfg_order_op o, generate_series(1,400) g where o.order_id = $1`, [S.a]);
    await cl.query(`insert into mfg_order_tx(id,no,order_id,branch_id,at,kind,product_id,qty,lot,loc,unit_cost,amount,actor,detail) select 'PT'||g||'-'||n,'TX-PERF-'||g||'-'||n,'PERF'||g,'B1',now()-(g%25||' days')::interval,(array['issue','conversion','receipt'])[1+n%3],'RM1',1,null,'BIN1',1,case n%3 when 2 then -1 else 1 end,'seed','{"op":"10"}'::jsonb from generate_series(1,400) g, generate_series(1,75) n`);
    await cl.query('commit');
  } finally { cl.release(); }
  assert.equal((await sql('select count(*)::int n from mfg_order_tx')).rows[0].n > 30000, true);
  await sql('analyze');
  const time = async (path, limit) => { const t0 = Date.now(); const r = await M('GET', path, 'admin'); const ms = Date.now() - t0; assert.equal(r.status, 200, path + JSON.stringify(r.body).slice(0, 200)); assert.ok(ms < limit, `${path} took ${ms} ms (limit ${limit})`); return ms; };
  const T = {};
  T.dashboard = await time('/dashboard', 3000); T.alerts = await time('/alerts', 3000); T.orders = await time('/orders', 1500); T.wip = await time('/wip', 3000);
  for (const n of ['order_register', 'production_by_product', 'material_consumption', 'workcentre_utilisation', 'oee', 'downtime_by_workcentre', 'on_time_delivery', 'yield_by_product', 'first_pass_yield', 'cost_by_order', 'variance_by_product']) T[n] = await time(`/reports/${n}?${range}`, 8000);
  console.log('timings (ms):', JSON.stringify(T));
  const d = ok(await M('GET', '/dashboard', 'admin')); assert.ok(d.completed_30d >= 400);
});

test.after(async () => { srv.close(); await pool.end(); });
