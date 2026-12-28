// Run: node --test test/helpdesk.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_desk?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_desk' } });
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
await rec('partners', 'C1', { name: 'Client Co', type: 'customer' }); await rec('partners', 'V1', { name: 'Vendor', type: 'vendor' }); await rec('_settings', 'main', { taxRate: 10 });
const T = '/erp/v1/helpdesk/tickets';
const mk = (who = 'sales', o = {}) => call('POST', T, who, { branch: 'B1', title: 'Wrong item delivered', custId: 'C1', ref: 'DO-1', priority: 'normal', asg: ID.sales, ...o });
let t;
test('open: server number and deadline from priority, validation, roles, branch', async () => {
  const r = await mk(); assert.equal(r.status, 201); t = r.body.ticket; assert.match(t.no, /^TKT-MAIN-S-?\d{4}$/); assert.equal(t.status, 'new'); assert.equal(Math.round((t.due - t.t) / 3600000), 24); assert.equal(t.notes.length, 1);
  assert.equal(Math.round(((await mk('sales', { priority: 'urgent' })).body.ticket.due - Date.now()) / 3600000), 2);
  assert.equal((await mk('sales', { title: '' })).status, 422); assert.equal((await mk('sales', { priority: 'meh' })).status, 422); assert.equal((await mk('sales', { custId: 'V1' })).status, 422); assert.equal((await mk('sales', { asg: ID.whs })).status, 422);
  assert.equal((await mk('whs')).status, 403); assert.equal((await mk('b2')).status, 403); assert.equal((await call('GET', T, 'acct')).status, 200); assert.equal((await call('GET', T, 'whs')).status, 403);
  assert.equal((await call('GET', T, 'b2')).body.rows.length, 0);
});
test('status rules: solving needs a note, valid moves only, only a manager closes, closed is final, reopen clears solved time', async () => {
  const S = T + '/' + t.id + '/status';
  assert.equal((await call('POST', S, 'sales', { status: 'bogus' })).status, 422); assert.equal((await call('POST', S, 'sales', { status: 'new' })).status, 409); assert.equal((await call('POST', S, 'sales', { status: 'closed' })).status, 409);
  assert.equal((await call('POST', S, 'sales', { status: 'open' })).body.ticket.status, 'open'); assert.equal((await call('POST', S, 'sales', { status: 'pending', note: 'asked customer' })).body.ticket.status, 'pending');
  assert.equal((await call('POST', S, 'sales', { status: 'solved' })).body.code, 'TKT_NEED_NOTE');
  const s = await call('POST', S, 'sales', { status: 'solved', note: 'Sent the right item' }); assert.equal(s.status, 200); assert.ok(s.body.ticket.solvedAt);
  assert.equal((await call('POST', S, 'sales', { status: 'closed' })).status, 403);
  const re = await call('POST', S, 'sales', { status: 'open' }); assert.equal(re.body.ticket.solvedAt, undefined); await call('POST', S, 'sales', { status: 'solved', note: 'Fixed again' });
  assert.equal((await call('POST', S, 'mgr', { status: 'closed' })).status, 200); assert.equal((await call('POST', S, 'mgr', { status: 'open' })).body.code, 'TKT_CLOSED');
  assert.equal((await call('POST', T + '/' + t.id + '/note', 'mgr', { text: 'late note' })).status, 409);
});
test('priority recalculates the deadline from opening time; assign and notes; solved tickets are locked', async () => {
  const x = (await mk('sales', { title: 'Second' })).body.ticket, P = T + '/' + x.id;
  const p = await call('POST', P + '/priority', 'sales', { priority: 'high' }); assert.equal(Math.round((p.body.ticket.due - x.t) / 3600000), 8); assert.equal((await call('POST', P + '/priority', 'sales', { priority: 'high' })).status, 409); assert.equal((await call('POST', P + '/priority', 'sales', { priority: 'zzz' })).status, 422);
  assert.equal((await call('POST', P + '/assign', 'sales', { asg: ID.mgr })).body.ticket.asg, ID.mgr); assert.equal((await call('POST', P + '/assign', 'sales', { asg: ID.whs })).status, 422); assert.equal((await call('POST', P + '/assign', 'sales', { asg: '' })).body.ticket.asg, '');
  assert.equal((await call('POST', P + '/note', 'sales', { text: '' })).status, 422); assert.equal((await call('POST', P + '/note', 'sales', { text: 'Called the customer' })).body.ticket.notes.length, 5);
  await call('POST', P + '/status', 'sales', { status: 'solved', note: 'ok' }); assert.equal((await call('POST', P + '/assign', 'sales', { asg: ID.mgr })).status, 409); assert.equal((await call('POST', P + '/priority', 'sales', { priority: 'low' })).status, 409);
});
test('deadlines setting is manager-only and drives new tickets; overdue flag; report', async () => {
  assert.equal((await call('POST', '/erp/v1/helpdesk/sla', 'sales', { low: 1, normal: 1, high: 1, urgent: 1 })).status, 403); assert.equal((await call('POST', '/erp/v1/helpdesk/sla', 'mgr', { low: 72, normal: 0, high: 8, urgent: 2 })).status, 422);
  assert.equal((await call('POST', '/erp/v1/helpdesk/sla', 'mgr', { low: 100, normal: 10, high: 5, urgent: 1 })).status, 200); assert.equal((await call('GET', '/erp/v1/helpdesk/sla', 'sales')).body.slaHrs.normal, 10);
  const n = (await mk('sales', { title: 'Third' })).body.ticket; assert.equal(Math.round((n.due - n.t) / 3600000), 10);
  await sql(`update records set data = jsonb_set(data,'{due}', to_jsonb(($2)::bigint)) where coll='tickets' and id=$1`, [n.id, Date.now() - 3600000]);
  const late = await call('GET', T + '?filter=late', 'mgr'); assert.equal(late.body.rows.length, 1); assert.equal(late.body.rows[0].late, true); assert.equal(late.body.rows[0].customer, 'Client Co');
  const r = await call('GET', '/erp/v1/helpdesk/report', 'acct'); assert.equal(r.status, 200); assert.equal(r.body.overdue, 1); assert.ok(r.body.solved >= 2); assert.ok(r.body.solvedInTimePct >= 0); assert.ok(r.body.byPriority.normal.overdue === 1);
  assert.equal((await call('GET', T + '?filter=mine', 'sales')).body.rows.every((x) => x.asg === ID.sales), true);
});
