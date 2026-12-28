// Run: node --test test/pos.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_pos?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_pos' } });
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
for (const [id, nm, t] of [['1000','Cash','asset'],['1010','Bank','asset'],['1100','Receivables','asset'],['1200','Inventory','asset'],['2200','Output tax','liability'],['2300','Gift liability','liability'],['4000','Sales','income'],['4010','Discounts','income'],['5000','Cost of sales','expense']]) await rec('accounts', id, { name: nm, type: t });
await rec('_settings', 'main', { taxRate: 10 });
await rec('partners', 'C1', { name: 'Walk Customer', type: 'customer' }); await rec('partners', 'C2', { name: 'Small Customer', type: 'customer', limit: 100 });
await rec('products', 'P1', { name: 'Rice', sku: 'P1', barcode: '111', cost: 60, price: 100 }); await rec('products', 'P2', { name: 'Beans', sku: 'P2', cost: 30, price: 50, tax: 0 });
await rec('vouchers', 'V1', { code: 'GIFT1', kind: 'gift', amt: 500, on: true });
await sql(`select public.wms_post_move('o1','x','admin','B1','P1','SH1',10,'receipt','OPEN',60,'',false), public.wms_post_move('o2','x','admin','B1','P2','SH1',10,'receipt','OPEN',30,'',false)`);
const onHand = async (p) => Number((await sql(`select coalesce(sum((data->>'q')::numeric),0) as s from records where coll='moves' and data->>'p'=$1 and data->>'loc'='SH1'`, [p])).rows[0].s);
const U = '/erp/v1/pos';
let n = 0;
const sale = (o = {}) => { n++; const base = { id: 'S' + n, no: 'POS-' + n, branchId: 'B1', date: new Date().toISOString().slice(0, 10), lines: [{ p: 'P1', q: 2, price: 100, d: 0, net: 200, tax: 20, tr: 10 }], gross: 200, disc: 0, net: 200, tax: 20, total: 220, pays: [{ m: 'cash', amt: 220 }], by: 'cashier' }; return { ...base, ...o }; };
const up = (who, sales, branch = 'B1') => call('POST', U + '/sales', who, { branch, sales });

