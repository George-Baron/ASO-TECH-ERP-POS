// Run: node --test test/procurement.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_rct?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_rct' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { b2m: '00000000-0000-0000-0000-0000000000f1', b2w: '00000000-0000-0000-0000-0000000000f2', buyer: '00000000-0000-0000-0000-0000000000e9', admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', whs: '00000000-0000-0000-0000-0000000000b1', sales: '00000000-0000-0000-0000-0000000000c1', b2: '00000000-0000-0000-0000-0000000000e1', other: '00000000-0000-0000-0000-0000000000d1' };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into erp_company(id,name) values ('CO2','Second')`);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'a','Admin','admin','ALL',true,'MAIN'),($2,'m','Mgr','manager','B1',true,'MAIN'),($3,'w','Whs','warehouse','B1',true,'MAIN'),($4,'s','Sales','sales','B1',true,'MAIN'),($5,'e','B2','warehouse','B2',true,'MAIN'),($6,'o','Other','admin','ALL',true,'CO2')`, [ID.admin, ID.mgr, ID.whs, ID.sales, ID.b2, ID.other]);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'bu','Buyer','purchasing','B1',true,'MAIN')`, [ID.buyer]);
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
await rec('locations', 'RCV1', { name: 'RCV1', type: 'receiving', branchId: 'B1' }); await rec('locations', 'BIN1', { name: 'BIN1', type: 'bin', branchId: 'B1' });
for (const [id, nm] of [['2110','GRNI'],['5200','Price variance'],['1300','VAT input'],['2100','Accounts payable'],['1200','Inventory'],['1000','Cash']]) await rec('accounts', id, { name: nm });
await rec('_settings', 'main', { matchTol: 2, taxRate: 0 });
await rec('partners', 'V1', { name: 'Vendor One', type: 'vendor' }); await rec('partners', 'V2', { name: 'Vendor Two', type: 'vendor' }); await rec('partners', 'C1', { name: 'A Customer', type: 'customer' });

