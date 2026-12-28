// Run: node --test test/projects.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_prj?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_prj' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', whs: '00000000-0000-0000-0000-0000000000b1', sales: '00000000-0000-0000-0000-0000000000c1', acct: '00000000-0000-0000-0000-0000000000f1', b2: '00000000-0000-0000-0000-0000000000e1' };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'a','Admin','admin','ALL',true,'MAIN'),($2,'m','Mgr','manager','B1',true,'MAIN'),($3,'w','Whs','warehouse','B1',true,'MAIN'),($4,'s','Sales','sales','B1',true,'MAIN'),($5,'ac','Acct','accounts','ALL',true,'MAIN'),($6,'e','B2','sales','B2',true,'MAIN')`, [ID.admin, ID.mgr, ID.whs, ID.sales, ID.acct, ID.b2]);
const rec = (coll, id, data) => sql('insert into records(coll,id,data,u) values ($1,$2,$3,1)', [coll, id, JSON.stringify(data)]);
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length));
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => { let b = d; try { b = JSON.parse(d); } catch {} res({ status: r.statusCode, body: b }); }); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
test.after(async () => { srv.close(); await pool.end(); });
await rec('branches', 'B1', { name: 'Main', code: 'MAIN', kind: 'shop' }); await rec('branches', 'B2', { name: 'Shop 2', code: 'S2', kind: 'shop' });
await rec('partners', 'C1', { name: 'Client Co', type: 'customer' }); await rec('partners', 'V1', { name: 'Vendor', type: 'vendor' });
const PJ = '/erp/v1/projects';
const mk = (who = 'mgr', o = {}) => call('POST', PJ, who, { branch: 'B1', name: 'Shop fit-out', custId: 'C1', owner: ID.mgr, start: '2026-12-01', due: '2027-01-31', budget: 1000, rate: 10, ...o });
let p, t1, t2;
test('create: number, owner and client checks, validation, roles, branch', async () => {
  const r = await mk(); assert.equal(r.status, 201); p = r.body.project; assert.match(p.no, /^PRJ-MAIN-S-?\d{4}$/); assert.equal(p.status, 'planning'); assert.equal(p.ownerName, 'Mgr');
  assert.equal((await mk('mgr', { name: '' })).status, 422); assert.equal((await mk('mgr', { due: '2026-11-01' })).status, 422); assert.equal((await mk('mgr', { budget: -1 })).status, 422); assert.equal((await mk('mgr', { custId: 'V1' })).status, 422); assert.equal((await mk('mgr', { custId: 'ZZ' })).status, 422);
  assert.equal((await mk('mgr', { owner: '00000000-0000-0000-0000-000000000999' })).status, 422);
  assert.equal((await mk('sales')).status, 403); assert.equal((await mk('mgr', { branch: 'B2' })).status, 403);
  assert.equal((await call('GET', PJ, 'sales')).status, 200); assert.equal((await call('GET', PJ, 'whs')).status, 403); assert.equal((await call('GET', PJ, 'b2')).body.rows.length, 0);
});
test('tasks: only on open projects, validation, owner or manager updates, finished tasks are final', async () => {
  const add = (o = {}) => call('POST', PJ + '/' + p.id + '/tasks', 'mgr', { title: 'Paint walls', start: '2026-12-02', due: '2026-12-20', owner: ID.sales, ...o });
  assert.equal((await call('POST', PJ + '/' + p.id + '/status', 'mgr', { status: 'active' })).status, 200);
  const a = await add(); assert.equal(a.status, 201); t1 = a.body.task; assert.match(t1.no, /^TSK-MAIN-S-?\d{4}$/); t2 = (await add({ title: 'Fit shelves', owner: ID.mgr })).body.task;
  assert.equal((await add({ title: '' })).status, 422); assert.equal((await add({ due: '2026-11-01' })).status, 422); assert.equal((await add({ priority: 'whenever' })).status, 422); assert.equal((await add({ owner: ID.whs + 'x' })).status, 422);
  assert.equal((await call('POST', PJ + '/' + p.id + '/tasks', 'sales', { title: 'x', start: '2026-12-02', due: '2026-12-03' })).status, 403);
  const s = PJ + '/tasks/' + t1.id + '/status';
  assert.equal((await call('POST', s, 'acct', { status: 'doing' })).status, 403);                                  // not theirs
  assert.equal((await call('POST', s, 'sales', { status: 'doing' })).body.task.status, 'doing'); assert.equal((await call('POST', s, 'sales', { status: 'doing' })).status, 409);
  assert.equal((await call('POST', s, 'sales', { status: 'cancelled' })).status, 403); assert.equal((await call('POST', s, 'sales', { status: 'bogus' })).status, 422);
  const dn = await call('POST', s, 'sales', { status: 'done', note: 'Finished' }); assert.equal(dn.body.task.doneOn.length, 10); assert.equal((await call('POST', s, 'mgr', { status: 'open' })).status, 409);
});
test('time and costs: validation, day limit, rate rule, over-budget warning, closed projects refuse', async () => {
  const T = PJ + '/' + p.id + '/time';
  assert.equal((await call('POST', T, 'sales', { date: '2026-12-10', hours: 0 })).status, 422); assert.equal((await call('POST', T, 'sales', { date: '2026-12-10', hours: 25 })).status, 422); assert.equal((await call('POST', T, 'sales', { date: '2099-01-01', hours: 1 })).status, 422);
  assert.equal((await call('POST', T, 'sales', { date: '2026-12-10', hours: 8, note: 'Painting' })).status, 201); assert.equal((await call('POST', T, 'sales', { date: '2026-12-10', hours: 17 })).body.code, 'PRJ_DAY_FULL');
  assert.equal((await call('POST', T, 'sales', { date: '2026-12-11', hours: 1, rate: 99 })).status, 403); assert.equal((await call('POST', T, 'mgr', { date: '2026-12-11', hours: 1, rate: 20 })).body.time.rate, 20);
  assert.equal((await call('POST', T, 'whs', { date: '2026-12-11', hours: 1 })).status, 403);
  const C = PJ + '/' + p.id + '/costs';
  assert.equal((await call('POST', C, 'mgr', { amount: 0, desc: 'x' })).status, 422); assert.equal((await call('POST', C, 'mgr', { amount: 5, desc: '' })).status, 422); assert.equal((await call('POST', C, 'sales', { amount: 5, desc: 'x' })).status, 403);
  const c = await call('POST', C, 'mgr', { amount: 950, desc: 'Paint and tiles' }); assert.equal(c.status, 201); assert.equal(c.body.overBudget, true); assert.equal(c.body.health, 'over budget');
});
test('status: invalid moves refused, open tasks block done, cancel closes open tasks, closed is final', async () => {
  const S = PJ + '/' + p.id + '/status';
  assert.equal((await call('POST', S, 'mgr', { status: 'planning' })).status, 409); assert.equal((await call('POST', S, 'mgr', { status: 'nonsense' })).status, 409); assert.equal((await call('POST', S, 'sales', { status: 'done' })).status, 403);
  const d = await call('POST', S, 'mgr', { status: 'done' }); assert.equal(d.status, 409); assert.equal(d.body.code, 'PRJ_OPEN_TASKS'); assert.match(d.body.error || d.body.message || JSON.stringify(d.body), /Fit shelves/);
  const q2 = (await mk('mgr', { name: 'Second' })).body.project; await call('POST', PJ + '/' + q2.id + '/status', 'mgr', { status: 'active' });
  const tk = (await call('POST', PJ + '/' + q2.id + '/tasks', 'mgr', { title: 'Open one', start: '2026-12-02', due: '2026-12-03' })).body.task;
  assert.equal((await call('POST', PJ + '/' + q2.id + '/status', 'mgr', { status: 'cancelled' })).status, 200);
  assert.equal((await sql(`select data->>'status' s from records where coll='tasks' and id=$1`, [tk.id])).rows[0].s, 'cancelled');
  assert.equal((await call('POST', PJ + '/' + q2.id + '/status', 'mgr', { status: 'active' })).status, 409); assert.equal((await call('POST', PJ + '/' + q2.id, 'mgr', { name: 'X' })).status, 409);
  assert.equal((await call('POST', PJ + '/' + q2.id + '/time', 'mgr', { date: '2026-12-10', hours: 1 })).status, 409);
  await call('POST', PJ + '/tasks/' + t2.id + '/status', 'mgr', { status: 'done' }); assert.equal((await call('POST', S, 'mgr', { status: 'done' })).status, 200);
});
test('update, detail and lists', async () => {
  const q3 = (await mk('mgr', { name: 'Third' })).body.project;
  assert.equal((await call('POST', PJ + '/' + q3.id, 'mgr', { budget: 5000, due: '2027-03-01' })).body.project.budget, 5000); assert.equal((await call('POST', PJ + '/' + q3.id, 'mgr', { due: '2026-01-01' })).status, 422);
  const g = await call('GET', PJ + '/' + p.id, 'acct'); assert.equal(g.status, 200); assert.equal(g.body.stats.tasks, 2); assert.equal(g.body.stats.pct, 100); assert.equal(g.body.stats.hours, 9); assert.equal(g.body.stats.labour, 100); assert.equal(g.body.stats.other, 950); assert.equal(g.body.time.length, 2);
  assert.equal((await call('GET', PJ + '/' + p.id, 'b2')).status, 403);
  const l = await call('GET', PJ + '?status=done', 'mgr'); assert.equal(l.body.rows.length, 1); assert.equal(l.body.rows[0].health, 'closed');
  assert.equal((await call('GET', PJ + '/tasks?mine=1&open=1', 'sales')).body.rows.length, 0); assert.ok((await call('GET', PJ + '/tasks?project=' + p.id, 'mgr')).body.rows.length === 2);
});