test('a till sale is accepted once: stock out, journal balanced, sale stored with a server flag; uploading again changes nothing', async () => {
  const s = sale(); const r = await up('sales', [s]);
  assert.equal(r.status, 200); assert.equal(r.body.accepted, 1); assert.equal(r.body.results[0].status, 'accepted');
  assert.equal(await onHand('P1'), 8);
  const j = (await sql(`select data from records where coll='journals' and data->>'ref'=$1`, [s.no])).rows[0].data;
  const d = j.lines.reduce((a, l) => a + l.dr, 0), c = j.lines.reduce((a, l) => a + l.cr, 0); assert.equal(d, c); assert.equal(d, 340);   // 220 cash + 120 cogs
  const st = (await sql(`select data from records where coll='sales' and id=$1`, [s.id])).rows[0].data; assert.equal(st.source, 'server'); assert.equal(st.gw, 1); assert.equal(st.lines[0].cost, 60);
  const again = await up('sales', [s]); assert.equal(again.body.duplicate, 1); assert.equal(await onHand('P1'), 8);
  assert.equal((await sql(`select count(*)::int c from records where coll='journals' and data->>'ref'=$1`, [s.no])).rows[0].c, 1);
});
test('the till cost is ignored; the server uses the product cost', async () => {
  const s = sale({ lines: [{ p: 'P1', q: 1, price: 100, net: 100, tax: 10, cost: 1 }], gross: 100, tax: 10, total: 110, pays: [{ m: 'cash', amt: 110 }] });
  await up('sales', [s]); const j = (await sql(`select data from records where coll='journals' and data->>'ref'=$1`, [s.no])).rows[0].data;
  assert.equal(j.lines.find((l) => l.acc === '5000').dr, 60);
});
test('structurally wrong sales are rejected one by one and the good ones still go through', async () => {
  const good = sale(), ghost = sale({ lines: [{ p: 'NOPE', q: 1, price: 1 }], gross: 1, tax: 0, total: 1, pays: [{ m: 'cash', amt: 1 }] }), bad = sale({ lines: [{ p: 'P1', q: 0, price: 100 }] });
  const unb = sale({ total: 999 }), under = sale({ pays: [{ m: 'cash', amt: 10 }] }), other = sale({ branchId: 'B2' }), meth = sale({ pays: [{ m: 'crypto', amt: 220 }] }), acc = sale({ pays: [{ m: 'credit', amt: 220 }], custId: '' });
  const r = await up('sales', [good, ghost, bad, unb, under, other, meth, acc]);
  assert.deepEqual(r.body.results.map((x) => x.status), ['accepted', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected', 'rejected']);
  assert.deepEqual(r.body.results.slice(1).map((x) => x.code), ['POS_NO_PRODUCT', 'POS_BAD_QTY', 'POS_UNBALANCED', 'POS_UNDERPAID', 'POS_BRANCH', 'POS_BAD_PAY', 'POS_CREDIT_CUSTOMER']);
  assert.equal((await sql(`select count(*)::int c from records where coll='sales' and id = any($1)`, [[ghost.id, bad.id, unb.id, under.id]])).rows[0].c, 0);   // nothing half-posted
});
test('exceptions: negative stock, price differs, unknown coupon and gift are accepted and flagged; a manager resolves them', async () => {
  const s = sale({ lines: [{ p: 'P2', q: 50, price: 40, net: 2000, tax: 0, tr: 0 }], gross: 2000, tax: 0, total: 2000, pays: [{ m: 'cash', amt: 1900 }, { m: 'gift', amt: 100 }], gifts: [{ code: 'NOGIFT', amt: 100 }], coupon: 'NOCP' });
  const r = await up('sales', [s]); assert.equal(r.body.results[0].status, 'accepted');
  const kinds = r.body.results[0].exceptions.map((e) => e.kind).sort(); assert.deepEqual(kinds, ['coupon_unknown', 'gift_unknown', 'negative_stock', 'price_differs']);
  assert.ok(await onHand('P2') < 0);
  const l = await call('GET', U + '/exceptions?status=open', 'mgr'); assert.ok(l.body.rows.length >= 4);
  const x = l.body.rows[0]; assert.ok(x.id);
  assert.equal((await call('POST', U + '/exceptions/' + x.id + '/resolve', 'sales', { note: 'ok' })).status, 403);
  assert.equal((await call('POST', U + '/exceptions/' + x.id + '/resolve', 'mgr', {})).status, 422);
  assert.equal((await call('POST', U + '/exceptions/' + x.id + '/resolve', 'mgr', { note: 'Counted and corrected' })).status, 200);
  assert.equal((await call('POST', U + '/exceptions/' + x.id + '/resolve', 'mgr', { note: 'again' })).status, 409);
});
test('gift card within its balance is clean; a sale on account makes a server invoice and flags a credit limit breach', async () => {
  const g = sale({ pays: [{ m: 'cash', amt: 120 }, { m: 'gift', amt: 100 }], gifts: [{ code: 'gift1', amt: 100 }] });
  const r = await up('sales', [g]); assert.equal(r.body.results[0].exceptions.length, 0);
  assert.equal(Number((await sql(`select (sum((l->>'dr')::numeric))::float8 s from records j, jsonb_array_elements(j.data->'lines') l where j.coll='journals' and j.data->>'ref'=$1 and l->>'acc'='2300'`, [g.no])).rows[0].s), 100);
  const a = sale({ custId: 'C2', pays: [{ m: 'credit', amt: 220 }] }); const ra = await up('sales', [a]);
  assert.equal(ra.body.results[0].status, 'accepted'); assert.match(ra.body.results[0].invoiceNo, /^INV-MAIN-S-?\d{4}$/); assert.deepEqual(ra.body.results[0].exceptions.map((e) => e.kind), ['credit_limit']);
  const iv = (await sql(`select data from records where coll='invoices' and data->>'saleId'=$1`, [a.id])).rows[0].data; assert.equal(iv.total, 220);
});
test('a sale already stored by the old browser sync is a duplicate (no double posting); no shop location and closed period are refused', async () => {
  await rec('sales', 'LEG1', { id: 'LEG1', no: 'POS-LEG', branchId: 'B1', total: 5 });
  const r = await up('sales', [sale({ id: 'LEG1', no: 'POS-LEG' })]); assert.equal(r.body.results[0].status, 'duplicate'); assert.equal(r.body.results[0].src, 'legacy');
  assert.equal((await up('b2', [sale({ branchId: 'B2' })], 'B2')).body.results[0].code, 'POS_NO_SHOP');
  await rec('periods', 'PR1', { name: 'Closed month', start: '2020-01-01', end: '2020-01-31', status: 'closed' });
  assert.equal((await up('sales', [sale({ date: '2020-01-15' })])).body.results[0].code, 'ACC_PERIOD_CLOSED');
  assert.equal(await onHand('P1') >= 0, true);
});
test('roles, branches, batch size, catalogue and summary', async () => {
  assert.equal((await up('whs', [sale()])).status, 403); assert.equal((await up('b2', [sale()])).status, 403);   // other branch
  assert.equal((await up('sales', [])).status, 422); assert.equal((await up('sales', Array.from({ length: 101 }, () => sale()))).status, 422);
  assert.equal((await call('POST', U + '/sales', null, { sales: [sale()] })).status, 401);
  const c = await call('GET', U + '/catalogue?branch=B1', 'sales'); assert.equal(c.status, 200); assert.equal(c.body.taxRate, 10);
  const p = c.body.products.find((x) => x.id === 'P1'); assert.equal(p.price, 100); assert.equal(p.barcode, '111'); assert.equal(p.onShop, await onHand('P1')); assert.equal(p.cost, undefined);
  assert.equal((await call('GET', U + '/catalogue?branch=B1', 'b2')).status, 403);
  const s = await call('GET', U + '/summary?branch=B1', 'mgr'); assert.equal(s.status, 200); assert.ok(s.body.count >= 4); assert.ok(s.body.byMethod.cash > 0); assert.ok(s.body.openExceptions >= 3);
  assert.equal((await call('GET', U + '/exceptions', 'whs')).status, 403);
});
