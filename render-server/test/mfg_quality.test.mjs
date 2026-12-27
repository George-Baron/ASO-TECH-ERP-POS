// Run: node --test test/mfg_quality.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_mfg4?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_mfg4' } });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg4 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_001_engineering.sql`, { stdio: 'ignore' });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg4 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_002_planning.sql`, { stdio: 'ignore' });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg4 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_003_execution.sql`, { stdio: 'ignore' });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg4 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_004_quality.sql`, { stdio: 'ignore' });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', prod: '00000000-0000-0000-0000-0000000000b1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4', gone: '00000000-0000-0000-0000-0000000000e5', qa: '00000000-0000-0000-0000-0000000000f1', qa2: '00000000-0000-0000-0000-0000000000f2' };
await sql(`insert into auth.users(id) select unnest($1::uuid[])`, [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'m','Mg','manager','B1',true),($3,'p','Pr','production','B1',true),($4,'w','Wh','warehouse','B1',true),($5,'s','Sa','sales','B1',true),($6,'g','Go','production','B1',false),($7,'q1','Qa','quality','B1',true),($8,'q2','Qb','quality','B1',true)`, Object.values(ID));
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

const TODAY = 0;

const makeOrder = async (qty, lot, who = 'prod') => {
  const c = ok(await M('POST', '/orders', 'prod', { product: 'FG', qty, due: ymd(10) })); const id = c.order.id;
  ok(await M('POST', `/orders/${id}/release`, 'mgr', {}));
  ok(await M('POST', `/orders/${id}/issue`, 'prod', { component: 'RM1', qty: qty * 2, loc: 'BIN1' }));
  ok(await M('POST', `/orders/${id}/issue`, 'prod', { component: 'RM2', qty: qty * 3, loc: 'BIN1', lot: 'R2-B' }));
  ok(await M('POST', `/orders/${id}/ops/10/start`, 'prod', {})); ok(await M('POST', `/orders/${id}/ops/10/report`, 'prod', { good: qty, hours: 1 })); ok(await M('POST', `/orders/${id}/ops/10/finish`, 'prod', {}));
  ok(await M('POST', `/orders/${id}/ops/20/start`, 'prod', {})); ok(await M('POST', `/orders/${id}/ops/20/report`, 'prod', { good: qty, hours: 1 })); ok(await M('POST', `/orders/${id}/ops/20/finish`, 'prod', {}));
  const r = ok(await M('POST', `/orders/${id}/receive`, who, { qty, loc: 'QUAR', lot }));
  return { id, insp: r.inspection };
};
const GOOD = [{ name: 'Weight', value: 100 }, { name: 'Seal', pass: true }];

test('setup: locations, stock, bill of materials, routing and a quality plan', async () => {
  for (const [id, type] of [['BIN1', 'bin'], ['RECV', 'receiving'], ['QUAR', 'quarantine'], ['STORE', 'storage'], ['DISP', 'dispatch']]) await rec('locations', id, { name: id, type });
  await stock('RM1', 'BIN1', 9000); await stock('RM2', 'BIN1', 2000, 'R2-A'); await stock('RM2', 'BIN1', 10000, 'R2-B');
  for (const p of ['FG', 'RM1', 'RM2']) ok(await M('POST', `/products/${p}`, 'prod', { kind: p.startsWith('RM') ? 'raw' : 'finished' }));
  await bomOf('FG', 'Finished', { out_qty: 1, labour: 0.5, overhead: 0.25 }, [{ component: 'RM1', qty: 2 }, { component: 'RM2', qty: 3 }]);
  S.wc1 = ok(await M('POST', '/workcentres', 'mgr', { code: 'WC1', name: 'Press', capacity_h_day: 16, cost_h: 60, efficiency: 80 })).id;
  S.wc2 = ok(await M('POST', '/workcentres', 'mgr', { code: 'WC2', name: 'Pack', capacity_h_day: 8, cost_h: 30 })).id;
  await routeOf('FG', [{ seq: 10, name: 'Press', workcentre_id: S.wc1, setup_min: 30, run_min: 2 }, { seq: 20, name: 'Pack', workcentre_id: S.wc2, setup_min: 0, run_min: 1 }]);
});

test('quality plans: only quality or managers write them; bad limits refused', async () => {
  assert.equal((await M('POST', '/quality/plans', 'prod', { product: 'FG', name: 'Weight', min: 98, max: 102 })).status, 403);
  assert.equal((await M('POST', '/quality/plans', 'qa', { product: 'FG', name: 'Weight', min: 102, max: 98 })).status, 422);
  assert.equal((await M('POST', '/quality/plans', 'qa', { product: 'GHOST', name: 'Weight' })).body.code, 'MFG_NO_PRODUCT');
  ok(await M('POST', '/quality/plans', 'qa', { product: 'FG', name: 'Weight', kind: 'number', min: 98, max: 102 }));
  ok(await M('POST', '/quality/plans', 'qa', { product: 'FG', name: 'Seal', kind: 'passfail' }));
  assert.equal(ok(await M('GET', '/quality/plans', 'wh')).length, 2);
  assert.deepEqual((await M('GET', '/me', 'qa')).body.perms, ['mfg.view', 'mfg.quality']);
  assert.equal((await M('GET', '/quality/nothing', 'wh')).status, 404);
});

test('the 1,000-unit run with quality: quarantine, inspection, partial release, scrap, corrective action, genealogy, variance, close', async () => {
  const c = ok(await M('POST', '/orders', 'prod', { product: 'FG', qty: 1000, due: ymd(10) })); const id = S.o = c.order.id;
  ok(await M('POST', `/orders/${id}/release`, 'mgr', {}));
  // component lots are recorded on the issue, so genealogy can be traced
  ok(await M('POST', `/orders/${id}/issue`, 'prod', { component: 'RM1', qty: 2000, loc: 'BIN1' }));
  ok(await M('POST', `/orders/${id}/issue`, 'prod', { component: 'RM2', qty: 1500, loc: 'BIN1', lot: 'R2-A' }));
  ok(await M('POST', `/orders/${id}/issue`, 'prod', { component: 'RM2', qty: 1500, loc: 'BIN1', lot: 'R2-B' }));
  ok(await M('POST', `/orders/${id}/ops/10/start`, 'prod', {})); ok(await M('POST', `/orders/${id}/ops/10/report`, 'prod', { good: 1000, hours: 42.5 })); ok(await M('POST', `/orders/${id}/ops/10/finish`, 'prod', {}));
  ok(await M('POST', `/orders/${id}/ops/20/start`, 'prod', {})); ok(await M('POST', `/orders/${id}/ops/20/report`, 'prod', { good: 1000, hours: 16.5 })); ok(await M('POST', `/orders/${id}/ops/20/finish`, 'prod', {}));
  // goods of a planned product cannot go straight to a normal location
  assert.equal((await M('POST', `/orders/${id}/receive`, 'prod', { qty: 1000, loc: 'RECV', lot: 'FG-L1' })).body.code, 'MFG_QC_LOCATION');
  const r = ok(await M('POST', `/orders/${id}/receive`, 'prod', { qty: 1000, loc: 'QUAR', lot: 'FG-L1' }, 'rcv-q')); S.insp = r.inspection; assert.ok(S.insp);
  near(await onHand('FG', 'QUAR', 'FG-L1'), 1000);
  assert.equal((await M('POST', `/orders/${id}/complete`, 'prod', {})).body.code, 'MFG_QC_PENDING');
  // decisions
  const dec = (who, b, key) => M('POST', `/quality/inspections/${S.insp}/decide`, who, b, key);
  assert.equal((await dec('prod', { accept: 1000, results: GOOD, dest: 'STORE' })).status, 403, 'production cannot release its own goods');
  assert.equal((await dec('qa', { accept: 1000, results: [{ name: 'Weight', value: 100 }], dest: 'STORE' })).body.code, 'MFG_QC_INCOMPLETE');
  assert.equal((await dec('qa', { accept: 1000, results: [{ name: 'Weight', value: 103 }, { name: 'Seal', pass: true }], dest: 'STORE' })).body.code, 'MFG_QC_SPEC');
  assert.equal((await dec('qa', { accept: 1000, results: [{ name: 'Weight', value: 100 }, { name: 'Seal', pass: false }], dest: 'STORE' })).body.code, 'MFG_QC_SPEC');
  assert.equal((await dec('qa', { accept: 1001, results: GOOD, dest: 'STORE' })).status, 422);
  assert.equal((await dec('qa', { accept: 950, results: GOOD, dest: 'STORE' })).body.code, 'MFG_REASON_REQUIRED', 'the rejected 50 need a defect description');
  assert.equal((await dec('qa', { accept: 950, results: GOOD, dest: 'QUAR', defect: 'x' })).body.code, 'MFG_BAD_LOCATION');
  assert.equal((await dec('qa', { accept: 950, results: GOOD, dest: 'DISP', defect: 'x' })).body.code, 'MFG_BAD_LOCATION');
  near(await onHand('FG', 'STORE'), 0); near(await onHand('FG', 'QUAR', 'FG-L1'), 1000);
  const d = ok(await dec('qa', { accept: 950, results: GOOD, dest: 'STORE', defect: 'cracked seals' }, 'dec-1'));
  ok(await dec('qa', { accept: 950, results: GOOD, dest: 'STORE', defect: 'cracked seals' }, 'dec-1'));
  assert.equal(d.inspection.status, 'partial'); near(+d.inspection.accepted_qty, 950); near(+d.inspection.rejected_qty, 50); S.ncr = d.ncr; assert.ok(S.ncr);
  near(await onHand('FG', 'STORE', 'FG-L1'), 950); near(await onHand('FG', 'QUAR', 'FG-L1'), 50, 'released once, the rest still held');
  assert.equal((await dec('qa2', { accept: 0, results: GOOD })).body.code, 'MFG_STATE', 'a decided inspection is final');
  assert.equal((await M('POST', `/orders/${id}/complete`, 'prod', {})).body.code, 'MFG_QC_PENDING', 'open non-conformance blocks completion');
  // non-conformance: scrap, with a journal at standard value
  const disp = (who, b) => M('POST', `/quality/ncrs/${S.ncr}/dispose`, who, b);
  assert.equal((await disp('qa', { disposition: 'scrap' })).status, 422, 'a note is required');
  assert.equal((await disp('qa', { disposition: 'burn', note: 'x' })).status, 422);
  const before = await bal('5110');
  const sc = ok(await disp('qa', { disposition: 'scrap', note: 'cannot be repaired' }));
  assert.equal(sc.ncr.status, 'closed'); near((await bal('5110')) - before, 989.38); near(await onHand('FG', 'QUAR', 'FG-L1'), 0);
  assert.equal((await disp('qa', { disposition: 'scrap', note: 'again' })).body.code, 'MFG_STATE');
  // corrective action: verified by someone else
  const ca = ok(await M('POST', '/quality/capas', 'qa', { ncr: S.ncr, kind: 'corrective', action: 'Replace sealing jaw on the press', owner: 'Ade', due: ymd(14) }));
  assert.equal((await M('POST', `/quality/capas/${ca.id}/verify`, 'qa2', {})).body.code, 'MFG_STATE', 'cannot verify before it is done');
  assert.equal((await M('POST', `/quality/capas/${ca.id}/done`, 'qa', {})).status, 422);
  ok(await M('POST', `/quality/capas/${ca.id}/done`, 'qa', { note: 'Jaw replaced, test run clean' }));
  assert.equal((await M('POST', `/quality/capas/${ca.id}/verify`, 'qa', {})).body.code, 'MFG_SELF_APPROVAL');
  assert.equal(ok(await M('POST', `/quality/capas/${ca.id}/verify`, 'qa2', {})).status, 'verified');
  // complete and close: variance is the same 7.50 as without quality
  ok(await M('POST', `/orders/${id}/complete`, 'prod', {}));
  const cl = ok(await M('POST', `/orders/${id}/close`, 'mgr', {})); near(+cl.order.close_summary.variance, 7.5);
  near(await bal('1260'), 0); near(await bal('5120'), 7.5); near(await bal('1200'), 19787.5 - 16000 - 989.38);
  // genealogy, both directions
  const back = ok(await M('GET', '/trace?product=FG&lot=FG-L1', 'wh'));
  assert.equal(back.produced_by.length, 1); near(+back.produced_by[0].received, 1000);
  const rm2 = back.made_from.filter((x) => x.component === 'RM2'); assert.deepEqual(rm2.map((x) => [x.lot, +x.qty]).sort(), [['R2-A', 1500], ['R2-B', 1500]]);
  near(+back.made_from.find((x) => x.component === 'RM1').qty, 2000);
  assert.equal(back.inspections[0].status, 'partial');
  const fwd = ok(await M('GET', '/trace?product=RM2&lot=R2-A', 'wh')); assert.equal(fwd.used_in.length, 1); assert.deepEqual(fwd.used_in[0].lots, ['FG-L1']); near(+fwd.used_in[0].qty_used, 1500);
  // variance, split and adding up
  const v = ok(await M('GET', `/orders/${id}/variance`, 'wh'));
  near(v.total_variance, 7.5); near(v.material_usage, 0); near(v.material_price, 0); near(v.labour_efficiency, 7.5); near(v.spending, 0); near(v.volume, 0); near(v.unexplained, 0);
  near(v.operations[0].efficiency, 12.5); near(v.operations[1].efficiency, -5); near(v.actual_cost, 19795); near(v.absorbed_at_standard, 19787.5);
  const vr = ok(await M('GET', `/variance?from=${ymd(-1)}&to=${ymd(1)}`, 'wh')); assert.ok(vr.length >= 1);
});

test('rework, whole-lot rejection, concession by a manager, self-approval refused', async () => {
  const a = await makeOrder(100, 'FG-L2');
  const rej = ok(await M('POST', `/quality/inspections/${a.insp}/decide`, 'qa', { accept: 0, results: [{ name: 'Weight', value: 90 }, { name: 'Seal', pass: true }], defect: 'underweight' }));
  assert.equal(rej.inspection.status, 'rejected'); near(await onHand('FG', 'QUAR', 'FG-L2'), 100);
  const rw = ok(await M('POST', `/quality/ncrs/${rej.ncr}/dispose`, 'qa', { disposition: 'rework', note: 'top up and re-weigh' }));
  assert.equal(rw.ncr.status, 'reworking'); assert.ok(rw.retest);
  assert.equal((await M('POST', `/quality/inspections/${rw.retest}/decide`, 'qa', { accept: 100, results: GOOD, dest: 'STORE' })).body.code, 'MFG_SELF_APPROVAL', 'the person who sent it to rework cannot retest it');
  ok(await M('POST', `/quality/inspections/${rw.retest}/decide`, 'qa2', { accept: 100, results: GOOD, dest: 'STORE' }));
  near(await onHand('FG', 'STORE', 'FG-L2'), 100);
  assert.equal((await sql('select status from mfg_ncr where id=$1', [rej.ncr])).rows[0].status, 'closed');
  // concession: out of spec accepted only by a manager with a reason
  const b = await makeOrder(10, 'FG-L3'); const bad = [{ name: 'Weight', value: 97 }, { name: 'Seal', pass: true }];
  assert.equal((await M('POST', `/quality/inspections/${b.insp}/decide`, 'qa', { accept: 10, results: bad, dest: 'STORE' })).body.code, 'MFG_QC_SPEC');
  assert.equal((await M('POST', `/quality/inspections/${b.insp}/decide`, 'mgr', { accept: 10, results: bad, dest: 'STORE' })).body.code, 'MFG_QC_SPEC', 'a manager also needs a written reason');
  const cn = ok(await M('POST', `/quality/inspections/${b.insp}/decide`, 'mgr', { accept: 10, results: bad, dest: 'STORE', note: 'customer accepted 97 g' })); assert.equal(cn.inspection.concession, true);
  // use-as-is is a manager concession too
  const c = await makeOrder(10, 'FG-L4');
  const p = ok(await M('POST', `/quality/inspections/${c.insp}/decide`, 'qa', { accept: 0, results: GOOD, defect: 'scratch' }));
  assert.equal((await M('POST', `/quality/ncrs/${p.ncr}/dispose`, 'qa', { disposition: 'use_as_is', note: 'cosmetic', dest: 'STORE' })).body.code, 'MFG_FORBIDDEN_ROLE');
  ok(await M('POST', `/quality/ncrs/${p.ncr}/dispose`, 'mgr', { disposition: 'use_as_is', note: 'cosmetic only', dest: 'STORE' })); near(await onHand('FG', 'STORE', 'FG-L4'), 10);
  // a manager who produced the goods cannot release them
  const dd = ok(await M('POST', '/orders', 'prod', { product: 'FG', qty: 5, due: ymd(10) })); ok(await M('POST', `/orders/${dd.order.id}/release`, 'mgr', {}));
  ok(await M('POST', `/orders/${dd.order.id}/issue`, 'mgr', { component: 'RM1', qty: 10, loc: 'BIN1' })); ok(await M('POST', `/orders/${dd.order.id}/issue`, 'mgr', { component: 'RM2', qty: 15, loc: 'BIN1', lot: 'R2-B' }));
  ok(await M('POST', `/orders/${dd.order.id}/ops/10/start`, 'mgr', {})); ok(await M('POST', `/orders/${dd.order.id}/ops/10/report`, 'mgr', { good: 5, hours: 1 })); ok(await M('POST', `/orders/${dd.order.id}/ops/10/finish`, 'mgr', {}));
  const rr = ok(await M('POST', `/orders/${dd.order.id}/receive`, 'mgr', { qty: 5, loc: 'QUAR', lot: 'FG-L5' }));
  assert.equal((await M('POST', `/quality/inspections/${rr.inspection}/decide`, 'mgr', { accept: 5, results: GOOD, dest: 'STORE' })).body.code, 'MFG_SELF_APPROVAL');
});

test('maintenance blocks a machine; safety incidents; plans due', async () => {
  const mc = ok(await M('POST', '/machines', 'mgr', { code: 'PR1', name: 'Press 1', workcentre_id: S.wc1 })).id;
  assert.equal((await M('POST', '/maintenance/plans', 'prod', { machine: mc, task: 'Grease', days: 30 })).status, 403);
  const pl = ok(await M('POST', '/maintenance/plans', 'mgr', { machine: mc, task: 'Grease bearings', days: 30 }));
  assert.equal((await M('POST', '/maintenance/plans', 'mgr', { machine: mc, task: 'x', days: 0 })).status, 422);
  assert.equal(ok(await M('GET', '/maintenance/due?ahead=60', 'prod')).length, 1);
  assert.equal(ok(await M('GET', '/maintenance/due?ahead=0', 'prod')).length, 0);
  const mo = ok(await M('POST', '/maintenance', 'prod', { machine: mc, kind: 'preventive', description: 'Grease bearings', plan: pl.id }));
  assert.equal((await sql('select status from mfg_machine where id=$1', [mc])).rows[0].status, 'maintenance');
  assert.equal((await M('GET', `/machines/${mc}/check`, 'prod')).body.available, false);
  assert.equal((await M('POST', '/maintenance', 'prod', { machine: mc, kind: 'corrective', description: 'again' })).body.code, 'MFG_STATE');
  assert.equal((await M('POST', `/maintenance/${mo.id}/done`, 'prod', {})).status, 422);
  ok(await M('POST', `/maintenance/${mo.id}/done`, 'prod', { note: 'Done, 2 bearings changed' }));
  assert.equal((await sql('select status from mfg_machine where id=$1', [mc])).rows[0].status, 'available');
  assert.equal(ok(await M('GET', '/maintenance/due?ahead=10', 'prod')).length, 0, 'done today, next due in 30 days');
  assert.equal(ok(await M('GET', '/quality/maint', 'prod')).length, 1);
  // incidents
  assert.equal((await M('POST', '/incidents', 'prod', { severity: 'huge', description: 'x' })).status, 422);
  const mi = ok(await M('POST', '/incidents', 'prod', { workcentre: S.wc1, severity: 'major', description: 'Guard removed on press' }));
  const mn = ok(await M('POST', '/incidents', 'prod', { workcentre: S.wc2, severity: 'near-miss', description: 'Pallet slipped' }));
  assert.equal((await M('POST', `/incidents/${mi.id}/close`, 'qa', { action: 'Guard refitted' })).body.code, 'MFG_FORBIDDEN_ROLE');
  ok(await M('POST', `/incidents/${mi.id}/close`, 'mgr', { action: 'Guard refitted, briefing held' })); ok(await M('POST', `/incidents/${mn.id}/close`, 'qa', { action: 'New strapping' }));
  assert.equal(ok(await M('GET', '/quality/incidents', 'wh')).filter((x) => x.status === 'closed').length, 2);
});

test('the fifteen control rules hold on real data, and the check really detects violations', async () => {
  assert.equal((await M('GET', '/control', 'prod')).status, 403);
  const c = ok(await M('GET', '/control', 'mgr')); assert.equal(c.rules.length, 15);
  assert.deepEqual(c.rules.filter((r) => r.violations > 0), [], JSON.stringify(c.rules.filter((r) => r.violations > 0)));
  assert.equal(c.all_pass, true);
  // plant an unbalanced manufacturing journal straight in the database: rule 7 must see it
  await sql(`insert into records(coll,id,branch_id,data,u) values ('journals','JBAD','B1',$1,1)`, [JSON.stringify({ branchId: 'B1', src: 'mfg', ref: 'x', lines: [{ acc: '1200', dr: 5, cr: 0 }] })]);
  const bad = ok(await M('GET', '/control', 'mgr')); assert.equal(bad.rules.find((r) => r.rule === 7).violations, 1); assert.equal(bad.all_pass, false);
  { const cl = await pool.connect(); try { await cl.query('begin'); await cl.query("set local session_replication_role = replica"); await cl.query("delete from records where coll='journals' and id='JBAD'"); await cl.query('commit'); } finally { cl.release(); } }
  assert.equal(ok(await M('GET', '/control', 'auditor' in ID ? 'admin' : 'admin')).all_pass, true);
});

test('quality records are locked, audited and closed to browsers', async () => {
  await assert.rejects(sql(`update mfg_inspection set accepted_qty = 1 where status <> 'pending'`), /MFG_LOCKED/);
  await assert.rejects(sql(`delete from mfg_ncr`), /MFG_LOCKED/);
  await assert.rejects(sql(`delete from mfg_incident`), /MFG_LOCKED/);
  const a = ok(await M('GET', '/audit', 'mgr')); assert.ok(a.some((x) => x.action === 'qc.decide' && x.ok) && a.some((x) => x.action === 'qc.decide' && x.ok === false), 'successes and refusals are both audited');
  const fn = await sql(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'mfg\\_%' and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))`);
  assert.equal(fn.rows[0].n, 0, 'no manufacturing function is open to browsers');
});

test.after(async () => { srv.close(); await pool.end(); });
