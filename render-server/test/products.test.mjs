// Run: node --test test/products.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_prd?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_prd' } });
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
const P = '/erp/v1/products';
let pid; let u1;
test('create: server computes prices from markup and keeps the app product shape', async () => {
  const r = await call('POST', P, 'buyer', { sku: 'RICE-50', name: 'Rice 50kg', barcode: '5012345678900', category: 'Food', cost: 100, mk: 20, tax: 7.5, packs: [{ n: 12, mk: 10, price: 1 }], price: 1 });
  assert.equal(r.status, 201, JSON.stringify(r.body)); pid = r.body.product.id; u1 = r.body.product.u;
  assert.equal(r.body.product.price, 120);                              // browser's price 1 is ignored, 100 * 1.2
  assert.equal(r.body.product.packs[0].price, 1320);                    // 100 * 12 * 1.1
  const rec = (await sql(`select data, company_id from records where coll='products' and id=$1`, [pid])).rows[0]; assert.equal(rec.data.sku, 'RICE-50'); assert.equal(rec.company_id, 'MAIN');
});
test('who may change products', async () => {
  assert.equal((await call('POST', P, 'sales', { sku: 'X1', name: 'x' })).status, 403);
  assert.equal((await call('POST', P, 'whs', { sku: 'X1', name: 'x' })).status, 403);
  assert.equal((await call('GET', P, 'sales')).status, 200);
  assert.equal((await call('GET', P, null)).status, 401);
});
test('validation: sku, barcode, numbers and packs', async () => {
  assert.equal((await call('POST', P, 'buyer', { sku: 'rice-50', name: 'dup' })).body.code, 'ERP_DUPLICATE_SKU');            // case-insensitive
  assert.equal((await call('POST', P, 'buyer', { sku: 'N2', name: 'n', barcode: '5012345678900' })).body.code, 'ERP_DUPLICATE_BARCODE');
  assert.equal((await call('POST', P, 'buyer', { sku: 'N3', name: 'n', barcode: 'A1', barcodes: [{ code: 'a1', n: 1 }] })).body.code, 'ERP_DUPLICATE_BARCODE');
  assert.equal((await call('POST', P, 'buyer', { sku: 'N4', name: 'n', packs: [{ n: 12, mk: 5 }], barcodes: [{ code: '5012345678900', n: 12 }] })).body.code, 'ERP_DUPLICATE_BARCODE');    // collides with Rice's main code
  for (const bad of [{ cost: -1 }, { tax: 101 }, { price: 'abc' }, { track: 'weird' }, { packs: [{ n: 1, price: 5 }] }, { packs: [{ n: 6, price: 5 }, { n: 6, price: 6 }] }, { packs: [{ n: 6 }] }])
    assert.equal((await call('POST', P, 'buyer', { sku: 'B' + Math.random(), name: 'bad', ...bad })).status, 422, JSON.stringify(bad));
  assert.equal((await call('POST', P, 'buyer', { sku: '', name: 'x' })).status, 422);
  const w = await call('POST', P, 'buyer', { sku: 'W1', name: 'wrong check digit', barcode: '5012345678901' }); assert.equal(w.status, 201); assert.match(w.body.warnings[0], /check digit/);
});
test('update keeps history of every cost and price change, and refuses stale edits', async () => {
  const r = await call('POST', `${P}/${pid}`, 'buyer', { cost: 110, expected_u: u1, reason: 'Supplier raised price' });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.product.price, 132); assert.equal(r.body.product.packs[0].price, 1452);
  const h = (await call('GET', `${P}/${pid}/price-history`, 'buyer')).body.rows;
  const f = (x) => h.filter((y) => y.field === x); assert.deepEqual(f('cost').map((y) => y.new_value), [110, 100]); assert.deepEqual(f('price').map((y) => [y.old_value, y.new_value]), [[120, 132], [null, 120]]); assert.deepEqual(f('pack:12').map((y) => y.new_value), [1452, 1320]);
  assert.equal(h[0].reason, 'Supplier raised price');
  const stale = await call('POST', `${P}/${pid}`, 'buyer', { name: 'Late edit', expected_u: u1 }); assert.equal(stale.status, 409); assert.equal(stale.body.code, 'ERP_CONFLICT');
  assert.equal((await call('GET', `${P}/${pid}/price-history`, 'sales')).status, 403);
  await assert.rejects(sql('update erp_price_history set new_value = 1'), /ERP_AUDIT_LOCKED/); await assert.rejects(sql('delete from erp_price_history'), /ERP_AUDIT_LOCKED/);
  const nochange = await call('POST', `${P}/${pid}`, 'buyer', { name: 'Rice 50kg bag' }); assert.equal(nochange.body.price_changes, 0);
});
test('list, search, get, barcode lookup with pack units, categories', async () => {
  await call('POST', P, 'buyer', { sku: 'OIL-1', name: 'Vegetable oil', barcodes: [{ code: 'OIL-CTN', n: 12 }], category: 'Food', cost: 10, price: 15 });
  const l = (await call('GET', `${P}?q=rice`, 'sales')).body; assert.equal(l.rows.length, 1); assert.equal(l.total, 1);
  assert.equal((await call('GET', `${P}?limit=1`, 'sales')).body.rows.length, 1);
  assert.equal((await call('GET', `${P}/${pid}`, 'sales')).body.product.sku, 'RICE-50');
  const k = (await call('GET', `${P}/lookup?code=OIL-CTN`, 'sales')).body; assert.equal(k.units, 12); assert.equal(k.product.sku, 'OIL-1');
  assert.equal((await call('GET', `${P}/lookup?code=NOPE`, 'sales')).status, 404);
  assert.equal((await call('GET', `${P}/categories`, 'sales')).body.rows[0].name, 'Food');
});
test('company isolation', async () => {
  assert.equal((await call('GET', `${P}/${pid}`, 'other')).status, 404);
  assert.equal((await call('GET', P, 'other')).body.total, 0);
  assert.equal((await call('POST', `${P}/${pid}`, 'other', { name: 'hijack' })).status, 404);
  assert.equal((await call('POST', P, 'other', { sku: 'RICE-50', name: 'same sku, other company' })).status, 201);
});
test('delete is soft, and refused while stock or reservations exist', async () => {
  assert.equal((await call('DELETE', `${P}/${pid}`, 'buyer')).status, 403);
  await sql(`insert into records(coll,id,data,u) values ('locations','LB',$1,1)`, [JSON.stringify({ name: 'LB', type: 'bin', branchId: 'B1' })]);
  await sql(`select public.wms_post_move('k1','t','admin','B1',$1,'LB',5,'receipt','T',100,'',false)`, [pid]);
  const s = await call('DELETE', `${P}/${pid}`, 'admin'); assert.equal(s.status, 409); assert.equal(s.body.code, 'ERP_HAS_STOCK');
  await sql(`select public.wms_post_move('k2','t','admin','B1',$1,'LB',-5,'adjust','T',0,'',false)`, [pid]);
  assert.equal((await call('DELETE', `${P}/${pid}`, 'admin')).status, 200);
  assert.equal((await call('GET', `${P}/${pid}`, 'admin')).status, 404);
  assert.equal((await sql(`select count(*)::int c from records where coll='products' and id=$1`, [pid])).rows[0].c, 1);       // row kept
  const acts = (await sql(`select distinct action from erp_audit where module='inventory' and entity='product'`)).rows.map((r) => r.action); for (const k of ['create', 'update', 'delete']) assert.ok(acts.includes(k), k);
});
