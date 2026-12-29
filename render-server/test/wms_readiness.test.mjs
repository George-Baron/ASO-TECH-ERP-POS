// Run: node --test test/wms_readiness.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms10?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_wms10' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4' };
await sql(`insert into auth.users(id) values ($1),($2),($3)`, Object.values(ID));
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'w','Wh','warehouse','B1',true),($3,'s','Sa','sales','B1',true)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,data,u) values ($1,$2,$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' });
await rec('locations', 'RB', { name: 'RECEIVING', type: 'receiving' }); await rec('locations', 'QZ', { name: 'QUARANTINE', type: 'quarantine' });
for (const [id, n] of [['S1', 'A-01'], ['S2', 'A-02']]) await rec('locations', id, { name: n, type: 'bin' });
await rec('locations', 'PF', { name: 'PICK-01', type: 'bin', capacity: 50 });
await rec('products', 'P1', { name: 'Bolt', sku: 'B1', cost: 5 }); await rec('products', 'P2', { name: 'Milk', sku: 'M1', track: 'lot', cost: 10 }); await rec('products', 'P3', { name: 'Nut', sku: 'N1', cost: 2 }); await rec('products', 'P4', { name: 'Pipe', sku: 'PP', cost: 3 });
await rec('partners', 'C1', { name: 'Acme Ltd', type: 'customer' });
const mvIns = (id, p, loc, q, lot = '', extra = {}) => rec('moves', id, { type: 'opening', p, loc, q, lot, cost: 5, t: Date.now(), ...extra });


const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, key, branch = 'B1') => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (branch) h['x-branch'] = branch; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)); if (key) h['idempotency-key'] = key;
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const onHand = async (p, l, lot) => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2 and ($3::text is null or coalesce(data->>'lot','')=$3)`, [p, l, lot ?? null])).rows[0].s);
const dos = async (id) => (await sql(`select data from records where coll='dos' and id=$1`, [id])).rows[0].data;

const mkdo = (id, lines, t, status = 'draft') => rec('dos', id, { no: 'DO-' + id, custId: 'C1', status, lines, picks: [], t });
const ms = async (fn) => { const t0 = performance.now(); const r = await fn(); return [r, Math.round(performance.now() - t0)]; };
const timings = {};

test('30 people take 1 unit each from a bin holding 10: exactly 10 succeed, none goes negative', async () => {
  await mvIns('c1', 'P1', 'S1', 10);
  const rs = await Promise.allSettled(Array.from({ length: 30 }, () => sql(`select wms_post_move(null,'u','admin','B1','P1','S1',-1,'adjust','race',5,'',false)`)));
  const ok = rs.filter((r) => r.status === 'fulfilled').length; assert.equal(ok, 10); assert.ok(rs.filter((r) => r.status === 'rejected').every((r) => /WMS_NEGATIVE/.test(r.reason.message)));
  assert.equal(await onHand('P1', 'S1'), 0);
});
test('10 orders race for 25 units, 4 each: exactly 6 are reserved, never more than is free', async () => {
  await mvIns('c2', 'P3', 'S2', 25); for (let i = 0; i < 10; i++) await mkdo('R' + i, [{ p: 'P3', q: 4 }], i);
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'R' + i }, 'race' + i)));
  const okN = rs.filter((r) => r.status === 200).length; assert.equal(okN, 6, JSON.stringify(rs.map((r) => r.body.code || 'ok'))); assert.ok(rs.filter((r) => r.status !== 200).every((r) => r.body.code === 'WMS_SHORT'));
  assert.equal(+(await sql(`select sum(qty) s from wms_reservation where status='active'`)).rows[0].s, 24);
});
test('the same request sent 15 times at once is applied once and never crashes', async () => {
  const b = { product: 'P4', qty: 3, reason: 'wrong colour', disposition: 'restock' };
  const rs = await Promise.all(Array.from({ length: 15 }, () => call('POST', '/wms/v1/returns/receive', 'wh', b, 'same-key-1')));
  assert.ok(rs.every((r) => r.status === 200 || (r.status === 409 && r.body.code === 'WMS_IN_PROGRESS')), JSON.stringify(rs.map((r) => r.status + (r.body.code || ''))));
  assert.equal(await onHand('P4', 'RB'), 3, 'received once'); assert.equal((await call('POST', '/wms/v1/returns/receive', 'wh', b, 'same-key-1')).body.replay, true);
});
test('replenishment generated six times at once creates one set of tasks', async () => {
  await mvIns('c3', 'P2', 'S1', 100); await mvIns('c4', 'P2', 'PF', 2); await call('POST', '/wms/v1/replen/rules', 'wh', { product: 'P2', loc: 'PF', min: 10, max: 30 });
  const rs = await Promise.all(Array.from({ length: 6 }, () => call('POST', '/wms/v1/replen/generate', 'wh')));
  assert.ok(rs.every((r) => r.status === 200)); assert.equal(rs.reduce((a, r) => a + r.body.created, 0), 1);
  assert.equal(+(await sql(`select sum(qty) s from wms_repl_task where status='open'`)).rows[0].s, 28);
});
test('a failure half way rolls everything back: count post, and replenishment into a full bin', async () => {
  await rec('locations', 'CB', { name: 'COUNT-BIN', type: 'bin' }); await mvIns('d1', 'P1', 'CB', 10); await mvIns('d2', 'P3', 'CB', 10);
  const c = (await call('POST', '/wms/v1/counts', 'wh', { locs: ['CB'] }, 'cnt1')).body;
  await call('POST', `/wms/v1/counts/${c.id}/submit`, 'wh', { loc: 'CB', product: 'P1', qty: 15 }, 'f1'); await call('POST', `/wms/v1/counts/${c.id}/submit`, 'wh', { loc: 'CB', product: 'P3', qty: 0 }, 'f2');
  await call('POST', `/wms/v1/counts/${c.id}/close`, 'wh'); await mvIns('d3', 'P3', 'CB', -10, '', { type: 'sale' });   // someone sold it all after the snapshot
  const bad = await call('POST', `/wms/v1/counts/${c.id}/post`, 'admin', { reason: 'cycle count' }, 'pk1'); assert.equal(bad.status, 409, JSON.stringify(bad.body)); assert.equal(bad.body.code, 'WMS_NEGATIVE');
  assert.equal(await onHand('P1', 'CB'), 10, 'the first line was not left half posted'); assert.equal((await sql(`select status from wms_count where id=$1`, [c.id])).rows[0].status, 'review');
  assert.equal((await call('POST', `/wms/v1/counts/${c.id}/post`, 'admin', { reason: 'cycle count' }, 'pk1')).body.code, 'WMS_NEGATIVE', 'the same key is not stuck "in progress" after a failure');
  // replenishment into a bin that has no room
  await rec('locations', 'FULL', { name: 'FULL-BIN', type: 'bin', capacity: 20 }); await mvIns('d4', 'P1', 'FULL', 19); await mvIns('d5', 'P1', 'S2', 30);
  await sql(`insert into wms_repl_rule(id,branch_id,product,loc,min_qty,max_qty) values ('RRX','B1','P1','FULL',1,20)`); await sql(`insert into wms_repl_task(id,no,branch_id,rule_id,product,from_loc,to_loc,qty) values ('TX','RPL-X','B1','RRX','P1','S2','FULL',5)`);
  const r = await call('POST', '/wms/v1/replen/confirm', 'wh', { task: 'TX', from: 'S2', to: 'FULL', qty: 5 }, 'rc1'); assert.ok(r.status >= 400, JSON.stringify(r.body));
  assert.equal(await onHand('P1', 'S2'), 30, 'nothing was taken from the source'); assert.equal((await sql(`select status from wms_repl_task where id='TX'`)).rows[0].status, 'open');
});
test('the server survives every database connection being killed', async () => {
  await call('GET', '/wms/v1/command', 'wh');
  await sql(`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`).catch(() => {});
  let good = 0; for (let i = 0; i < 4; i++) { const r = await call('GET', '/wms/v1/command', 'wh').catch(() => ({ status: 0 })); if (r.status === 200) good++; }
  assert.ok(good >= 3, 'only ' + good + ' of 4 requests worked after the connections were killed'); assert.equal((await call('GET', '/wms/v1/health')).status, 200);
});
test('every route refuses a caller with no sign-in; admin-only routes refuse a sales user', async () => {
  const routes = [['GET', '/me'], ['GET', '/flags'], ['POST', '/flags/ledger'], ['GET', '/command'], ['GET', '/ops/status'], ['GET', '/agents'], ['POST', '/agents/run'], ['POST', '/agents/level'], ['GET', '/agents/findings'], ['POST', '/agents/findings/x/accept'],
    ['GET', '/counts'], ['POST', '/counts'], ['POST', '/counts/x/post'], ['POST', '/returns/receive'], ['GET', '/returns'], ['POST', '/quality/hold'], ['POST', '/quality/decide'], ['GET', '/quality/held'], ['GET', '/xdock/plan'], ['POST', '/xdock/apply'],
    ['GET', '/replen/rules'], ['POST', '/replen/generate'], ['GET', '/replen/tasks'], ['POST', '/replen/confirm'], ['GET', '/stock/reconcile'], ['GET', '/locations'], ['POST', '/locations'], ['GET', '/picking/orders'], ['POST', '/picking/reserve'], ['POST', '/picking/confirm'],
    ['POST', '/packing/add'], ['POST', '/shipments'], ['POST', '/delivery/pod'], ['GET', '/asn'], ['POST', '/asn'], ['POST', '/inbound/receive'], ['POST', '/inbound/putaway'], ['POST', '/scan/resolve'], ['POST', '/batch']];
  const bad = []; for (const [m, p] of routes) { const r = await call(m, '/wms/v1' + p, null, m === 'POST' ? {} : undefined, 'k', null); if (r.status !== 401) bad.push(m + ' ' + p + ' -> ' + r.status); }
  assert.deepEqual(bad, [], 'routes that answered without a sign-in');
  for (const [m, p] of [['GET', '/ops/status'], ['POST', '/agents/level'], ['POST', '/counts/x/post'], ['POST', '/counts/x/cancel'], ['POST', '/flags/ledger']]) { const r = await call(m, '/wms/v1' + p, 'sales', m === 'POST' ? {} : undefined, 'k'); assert.equal(r.status, 403, m + ' ' + p); }
  assert.equal((await call('GET', '/wms/v1/nothing-here', 'wh')).status, 404);
});
test('bad input: broken JSON, huge body, wrong types are refused politely', async () => {
  const raw = (body) => new Promise((res) => { const rq = http.request({ port, method: 'POST', agent: false, path: '/wms/v1/returns/receive', headers: { 'content-type': 'application/json', authorization: 'Bearer tok-wh-' + '-'.repeat(19), 'idempotency-key': 'raw' + Math.random(), 'x-branch': 'B1' } }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d })); }); rq.on('error', (e) => res({ status: 0, body: String(e.message) })); rq.write(body); rq.end(); });
  { const j = await raw('{not json'); assert.equal(j.status, 400, j.body); } const big = await raw(JSON.stringify({ reason: 'x'.repeat(2e6) })); assert.ok(big.status === 400 || big.status === 413 || big.status === 0, 'huge body: ' + big.status);
  { const w = await raw(JSON.stringify({ product: 5, qty: 'lots', reason: 1, disposition: [] })); assert.equal(w.status, 400, w.body); } assert.equal((await call('GET', '/wms/v1/health')).status, 200, 'still up');
  const sqlish = await call('POST', '/wms/v1/returns/receive', 'wh', { product: "P1'; drop table records; --", qty: 1, reason: 'abc', disposition: 'restock' }, 'inj1'); assert.ok(sqlish.status >= 400); assert.ok(+(await sql(`select count(*) c from records`)).rows[0].c > 0);
});
test('a deactivated user is refused at once', async () => {
  await sql(`update profiles set active=false where id=$1`, [ID.sales]); const r = await call('GET', '/wms/v1/command', 'sales'); assert.ok(r.status === 401 || r.status === 403, String(r.status)); await sql(`update profiles set active=true where id=$1`, [ID.sales]);
});
test('volume: 40,000 ledger rows - the main screens stay quick', async () => {
  for (let i = 1; i <= 300; i++) await rec('products', 'V' + i, { name: 'Vol ' + i, sku: 'V' + i, cost: 2 });
  await sql(`insert into records(coll,id,data,u,branch_id) select 'moves','vm'||g, jsonb_build_object('type','opening','p','V'||(1+g%300),'loc',(array['S1','S2','PF'])[1+g%3],'q',1+g%7,'cost',2,'lot','','t',(extract(epoch from now())*1000)::bigint,'branchId','B1'), 1, 'B1' from generate_series(1,40000) g`);
  const lines = Array.from({ length: 20 }, (_, i) => ({ p: 'V' + (i + 1), q: 2 })); await mkdo('BIG', lines, 99);
  const steps = { availability: () => call('GET', '/wms/v1/available/V5', 'wh'), command: () => call('GET', '/wms/v1/command', 'wh'), reconcile: () => call('GET', '/wms/v1/stock/reconcile', 'admin'), reserve20: () => call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'BIG' }, 'big1'), agents: () => call('POST', '/wms/v1/agents/run', 'wh', {}), ops: () => call('GET', '/wms/v1/ops/status', 'admin') };
  for (const [k, fn] of Object.entries(steps)) { const [r, t] = await ms(fn); timings[k] = t; assert.equal(r.status, 200, k + ' ' + JSON.stringify(r.body)); assert.ok(t < 5000, k + ' took ' + t + ' ms'); }
  const [, pt] = await ms(() => Promise.all(Array.from({ length: 20 }, () => call('GET', '/wms/v1/available/V9', 'wh')))); timings.twenty_parallel_availability = pt; assert.ok(pt < 8000, '20 parallel took ' + pt);
  console.log('# timings (ms) at 40,000 ledger rows: ' + JSON.stringify(timings));
});
test('operations status: healthy when clean, names the problem when a request is stuck', async () => {
  await sql(`delete from wms_idempotency where result is null`);
  const a = (await call('GET', '/wms/v1/ops/status', 'admin')).body; assert.equal(a.ledger_ok, true); assert.equal(a.schema_version, 23); assert.ok(a.flags.length >= 6);
  await sql(`insert into wms_idempotency(key, scope, created_at) values ('stuck:1','x', now() - interval '10 minutes')`);
  const b = (await call('GET', '/wms/v1/ops/status', 'admin')).body; assert.equal(b.healthy, false); assert.ok(b.problems.some((x) => /stuck/.test(x))); await sql(`delete from wms_idempotency where key='stuck:1'`);
  assert.equal((await call('GET', '/wms/v1/ops/status', 'wh')).status, 403);
});
test.after(async () => { srv.close(); await pool.end(); });
