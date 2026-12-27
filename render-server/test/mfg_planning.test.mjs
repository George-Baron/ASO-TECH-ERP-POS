// Run: node --test test/mfg_engineering.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_mfg2?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_mfg2' } });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg2 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_001_engineering.sql`, { stdio: 'ignore' });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg2 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_002_planning.sql`, { stdio: 'ignore' });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', prod: '00000000-0000-0000-0000-0000000000b1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4', gone: '00000000-0000-0000-0000-0000000000e5' };
await sql(`insert into auth.users(id) select unnest($1::uuid[])`, [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'m','Mg','manager','B1',true),($3,'p','Pr','production','B1',true),($4,'w','Wh','warehouse','B1',true),($5,'s','Sa','sales','B1',true),($6,'g','Go','production','B1',false)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,branch_id,data,u) values ($1,$2,'B1',$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' });
for (const [id, c] of [['FG', 0], ['SUB', 0], ['RM1', 5], ['RM2', 2], ['RM9', 0]]) await rec('products', id, { name: id, sku: id, cost: c });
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
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
let F = ymd(60); while (new Date(F + 'T00:00:00Z').getUTCDay() !== 5) F = addDays(F, 1);   // a Friday about 60 days out
const S = {};
async function bom(product, name, head, lines) {
  const c = ok(await M('POST', '/boms', 'prod', { product, name }));
  ok(await M('POST', `/boms/versions/${c.ver}/save`, 'prod', { head, lines }));
  ok(await M('POST', `/boms/versions/${c.ver}/submit`, 'prod', {})); ok(await M('POST', `/boms/versions/${c.ver}/approve`, 'mgr', {})); return c;
}
async function plan(name, lines) {   // prepared by production, approved by manager
  const c = ok(await M('POST', '/mps', 'prod', { name })); ok(await M('POST', `/mps/${c.mps.id}/save`, 'prod', { lines }));
  ok(await M('POST', `/mps/${c.mps.id}/submit`, 'prod', {})); const a = ok(await M('POST', `/mps/${c.mps.id}/approve`, 'mgr', {})); return { id: c.mps.id, lines: a.lines };
}
const stock = (p, loc, q) => sql(`insert into records(coll,id,branch_id,data,u) values ('moves',$1,'B1',$2,1)`, ['mv' + Math.random().toString(36).slice(2), JSON.stringify({ branchId: 'B1', p, loc, q, type: 'opening', date: ymd(0), cost: 1 })]);

test('setup: locations, stock, purchase order, bills of materials, routing', async () => {
  for (const [id, type] of [['BIN1', 'bin'], ['RECV', 'receiving'], ['QUAR', 'quarantine']]) await rec('locations', id, { name: id, type });
  await stock('RM1', 'BIN1', 50); await stock('RM1', 'RECV', 30); await stock('RM1', 'QUAR', 20);
  await rec('po', 'PO1', { no: 'PO-1', status: 'confirmed', date: ymd(0), eta: ymd(10), lines: [{ p: 'RM2', q: 100, rec: 0 }] });
  await rec('po', 'PO2', { no: 'PO-2', status: 'received', date: ymd(0), lines: [{ p: 'RM2', q: 999, rec: 999 }] });
  for (const p of ['FG', 'SUB', 'RM1', 'RM2', 'RM9']) ok(await M('POST', `/products/${p}`, 'prod', { kind: p.startsWith('RM') ? 'raw' : 'finished' }));
  await bom('SUB', 'Sub', { out_qty: 1 }, [{ component: 'RM2', qty: 3 }]);
  await bom('FG', 'Finished', { out_qty: 1 }, [{ component: 'RM1', qty: 2 }, { component: 'SUB', qty: 1 }]);
  S.wc1 = ok(await M('POST', '/workcentres', 'mgr', { code: 'WC1', name: 'Press', capacity_h_day: 16, cost_h: 60, efficiency: 80 })).id;
  S.wc2 = ok(await M('POST', '/workcentres', 'mgr', { code: 'WC2', name: 'Pack', capacity_h_day: 8, cost_h: 30 })).id;
  S.wc3 = ok(await M('POST', '/workcentres', 'mgr', { code: 'WC3', name: 'Spare pack', capacity_h_day: 8, cost_h: 20 })).id;
  const r = ok(await M('POST', '/routings', 'prod', { product: 'FG', name: 'FG route' }));
  ok(await M('POST', `/routings/versions/${r.ver}/save`, 'prod', { ops: [{ seq: 10, name: 'Press', workcentre_id: S.wc1, setup_min: 30, run_min: 2, wait_min: 10, transfer_min: 5 }, { seq: 20, name: 'Pack', workcentre_id: S.wc2, run_min: 1, alt_workcentre_id: S.wc3 }] }));
  ok(await M('POST', `/routings/versions/${r.ver}/submit`, 'prod', {})); ok(await M('POST', `/routings/versions/${r.ver}/approve`, 'mgr', {}));
});

test('access, planning parameters, calendar', async () => {
  assert.equal((await M('GET', '/mps', 'sales')).status, 403);
  assert.equal((await M('GET', '/mps', 'wh')).status, 200);
  assert.equal((await M('POST', '/mps', 'wh', { name: 'x' })).status, 403, 'viewer cannot plan');
  assert.equal((await M('POST', '/calendar', 'prod', { day: ymd(5) })).status, 403, 'only config roles change the calendar');
  assert.deepEqual((await M('GET', '/me', 'prod')).body.perms, ['mfg.view', 'mfg.edit', 'mfg.plan', 'mfg.order', 'mfg.stock', 'mfg.floor']);
  ok(await M('POST', '/params/RM1', 'prod', { source: 'buy', lead_days: 7, lot_multiple: 25, safety_stock: 10, supplier: 'Acme' }));
  ok(await M('POST', '/params/SUB', 'prod', { source: 'make', lead_days: 2 }));
  ok(await M('POST', '/params/RM2', 'prod', { source: 'buy', lead_days: 5, min_order: 250, supplier: 'Bolt Ltd' }));
  assert.equal((await M('POST', '/params/RM1', 'prod', { source: 'steal' })).body.code, 'MFG_BAD_INPUT');
  assert.equal((await M('POST', '/params/RM1', 'prod', { safety_stock: -1 })).body.code, 'MFG_BAD_INPUT');
  assert.equal((await M('POST', '/params/GHOST', 'prod', {})).body.code, 'MFG_NO_PRODUCT');
  assert.equal((await M('POST', '/calendar', 'mgr', { day: 'soon' })).status, 422);
});

test('demand and the master production schedule: maker is not checker, approved plans are locked', async () => {
  const dm = ok(await M('POST', '/demands', 'prod', { product: 'FG', qty: 100, due: ymd(30), source: 'order', ref: 'SO-77' })); assert.match(dm.no, /^DMD-HQ-\d{4}$/);
  assert.equal((await M('POST', '/demands', 'prod', { product: 'FG', qty: 0, due: ymd(30) })).status, 422);
  assert.equal((await M('POST', '/demands', 'prod', { product: 'FG', qty: 5, due: ymd(30), source: 'rumour' })).body.code, 'MFG_BAD_INPUT');
  const c = ok(await M('POST', '/mps', 'prod', { name: 'Main plan' })); S.mps1 = c.mps.id;
  assert.equal((await M('POST', `/mps/${S.mps1}/submit`, 'prod', {})).body.code, 'MFG_EMPTY');
  assert.equal((await M('POST', `/mps/${S.mps1}/save`, 'prod', { lines: [{ product: 'FG', due: ymd(-3), qty: 5 }] })).body.code, 'MFG_BAD_INPUT', 'due date in the past');
  assert.equal((await M('POST', `/mps/${S.mps1}/save`, 'prod', { lines: [{ product: 'RM2', due: ymd(30), qty: 5, demand_id: dm.id }] })).body.code, 'MFG_BAD_LINES', 'demand is for another product');
  assert.equal((await M('POST', `/mps/${S.mps1}/save`, 'prod', { lines: [{ product: 'FG', due: ymd(30), qty: 0 }] })).body.code, 'MFG_BAD_INPUT');
  ok(await M('POST', `/mps/${S.mps1}/save`, 'prod', { lines: [{ product: 'FG', due: ymd(30), qty: 100, demand_id: dm.id }, { product: 'FG', due: ymd(40), qty: 10 }] }));
  ok(await M('POST', `/mps/${S.mps1}/submit`, 'prod', {}));
  assert.equal((await M('POST', `/mps/${S.mps1}/save`, 'prod', { lines: [] })).body.code, 'MFG_LOCKED');
  assert.equal((await M('POST', `/mps/${S.mps1}/approve`, 'prod', {})).status, 403, 'production cannot approve');
  const m2 = ok(await M('POST', '/mps', 'mgr', { name: 'By manager' })); ok(await M('POST', `/mps/${m2.mps.id}/save`, 'mgr', { lines: [{ product: 'FG', due: ymd(30), qty: 1 }] })); ok(await M('POST', `/mps/${m2.mps.id}/submit`, 'mgr', {}));
  assert.equal((await M('POST', `/mps/${m2.mps.id}/approve`, 'mgr', {})).body.code, 'MFG_SELF_APPROVAL');
  assert.equal((await M('POST', `/mps/${m2.mps.id}/reject`, 'admin', {})).body.code, 'MFG_REASON_REQUIRED');
  ok(await M('POST', `/mps/${m2.mps.id}/reject`, 'admin', { comment: 'Not needed' }));
  const a = ok(await M('POST', `/mps/${S.mps1}/approve`, 'mgr', {})); assert.equal(a.mps.status, 'approved'); S.l1 = a.lines[0].id; S.l2 = a.lines[1].id;
  assert.equal((await M('GET', '/demands', 'prod')).body.find((x) => x.id === dm.id).status, 'planned');
  assert.equal((await M('POST', `/demands/${dm.id}/cancel`, 'prod', {})).body.code, 'MFG_STATE');
  await assert.rejects(sql(`update mfg_mps_line set qty = 1 where id = $1`, [S.l1]), /MFG_LOCKED/);
  await assert.rejects(sql(`delete from mfg_mps_line where mps_id = $1`, [S.mps1]), /MFG_LOCKED/);
  await assert.rejects(sql(`update mfg_mps set name = 'x' where id = $1`, [S.mps1]), /MFG_LOCKED/);
  // a plan whose product has no approved bill of materials cannot be approved
  const nb = ok(await M('POST', '/mps', 'prod', { name: 'No BOM' })); ok(await M('POST', `/mps/${nb.mps.id}/save`, 'prod', { lines: [{ product: 'RM1', due: ymd(30), qty: 1 }] })); ok(await M('POST', `/mps/${nb.mps.id}/submit`, 'prod', {}));
  assert.equal((await M('POST', `/mps/${nb.mps.id}/approve`, 'mgr', {})).body.code, 'MFG_NO_BOM');
});

test('MRP: exact net requirements from stock, safety stock, open purchase orders, lot sizes and surplus', async () => {
  const run = ok(await M('POST', '/mrp/run', 'prod', { horizon_days: 90 })); S.run1 = run.run;
  const g = ok(await M('GET', `/mrp/${run.run}`, 'prod')); const by = (p, lvl) => g.lines.filter((x) => x.product_id === p);
  assert.equal(g.lines.length, 7, JSON.stringify(g.lines.map((x) => [x.product_id, x.planned])));
  // RM1: usable 50 (receiving 30 and quarantine 20 are not usable) minus safety 10 = 40; need 200 -> 160 -> lots of 25 -> 175; surplus 15 covers 15 of the next 20 -> 5 -> 25
  const rm1 = by('RM1').sort((a, b) => a.need_date.localeCompare(b.need_date)); assert.deepEqual(rm1.map((x) => +x.planned), [175, 25]); assert.deepEqual(rm1.map((x) => +x.net), [160, 5]); assert.equal(+rm1[0].gross, 200);
  assert.equal(rm1[0].kind, 'buy'); assert.equal(rm1[0].supplier, 'Acme'); assert.equal(rm1[0].lead_days, 7); assert.equal(rm1[0].release_date.slice(0, 10), addDays(ymd(30), -1 - 7), 'FG itself takes 1 day by its routing (402.5 min), then RM1 has a 7 day lead');
  // SUB (make, lead 2): 100 and 10. RM2: need 300, open PO 100 arrives in time -> 200 -> minimum order 250; the surplus 50 covers the later 30
  assert.deepEqual(by('SUB').map((x) => +x.planned).sort((a, b) => a - b), [10, 100]); assert.equal(by('SUB').find((x) => +x.planned === 100).kind, 'make');
  assert.deepEqual(by('RM2').map((x) => [+x.gross, +x.net, +x.planned]), [[300, 200, 250]], 'second need is covered by surplus, so no second line');
  assert.equal(by('FG').length, 2); assert.equal(run.summary.buy, 3); assert.equal(run.summary.make, 4); assert.equal(run.summary.late, 0);
  assert.ok(by('RM1')[0].source_line && by('RM1')[0].parent === 'FG', 'each line says what it was planned for');
  assert.equal((await M('GET', '/mrp/nope', 'prod')).status, 404);
});

test('MRP suggestions become one pending requisition, traceable both ways, never approved by the system', async () => {
  const bad = await M('POST', `/mrp/${S.run1}/requisition`, 'wh', {}); assert.equal(bad.status, 403);
  const r = ok(await M('POST', `/mrp/${S.run1}/requisition`, 'prod', {})); assert.equal(r.status, 'pending'); assert.equal(r.products, 2); assert.match(r.no, /^PRQ-MRP-\d{4}$/);
  const preq = (await sql(`select data from records where coll='preqs' and id=$1`, [r.requisition])).rows[0].data;
  assert.equal(preq.status, 'pending'); assert.equal(preq.mrpRun, S.run1); assert.deepEqual(preq.lines, [{ p: 'RM1', q: 200 }, { p: 'RM2', q: 250 }]); assert.equal(preq.branchId, 'B1');
  const lines = ok(await M('GET', `/mrp/${S.run1}`, 'prod')).lines.filter((x) => x.kind === 'buy'); assert.ok(lines.every((x) => x.status === 'converted' && x.preq_id === r.requisition));
  assert.equal((await M('POST', `/mrp/${S.run1}/requisition`, 'prod', {})).body.code, 'MFG_STATE', 'cannot create the same requisition twice');
  const mk = ok(await M('GET', `/mrp/${S.run1}`, 'prod')).lines.find((x) => x.kind === 'make');
  assert.equal((await M('POST', `/mrp/lines/${mk.id}/dismiss`, 'prod', {})).body.code, 'MFG_REASON_REQUIRED');
  assert.equal(ok(await M('POST', `/mrp/lines/${mk.id}/dismiss`, 'prod', { reason: 'Built elsewhere' })).status, 'dismissed');
  assert.equal((await M('POST', `/mrp/lines/${lines[0].id}/dismiss`, 'prod', { reason: 'x' })).body.code, 'MFG_STATE', 'a converted line cannot be dismissed');
  assert.equal((await sql(`select count(*)::int n from records where coll='preqs'`)).rows[0].n, 1);
});

test('reservations: never more than usable stock, released on request, respected by MRP', async () => {
  const r = ok(await M('POST', `/mps/lines/${S.l1}/reserve`, 'prod'));   // FG 100: RM1 200, RM2 300; usable RM1 is 50, RM2 is 0
  const it = Object.fromEntries(r.items.map((x) => [x.product, x])); assert.equal(r.complete, false); near(it.RM1.reserved, 50); near(it.RM1.short, 150); near(it.RM2.reserved, 0);
  assert.equal((await M('POST', `/mps/lines/${S.l1}/reserve`, 'prod')).body.code, 'MFG_ALREADY_RESERVED');
  const r2 = ok(await M('POST', `/mps/lines/${S.l2}/reserve`, 'prod')); near(r2.items.find((x) => x.product === 'RM1').reserved, 0, 'nothing left for the second line');
  assert.equal((await sql(`select coalesce(sum(qty),0)::float8 q from mfg_reservation where product_id='RM1' and status='active'`)).rows[0].q, 50);
  // MRP treats reserved stock as already committed to its own line: RM1 need 200, 50 reserved -> 150 (lot multiple 25 keeps 150)
  const run = ok(await M('POST', '/mrp/run', 'prod', { mps: S.mps1 })); const g = ok(await M('GET', `/mrp/${run.run}`, 'prod'));
  const rm1 = g.lines.filter((x) => x.product_id === 'RM1').sort((a, b) => a.need_date.localeCompare(b.need_date)); assert.deepEqual([+rm1[0].gross, +rm1[0].net, +rm1[0].planned], [200, 150, 150]);
  // older suggestions that were never converted are superseded; converted ones keep their status
  const old = ok(await M('GET', `/mrp/${S.run1}`, 'prod')).lines; assert.ok(old.filter((x) => x.kind === 'buy').every((x) => x.status === 'converted')); assert.ok(old.filter((x) => x.kind === 'make' && x.status !== 'dismissed').every((x) => x.status === 'superseded'));
  assert.equal((await M('POST', `/mps/lines/${S.l1}/cancel`, 'prod')).body.code, 'MFG_STATE', 'reserved line cannot be withdrawn');
  ok(await M('POST', `/mps/lines/${S.l1}/release`, 'prod')); assert.equal((await M('POST', `/mps/lines/${S.l1}/release`, 'prod')).status, 404);
  const r3 = ok(await M('POST', `/mps/lines/${S.l2}/reserve`, 'prod')); near(r3.items.find((x) => x.product === 'RM1').reserved, 20);
  ok(await M('POST', `/mps/lines/${S.l2}/release`, 'prod'));
  assert.equal(ok(await M('POST', `/mps/lines/${S.l2}/cancel`, 'prod')).status, 'cancelled');
  assert.equal((await M('POST', `/mps/lines/${S.l2}/cancel`, 'prod')).body.code, 'MFG_STATE');
  assert.equal((await M('POST', `/mps/lines/${S.l2}/reserve`, 'prod')).status, 404, 'a withdrawn line cannot be reserved');
});

test('eight reservations at once never reserve more than exists', async () => {
  const p = await plan('Parallel', Array.from({ length: 8 }, () => ({ product: 'FG', due: ymd(45), qty: 10 })));   // each needs 20 RM1; usable is 50
  const res = await Promise.all(p.lines.map((l) => M('POST', `/mps/lines/${l.id}/reserve`, 'prod')));
  assert.ok(res.every((r) => r.status === 200), JSON.stringify(res.map((r) => r.status)));
  const total = (await sql(`select coalesce(sum(qty),0)::float8 q from mfg_reservation where product_id='RM1' and status='active'`)).rows[0].q; near(total, 50);
  assert.equal((await sql(`select count(*)::int n from mfg_reservation where qty <= 0`)).rows[0].n, 0);
  for (const l of p.lines) await M('POST', `/mps/lines/${l.id}/release`, 'prod');
  assert.equal((await sql(`select count(*)::int n from mfg_reservation where status='active'`)).rows[0].n, 0);
});

test('late suggestions are flagged', async () => {
  const p = await plan('Rush', [{ product: 'SUB', due: ymd(1), qty: 1 }]);
  const run = ok(await M('POST', '/mrp/run', 'prod', { mps: p.id })); const g = ok(await M('GET', `/mrp/${run.run}`, 'prod'));
  const rm2 = g.lines.find((x) => x.product_id === 'RM2'); assert.equal(rm2.late, true, 'release date is before today'); assert.equal(+rm2.planned, 250); assert.equal(run.summary.late, 2);
  assert.equal(g.lines.find((x) => x.product_id === 'SUB').late, true, 'SUB has a 2 day lead and is due tomorrow');
});

test('scheduling: backward, finite capacity, weekends skipped, machine and calendar rules', async () => {
  const p = await plan('Schedule', [{ product: 'FG', due: F, qty: 1000 }, { product: 'FG', due: F, qty: 100 }]); const [A, B] = p.lines.map((x) => x.id);
  const day = (n) => addDays(F, n);   // F is a Friday: Wed = -2, Mon = -4, previous Fri = -7, previous Thu = -8
  const sa = ok(await M('POST', `/mps/lines/${A}/schedule`, 'prod')); S.sa = sa.sched.id;
  const op = (s, n) => s.ops.find((x) => x.seq === n);
  // Pack 1000 min = 16.666667 h at 8 h/day: Fri 8, Thu 8, Wed 0.666667
  assert.equal(op(sa, 20).start, day(-2)); assert.equal(op(sa, 20).end, F); near(op(sa, 20).hours, 16.666667); assert.deepEqual(op(sa, 20).days.map((d) => +d.hours), [0.666667, 8, 8]);
  // Press (30 + 2 x 1000) / 0.8 = 2537.5 min = 42.291667 h at 16 h/day, must end 1 working day + 1 queue day before Wed = Mon: Mon 16, Fri 16, Thu 10.291667
  assert.equal(op(sa, 10).end, day(-4)); assert.equal(op(sa, 10).start, day(-8)); assert.deepEqual(op(sa, 10).days.map((d) => d.day), [day(-8), day(-7), day(-4)]); assert.deepEqual(op(sa, 10).days.map((d) => +d.hours), [10.291667, 16, 16]);
  assert.equal(sa.sched.start_date.slice(0, 10), day(-8)); assert.equal(sa.sched.late, false);
  assert.equal((await M('POST', `/mps/lines/${A}/schedule`, 'prod')).body.code, 'MFG_ALREADY_SCHEDULED');
  // the second order finds the bays already full and takes what is left
  const sb = ok(await M('POST', `/mps/lines/${B}/schedule`, 'prod')); S.sb = sb.sched.id;
  assert.deepEqual(op(sb, 20).days, [{ day: day(-2), hours: 1.666667 }]); near(op(sb, 10).hours, 4.791667); assert.deepEqual(op(sb, 10).days.map((d) => d.day), [day(-8)]);
  const cap = ok(await M('GET', `/capacity?from=${day(-14)}&to=${F}`, 'prod')); const w = Object.fromEntries(cap.workcentres.map((x) => [x.code, x]));
  near(w.WC1.scheduled_hours, 47.08); near(w.WC2.scheduled_hours, 18.33); assert.ok(w.WC1.days.every((d) => +d.hours <= 16 + 1e-6) && w.WC2.days.every((d) => +d.hours <= 8 + 1e-6), 'no day over capacity');
  assert.equal(cap.workdays, 11);
  const rc = ok(await M('GET', `/rough-cut?from=${ymd(0)}&to=${F}`, 'prod')); const rw = Object.fromEntries(rc.workcentres.map((x) => [x.code, x])); near(rw.WC1.required_hours, 60.21); near(rw.WC2.required_hours, 21.33);   // the two orders above plus the other approved plan lines due in the period (100 on the main plan, 8 x 10 in the parallel plan)
   assert.equal(rw.WC1.over, false);
  assert.equal((await M('GET', `/capacity?from=${F}&to=${day(-3)}`, 'prod')).status, 422);
  // cancel both, close Thursday, schedule again: Thursday is skipped
  ok(await M('POST', `/schedules/${S.sa}/cancel`, 'prod')); ok(await M('POST', `/schedules/${S.sb}/cancel`, 'prod')); assert.equal((await M('POST', `/schedules/${S.sa}/cancel`, 'prod')).body.code, 'MFG_STATE');
  assert.equal((await sql(`select count(*)::int n from mfg_sched_day d join mfg_sched s on s.id=d.sched_id where s.status='active'`)).rows[0].n, 0);
  ok(await M('POST', '/calendar', 'mgr', { day: day(-1), reason: 'Public holiday' }));
  const sc = ok(await M('POST', `/mps/lines/${A}/schedule`, 'prod'));
  assert.deepEqual(op(sc, 20).days.map((d) => d.day), [day(-3), day(-2), F], 'Pack: Fri, Wed (Thu is a holiday), Tue');
  assert.equal(op(sc, 20).start, day(-3)); assert.equal(op(sc, 10).start, day(-9), 'Press now starts a day earlier');
  ok(await M('POST', `/schedules/${sc.sched.id}/cancel`, 'prod')); ok(await M('POST', '/calendar/remove', 'mgr', { day: day(-1) }));
  // machine in maintenance at Pack: the alternative work centre is used, with a warning
  const mc = ok(await M('POST', '/machines', 'mgr', { code: 'PK1', name: 'Packer', workcentre_id: S.wc2 })); ok(await M('POST', `/machines/${mc.id}`, 'mgr', { code: 'PK1', name: 'Packer', workcentre_id: S.wc2, status: 'maintenance', restriction: 'Guard missing' }));
  const sd = ok(await M('POST', `/mps/lines/${B}/schedule`, 'prod')); assert.equal(op(sd, 20).workcentre, 'WC3'); assert.equal(op(sd, 20).used_alt, true); assert.ok(sd.sched.warnings.some((x) => /alternative/.test(x)));
  ok(await M('POST', `/schedules/${sd.sched.id}/cancel`, 'prod'));
  // no alternative and no usable machine: refused for safety
  const r2 = ok(await M('POST', '/routings', 'prod', { product: 'SUB', name: 'Sub route' })); ok(await M('POST', `/routings/versions/${r2.ver}/save`, 'prod', { ops: [{ seq: 10, name: 'Pack sub', workcentre_id: S.wc2, run_min: 1 }] }));
  ok(await M('POST', `/routings/versions/${r2.ver}/submit`, 'prod', {})); ok(await M('POST', `/routings/versions/${r2.ver}/approve`, 'mgr', {}));
  const sp = await plan('Sub plan', [{ product: 'SUB', due: F, qty: 10 }]);
  assert.equal((await M('POST', `/mps/lines/${sp.lines[0].id}/schedule`, 'prod')).body.code, 'MFG_NO_MACHINE');
  ok(await M('POST', `/machines/${mc.id}`, 'mgr', { code: 'PK1', name: 'Packer', workcentre_id: S.wc2, status: 'available' }));
  assert.equal(ok(await M('POST', `/mps/lines/${sp.lines[0].id}/schedule`, 'prod')).sched.status, 'active');
  // a due date too close for the capacity is stored but flagged late
  const lp = await plan('Too close', [{ product: 'FG', due: ymd(2), qty: 5000 }]); const sl = ok(await M('POST', `/mps/lines/${lp.lines[0].id}/schedule`, 'prod')); assert.equal(sl.sched.late, true); assert.ok(sl.sched.warnings.some((x) => /past/.test(x)));
});

test('idempotency, failure audit and lockdown of the planning objects', async () => {
  const a = ok(await M('POST', '/mrp/run', 'prod', { mps: S.mps1 }, 'run-1')); const b = ok(await M('POST', '/mrp/run', 'prod', { mps: S.mps1 }, 'run-1')); assert.equal(a.run, b.run);
  assert.equal((await sql(`select count(*)::int n from mfg_mrp_run where id=$1`, [a.run])).rows[0].n, 1);
  assert.equal((await M('POST', '/mrp/run', 'prod', { horizon_days: 5000 })).status, 422);
  assert.equal((await M('POST', '/mrp/run', 'prod', { mps: 'nope' })).body.code, 'MFG_NOT_FOUND');
  assert.ok((await sql(`select count(*)::int n from mfg_audit where ok=false`)).rows[0].n >= 5);
  for (const act of ['mrp.run', 'mrp.requisition', 'reserve', 'schedule', 'mps.approve']) assert.ok((await sql(`select count(*)::int n from mfg_audit where action=$1`, [act])).rows[0].n >= 1, act + ' is audited');
  for (const role of ['anon', 'authenticated']) { const c = await pool.connect();
    try { await c.query('set role ' + role);
      for (const t of ['mfg_mps', 'mfg_mrp_line', 'mfg_reservation', 'mfg_sched', 'mfg_demand', 'mfg_plan_param']) await assert.rejects(c.query('select * from ' + t), /permission denied/, role + ' ' + t);
      await assert.rejects(c.query(`select mfg_mrp_run('x','admin','B1',null,90)`), /permission denied/);
    } finally { await c.query('reset role'); c.release(); } }
  const r = await sql(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'mfg\\_%' and not exists (select 1 from unnest(coalesce(p.proconfig,'{}')) c where c like 'search_path=%')`); assert.deepEqual(r.rows, []);
  const t = await sql(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname like 'mfg\\_%' and c.relkind='r' and not c.relrowsecurity`); assert.deepEqual(t.rows, []);
  assert.equal((await M('GET', '/health')).body.schema, 2);
});
test.after(async () => { srv.close(); await pool.end(); });
