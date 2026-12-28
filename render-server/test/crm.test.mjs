// Run: node --test test/crm.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_crm?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_crm' } });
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
await rec('partners', 'C1', { name: 'Existing Co', type: 'customer', email: 'old@x.com' });
await rec('sales', 'SL1', { id: 'SL1', custId: 'C1', total: 300, date: '2026-12-01', branchId: 'B1' }); await rec('invoices', 'IV1', { id: 'IV1', custId: 'C1', total: 200, date: '2026-12-10', branchId: 'B1' });
const L = '/erp/v1/crm/leads';
const mk = (who = 'sales', o = {}) => call('POST', L, who, { branch: 'B1', name: 'Ada', company: 'Ada Ltd', email: 'ada@x.com', phone: '0801', value: 1000, next: '2026-12-30', ...o });
let lead;
test('create: server number, owner is the caller, validation, duplicate guard, roles and branch', async () => {
  const r = await mk('sales'); assert.equal(r.status, 201); lead = r.body.lead;
  assert.match(lead.no, /^LEAD-MAIN-S-?\d{4}$/); assert.equal(lead.stage, 'new'); assert.equal(lead.owner, ID.sales);
  assert.equal((await mk('sales', { name: '' })).status, 422); assert.equal((await mk('sales', { name: 'X', email: 'bad', phone: '1' })).status, 422); assert.equal((await mk('sales', { name: 'X', value: -5, email: '', phone: '' })).status, 422);
  const d = await mk('sales', { name: 'Ada again' }); assert.equal(d.status, 409); assert.equal(d.body.code, 'CRM_DUPLICATE');
  assert.equal((await mk('sales', { name: 'Ada again', allowDuplicate: true })).status, 201);
  assert.equal((await mk('whs')).status, 403); assert.equal((await mk('b2')).status, 403); assert.equal((await mk('acct')).status, 403);
  assert.equal((await call('GET', L, 'acct')).status, 200); assert.equal((await call('GET', L, 'whs')).status, 403);
});
test('only the owner or a manager changes a lead; manager reassigns; stage and ownership rules', async () => {
  const o2 = await mk('mgr', { name: 'Bola', email: 'b@x.com', phone: '0802' }); const other = o2.body.lead;
  assert.equal((await call('POST', L + '/' + other.id, 'sales', { value: 5 })).status, 403);             // not theirs
  assert.equal((await call('POST', L + '/' + lead.id, 'sales', { value: 2500 })).body.lead.value, 2500);
  assert.equal((await call('POST', L + '/' + lead.id, 'sales', { value: -1 })).status, 422);
  assert.equal((await call('POST', L + '/' + other.id + '/assign', 'sales', { owner: ID.sales })).status, 403);
  const as = await call('POST', L + '/' + other.id + '/assign', 'mgr', { owner: ID.sales }); assert.equal(as.status, 200); assert.equal(as.body.lead.owner, ID.sales);
  assert.equal((await call('POST', L + '/' + other.id + '/assign', 'mgr', { owner: ID.whs })).status, 422);
  assert.equal((await call('POST', L + '/' + other.id, 'sales', { value: 7 })).status, 200);              // now theirs
});
test('log contact: kind and text required, updates follow-up date', async () => {
  const u = L + '/' + lead.id + '/contact';
  assert.equal((await call('POST', u, 'sales', { kind: 'fax', text: 'x' })).status, 422); assert.equal((await call('POST', u, 'sales', { kind: 'call', text: '' })).status, 422);
  const r = await call('POST', u, 'sales', { kind: 'call', text: 'Wants a quote', next: '2027-01-05' }); assert.equal(r.status, 200); assert.equal(r.body.lead.comms.length, 1); assert.equal(r.body.lead.next, '2027-01-05');
});
test('stages: lost needs a reason; won needs confirmation at zero value; won creates one customer and links an existing one; closed leads are final', async () => {
  const s = L + '/' + lead.id + '/stage';
  assert.equal((await call('POST', s, 'sales', { stage: 'nonsense' })).status, 422); assert.equal((await call('POST', s, 'sales', { stage: 'new' })).status, 409);
  assert.equal((await call('POST', s, 'sales', { stage: 'qualified' })).status, 200);
  const won = await call('POST', s, 'sales', { stage: 'won' }); assert.equal(won.status, 200); assert.equal(won.body.customer.type, 'customer'); assert.equal(won.body.lead.partner, won.body.customer.id);
  assert.equal((await sql(`select count(*)::int c from records where coll='partners' and data->>'email'='ada@x.com'`)).rows[0].c, 1);
  assert.equal((await call('POST', s, 'sales', { stage: 'lost', reason: 'x' })).status, 409); assert.equal((await call('POST', L + '/' + lead.id, 'sales', { value: 1 })).status, 409); assert.equal((await call('POST', L + '/' + lead.id + '/contact', 'sales', { kind: 'call', text: 'x' })).status, 409);
  const z = (await mk('sales', { name: 'Zero', email: 'z@x.com', phone: '0803', value: 0 })).body.lead, zs = L + '/' + z.id + '/stage';
  assert.equal((await call('POST', zs, 'sales', { stage: 'won' })).body.code, 'CRM_ZERO_VALUE'); assert.equal((await call('POST', zs, 'sales', { stage: 'won', confirmZero: true })).status, 200);
  const ex = (await mk('sales', { name: 'Old', email: 'OLD@x.com', phone: '0804' })).body.lead; const w = await call('POST', L + '/' + ex.id + '/stage', 'sales', { stage: 'won' });
  assert.equal(w.body.customer.id, 'C1'); assert.equal(w.body.customer.existing, true); assert.equal((await sql(`select count(*)::int c from records where coll='partners' and data->>'type'='customer'`)).rows[0].c, 3);
  const lo = (await mk('sales', { name: 'Lo', email: 'lo@x.com', phone: '0805' })).body.lead; assert.equal((await call('POST', L + '/' + lo.id + '/stage', 'sales', { stage: 'lost' })).status, 422);
  const l2 = await call('POST', L + '/' + lo.id + '/stage', 'sales', { stage: 'lost', reason: 'Too expensive' }); assert.equal(l2.body.lead.lostReason, 'Too expensive');
});
test('pipeline totals, weights, overdue and win rate; customers overview and contact history', async () => {
  const p = await call('GET', '/erp/v1/crm/pipeline', 'mgr'); assert.equal(p.status, 200); assert.equal(p.body.stages.won.count, 3); assert.equal(p.body.stages.lost.count, 1); assert.equal(p.body.winRate, 75);
  const open = p.body.openCount; assert.ok(open >= 2); assert.ok(p.body.forecast > 0 && p.body.forecast < p.body.openValue);
  const c = await call('GET', '/erp/v1/crm/customers', 'acct'); const old = c.body.rows.find((x) => x.id === 'C1'); assert.equal(old.orders, 2); assert.equal(old.total, 500); assert.equal(old.last, '2026-12-10');
  const k = '/erp/v1/crm/customers/C1/contacts';
  assert.equal((await call('POST', k, 'sales', { branch: 'B1', kind: 'visit', text: 'Dropped samples', next: '2027-01-02' })).status, 201); assert.equal((await call('POST', k, 'sales', { branch: 'B1', kind: 'call', text: '' })).status, 422);
  assert.equal((await call('POST', '/erp/v1/crm/customers/NOPE/contacts', 'sales', { branch: 'B1', kind: 'call', text: 'x' })).status, 404);
  assert.equal((await call('GET', k, 'acct')).body.rows.length, 1); assert.equal((await call('GET', '/erp/v1/crm/pipeline', null)).status, 401);
  const b2 = await call('GET', L, 'b2'); assert.equal(b2.body.rows.length, 0);                              // another branch sees none of B1
});
