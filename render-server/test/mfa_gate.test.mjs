// Run: node --test test/mfa_gate.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_mfa?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_mfa' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', whs: '00000000-0000-0000-0000-0000000000b1', sales: '00000000-0000-0000-0000-0000000000c1', acct: '00000000-0000-0000-0000-0000000000f1', b2: '00000000-0000-0000-0000-0000000000e1' };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'a','Admin','admin','ALL',true,'MAIN'),($2,'m','Mgr','manager','B1',true,'MAIN'),($3,'w','Whs','warehouse','B1',true,'MAIN'),($4,'s','Sales','sales','B1',true,'MAIN'),($5,'ac','Acct','accounts','ALL',true,'MAIN'),($6,'e','B2','sales','B2',true,'MAIN')`, [ID.admin, ID.mgr, ID.whs, ID.sales, ID.acct, ID.b2]);
const rec = (coll, id, data) => sql('insert into records(coll,id,data,u) values ($1,$2,$3,1)', [coll, id, JSON.stringify(data)]);
await sql('create table if not exists auth.mfa_factors(id serial primary key, user_id uuid, status text)');
const srv = makeServer({ erpEnv: { REQUIRE_MFA: '1' }, wmsVerify: async (t) => ID[t.split('.')[0].replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length));
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => { let b = d; try { b = JSON.parse(d); } catch {} res({ status: r.statusCode, body: b }); }); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
test.after(async () => { srv.close(); await pool.end(); });
await rec('branches', 'B1', { name: 'Main', code: 'MAIN', kind: 'warehouse' }); await rec('branches', 'B2', { name: 'Shop 2', code: 'S2', kind: 'shop' });
await rec('locations', 'DSP1', { name: 'DISPATCH', type: 'dispatch', branchId: 'B1' });
for (const [id, nm] of [['1100','Receivables'],['4000','Sales'],['4030','Delivery income'],['2200','Output tax'],['5000','Cost of sales'],['1200','Inventory'],['1000','Cash'],['1010','Bank'],['6020','Salaries']]) await rec('accounts', id, { name: nm, type: id[0] === '1' ? 'asset' : id[0] === '2' ? 'liability' : id[0] === '4' ? 'income' : 'expense' });
await rec('_settings', 'main', { taxRate: 10 }); await rec('partners', 'C1', { name: 'Big Customer', type: 'customer', address: '12 Marina' }); await rec('products', 'P1', { name: 'Rice', sku: 'P1', cost: 60, price: 100 });

const RP = '/erp/v1/insights', d = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10), today = d(0);
await rec('partners', 'V1', { name: 'Old Vendor', type: 'vendor' });
await rec('invoices', 'IN1', { no: 'I1', custId: 'C1', branchId: 'B1', date: d(10), total: 1000 });
await rec('invoices', 'IN2', { no: 'I2', custId: 'C1', branchId: 'B1', date: d(70), total: 500 });
await rec('invoices', 'IN3', { no: 'I3', custId: 'C1', branchId: 'B1', date: d(120), total: 300 });
await rec('invoices', 'IN4', { no: 'I4', custId: 'C1', branchId: 'B2', date: d(5), total: 80 });
await rec('payments', 'PY1', { kind: 'inv', doc: 'IN1', amt: 400, date: d(2), acc: '1010' });
await rec('payments', 'PY2', { kind: 'inv', doc: 'IN3', amt: 300, date: d(1), acc: '1010' });
await rec('returns', 'R1', { docKind: 'inv', docId: 'IN2', credit: 100, date: d(3) });
await rec('bills', 'B_1', { no: 'B1', vendorId: 'V1', branchId: 'B1', date: d(40), total: 700 });
await rec('payments', 'PY3', { kind: 'bill', doc: 'B_1', amt: 200, date: d(1), acc: '1010' });
await rec('sales', 'S1', { branchId: 'B1', date: today, lines: [{ p: 'P1', q: 2, price: 100, d: 0, net: 200, cost: 60 }, { p: 'P1', q: 1, price: 100, d: 10 }] });
await rec('sales', 'S2', { branchId: 'B2', date: today, custId: 'C1', lines: [{ p: 'P1', q: 1, price: 100, d: 0, net: 100, cost: 60 }] });


const tokenFor = (who, aal) => 'tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)) + (aal ? '.' + Buffer.from(JSON.stringify({ aal })).toString('base64url') + '.sig' : '');
const get = (who, aal, path = '/erp/v1/insights/catalogue') => new Promise((res, rej) => { const rq = http.request({ port, method: 'GET', path, headers: { authorization: 'Bearer ' + tokenFor(who, aal) } }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: JSON.parse(d || '{}') })); }); rq.on('error', rej); rq.end(); });
test('second step: people with an authenticator need an aal2 token, others are not blocked', async () => {
  assert.equal((await get('acct', 'aal1')).status, 200);                       // no authenticator enrolled yet
  await sql(`insert into auth.mfa_factors(user_id, status) values ($1,'verified'), ($2,'unverified')`, [ID.acct, ID.mgr]);
  const a = await get('acct', 'aal1'); assert.equal(a.status, 401); assert.equal(a.body.code, 'ERP_MFA_REQUIRED');
  assert.equal((await get('acct', '')).status, 401);                           // a token with no claims at all
  assert.equal((await get('acct', 'aal2')).status, 200);
  assert.equal((await get('mgr', 'aal1')).status, 200);                        // factor not verified: not enrolled
  assert.equal((await get('admin', 'aal1')).status, 200);
});
