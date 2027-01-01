// Run: node --test test/products.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_rfq?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_rfq' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', buyer: '00000000-0000-0000-0000-0000000000b1', sales: '00000000-0000-0000-0000-0000000000c1', whs: '00000000-0000-0000-0000-0000000000b2', other: '00000000-0000-0000-0000-0000000000d1' };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into erp_company(id,name) values ('CO2','Second')`);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'a','Admin','admin','ALL',true,'MAIN'),($2,'b','Buyer','purchasing','B1',true,'MAIN'),($3,'s','Sales','sales','B1',true,'MAIN'),($4,'w','Whs','warehouse','B1',true,'MAIN'),($5,'o','Other','admin','ALL',true,'CO2')`, [ID.admin, ID.buyer, ID.sales, ID.whs, ID.other]);
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length));
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => { let b = d; try { b = JSON.parse(d); } catch {} res({ status: r.statusCode, body: b }); }); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
test.after(async () => { srv.close(); await pool.end(); });
await sql(`insert into records(coll,id,data,u,company_id) values ('branches','B1','{"name":"Main","code":"MAIN","kind":"warehouse"}',1,'MAIN'),('locations','RCV1','{"name":"Recv","type":"receiving","branchId":"B1"}',1,'MAIN') on conflict do nothing`);
const R = '/erp/v1/procurement';
await sql(`insert into records(coll,id,data,u,company_id) values ('partners','V1',$1,1,'MAIN'),('partners','V2',$2,1,'MAIN'),('partners','C1',$3,1,'MAIN')`, [JSON.stringify({ name: 'Vendor One', type: 'vendor', email: 'v1@x.test' }), JSON.stringify({ name: 'Vendor Two', type: 'vendor' }), JSON.stringify({ name: 'Cust', type: 'customer' })]);
const mk = async (sku, bc, extra = {}) => (await call('POST', '/erp/v1/products', 'buyer', { sku, name: sku + ' item', barcode: bc, cost: 100, price: 150, reorder: 10, ...extra })).body.product;
const A = await mk('A-1', '6001234567899', { units: [{ name: 'carton', factor: 12 }], vendor: 'V1' }), B = await mk('B-1', '');
let rq, rfq;
test('requisition by barcode, units, suggestions and import check', async () => {
  const r = await call('POST', R + '/requests', 'buyer', { branch: 'B1', lines: [{ barcode: '6001234567899', q: 5, unit: 'carton' }, { p: B.id, q: 3 }], needBy: '2027-02-01' });
  assert.equal(r.status, 201, JSON.stringify(r.body)); rq = r.body.request; assert.equal(rq.lines[0].baseQty, 60); assert.equal(rq.lines[0].vendor, 'V1'); assert.match(rq.no, /^PRQ-/);
  assert.equal((await call('POST', R + '/requests', 'buyer', { branch: 'B1', lines: [{ barcode: 'nope', q: 1 }] })).status, 422);
  assert.equal((await call('POST', R + '/requests', 'buyer', { branch: 'B1', lines: [{ p: A.id, q: 1, unit: 'pallet' }] })).status, 422);
  const sg = await call('GET', R + '/requests/suggest?branch=B1', 'buyer'); assert.equal(sg.status, 200); assert.ok(sg.body.rows.find((x) => x.p === B.id).suggested >= 10);
  const im = await call('POST', R + '/requests/import', 'buyer', { branch: 'B1', check: true, rows: [{ sku: 'A-1', qty: 2 }, { sku: 'ZZZ', qty: 1 }] }); assert.equal(im.body.ok, false); assert.equal(im.body.errors.length, 1);
});
test('RFQ needs an approved requisition, then quotes, comparison, award', async () => {
  assert.equal((await call('POST', R + '/rfqs', 'buyer', { requestId: rq.id, vendors: ['V1', 'V2'] })).status, 409);
  assert.equal((await call('POST', R + '/requests/' + rq.id + '/decide', 'admin', { decision: 'approve' })).status, 200);
  assert.equal((await call('POST', R + '/rfqs', 'buyer', { requestId: rq.id, vendors: ['C1'] })).status, 422);
  const c = await call('POST', R + '/rfqs', 'buyer', { requestId: rq.id, vendors: ['V1', 'V2'], closes: '2027-01-20', terms: 'Net 30' }); assert.equal(c.status, 201, JSON.stringify(c.body)); rfq = c.body.rfq;
  assert.equal((await call('POST', R + '/rfqs', 'sales', { requestId: rq.id, vendors: ['V1'] })).status, 403);
  const sd = (await call('POST', R + '/rfqs/' + rfq.id + '/send', 'buyer')).body; assert.equal(sd.queued, 1); assert.deepEqual(sd.skipped, ['Vendor Two']);
  assert.match((await call('GET', R + '/rfqs/' + rfq.id + '/print', 'buyer')).body.html, /Request for quotation/);
  const qt = (v, a, b, fr, lead, valid) => call('POST', R + '/rfqs/' + rfq.id + '/quote', 'buyer', { vendorId: v, freight: fr, leadDays: lead, validUntil: valid, ref: 'Q-' + v, lines: [{ p: A.id, price: a, tax: 7.5 }, { p: B.id, price: b, disc: 10 }] });
  assert.equal((await qt('V3', 1, 1, 0, 1)).status, 422);
  assert.equal((await call('POST', R + '/rfqs/' + rfq.id + '/quote', 'buyer', { vendorId: 'V1', lines: [{ p: A.id, price: -1 }] })).status, 422);
  assert.equal((await qt('V1', 100, 50, 60, 5, '2027-12-31')).status, 200); assert.equal((await qt('V2', 95, 60, 0, 9, '2027-12-31')).status, 200);
  const cm = (await call('GET', R + '/rfqs/' + rfq.id + '/compare', 'buyer')).body; assert.equal(cm.suppliers.length, 2);
  assert.equal(cm.cheapestByLine[A.id], 'V2'); assert.equal(cm.cheapestByLine[B.id], 'V1');
  const v1 = cm.suppliers.find((s) => s.vendorId === 'V1'); assert.equal(v1.lines[B.id].net, 45); assert.equal(v1.totals.freight, 60); assert.equal(v1.totals.sub, 500 + 135); 
  assert.equal((await call('POST', R + '/rfqs/' + rfq.id + '/award', 'buyer', { awards: [{ p: A.id, vendorId: 'V1' }, { p: B.id, vendorId: 'V1' }] })).status, 422);   // not cheapest, no reason
  const aw = await call('POST', R + '/rfqs/' + rfq.id + '/award', 'buyer', { awards: [{ p: A.id, vendorId: 'V2' }, { p: B.id, vendorId: 'V1' }] }); assert.equal(aw.status, 201, JSON.stringify(aw.body)); assert.equal(aw.body.orders.length, 2);
  const po = (await call('GET', R + '/pos/' + aw.body.orders[0].id, 'buyer')).body; assert.ok(po.order || po.po || po);
  assert.equal((await call('POST', R + '/rfqs/' + rfq.id + '/award', 'buyer', { vendorId: 'V1' })).status, 409);
  const rl = (await call('GET', R + '/requests', 'buyer')).body.rows.find((x) => x.id === rq.id); assert.equal(rl.status, 'ordered');
  assert.equal((await call('GET', R + '/rfqs?status=awarded', 'buyer')).body.rows.length, 1);
});
test('expired quotation cannot be awarded; cancel needs reason', async () => {
  const c = (await call('POST', R + '/rfqs', 'buyer', { branch: 'B1', lines: [{ p: A.id, q: 1 }], vendors: ['V1'] })).body.rfq;
  await call('POST', R + '/rfqs/' + c.id + '/quote', 'buyer', { vendorId: 'V1', validUntil: '2020-01-01', lines: [{ p: A.id, price: 10 }] });
  assert.equal((await call('POST', R + '/rfqs/' + c.id + '/award', 'buyer', { vendorId: 'V1' })).status, 422);
  assert.equal((await call('POST', R + '/rfqs/' + c.id + '/cancel', 'buyer', {})).status, 422);
  assert.equal((await call('POST', R + '/rfqs/' + c.id + '/cancel', 'buyer', { reason: 'not needed' })).status, 200);
  assert.equal((await call('GET', R + '/rfqs/' + c.id, 'other')).status, 404);
});
