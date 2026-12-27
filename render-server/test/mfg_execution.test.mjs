// Run: node --test test/mfg_execution.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_mfg3?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_mfg3' } });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg3 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_001_engineering.sql`, { stdio: 'ignore' });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg3 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_002_planning.sql`, { stdio: 'ignore' });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg3 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_003_execution.sql`, { stdio: 'ignore' });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', prod: '00000000-0000-0000-0000-0000000000b1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4', gone: '00000000-0000-0000-0000-0000000000e5' };
await sql(`insert into auth.users(id) select unnest($1::uuid[])`, [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'m','Mg','manager','B1',true),($3,'p','Pr','production','B1',true),($4,'w','Wh','warehouse','B1',true),($5,'s','Sa','sales','B1',true),($6,'g','Go','production','B1',false)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,branch_id,data,u) values ($1,$2,'B1',$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' });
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
const stock = (p, loc, q) => sql(`insert into records(coll,id,branch_id,data,u) values ('moves',$1,'B1',$2,1)`, ['mv' + Math.random().toString(36).slice(2), JSON.stringify({ branchId: 'B1', p, loc, q, type: 'opening', date: ymd(0), cost: 1 })]);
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

test('setup: locations, stock, bills of materials and routings', async () => {
  for (const [id, type] of [['BIN1', 'bin'], ['RECV', 'receiving'], ['QUAR', 'quarantine'], ['STORE', 'storage'], ['DISP', 'dispatch']]) await rec('locations', id, { name: id, type });
  await stock('RM1', 'BIN1', 3000); await stock('RM2', 'BIN1', 4000); await stock('RM1', 'QUAR', 500);
  for (const p of ['FG', 'SC', 'RM1', 'RM2', 'RM9']) ok(await M('POST', `/products/${p}`, 'prod', { kind: p.startsWith('RM') ? 'raw' : 'finished' }));
  await bomOf('FG', 'Finished', { out_qty: 1, labour: 0.5, overhead: 0.25 }, [{ component: 'RM1', qty: 2 }, { component: 'RM2', qty: 3 }]);
  await bomOf('SC', 'Outside work', { out_qty: 1 }, [{ component: 'RM2', qty: 1 }]);
  S.wc1 = ok(await M('POST', '/workcentres', 'mgr', { code: 'WC1', name: 'Press', capacity_h_day: 16, cost_h: 60, efficiency: 80 })).id;
  S.wc2 = ok(await M('POST', '/workcentres', 'mgr', { code: 'WC2', name: 'Pack', capacity_h_day: 8, cost_h: 30 })).id;
  S.wc4 = ok(await M('POST', '/workcentres', 'mgr', { code: 'WC4', name: 'Plating house', kind: 'outside', capacity_h_day: 8, cost_h: 0 })).id;
  await routeOf('FG', [{ seq: 10, name: 'Press', workcentre_id: S.wc1, setup_min: 30, run_min: 2 }, { seq: 20, name: 'Pack', workcentre_id: S.wc2, setup_min: 0, run_min: 1 }]);
  await routeOf('SC', [{ seq: 10, name: 'Plate', workcentre_id: S.wc4, setup_min: 0, run_min: 1 }]);
});

test('access: only the right roles create, release and work orders', async () => {
  assert.equal((await M('GET', '/orders', 'sales')).status, 403);
  assert.equal((await M('GET', '/orders', 'wh')).status, 200);
  assert.equal((await M('POST', '/orders', 'wh', { product: 'FG', qty: 10, due: ymd(5) })).status, 403);
  assert.deepEqual((await M('GET', '/me', 'prod')).body.perms, ['mfg.view', 'mfg.edit', 'mfg.plan', 'mfg.order', 'mfg.stock', 'mfg.floor']);
  assert.equal((await M('POST', '/orders', 'prod', { product: 'FG', qty: 0, due: ymd(5) })).status, 422);
  assert.equal((await M('POST', '/orders', 'prod', { product: 'GHOST', qty: 5, due: ymd(5) })).body.code, 'MFG_NO_PRODUCT');
  assert.equal((await M('POST', '/orders', 'prod', { product: 'RM9', qty: 5, due: ymd(5) })).body.code, 'MFG_NO_BOM');
});

test('a 1,000-unit order: standard cost frozen, release by someone else, issue, operations, receipt, close and variance', async () => {
  const c = ok(await M('POST', '/orders', 'prod', { product: 'FG', qty: 1000, due: ymd(10) }, 'ord-1'));
  const again = ok(await M('POST', '/orders', 'prod', { product: 'FG', qty: 1000, due: ymd(10) }, 'ord-1'));
  assert.equal(again.order.id, c.order.id, 'same key returns the same order');
  S.o = c.order.id; assert.match(c.order.no, /^MO-HQ-\d{4}$/); assert.equal(c.order.status, 'draft');
  near(+c.order.std_material, 16000); near(+c.order.std_conversion, 3037.5); near(+c.order.std_applied, 750); near(+c.order.std_total, 19787.5); near(+c.order.std_unit, 19.7875);
  assert.equal(c.lines.length, 2); assert.equal(c.ops.length, 2);
  // nothing moves before release
  assert.equal((await M('POST', `/orders/${S.o}/issue`, 'prod', { component: 'RM1', qty: 10, loc: 'BIN1' })).body.code, 'MFG_STATE');
  assert.equal((await M('POST', `/orders/${S.o}/release`, 'prod', {})).status, 403, 'production cannot release');
  const self = ok(await M('POST', '/orders', 'mgr', { product: 'FG', qty: 5, due: ymd(10) }));
  assert.equal((await M('POST', `/orders/${self.order.id}/release`, 'mgr', {})).body.code, 'MFG_SELF_APPROVAL');
  ok(await M('POST', `/orders/${self.order.id}/cancel`, 'mgr', { reason: 'test order' }));
  assert.equal((await M('POST', `/orders/${self.order.id}/cancel`, 'mgr', { reason: 'again' })).body.code, 'MFG_STATE');
  assert.equal(ok(await M('POST', `/orders/${S.o}/release`, 'mgr', {})).order.status, 'released');
  // the order keeps its frozen standard
  const o2 = ok(await M('GET', `/orders/${S.o}`, 'prod')); near(+o2.order.std_total, 19787.5);

  // ---- issue
  assert.equal((await M('POST', `/orders/${S.o}/issue`, 'wh', { component: 'RM1', qty: 10, loc: 'BIN1' })).status, 403, 'warehouse view-only here');
  assert.equal((await M('POST', `/orders/${S.o}/issue`, 'prod', { component: 'RM9', qty: 1, loc: 'BIN1' })).body.code, 'MFG_NOT_IN_ORDER');
  assert.equal((await M('POST', `/orders/${S.o}/issue`, 'prod', { component: 'RM1', qty: 10, loc: 'QUAR' })).body.code, 'MFG_BAD_LOCATION');
  assert.equal((await M('POST', `/orders/${S.o}/issue`, 'prod', { component: 'RM1', qty: 2001, loc: 'BIN1' })).body.code, 'MFG_OVER_ISSUE');
  assert.equal((await M('POST', `/orders/${S.o}/issue`, 'prod', { component: 'RM1', qty: 100, loc: 'STORE' })).body.code, 'WMS_NEGATIVE', 'no negative stock: nothing in that location');
  const i1 = ok(await M('POST', `/orders/${S.o}/issue`, 'prod', { component: 'RM1', qty: 2000, loc: 'BIN1' }, 'iss-1'));
  ok(await M('POST', `/orders/${S.o}/issue`, 'prod', { component: 'RM1', qty: 2000, loc: 'BIN1' }, 'iss-1'));
  near(await onHand('RM1', 'BIN1'), 1000, 'replay does not issue twice');
  ok(await M('POST', `/orders/${S.o}/issue`, 'prod', { component: 'RM2', qty: 3000, loc: 'BIN1' }));
  near(await onHand('RM2', 'BIN1'), 1000);
  near(await wip(S.o), 16000); near(await bal('1260'), 16000);
  // returns must reference what was issued
  assert.equal((await M('POST', `/orders/${S.o}/return`, 'prod', { component: 'RM1', qty: 2001, loc: 'BIN1', reason: 'extra' })).body.code, 'MFG_OVER_RETURN');
  ok(await M('POST', `/orders/${S.o}/return`, 'prod', { component: 'RM1', qty: 10, loc: 'BIN1', reason: 'surplus' })); near(await wip(S.o), 15950);
  ok(await M('POST', `/orders/${S.o}/issue`, 'prod', { component: 'RM1', qty: 10, loc: 'BIN1' })); near(await wip(S.o), 16000);
  // over-issue needs a manager and a reason
  assert.equal((await M('POST', `/orders/${S.o}/issue`, 'prod', { component: 'RM1', qty: 5, loc: 'BIN1', over_reason: 'spill' })).body.code, 'MFG_OVER_ISSUE', 'production cannot over-issue even with a reason');
  assert.equal((await M('POST', `/orders/${S.o}/issue`, 'mgr', { component: 'RM1', qty: 5, loc: 'BIN1' })).body.code, 'MFG_OVER_ISSUE');

  // ---- operations
  assert.equal((await M('POST', `/orders/${S.o}/ops/20/start`, 'prod', {})).body.code, 'MFG_SEQUENCE');
  assert.equal((await M('POST', `/orders/${S.o}/ops/99/start`, 'prod', {})).body.code, 'MFG_NOT_FOUND');
  ok(await M('POST', `/orders/${S.o}/ops/10/start`, 'prod', {}));
  ok(await M('POST', `/orders/${S.o}/ops/10/report`, 'prod', { good: 1000, hours: 42.5, people: [{ employee: 'Ade', hours: 42.5 }] }, 'rep-1'));
  ok(await M('POST', `/orders/${S.o}/ops/10/report`, 'prod', { good: 1000, hours: 42.5, people: [{ employee: 'Ade', hours: 42.5 }] }, 'rep-1'));
  near(await wip(S.o), 16000 + 2550);
  ok(await M('POST', `/orders/${S.o}/ops/10/finish`, 'prod', {}));
  // downtime on the next work centre blocks starting there
  const dt = ok(await M('POST', '/downtime/start', 'prod', { workcentre: S.wc2, kind: 'unplanned', reason: 'belt broke', order: S.o, seq: 20 }));
  assert.equal((await M('POST', `/orders/${S.o}/ops/20/start`, 'prod', {})).body.code, 'MFG_DOWNTIME');
  ok(await M('POST', `/downtime/${dt.id}/end`, 'prod', {}));
  ok(await M('POST', `/orders/${S.o}/ops/20/start`, 'prod', {}));
  ok(await M('POST', `/orders/${S.o}/ops/20/report`, 'prod', { good: 1000, hours: 16.5 }));
  // cannot receive or complete while an operation is open
  assert.equal((await M('POST', `/orders/${S.o}/complete`, 'prod', {})).body.code, 'MFG_OPEN_OPERATIONS');
  ok(await M('POST', `/orders/${S.o}/ops/20/finish`, 'prod', {}));
  near(await wip(S.o), 16000 + 2550 + 495);

  // ---- finished goods
  assert.equal((await M('POST', `/orders/${S.o}/receive`, 'prod', { qty: 1001, loc: 'RECV' })).body.code, 'MFG_OVER_RECEIPT');
  assert.equal((await M('POST', `/orders/${S.o}/receive`, 'prod', { qty: 100, loc: 'DISP' })).body.code, 'MFG_BAD_LOCATION');
  ok(await M('POST', `/orders/${S.o}/receive`, 'prod', { qty: 600, loc: 'RECV', lot: 'L1' }, 'rcv-1'));
  ok(await M('POST', `/orders/${S.o}/receive`, 'prod', { qty: 600, loc: 'RECV', lot: 'L1' }, 'rcv-1'));
  ok(await M('POST', `/orders/${S.o}/receive`, 'prod', { qty: 400, loc: 'RECV', lot: 'L1' }));
  near(await onHand('FG', 'RECV'), 1000);
  near(await bal('1200'), 19787.5 - 16000, 'inventory journals: materials out at cost, finished goods in at standard');
  near(await wip(S.o), 19795 - 19787.5 + 0 + 0, 'WIP left is the variance only');
  // completion, then close writes the variance
  ok(await M('POST', `/orders/${S.o}/complete`, 'prod', {}));
  assert.equal((await M('POST', `/orders/${S.o}/close`, 'prod', {})).status, 403, 'closing needs approval rights');
  const cl = ok(await M('POST', `/orders/${S.o}/close`, 'mgr', { note: 'all good' }));
  assert.equal(cl.order.status, 'closed'); near(+cl.order.close_summary.variance, 7.5);
  near(await wip(S.o), 0); near(await bal('1260'), 0); near(await bal('5120'), 7.5, 'unfavourable variance');
  near(await bal('5110'), 0);
  assert.equal((await M('POST', `/orders/${S.o}/issue`, 'prod', { component: 'RM1', qty: 1, loc: 'BIN1' })).body.code, 'MFG_STATE', 'closed orders are frozen');
  // every journal is balanced
  const un = await sql(`select count(*)::int n from records r where coll='journals' and r.data->>'ref' like 'MO-%' and (select sum((l->>'dr')::numeric - (l->>'cr')::numeric) from jsonb_array_elements(r.data->'lines') l) <> 0`);
  assert.equal(un.rows[0].n, 0);
});

test('posted transactions cannot be edited or deleted; reversals reference the original', async () => {
  await assert.rejects(sql(`update mfg_order_tx set amount = 1`), /MFG_LOCKED/);
  await assert.rejects(sql(`delete from mfg_order_tx`), /MFG_LOCKED/);
  await assert.rejects(sql(`update mfg_order set qty = 1 where id=$1`, [S.o]), /MFG_LOCKED|closed/i);
  await assert.rejects(sql(`delete from mfg_order where id=$1`, [S.o]), /./);
  // a second order to practise reversal
  const c = ok(await M('POST', '/orders', 'prod', { product: 'FG', qty: 10, due: ymd(10) })); S.o2 = c.order.id;
  ok(await M('POST', `/orders/${S.o2}/release`, 'mgr', {}));
  const iss = ok(await M('POST', `/orders/${S.o2}/issue`, 'prod', { component: 'RM1', qty: 20, loc: 'BIN1' }));
  ok(await M('POST', `/orders/${S.o2}/ops/10/start`, 'prod', {}));
  ok(await M('POST', `/orders/${S.o2}/ops/10/report`, 'prod', { good: 10, hours: 1 }));
  const tx = (await sql(`select id as no, kind from mfg_order_tx where order_id=$1 order by id`, [S.o2])).rows;
  const conv = tx.find((t) => t.kind === 'conversion'), isu = tx.find((t) => t.kind === 'issue');
  assert.equal((await M('POST', `/orders/tx/${conv.no}/reverse`, 'prod', { reason: 'wrong hours' })).status, 403);
  assert.equal((await M('POST', `/orders/tx/${isu.no}/reverse`, 'mgr', { reason: 'oops' })).body.code, 'MFG_NOT_REVERSIBLE', 'material is returned, not reversed');
  assert.equal((await M('POST', `/orders/tx/${conv.no}/reverse`, 'mgr', {})).status, 422, 'reason required');
  ok(await M('POST', `/orders/tx/${conv.no}/reverse`, 'mgr', { reason: 'wrong hours' }));
  assert.equal((await M('POST', `/orders/tx/${conv.no}/reverse`, 'mgr', { reason: 'again' })).body.code, 'MFG_ALREADY_REVERSED');
  near(await wip(S.o2), 20 * 5, 'only material remains');
  ok(await M('POST', `/orders/${S.o2}/issue`, 'mgr', { component: 'RM1', qty: 5, loc: 'BIN1', over_reason: 'spillage' }));
  near(await wip(S.o2), 25 * 5);
});

test('closed accounting period refuses postings; cancel rules', async () => {
  await rec('periods', 'PER1', { status: 'closed', start: ymd(-30), end: ymd(30), name: 'Closed' });
  assert.equal((await M('POST', `/orders/${S.o2}/issue`, 'prod', { component: 'RM2', qty: 5, loc: 'BIN1' })).body.code, 'MFG_PERIOD_CLOSED');
  await sql(`delete from records where coll='periods' and id='PER1'`);
  ok(await M('POST', `/orders/${S.o2}/issue`, 'prod', { component: 'RM2', qty: 5, loc: 'BIN1' }));
  assert.equal((await M('POST', `/orders/${S.o2}/cancel`, 'mgr', { reason: 'stop' })).body.code, 'MFG_STATE', 'an order with postings cannot be cancelled');
});

test('subcontracting: send out, receive back with a fee', async () => {
  const c = ok(await M('POST', '/orders', 'prod', { product: 'SC', qty: 100, due: ymd(10) })); const id = c.order.id;
  ok(await M('POST', `/orders/${id}/release`, 'mgr', {}));
  ok(await M('POST', `/orders/${id}/issue`, 'prod', { component: 'RM2', qty: 100, loc: 'BIN1' }));
  ok(await M('POST', `/orders/${id}/ops/10/subcon-send`, 'prod', { qty: 100, supplier: 'Plate Ltd', ref: 'DN-1' }));
  const before = await bal('2110');
  ok(await M('POST', `/orders/${id}/ops/10/subcon-receive`, 'prod', { qty: 100, fee: 400, ref: 'INV-1' }));
  near((await bal('2110')) - before, -400); near(await wip(id), 100 * 2 + 400);
  ok(await M('POST', `/orders/${id}/receive`, 'prod', { qty: 100, loc: 'RECV' }));
  ok(await M('POST', `/orders/${id}/complete`, 'prod', {})); ok(await M('POST', `/orders/${id}/close`, 'mgr', {}));
  near(await wip(id), 0);
});

test('reports and the audit trail', async () => {
  const w = ok(await M('GET', '/wip', 'prod')); assert.ok(Array.isArray(w.orders));
  const d = ok(await M('GET', `/downtime/report?from=${ymd(-1)}&to=${ymd(1)}`, 'prod')); assert.ok(d.length >= 1);
  assert.ok(ok(await M('GET', '/downtime', 'prod')).length >= 1);
  const a = ok(await M('GET', '/audit', 'mgr')); assert.ok(a.some((x) => x.action === 'order.create') && a.some((x) => x.ok === false), 'failures are audited too');
  assert.ok((await M('GET', '/orders?status=closed', 'prod')).body.length >= 2);
});

test.after(async () => { srv.close(); await pool.end(); });
