// Run: node --test test/wms_command.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms9?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_wms9' } });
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
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const mkdo = (id, lines, t, status = 'draft') => rec('dos', id, { no: 'DO-' + id, custId: 'C1', status, lines, picks: [], t });
await mvIns('a1', 'P1', 'S1', 100); await mvIns('a2', 'P1', 'PF', 4); await rec('moves', 'ruleSeed', { type: 'opening', p: 'P1', loc: 'S2', q: 0, t: Date.now() });
await mvIns('a3', 'P2', 'S2', 6, 'SOON'); await mvIns('a4', 'P2', 'S1', 3, 'GONE'); await rec('lots', 'T1', { p: 'P2', no: 'SOON', exp: day(10) }); await rec('lots', 'T2', { p: 'P2', no: 'GONE', exp: '2000-01-01' });
await mvIns('a5', 'P3', 'S2', 10); await mkdo('SH1', [{ p: 'P3', q: 50 }], 1);
await mvIns('a6', 'P3', 'RB', 5, '', { type: 'receipt', t: Date.now() - 3 * 864e5 });
await mvIns('a7', 'P4', 'RB', 20, '', { type: 'receipt' }); await mkdo('XD1', [{ p: 'P4', q: 20 }], 2);
await mvIns('a8', 'P1', 'S1', -20000, '', { type: 'adjust' }); await mvIns('a9', 'P1', 'S1', 20000, '', { type: 'opening' });
await mvIns('a10', 'P1', 'QZ', 2, '', { type: 'transfer', t: Date.now() - 20 * 864e5 });
const run = (who = 'wh', agent) => call('POST', '/wms/v1/agents/run', who, agent ? { agent } : {});
const fnd = async (who = 'wh', q = '?status=open') => (await call('GET', '/wms/v1/agents/findings' + q, who)).body;
const lvl = (agent, level, who = 'admin') => call('POST', '/wms/v1/agents/level', who, { agent, level });
let F;

