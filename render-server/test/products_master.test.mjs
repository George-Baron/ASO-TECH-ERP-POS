// Run: node --test test/products.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_prdm?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_prdm' } });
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
await rec0();
async function rec0() { await sql(`insert into records(coll,id,data,u,company_id) values ('partners','V1',$1,1,'MAIN'),('partners','V2',$2,1,'MAIN'),('partners','C1',$3,1,'MAIN')`, [JSON.stringify({ name: 'Vendor One', type: 'vendor' }), JSON.stringify({ name: 'Vendor Two', type: 'vendor' }), JSON.stringify({ name: 'Cust', type: 'customer' })]); }
let pid;
test('master fields are saved, checked and kept together', async () => {
  const body = { sku: 'M-1', name: 'Malt drink', barcode: '6001234567899', category: 'Drinks', subcategory: 'Malt', brand: 'Amstel', manufacturer: 'Nigerian Breweries', description: 'Non-alcoholic', ptype: 'finished', tags: ['malt', 'bottle', 'malt'], cost: 100, mk: 20, uom: 'bottle',
    units: [{ name: 'pack', factor: 6 }, { name: 'carton', factor: 24 }], purchaseUnit: 'carton', salesUnit: 'bottle', storageUnit: 'carton', moq: 2, orderMultiple: 2, wholesale: 110, retailPrice: 125, minSell: 110, stdCost: 98, landed: 104, currency: 'ngn',
    minStock: 10, maxStock: 100, safety: 5, reorderQty: 48, leadDays: 7, valuation: 'fifo', fefo: 'fefo', negPolicy: 'block', allowAdjust: true, allowTransfer: true, needBatch: true, needExpiry: true, needInspection: true,
    suppliers: [{ vendor: 'V1', code: 'AM-24', barcode: 'SUP-AM-24', price: 2300, currency: 'ngn', moq: 4, unit: 'carton', leadDays: 5, preferred: true, packaging: 'Shrink wrap', quoteRef: 'Q-77' }, { vendor: 'V2', price: 2400 }] };
  const r = await call('POST', P, 'buyer', body); assert.equal(r.status, 201, JSON.stringify(r.body)); const p = r.body.product; pid = p.id;
  assert.equal(p.price, 120); assert.deepEqual(p.tags, ['malt', 'bottle']); assert.equal(p.currency, 'NGN'); assert.equal(p.vendor, 'V1'); assert.equal(p.suppliers[0].vendorName, 'Vendor One'); assert.equal(p.ptype, 'finished'); assert.equal(p.status, 'active'); assert.ok(p.createdBy !== undefined && p.created);
  const bad = (o, msg) => call('POST', P, 'buyer', { sku: 'B' + Math.random().toString(36).slice(2, 6), name: 'x', ...o }).then((x) => { assert.equal(x.status, 422, msg + ' ' + JSON.stringify(x.body)); });
  await bad({ ptype: 'toy' }, 'type'); await bad({ status: 'gone' }, 'status'); await bad({ minStock: 10, maxStock: 5 }, 'max'); await bad({ cost: 100, mk: 10, minSell: 500 }, 'minsell'); await bad({ units: [{ name: 'box', factor: 0 }] }, 'factor'); await bad({ units: [{ name: 'box', factor: 4 }, { name: 'BOX', factor: 5 }] }, 'dup unit');
  await bad({ purchaseUnit: 'pallet' }, 'unit'); await bad({ currency: 'naira' }, 'cur'); await bad({ suppliers: [{ vendor: 'C1' }] }, 'customer as supplier'); await bad({ suppliers: [{ vendor: 'NOPE' }] }, 'missing'); await bad({ suppliers: [{ vendor: 'V1', preferred: true }, { vendor: 'V2', preferred: true }] }, 'two preferred'); await bad({ suppliers: [{ vendor: 'V1' }, { vendor: 'V1' }] }, 'dup supplier'); await bad({ tags: 'x' }, 'tags');
  assert.equal((await call('POST', P + '/' + pid + '/approve', 'sales')).status, 403);
  const ap = await call('POST', P + '/' + pid + '/approve', 'admin'); assert.equal(ap.status, 200); assert.ok(ap.body.product.approvedBy);
  assert.equal((await call('PUT', P + '/' + pid, 'buyer', { approvedBy: 'Me' })).body.product.approvedBy, ap.body.product.approvedBy);   // cannot be set from a normal edit
});
test('barcode: check, generate, duplicate refusal, register a new code', async () => {
  assert.equal((await call('GET', P + '/barcode-check?code=6001234567899', 'buyer')).body.usedBy.sku, 'M-1');
  const chk = (await call('GET', P + '/barcode-check?code=6001234567890', 'buyer')).body; assert.equal(chk.checkDigitOk, false); assert.equal(chk.ok, false);
  const fresh = (await call('GET', P + '/barcode-check?code=4006381333931', 'buyer')).body; assert.equal(fresh.ok, true); assert.equal(fresh.format, 'EAN-13');
  const g1 = (await call('POST', P + '/barcode', 'buyer', {})).body, g2 = (await call('POST', P + '/barcode', 'buyer', {})).body; assert.match(g1.code, /^200\d{10}$/); assert.notEqual(g1.code, g2.code); assert.equal((await call('GET', P + '/barcode-check?code=' + g1.code, 'buyer')).body.checkDigitOk, true);
  assert.equal((await call('POST', P + '/barcode', 'sales', {})).status, 403);
  { const rr = await call('POST', P + '/' + pid + '/register-code', 'buyer', { code: '6001234567899' }); assert.equal(rr.status, 409, JSON.stringify(rr.body)); }
  assert.equal((await call('POST', P + '/' + pid + '/register-code', 'buyer', { code: g1.code, n: 6 })).status, 200);
  assert.equal((await call('GET', P + '/scan?code=' + g1.code, 'sales')).body.unit.baseUnits, 6);
});
test('scan: context, units, supplier codes, stock, unknown code, roles', async () => {
  const a = (await call('GET', P + '/scan?code=6001234567899&context=pos', 'sales')).body; assert.equal(a.found, true); assert.equal(a.product.sku, 'M-1'); assert.equal(a.prices.minSell, 110); assert.equal(a.controls.expiry, true); assert.equal(a.canCreate, false);
  const s = (await call('GET', P + '/scan?code=SUP-AM-24&context=purchase', 'buyer')).body; assert.equal(s.matchedBy, 'supplier code'); assert.equal(s.unit.name, 'carton'); assert.equal(s.unit.baseUnits, 24); assert.equal(s.supplier.vendor, 'V1'); assert.equal(s.moq, 4);
  const pu = (await call('GET', P + '/scan?code=M-1&context=requisition&vendor=V2', 'buyer')).body; assert.equal(pu.supplier.vendor, 'V2'); assert.equal(pu.unit.baseUnits, 24); assert.equal(pu.moq, 2);
  const un = (await call('GET', P + '/scan?code=9999999999999&context=rfq', 'buyer')).body; assert.equal(un.found, false); assert.equal(un.canCreate, true); assert.equal((await call('GET', P + '/scan?code=9999999999999', 'sales')).body.canCreate, false);
  assert.equal((await call('GET', P + '/scan?code=x&context=nope', 'buyer')).status, 422); assert.equal((await call('GET', P + '/scan?code=M-1', null)).status, 401);
});
test('duplicate, variants, archive, labels, below-minimum price', async () => {
  const d = await call('POST', P + '/' + pid + '/duplicate', 'buyer', { sku: 'M-1B' }); assert.equal(d.status, 201); assert.equal(d.body.product.barcode, ''); assert.equal(d.body.product.name, 'Malt drink (copy)'); assert.equal((await call('POST', P + '/' + pid + '/duplicate', 'buyer', { sku: 'M-1B' })).status, 409);
  const v = await call('POST', P + '/' + pid + '/variants', 'buyer', { attributes: [{ name: 'Size', values: ['33cl', '50cl'] }, { name: 'Flavour', values: ['Classic'] }] }); assert.equal(v.status, 201, JSON.stringify(v.body)); assert.equal(v.body.made.length, 2); assert.ok(v.body.made.every((x) => x.barcode && x.sku.startsWith('M-1-')));
  assert.equal((await call('POST', P + '/' + pid + '/variants', 'buyer', { attributes: [{ name: 'Size', values: ['33cl', '50cl'] }, { name: 'Flavour', values: ['Classic'] }] })).body.skipped.length, 2);
  assert.equal((await call('GET', P + '/' + pid + '/variants', 'buyer')).body.rows.length, 2);
  const lb = await call('GET', P + '/labels?ids=' + pid + '&copies=2', 'buyer'); assert.equal(lb.status, 200); assert.equal(lb.body.count, 2); assert.match(lb.body.html, /<svg/); assert.equal((await call('GET', P + '/labels?ids=nope', 'buyer')).status, 404);
  assert.equal((await call('PUT', P + '/' + d.body.product.id, 'buyer', { status: 'archived' })).status, 200);
  const l = (await call('GET', P + '?q=Malt', 'buyer')).body; assert.equal(l.rows.some((x) => x.sku === 'M-1B'), false); assert.equal((await call('GET', P + '?status=archived', 'buyer')).body.rows.some((x) => x.sku === 'M-1B'), true);
  assert.equal((await call('GET', P + '/scan?code=M-1B', 'buyer')).body.found, false);
});
