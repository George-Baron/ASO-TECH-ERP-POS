// Run: node --test test/identity.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_idn?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_idn' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', cash: '00000000-0000-0000-0000-0000000000c1', mgr: '00000000-0000-0000-0000-0000000000a2', other: '00000000-0000-0000-0000-0000000000d1' };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into erp_company(id,name) values ('CO2','Second')`);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'admin','Admin','admin','ALL',true,'MAIN'),($2,'cash','Cash','sales','B1',true,'MAIN'),($3,'mgr','Mgr','manager','B1',true,'MAIN'),($4,'oth','Oth','admin','ALL',true,'CO2')`, [ID.admin, ID.cash, ID.mgr, ID.other]);
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length));
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => { let b = d; try { b = JSON.parse(d); } catch {} res({ status: r.statusCode, body: b }); }); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
test.after(async () => { srv.close(); await pool.end(); });
const fail = (u) => call('POST', '/erp/v1/auth/failed', null, { username: u });

test('successful sign-ins are recorded; each user sees their own history', async () => {
  assert.equal((await call('POST', '/erp/v1/auth/success', 'cash')).status, 200);
  const h = (await call('GET', '/erp/v1/auth/history', 'cash')).body.rows; assert.equal(h.length, 1); assert.equal(h[0].kind, 'success');
  assert.equal((await call('GET', '/erp/v1/auth/history', 'mgr')).body.rows.length, 0);
  assert.equal((await call('GET', '/erp/v1/auth/history?all=1', 'cash')).status, 403);
  assert.ok((await call('GET', '/erp/v1/auth/history?all=1', 'admin')).body.rows.some((r) => r.kind === 'success'));
});
test('reported failures never reveal whether a username exists', async () => {
  const a = await fail('cash'), b = await fail('nobody-here'); assert.deepEqual(a.body, b.body); assert.equal(a.status, 200);
});
test('five failures lock the account; the lock refuses every /erp call until it ends or an administrator unlocks', async () => {
  for (let i = 0; i < 4; i++) await fail('cash');          // total 5 with the one above
  const r = await call('GET', '/erp/v1/me', 'cash'); assert.equal(r.status, 423); assert.equal(r.body.code, 'ERP_LOCKED');
  assert.equal((await call('GET', '/erp/v1/me', 'mgr')).status, 200);                  // others unaffected
  const l = (await call('GET', '/erp/v1/auth/locks', 'admin')).body.rows; assert.ok(l.some((x) => x.username === 'cash'));
  assert.equal((await call('POST', '/erp/v1/auth/unlock', 'mgr', { user_id: ID.cash })).status, 403);
  assert.equal((await call('POST', '/erp/v1/auth/unlock', 'other', { user_id: ID.cash })).status, 404);   // other company
  assert.equal((await call('POST', '/erp/v1/auth/unlock', 'admin', { user_id: ID.cash })).status, 200);
  assert.equal((await call('GET', '/erp/v1/me', 'cash')).status, 200);
});
test('the lock expires by itself', async () => {
  await call('POST', '/erp/v1/auth/lock', 'admin', { user_id: ID.mgr, minutes: 30, reason: 'test' });
  assert.equal((await call('GET', '/erp/v1/me', 'mgr')).status, 423);
  await sql(`update erp_user_lock set locked_until = now() - interval '1 second'`);
  assert.equal((await call('GET', '/erp/v1/me', 'mgr')).status, 200);
});
test('failures before a successful sign-in do not count toward a lock', async () => {
  for (let i = 0; i < 3; i++) await fail('mgr');
  await call('POST', '/erp/v1/auth/success', 'mgr');
  for (let i = 0; i < 3; i++) await fail('mgr');
  assert.equal((await call('GET', '/erp/v1/me', 'mgr')).status, 200);
});
test('an administrator cannot lock themselves; locking and unlocking are audited', async () => {
  assert.equal((await call('POST', '/erp/v1/auth/lock', 'admin', { user_id: ID.admin })).status, 422);
  const a = (await sql(`select action from erp_audit where module = 'identity'`)).rows.map((r) => r.action);
  for (const k of ['lock', 'unlock', 'auto_lock']) assert.ok(a.includes(k), k);
});
test('the failed-sign-in endpoint is rate limited per address', async () => {
  let last; for (let i = 0; i < 25; i++) last = await fail('nobody-here'); assert.equal(last.status, 429);
});
test('the lock also stops the warehouse, manufacturing and report gateways', async () => {
  await call('POST', '/erp/v1/auth/lock', 'admin', { user_id: ID.cash, minutes: 30 });
  for (const path of ['/wms/v1/me', '/mfg/v1/me', '/report/v1/catalog']) {
    const r = await call('GET', path, 'cash'); assert.equal(r.status, 423, path + ' ' + JSON.stringify(r.body));
  }
  await call('POST', '/erp/v1/auth/unlock', 'admin', { user_id: ID.cash });
  assert.notEqual((await call('GET', '/report/v1/catalog', 'cash')).status, 423);
});