await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'b2m','B2 Manager','manager','B2',true,'MAIN'),($2,'b2w','B2 Whs','warehouse','B2',true,'MAIN')`, [ID.b2m, ID.b2w]);
await rec('locations', 'SH2', { name: 'Shop 2 floor', type: 'shop', branchId: 'B2' });
await rec('products', 'P1', { name: 'Rice', sku: 'P1', cost: 10, price: 15, mk: 50, barcode: '111', packs: [{ n: 12, mk: 30, price: 156 }] });
await rec('branches', 'B3', { name: 'Shop 3', code: 'S3', kind: 'shop' });
const PR = '/erp/v1/procurement';
const mkpo = async (branch, extra = {}) => { const o = (await call('POST', PR + '/pos', 'admin', { branch, vendorId: 'V1', lines: [{ p: 'P1', q: 10, c: 10 }], ...extra })); return o; };
const confirm = async (id) => call('POST', `${PR}/pos/${id}/submit`, 'admin');
let po, sheet;
test('a purchase knows where it lands: shop floor or warehouse', async () => {
  const s = await mkpo('B2'); assert.equal(s.status, 201, JSON.stringify(s.body)); assert.equal(s.body.order.destKind, 'shop'); assert.equal(s.body.order.destName, 'Shop 2 floor');
  const w = await mkpo('B1'); assert.equal(w.body.order.destKind, 'warehouse');
  assert.equal((await mkpo('B2', { destKind: 'warehouse' })).status, 422);              // asked for a warehouse, branch is a shop
  assert.equal((await mkpo('B1', { destKind: 'shop' })).status, 422);
  assert.equal((await mkpo('B3')).status, 422);                                           // shop with no shop floor yet
  po = s.body.order; assert.equal((await confirm(po.id)).status, 200);
});
test('receiving sheet: details, markup, review, then stock and prices go live', async () => {
  const st = await call('POST', PR + '/receipts', 'b2w', { poId: po.id }); assert.equal(st.status, 201, JSON.stringify(st.body)); sheet = st.body.sheet;
  assert.equal(sheet.lines[0].barcode, '111'); assert.equal(sheet.lines[0].open, 10); assert.equal(sheet.lines[0].packs[0].n, 12);
  assert.equal((await call('POST', PR + '/receipts', 'b2w', { poId: po.id })).status, 409);                        // one open sheet per order
  // cost differs from the order without a reason: refused on submit
  await call('POST', `${PR}/receipts/${sheet.id}/save`, 'b2w', { dn: 'DN-77', lines: [{ i: 0, accept: 8, cost: 12, mk: 60, packs: [{ n: 12, mk: 35 }] }] });
  assert.equal((await call('POST', `${PR}/receipts/${sheet.id}/submit`, 'b2w')).status, 422);
  const sv = await call('POST', `${PR}/receipts/${sheet.id}/save`, 'b2w', { lines: [{ i: 0, costWhy: 'Supplier price rose' }] }); assert.equal(sv.body.sheet.lines[0].price, 19.2); assert.equal(sv.body.sheet.lines[0].packs[0].price, 194.4);
  assert.equal((await call('POST', `${PR}/receipts/${sheet.id}/validate`, 'b2m')).status, 409);                   // not submitted yet
  assert.equal((await call('POST', `${PR}/receipts/${sheet.id}/submit`, 'b2w')).body.sheet.status, 'review');
  assert.equal((await call('POST', `${PR}/receipts/${sheet.id}/save`, 'b2w', { lines: [{ i: 0, accept: 9 }] })).status, 409);   // locked while in review
  assert.equal((await call('POST', `${PR}/receipts/${sheet.id}/validate`, 'b2w')).status, 403);                   // the receiver cannot validate
  const pr0 = (await sql(`select data from records where coll='products' and id='P1'`)).rows[0].data; assert.equal(pr0.price, 15);           // nothing changed yet
  assert.equal((await sql(`select count(*)::int as n from records where coll='moves'`)).rows[0].n, 0);
  const v = await call('POST', `${PR}/receipts/${sheet.id}/validate`, 'b2m'); assert.equal(v.status, 200, JSON.stringify(v.body)); assert.equal(v.body.sheet.status, 'validated'); assert.equal(v.body.priceChanges.length, 1);
  const pr = (await sql(`select data from records where coll='products' and id='P1'`)).rows[0].data; assert.equal(pr.cost, 12); assert.equal(pr.price, 19.2); assert.equal(pr.packs[0].price, 194.4); assert.equal(pr.mk, 60);
  const on = (await sql(`select coalesce(sum((data->>'q')::numeric),0) as q from records where coll='moves' and data->>'loc'='SH2'`)).rows[0].q; assert.equal(Number(on), 8);   // onto the shop floor
  const g = (await call('GET', `${PR}/pos/${po.id}`, 'admin')).body.order; assert.equal(g.lines[0].rec, 8); assert.equal(g.status, 'partial'); assert.equal(g.lines[0].c, 12);
  assert.equal((await call('POST', `${PR}/receipts/${sheet.id}/validate`, 'b2m')).status, 409);                    // cannot post twice
  assert.ok((await sql(`select 1 from erp_audit where entity='price' and record_id='P1'`)).rowCount >= 1);
  assert.equal((await call('GET', `${PR}/receipts?po=${po.id}`, 'admin')).body.rows.length, 1);
});
test('manager can send a sheet back; a second sheet takes the rest; returns reverse stock', async () => {
  const s2 = (await call('POST', PR + '/receipts', 'b2w', { poId: po.id })).body.sheet; assert.equal(s2.lines[0].open, 2);
  await call('POST', `${PR}/receipts/${s2.id}/save`, 'b2w', { lines: [{ i: 0, accept: 2, cost: 12 }] }); await call('POST', `${PR}/receipts/${s2.id}/submit`, 'b2w');
  assert.equal((await call('POST', `${PR}/receipts/${s2.id}/send-back`, 'b2m', {})).status, 422);
  assert.equal((await call('POST', `${PR}/receipts/${s2.id}/send-back`, 'b2m', { reason: 'Count again' })).body.sheet.status, 'draft');
  await call('POST', `${PR}/receipts/${s2.id}/submit`, 'b2w'); assert.equal((await call('POST', `${PR}/receipts/${s2.id}/validate`, 'b2m')).status, 200);
  assert.equal((await call('GET', `${PR}/pos/${po.id}`, 'admin')).body.order.status, 'received');
  const rt = await call('POST', `${PR}/returns`, 'admin', { poId: po.id, loc: 'SH2', reason: 'Damaged', method: 'credit', lines: [{ i: 0, k: 3 }] }); assert.equal(rt.status, 201, JSON.stringify(rt.body));
  const on = (await sql(`select coalesce(sum((data->>'q')::numeric),0) as q from records where coll='moves' and data->>'loc'='SH2'`)).rows[0].q; assert.equal(Number(on), 7);
});
test('sheet for a warehouse order skips price pushes and a sales role cannot use sheets', async () => {
  const w = (await mkpo('B1')).body.order; await confirm(w.id);
  assert.equal((await call('POST', PR + '/receipts', 'sales', { poId: w.id })).status, 403);
  const s = (await call('POST', PR + '/receipts', 'whs', { poId: w.id })).body.sheet; assert.equal(s.destKind, 'warehouse');
  await call('POST', `${PR}/receipts/${s.id}/save`, 'whs', { lines: [{ i: 0, accept: 10, mk: 500 }] }); await call('POST', `${PR}/receipts/${s.id}/submit`, 'whs');
  assert.equal((await call('POST', `${PR}/receipts/${s.id}/validate`, 'mgr')).status, 200);
  assert.equal((await sql(`select data->>'price' as p from records where coll='products' and id='P1'`)).rows[0].p, '19.2');   // warehouse receipt never touches prices
});
