// Run: node --test test/wms_counting.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms8?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_wms8' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4' };
await sql(`insert into auth.users(id) values ($1),($2),($3)`, Object.values(ID));
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'w','Wh','warehouse','B1',true),($3,'s','Sa','sales','B1',true)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,data,u) values ($1,$2,$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' });
await rec('locations', 'RB', { name: 'RECEIVING', type: 'receiving' }); await rec('locations', 'QZ', { name: 'QUARANTINE', type: 'quarantine' }); await rec('locations', 'DM', { name: 'DAMAGED', type: 'damaged' });
for (const [id, n] of [['S1', 'A-01'], ['S2', 'A-02'], ['S3', 'A-03']]) await rec('locations', id, { name: n, type: 'bin' });
await rec('locations', 'ZN', { name: 'ZONE-A', type: 'zone' });
await rec('products', 'P1', { name: 'Bolt', sku: 'B1', cost: 5 }); await rec('products', 'P2', { name: 'Milk', sku: 'M1', track: 'lot', cost: 10 }); await rec('products', 'P3', { name: 'Nut', sku: 'N1', cost: 2 });
await rec('partners', 'C1', { name: 'Acme Ltd', type: 'customer' });
const mvIns = (id, p, loc, q, lot = '') => rec('moves', id, { type: 'opening', p, loc, q, lot, cost: 5 });

const mkdo = (id, lines, t, status = 'draft') => rec('dos', id, { no: 'DO-' + id, custId: 'C1', status, lines, picks: [], t });

const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, key, branch = 'B1') => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (branch) h['x-branch'] = branch; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)); if (key) h['idempotency-key'] = key;
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const onHand = async (p, l, lot) => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2 and ($3::text is null or coalesce(data->>'lot','')=$3)`, [p, l, lot ?? null])).rows[0].s);
const dos = async (id) => (await sql(`select data from records where coll='dos' and id=$1`, [id])).rows[0].data;
await mvIns('o1', 'P1', 'S1', 100); await mvIns('o2', 'P2', 'S1', 20, 'L1'); await mvIns('o3', 'P1', 'S2', 40); await mvIns('o4', 'P3', 'S3', 10);
const cnt = (b, k, who = 'wh') => call('POST', '/wms/v1/counts', who, b, k);
const sub = (id, b, k, who = 'wh') => call('POST', `/wms/v1/counts/${id}/submit`, who, b, k);
let C1;

test('count create: snapshot of bins, blind hides expected, containers and overlaps refused', async () => {
  assert.equal((await cnt({ locs: ['S1', 'S2'] }, 'c0', 'sales')).status, 403);
  assert.equal((await cnt({ locs: ['ZN'] }, 'c1')).body.code, 'WMS_CONTAINER');
  assert.equal((await cnt({ locs: [] }, 'c2')).body.code, 'WMS_BAD_LINES');
  assert.equal((await cnt({ locs: ['S1'] })).status, 400, 'key');
  const r = await cnt({ locs: ['S1', 'S2'] }, 'c3'); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.lines, 3); C1 = r.body.id; assert.match(r.body.no, /^CNT-HQ-W-\d{4}$/);
  assert.equal((await cnt({ locs: ['S1', 'S2'] }, 'c3')).body.replay, true);
  assert.equal((await cnt({ locs: ['S2', 'S3'] }, 'c4')).body.code, 'WMS_COUNT_OVERLAP');
  const g = (await call('GET', '/wms/v1/counts/' + C1, 'wh')).body; assert.equal(g.lines.length, 3); assert.ok(g.lines.every((l) => l.expected === null && l.counted === null), 'blind: the counter does not see expected');
});
test('submit: wrong bin refused, negative refused, extra item added, recount overwrites, replay safe', async () => {
  assert.equal((await sub(C1, { loc: 'S3', product: 'P3', qty: 1 }, 's0')).body.code, 'WMS_WRONG_LOCATION');
  assert.equal((await sub(C1, { loc: 'S1', product: 'P1', qty: -1 }, 's1')).body.code, 'WMS_BAD_QTY');
  assert.equal((await sub(C1, { loc: 'S1', product: 'P1', qty: 97 }, 's2')).status, 200);
  assert.equal((await sub(C1, { loc: 'S1', product: 'P1', qty: 97 }, 's2')).body.replay, true);
  assert.equal((await sub(C1, { loc: 'S1', product: 'P2', lot: 'L1', qty: 20 }, 's3')).status, 200);
  const x = await sub(C1, { loc: 'S2', product: 'P3', qty: 4 }, 's4'); assert.equal(x.body.unexpected, true, 'item nobody expected here');
  assert.equal((await call('POST', `/wms/v1/counts/${C1}/close`, 'wh')).body.code, 'WMS_UNCOUNTED');
  assert.equal((await sub(C1, { loc: 'S2', product: 'P1', qty: 40 }, 's5')).status, 200);
});
test('close then review: approver sees variances; warehouse cannot post; recount reopens a line', async () => {
  assert.equal((await call('POST', `/wms/v1/counts/${C1}/close`, 'wh')).status, 200);
  assert.equal((await sub(C1, { loc: 'S2', product: 'P1', qty: 1 }, 's6')).body.code, 'WMS_COUNT_STATE');
  const rv = (await call('GET', '/wms/v1/counts/' + C1, 'admin')).body; const l = rv.lines.find((x) => x.product === 'P1' && x.loc === 'S1'); assert.equal(l.variance, -3);
  assert.equal((await call('GET', '/wms/v1/counts/' + C1, 'wh')).body.lines.every((x) => x.expected === null), true, 'warehouse still blind in review');
  assert.equal((await call('POST', `/wms/v1/counts/${C1}/post`, 'wh', { reason: 'ok' }, 'p0')).status, 403);
  assert.equal((await call('POST', `/wms/v1/counts/${C1}/recount`, 'wh', { lines: [l.id] })).status, 403);
  const rc = await call('POST', `/wms/v1/counts/${C1}/recount`, 'admin', { lines: [l.id] }); assert.equal(rc.body.recount_lines, 1);
  assert.equal((await sub(C1, { loc: 'S1', product: 'P1', qty: 98 }, 's7')).status, 200);
  assert.equal((await call('POST', `/wms/v1/counts/${C1}/close`, 'wh')).status, 200);
});
test('post: reason needed, adjusts by the difference, idempotent, stock correct, cannot post twice', async () => {
  assert.equal((await call('POST', `/wms/v1/counts/${C1}/post`, 'admin', { reason: '' }, 'p1')).body.code, 'WMS_REASON_REQUIRED');
  assert.equal((await call('POST', `/wms/v1/counts/${C1}/post`, 'admin', { reason: 'cycle count' })).status, 400, 'key');
  const p = await call('POST', `/wms/v1/counts/${C1}/post`, 'admin', { reason: 'Monthly cycle count' }, 'p2'); assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.adjusted, 2, 'P1 in S1 (-2) and the unexpected P3 in S2 (+4)'); assert.equal(p.body.value, -2 * 5 + 4 * 2);
  assert.equal(await onHand('P1', 'S1'), 98); assert.equal(await onHand('P3', 'S2'), 4); assert.equal(await onHand('P1', 'S2'), 40);
  assert.equal((await call('POST', `/wms/v1/counts/${C1}/post`, 'admin', { reason: 'Monthly cycle count' }, 'p2')).body.replay, true); assert.equal(await onHand('P1', 'S1'), 98);
  assert.equal((await call('POST', `/wms/v1/counts/${C1}/post`, 'admin', { reason: 'again' }, 'p3')).body.code, 'WMS_COUNT_STATE');
  const m = (await sql(`select data->>'type' t, data->>'ref' r from records where coll='moves' and data->>'ref' like 'CNT-%'`)).rows; assert.ok(m.length === 2 && m.every((x) => x.t === 'adjust'));
  assert.equal((await cnt({ locs: ['S1'] }, 'c5')).status, 200, 'bin free for a new count after posting');
});
test('cancel a count; list by status', async () => {
  const open = (await call('GET', '/wms/v1/counts?status=open', 'wh')).body; assert.equal(open.length, 1);
  assert.equal((await call('POST', `/wms/v1/counts/${open[0].id}/cancel`, 'wh')).status, 403);
  assert.equal((await call('POST', `/wms/v1/counts/${open[0].id}/cancel`, 'admin')).body.status, 'cancelled');
  assert.equal((await call('GET', '/wms/v1/counts?status=posted', 'wh')).body.length, 1);
});
test('count of a non-blind count shows expected; empty shelf counted as 0 removes stock', async () => {
  const r = await cnt({ locs: ['S3'], blind: false }, 'c6'); const g = (await call('GET', '/wms/v1/counts/' + r.body.id, 'wh')).body; assert.equal(g.lines[0].expected, 10);
  await sub(r.body.id, { loc: 'S3', product: 'P3', qty: 0 }, 's8'); await call('POST', `/wms/v1/counts/${r.body.id}/close`, 'wh');
  assert.equal((await call('POST', `/wms/v1/counts/${r.body.id}/post`, 'admin', { reason: 'shelf was empty' }, 'p4')).body.adjusted, 1); assert.equal(await onHand('P3', 'S3'), 0);
});

test('returns: restock goes to receiving, quarantine and damaged to their bins; validation', async () => {
  await mkdo('D1', [{ p: 'P1', q: 10 }], 1, 'delivered'); await mkdo('D2', [{ p: 'P1', q: 10 }], 2, 'draft');
  const rr = (b, k) => call('POST', '/wms/v1/returns/receive', 'wh', b, k);
  assert.equal((await rr({ product: 'P1', qty: 2, reason: 'wrong size', disposition: 'restock' })).status, 400, 'key');
  assert.equal((await rr({ product: 'P1', qty: 0, reason: 'x y z', disposition: 'restock' }, 'r0')).body.code, 'WMS_BAD_QTY');
  assert.equal((await rr({ product: 'P1', qty: 1, reason: '', disposition: 'restock' }, 'r1')).body.code, 'WMS_REASON_REQUIRED');
  assert.equal((await rr({ product: 'P1', qty: 1, reason: 'abc', disposition: 'shelf' }, 'r2')).body.code, 'WMS_BAD_TARGET');
  assert.equal((await rr({ do: 'D2', product: 'P1', qty: 1, reason: 'abc', disposition: 'restock' }, 'r3')).body.code, 'WMS_DO_STATE');
  assert.equal((await rr({ do: 'D1', product: 'P3', qty: 1, reason: 'abc', disposition: 'restock' }, 'r4')).body.code, 'WMS_NOT_FOUND');
  const a = await rr({ do: 'D1', product: 'P1', qty: 6, reason: 'customer changed mind', disposition: 'restock' }, 'r5'); assert.equal(a.status, 200, JSON.stringify(a.body)); assert.equal(a.body.loc, 'RB'); assert.equal(await onHand('P1', 'RB'), 6);
  assert.equal((await rr({ do: 'D1', product: 'P1', qty: 6, reason: 'customer changed mind', disposition: 'restock' }, 'r5')).body.replay, true); assert.equal(await onHand('P1', 'RB'), 6);
  assert.equal((await rr({ do: 'D1', product: 'P1', qty: 5, reason: 'more', disposition: 'restock' }, 'r6')).body.code, 'WMS_OVER_RETURN');
  assert.equal((await rr({ do: 'D1', product: 'P1', qty: 2, reason: 'cracked', disposition: 'damaged' }, 'r7')).body.loc, 'DM'); assert.equal(await onHand('P1', 'DM'), 2);
  assert.equal((await rr({ do: 'D1', product: 'P1', qty: 2, reason: 'suspect', disposition: 'quarantine' }, 'r8')).body.loc, 'QZ');
  assert.equal((await call('GET', '/wms/v1/returns', 'wh')).body.length, 3);
  assert.equal((await call('GET', '/wms/v1/available/P1', 'wh')).body.available, 138 - 0, 'returned and damaged stock does not count as sellable');
});
test('quality: hold moves bin stock to quarantine; held stock refused; release, scrap and supplier return', async () => {
  const h = (b, k, who = 'wh') => call('POST', '/wms/v1/quality/hold', who, b, k), d = (b, k, who = 'wh') => call('POST', '/wms/v1/quality/decide', who, b, k);
  assert.equal((await h({ product: 'P2', lot: 'L1', from: 'S1', qty: 5, reason: '' }, 'h0')).body.code, 'WMS_REASON_REQUIRED');
  assert.equal((await h({ product: 'P2', lot: 'L1', from: 'S1', qty: 25, reason: 'cold chain broken' }, 'h1')).body.code, 'WMS_NEGATIVE');
  const r = await h({ product: 'P2', lot: 'L1', from: 'S1', qty: 8, reason: 'cold chain broken' }, 'h2'); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await onHand('P2', 'S1'), 12); assert.equal(await onHand('P2', 'QZ', 'L1'), 8); assert.equal((await call('GET', '/wms/v1/available/P2', 'wh')).body.available, 12, 'quarantine is not sellable');
  assert.equal((await call('GET', '/wms/v1/quality/held', 'wh')).body.find((x) => x.product === 'P2').qty, 8);
  await mkdo('Q1', [{ p: 'P2', q: 10 }], 5); assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'Q1' }, 'q1')).status, 200);
  assert.equal((await h({ product: 'P2', lot: 'L1', from: 'S1', qty: 5, reason: 'more doubts' }, 'h3')).body.code, 'WMS_HELD', 'order holds 10 of the 12');
  assert.equal((await d({ product: 'P2', lot: 'L1', qty: 3, decision: 'release', to: 'QZ' }, 'd0')).body.code, 'WMS_BAD_TARGET');
  assert.equal((await d({ product: 'P2', lot: 'L1', qty: 3, decision: 'release', to: 'S2' }, 'd1')).status, 200); assert.equal(await onHand('P2', 'S2', 'L1'), 3);
  assert.equal((await d({ product: 'P2', lot: 'L1', qty: 2, decision: 'scrap', reason: 'expired' }, 'd2', 'wh')).status, 403, 'scrap needs a manager');
  assert.equal((await d({ product: 'P2', lot: 'L1', qty: 2, decision: 'scrap', reason: '' }, 'd3', 'admin')).body.code, 'WMS_REASON_REQUIRED');
  const s = await d({ product: 'P2', lot: 'L1', qty: 2, decision: 'scrap', reason: 'expired' }, 'd4', 'admin'); assert.equal(s.body.value, 20);
  const sup = await d({ product: 'P2', lot: 'L1', qty: 3, decision: 'supplier', reason: 'faulty batch' }, 'd5', 'admin'); assert.equal(sup.status, 200); assert.equal(await onHand('P2', 'QZ', 'L1'), 0);
  assert.equal((await d({ product: 'P2', lot: 'L1', qty: 1, decision: 'release', to: 'S2' }, 'd6')).body.code, 'WMS_NEGATIVE', 'nothing left in quarantine');
  const t = (await sql(`select data->>'type' t from records where coll='moves' and data->>'ref' like 'QD-%' order by data->>'t'`)).rows.map((x) => x.t); assert.ok(t.includes('adjust') && t.includes('vreturn'));
});
test('browser roles denied; ledger reconciles; audit written', async () => {
  for (const fn of ['wms_count_post', 'wms_count_create', 'wms_return_receive', 'wms_quality_hold', 'wms_quality_decide']) {
    const r = (await sql(`select has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') b from pg_proc p where p.proname=$1`, [fn])).rows[0]; assert.deepEqual(r, { a: false, b: false }, fn); }
  assert.equal((await call('GET', '/wms/v1/stock/reconcile', 'admin')).body.ok, true);
  const au = (await sql(`select distinct action from wms_audit where action in ('count_create','count_post','count_cancel','return','quality_hold','quality_decide')`)).rows; assert.equal(au.length, 6);
});
test.after(async () => { srv.close(); await pool.end(); });