test('first run: every assistant reports what it sees; default level is observe', async () => {
  await call('POST', '/wms/v1/replen/rules', 'wh', { product: 'P1', loc: 'PF', min: 10, max: 40 });
  assert.equal((await run('sales')).status, 403);
  const r = await run(); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.replenish.level, 'observe'); assert.equal(r.body.replenish.new, 1); assert.equal(r.body.shortage.new, 1); assert.equal(r.body.expiry.new, 2); assert.equal(r.body.putaway.new, 1);
  assert.equal(r.body.xdock.new, 1); assert.ok(r.body.count.new >= 1 && r.body.count.new <= 10); assert.equal(r.body.anomaly.new, 2, 'large adjustment and old quarantine');
  F = await fnd(); assert.equal(F[0].severity, 'high', 'high severity first'); assert.ok(F.every((f, i) => i === 0 || ['high', 'medium', 'info'].indexOf(f.severity) >= ['high', 'medium', 'info'].indexOf(F[i - 1].severity)));
  const ex = F.filter((f) => f.agent === 'expiry'); assert.ok(ex.find((f) => /has expired/.test(f.title)) && ex.find((f) => /expires/.test(f.title)));
});
test('running again does not duplicate; findings that stop applying are cleared', async () => {
  const n0 = (await fnd()).length; const r = await run(); assert.equal(Object.values(r.body).reduce((a, x) => a + x.new, 0), 0); assert.equal((await fnd()).length, n0);
  await mvIns('fix1', 'P3', 'S2', 50);   // now the order can be filled
  await run('wh', 'shortage'); assert.equal((await fnd('wh', '?status=open&agent=shortage')).length, 0); assert.equal((await fnd('wh', '?status=cleared&agent=shortage')).length, 1);
});
test('levels: only managers set them; auto only for replenish and cross-dock; observe cannot act', async () => {
  assert.equal((await lvl('expiry', 'suggest', 'wh')).status, 403);
  assert.equal((await lvl('expiry', 'auto')).body.code, 'WMS_BAD_STATUS'); assert.equal((await lvl('nope', 'suggest')).status, 400);
  assert.equal((await lvl('expiry', 'bogus')).body.code, 'WMS_BAD_STATUS');
  const f = (await fnd('wh', '?status=open&agent=expiry'))[0]; const acc = (id, k = 'ac1', who = 'wh') => call('POST', `/wms/v1/agents/findings/${id}/accept`, who, null, k);
  assert.equal((await acc(f.id)).body.code, 'WMS_AGENT_LEVEL', 'observe level'); assert.equal((await lvl('expiry', 'suggest')).status, 200);
  assert.equal((await call('POST', `/wms/v1/agents/findings/${f.id}/accept`, 'wh')).status, 400, 'key');
  const a = await acc(f.id, 'ac2'); assert.equal(a.status, 200, JSON.stringify(a.body)); assert.equal(a.body.status, 'done');
  assert.equal(await onHand('P2', 'QZ', f.detail.lot), f.detail.qty, 'the expiring lot was moved to quarantine through the quality service');
  assert.equal((await acc(f.id, 'ac3')).body.code, 'WMS_TASK_STATE');
  const ag = (await call('GET', '/wms/v1/agents', 'wh')).body; assert.equal(ag.length, 7); assert.equal(ag.find((x) => x.agent === 'expiry').level, 'suggest');
});
test('suggest level: cross-dock and count suggestions run the real services; info-only findings have nothing to accept', async () => {
  await lvl('xdock', 'suggest'); await lvl('count', 'suggest'); await lvl('shortage', 'suggest'); await run();
  const xd = (await fnd('wh', '?status=open&agent=xdock'))[0]; const r = await call('POST', `/wms/v1/agents/findings/${xd.id}/accept`, 'wh', null, 'x1'); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(+(await sql(`select coalesce(sum(qty),0) s from wms_reservation where do_id='XD1' and status='active'`)).rows[0].s, 20);
  const ct = (await fnd('wh', '?status=open&agent=count'))[0]; assert.equal((await call('POST', `/wms/v1/agents/findings/${ct.id}/accept`, 'wh', null, 'x2')).status, 200);
  assert.equal(+(await sql(`select count(*) c from wms_count where status='open'`)).rows[0].c, 1);
  const an = (await fnd('wh', '?status=open&agent=anomaly'))[0]; assert.equal((await call('POST', `/wms/v1/agents/findings/${an.id}/accept`, 'wh', null, 'x3')).body.code, 'WMS_AGENT_LEVEL');
});
test('auto level: replenishment creates its own tasks and closes its findings', async () => {
  await lvl('replenish', 'auto'); const r = await run('wh', 'replenish'); assert.equal(r.body.replenish.level, 'auto');
  const t = (await call('GET', '/wms/v1/replen/tasks?status=open', 'wh')).body; assert.equal(t.length, 1); assert.equal(t[0].qty, 36);
  const done = await fnd('wh', '?status=done&agent=replenish'); assert.equal(done.length, 1); assert.match(done[0].resolved_by, /^agent:replenish/);
  assert.equal((await sql(`select count(*)::int c from wms_audit where actor like 'agent:%' or actor='agent:replenish'`)).rows[0].c >= 1, true, 'actions by an assistant are in the audit under its own name');
  await run('wh', 'replenish'); assert.equal((await call('GET', '/wms/v1/replen/tasks?status=open', 'wh')).body.length, 1, 'no second task');
});
test('auto level: cross-dock holds receiving stock by itself', async () => {
  await mvIns('b1', 'P4', 'RB', 7, '', { type: 'receipt' }); await mkdo('XD2', [{ p: 'P4', q: 7 }], 3); await lvl('xdock', 'auto'); const r = await run('wh', 'xdock'); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(+(await sql(`select coalesce(sum(qty),0) s from wms_reservation where do_id='XD2' and status='active'`)).rows[0].s, 7);
});
test('dismiss, off, and command centre numbers', async () => {
  const an = (await fnd('wh', '?status=open&agent=anomaly'))[0]; assert.equal((await call('POST', `/wms/v1/agents/findings/${an.id}/dismiss`, 'wh', { note: 'known stock take' })).body.status, 'dismissed');
  assert.equal((await call('POST', `/wms/v1/agents/findings/${an.id}/dismiss`, 'wh', {})).body.code, 'WMS_TASK_STATE');
  await run('wh', 'anomaly'); assert.equal((await fnd('wh', '?status=open&agent=anomaly')).filter((x) => x.id === an.id).length, 0);
  await lvl('putaway', 'off'); assert.equal((await fnd('wh', '?status=open&agent=putaway')).length, 0, 'off clears its findings'); assert.equal((await run('wh', 'putaway')).body.putaway, undefined);
  const c = (await call('GET', '/wms/v1/command', 'wh')).body; assert.equal(c.open_replen_tasks, 1); assert.equal(c.open_counts, 1); assert.equal(c.orders_waiting, 3, 'SH1, XD1, XD2'); assert.equal(c.quarantine_units, 5, 'expired lot 3 + old 2');
  assert.equal(c.receiving_units, 32); assert.ok(c.stock_value > 0 && c.findings_open >= 1); assert.equal((await call('GET', '/wms/v1/command', 'sales')).status, 403);
});
test('cron route runs assistants for every branch with the secret only', async () => {
  const j = (secret) => new Promise((res) => { const rq = http.request({ port, method: 'POST', path: '/jobs/wms-agents', headers: secret ? { 'x-cron-secret': secret } : {} }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); }); rq.end(); });
  assert.equal((await j('wrong-secret-xxxxxxxxxxxxxxxxxxxxx')).status, 403); const r = await j('test-cron-secret-0123456789'); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.ok(r.body.branches.B1.replenish);
});
test('browser roles denied; ledger reconciles', async () => {
  for (const fn of ['wms_agent_run', 'wms_command', 'wms_agent_level_save', 'wms_finding_resolve']) {
    const r = (await sql(`select has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') b from pg_proc p where p.proname=$1`, [fn])).rows[0]; assert.deepEqual(r, { a: false, b: false }, fn); }
  assert.equal((await call('GET', '/wms/v1/stock/reconcile', 'admin')).body.ok, true);
});
test.after(async () => { srv.close(); await pool.end(); });
