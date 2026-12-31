// Run: node --test test/subcon.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_sub?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_sub' } });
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
await rec('locations', 'SH1', { name: 'SHOP', type: 'shop', branchId: 'B1' });
for (const [id, nm, t] of [['1000','Cash','asset'],['1010','Bank','asset'],['1100','Receivables','asset'],['1200','Inventory','asset'],['2200','Output tax','liability'],['2300','Gift liability','liability'],['4000','Sales','income'],['4010','Discounts','income'],['5000','Cost of sales','expense'],['4020','Sales returns','income']]) await rec('accounts', id, { name: nm, type: t });
await rec('_settings', 'main', { taxRate: 10, loyOn: true, loyPer: 1, loyAmt: 100, loyVal: 1, refundAbove: 150 });
await rec('partners', 'C1', { name: 'Walk Customer', type: 'customer' }); await rec('partners', 'C2', { name: 'Small Customer', type: 'customer', limit: 100 });
await rec('products', 'P1', { name: 'Rice', sku: 'P1', barcode: '111', cost: 60, price: 100 }); await rec('products', 'P2', { name: 'Beans', sku: 'P2', cost: 30, price: 50, tax: 0 });
await rec('vouchers', 'V1', { code: 'GIFT1', kind: 'gift', amt: 500, on: true });
await sql(`select public.wms_post_move('o1','x','admin','B1','P1','SH1',10,'receipt','OPEN',60,'',false), public.wms_post_move('o2','x','admin','B1','P2','SH1',10,'receipt','OPEN',30,'',false)`);
const onHand = async (p) => Number((await sql(`select coalesce(sum((data->>'q')::numeric),0) as s from records where coll='moves' and data->>'p'=$1 and data->>'loc'='SH1'`, [p])).rows[0].s);
await rec('locations', 'WH1', { name: 'STORE', type: 'storage', branchId: 'B1' }); await rec('locations', 'WX', { name: 'Other branch', type: 'storage', branchId: 'B2' });
await rec('partners', 'V1', { name: 'Sewing Co', type: 'vendor' }); await rec('products', 'FG', { name: 'Packed rice', sku: 'FG', cost: 0, price: 300 });
await sql(`select public.wms_post_move('o3','x','admin','B1','P1','WH1',100,'receipt','OPEN',60,'',false), public.wms_post_move('o4','x','admin','B1','P2','WH1',100,'receipt','OPEN',30,'',false)`);
await sql(`insert into records(coll,id,data,u) values ('accounts','2100','{"name":"Payables","type":"liability","active":true}',1) on conflict do nothing`);
const PR = '/erp/v1/procurement/subcontracts';
const qty = async (p, l = 'WH1') => Number((await sql(`select coalesce(sum((data->>'q')::numeric),0) as s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2`, [p, l])).rows[0].s);
const net = async (acc) => { let d = 0; for (const j of (await sql(`select data from records where coll='journals'`)).rows) for (const l of j.data.lines) if (l.acc === acc) d += (l.dr || 0) - (l.cr || 0); return Math.round(d * 100) / 100; };
const mk = (o = {}, who = 'mgr') => call('POST', PR, who, { branch: 'B1', vendorId: 'V1', product: 'FG', qty: 10, fee: 5, components: [{ p: 'P1', q: 10 }, { p: 'P2', q: 20 }], ...o });
test('create is checked: roles, supplier, product, quantities, duplicate components', async () => {
  assert.equal((await mk({}, 'sales')).status, 403); assert.equal((await mk({ vendorId: 'NO' })).status, 404); assert.equal((await mk({ product: 'NO' })).status, 404);
  assert.equal((await mk({ qty: 0 })).status, 422); assert.equal((await mk({ fee: -1 })).status, 422); assert.equal((await mk({ components: [] })).status, 422);
  assert.equal((await mk({ components: [{ p: 'P1', q: 1 }, { p: 'P1', q: 2 }] })).status, 422);
  const r = await mk(); assert.equal(r.status, 201, JSON.stringify(r.body)); assert.match(r.body.order.no, /^SUB-MAIN-S/); assert.equal(r.body.order.status, 'draft');
});
test('send takes components out once; receive brings goods in at component cost plus fee; fee is booked; partial then complete; close returns the rest', async () => {
  const o = (await mk()).body.order;
  assert.equal((await call('POST', `${PR}/${o.id}/receive`, 'whs', { qty: 1 })).body.code, 'SUB_STATE');
  assert.equal((await call('POST', `${PR}/${o.id}/send`, 'whs', { loc: 'WX' })).body.code, 'SUB_BAD_LOCATION');
  const p1 = await qty('P1'), p2 = await qty('P2');
  const s = await call('POST', `${PR}/${o.id}/send`, 'whs', { loc: 'WH1' }); assert.equal(s.status, 200, JSON.stringify(s.body)); assert.equal(await qty('P1'), p1 - 10); assert.equal(await qty('P2'), p2 - 20);
  assert.equal((await call('POST', `${PR}/${o.id}/send`, 'whs', { loc: 'WH1' })).body.code, 'SUB_STATE');
  assert.equal((await call('POST', `${PR}/${o.id}/receive`, 'whs', { qty: 11 })).body.code, 'SUB_OVER');
  const j0 = await net('2100'), f0 = await qty('FG');
  const r1 = await call('POST', `${PR}/${o.id}/receive`, 'whs', { qty: 4 }); assert.equal(r1.status, 200, JSON.stringify(r1.body)); assert.equal(r1.body.order.status, 'partial');
  assert.equal(r1.body.unitCost, 125);   // components 1200 for 10 units = 120 each, plus the fee of 5
  assert.equal(await qty('FG') - f0, 4); assert.equal(await net('2100') - j0, -20);   // fee 5 x 4 owed to the supplier (credit shows as negative net)
  const r2 = await call('POST', `${PR}/${o.id}/receive`, 'whs', { qty: 6 }); assert.equal(r2.body.order.status, 'received'); assert.equal(await qty('FG') - f0, 10); assert.equal(await net('2100') - j0, -50);
  assert.equal((await call('POST', `${PR}/${o.id}/receive`, 'whs', { qty: 1 })).body.code, 'SUB_STATE');
  const c = await call('POST', `${PR}/${o.id}/close`, 'whs'); assert.equal(c.body.order.status, 'closed'); assert.equal(await qty('P1'), p1 - 10); assert.equal(await qty('P2'), p2 - 20);   // everything was used, nothing comes back
});
test('closing early puts the unused components back in proportion; draft can be cancelled; sent cannot; stock cannot go negative', async () => {
  const o = (await mk({ qty: 10, components: [{ p: 'P1', q: 10 }] })).body.order; const p1 = await qty('P1');
  await call('POST', `${PR}/${o.id}/send`, 'whs', { loc: 'WH1' }); assert.equal(await qty('P1'), p1 - 10);
  await call('POST', `${PR}/${o.id}/receive`, 'whs', { qty: 4, loc: 'WH1' });
  assert.equal((await call('POST', `${PR}/${o.id}/cancel`, 'mgr')).body.code, 'SUB_STATE');
  const c = await call('POST', `${PR}/${o.id}/close`, 'whs'); assert.equal(c.status, 200); assert.equal(await qty('P1'), p1 - 4);   // 6 of 10 sent back
  const d = (await mk()).body.order; assert.equal((await call('POST', `${PR}/${d.id}/cancel`, 'mgr')).body.order.status, 'cancelled');
  const big = (await mk({ components: [{ p: 'P1', q: 100000 }] })).body.order; const bad = await call('POST', `${PR}/${big.id}/send`, 'whs', { loc: 'WH1' }); assert.ok(bad.status >= 400 && bad.status < 500, JSON.stringify(bad.body));
  assert.equal((await call('GET', PR, 'whs')).status, 200); assert.equal((await call('GET', PR, 'sales')).status, 403);
});
