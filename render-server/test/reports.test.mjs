// Run: node --test test/reports.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_rep?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_rep' } });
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
const jr = (id, b, date, lines) => rec('journals', id, { branchId: b, date, lines });
await jr('J1', 'B1', today, [{ acc: '1010', dr: 1000 }, { acc: '4000', cr: 1000 }]); await jr('J2', 'B1', today, [{ acc: '6020', dr: 300 }, { acc: '1000', cr: 300 }]); await jr('J3', 'B2', today, [{ acc: '1000', dr: 50 }, { acc: '4000', cr: 50 }]); await jr('J4', 'B1', today, [{ acc: '1200', dr: 800 }, { acc: '1010', cr: 800 }]);
test('receivables age by invoice date, net of payments and credit notes, as of a date', async () => {
  const r = (await call('GET', RP + '/receivables', 'acct')).body; assert.equal(r.rows.length, 1); const x = r.rows[0]; assert.equal(x.name, 'Big Customer');
  assert.equal(x.current, 680); assert.equal(x.d61_90, 400); assert.equal(x.d90plus, 0); assert.equal(x.total, 1080); assert.equal(x.documents, 3); assert.equal(r.total.total, 1080);
  const old = (await call('GET', RP + '/receivables?asof=' + d(5), 'acct')).body; assert.equal(old.rows[0].total, 1000 + 500 + 300 + 80, 'before the payments and return');
  assert.equal((await call('GET', RP + '/receivables?branch=B2', 'acct')).body.total.total, 80);
});
test('payables, cash and key figures', async () => {
  const p = (await call('GET', RP + '/payables', 'acct')).body; assert.equal(p.total.total, 500); assert.equal(p.rows[0].d31_60, 500); assert.equal(p.rows[0].name, 'Old Vendor');
  const c = (await call('GET', RP + '/cash', 'acct')).body; assert.equal(c.total, 1000 - 800 - 300 + 50); assert.equal(c.rows.find((x) => x.account === '1010').balance, 200);
  const k = (await call('GET', RP + '/kpis', 'acct')).body; assert.equal(k.incomeThisMonth, 1050); assert.equal(k.expensesThisMonth, 300); assert.equal(k.profitThisMonth, 750); assert.equal(k.payables, 500); assert.equal(k.inventoryValue, 800); assert.equal(k.receivables, 1080);
});
test('sales by product, customer and branch with margin', async () => {
  const pr = (await call('GET', RP + '/sales/product?from=' + today + '&to=' + today, 'sales')).body; const x = pr.rows[0]; assert.equal(x.key, 'P1'); assert.equal(x.qty, 3, 'a branch sales user sees only their branch'); assert.equal(x.revenue, 290); assert.equal(x.cost, 180); assert.equal(x.margin, 110);
  const all = (await call('GET', RP + '/sales/product?from=' + today + '&to=' + today, 'acct')).body.rows[0]; assert.equal(all.qty, 4); assert.equal(all.revenue, 390);
  const br = (await call('GET', RP + '/sales/branch?from=' + today + '&to=' + today, 'acct')).body; assert.equal(br.rows.length, 2);
  const cu = (await call('GET', RP + '/sales/customer?from=' + today + '&to=' + today, 'acct')).body; assert.equal(cu.rows.some((r) => r.name === 'Walk-in customers'), true); assert.equal(cu.rows.some((r) => r.name === 'Big Customer'), true);
});
test('roles and branches: sales cannot see money reports; branch users see only their branch; bad dates refused', async () => {
  assert.equal((await call('GET', RP + '/receivables', 'sales')).status, 403); assert.equal((await call('GET', RP + '/cash', 'whs')).status, 403); assert.equal((await call('GET', RP + '/kpis', 'sales')).status, 403); assert.equal((await call('GET', RP + '/receivables')).status, 401);
  const m = (await call('GET', RP + '/receivables', 'mgr')).body; assert.equal(m.branch, 'B1'); assert.equal(m.total.total, 1000 - 400 + 500 - 100, 'manager of B1 sees only B1 invoices');
  const b2 = (await call('GET', RP + '/sales/branch?from=' + today + '&to=' + today, 'b2')).body; assert.deepEqual(b2.rows.map((r) => r.key), ['B2']);
  assert.equal((await call('GET', RP + '/sales/product?from=2026-02-01&to=2026-01-01', 'acct')).status, 422); assert.equal((await call('GET', RP + '/sales/colour', 'acct')).status, 404);
});
