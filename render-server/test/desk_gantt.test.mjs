// Run: node --test test/desk_gantt.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_desk2?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_desk2' } });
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
await rec('partners', 'C1', { name: 'Client Co', type: 'customer', email: 'client@example.com' }); await rec('partners', 'V1', { name: 'Vendor', type: 'vendor' }); await rec('_settings', 'main', { taxRate: 10 });
const T = '/erp/v1/helpdesk/tickets';
const mk = (who = 'sales', o = {}) => call('POST', T, who, { branch: 'B1', title: 'Wrong item delivered', custId: 'C1', ref: 'DO-1', priority: 'normal', asg: ID.sales, ...o });
const PJ = '/erp/v1/projects';
test('ticket email: queued, noted on the ticket, needs a message and an address, roles', async () => {
  const t = (await mk()).body.ticket, em = (who, o, id = t.id) => call('POST', T + '/' + id + '/email', who, o);
  assert.equal((await em('acct', { message: 'Hi' })).status, 403); assert.equal((await em('sales', { message: '' })).status, 422); assert.equal((await em('sales', { message: 'Hi' }, 'nope')).status, 404);
  const ok = await em('sales', { message: 'We are sending the right item tomorrow.' }); assert.equal(ok.status, 200); assert.equal(ok.body.to, 'client@example.com'); assert.match(ok.body.ticket.notes.at(-1).txt, /Emailed client@example.com/);
  const m = (await sql(`select * from erp_outbox where ref = $1`, ['ticket:' + t.no])).rows; assert.equal(m.length, 1); assert.match(m[0].body, /right item tomorrow/); assert.match(m[0].subject, new RegExp(t.no));
  const noCust = (await mk('sales', { custId: '' })).body.ticket; assert.equal((await em('sales', { message: 'Hi' }, noCust.id)).status, 422); assert.equal((await em('sales', { message: 'Hi', to: 'who@example.com' }, noCust.id)).status, 200);
  assert.equal((await em('sales', { message: 'Hi', to: 'bad' }, noCust.id)).status, 422);
});
test('project timeline: positions, late flag, empty project', async () => {
  const p = (await call('POST', PJ, 'mgr', { branch: 'B1', name: 'Fit-out', custId: 'C1', owner: ID.mgr, start: '2026-12-01', due: '2027-01-31', budget: 1000, rate: 10 })).body.project;
  assert.equal((await call('GET', PJ + '/' + p.id + '/gantt', 'mgr')).body.rows.length, 0);
  const add = (o) => call('POST', PJ + '/' + p.id + '/tasks', 'mgr', { owner: ID.sales, ...o });
  await add({ title: 'Paint', start: '2026-12-02', due: '2026-12-10' }); await add({ title: 'Shelves', start: '2026-12-08', due: '2026-12-20' });
  const g = (await call('GET', PJ + '/' + p.id + '/gantt', 'mgr')).body; assert.equal(g.from, '2026-12-02'); assert.equal(g.to, '2026-12-20'); assert.equal(g.days, 19);
  const a = g.rows.find((r) => r.title === 'Paint'), b = g.rows.find((r) => r.title === 'Shelves'); assert.equal(a.offset, 0); assert.equal(a.span, 9); assert.equal(b.offset, 6); assert.equal(b.span, 13); assert.equal(a.late, true); assert.equal(a.owner, 'Sales');
  assert.equal((await call('GET', PJ + '/' + p.id + '/gantt', 'whs')).status, 403);
});
