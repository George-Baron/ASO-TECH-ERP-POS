// Run: node --test test/pos_returns.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_posret?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_posret' } });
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
const U = '/erp/v1/pos';
let n = 0;
const sale = (o = {}) => { n++; const base = { id: 'S' + n, no: 'POS-' + n, branchId: 'B1', date: new Date().toISOString().slice(0, 10), lines: [{ p: 'P1', q: 2, price: 100, d: 0, net: 200, tax: 20, tr: 10 }], gross: 200, disc: 0, net: 200, tax: 20, total: 220, pays: [{ m: 'cash', amt: 220 }], by: 'cashier' }; return { ...base, ...o }; };
const up = (who, sales, branch = 'B1') => call('POST', U + '/sales', who, { branch, sales });

const rt = (who, returns, branch = 'B1') => call('POST', U + '/returns', who, { branch, returns });
let rn = 0; const ret = (srcId, lines, o = {}) => { rn++; return { id: 'R' + rn, no: 'RTN-' + rn, srcId, lines, method: '1000', restock: 'resale', reason: 'Defective', date: new Date().toISOString().slice(0, 10), ...o }; };
const bal = async (acc) => { const r = (await sql(`select data from records where coll='journals'`)).rows; let d = 0; for (const j of r) for (const l of j.data.lines) if (l.acc === acc) d += (l.dr || 0) - (l.cr || 0); return Math.round(d * 100) / 100; };

test('a return of an uploaded sale puts goods back, reverses the accounts, and is accepted once', async () => {
  const s = sale({ custId: 'C1' }); await up('sales', [s]); const before = await onHand('P1');
  const r = ret(s.id, [{ i: 0, q: 1 }]); const res = await rt('sales', [r]);
  assert.equal(res.body.accepted, 1, JSON.stringify(res.body)); assert.equal(res.body.results[0].total, 110);
  assert.equal(await onHand('P1'), before + 1);
  const j = (await sql(`select data from records where coll='journals' and data->>'ref'=$1`, [r.no])).rows[0].data;
  const d = j.lines.reduce((a, l) => a + (l.dr || 0), 0), c = j.lines.reduce((a, l) => a + (l.cr || 0), 0); assert.equal(d, c); assert.equal(d, 170);   // 100 net + 10 tax + 60 cost
  const again = await rt('sales', [r]); assert.equal(again.body.duplicate, 1); assert.equal(await onHand('P1'), before + 1);
});
test('cannot return more than was sold, cannot return a sale the server has not got, wrong branch is refused', async () => {
  const s = sale(); await up('sales', [s]);
  assert.equal((await rt('sales', [ret(s.id, [{ i: 0, q: 3 }])])).body.results[0].code, 'POS_OVER_RETURN');
  assert.equal((await rt('sales', [ret(s.id, [{ i: 0, q: 2 }])])).body.accepted, 1);
  assert.equal((await rt('sales', [ret(s.id, [{ i: 0, q: 1 }])])).body.results[0].code, 'POS_OVER_RETURN');
  assert.equal((await rt('sales', [ret('NOPE', [{ i: 0, q: 1 }])])).body.results[0].code, 'POS_SALE_MISSING');
  assert.equal((await rt('sales', [ret(s.id, [{ i: 9, q: 1 }])])).body.results[0].status, 'rejected');
  assert.equal((await rt('sales', [ret(s.id, [{ i: 0, q: 1 }], { method: '9999' })])).body.results[0].code, 'POS_BAD_RETURN');
  assert.equal((await rt('sales', [ret(s.id, [{ i: 0, q: 1 }])], 'B2')).status, 403);
  assert.equal((await rt('whs', [ret(s.id, [{ i: 0, q: 1 }])])).status, 403);
});
test('store credit makes a server gift card; damaged goods write off without stock back; inspect is flagged', async () => {
  const s = sale(); await up('sales', [s]); const before = await onHand('P1');
  const a = (await rt('sales', [ret(s.id, [{ i: 0, q: 1 }], { method: '2300' })])).body.results[0];
  assert.match(a.giftCode, /^GC-[A-Z0-9]{8}$/); const v = (await sql(`select data from records where coll='vouchers' and data->>'code'=$1`, [a.giftCode])).rows[0].data; assert.equal(v.amt, 110); assert.equal(v.kind, 'gift');
  assert.equal(await onHand('P1'), before + 1);
  const dmg = ret(s.id, [{ i: 0, q: 0.5 }], { restock: 'damaged' }); await rt('sales', [dmg]); assert.equal(await onHand('P1'), before + 1);
  const ins = ret(s.id, [{ i: 0, q: 0.5 }], { restock: 'inspect' }); const ir = (await rt('sales', [ins])).body.results[0]; assert.equal(ir.exceptions[0].kind, 'return_to_inspect'); assert.equal(await onHand('P1'), before + 1);
});
test('above the refund limit with no approval is flagged; an approval name clears it', async () => {
  const s = sale({ lines: [{ p: 'P1', q: 2, price: 100, d: 0, net: 200, tax: 20, tr: 10 }] }); await up('sales', [s]);
  const r = (await rt('sales', [ret(s.id, [{ i: 0, q: 2 }])])).body.results[0]; assert.equal(r.exceptions[0].kind, 'refund_unapproved');
  const s2 = sale(); await up('sales', [s2]); const r2 = (await rt('sales', [ret(s2.id, [{ i: 0, q: 2 }], { apprBy: 'Manager' })])).body.results[0]; assert.equal(r2.exceptions.length, 0);
});
test('a return of a credit sale lowers what the customer owes (credit on the invoice), rest is refunded', async () => {
  const s = sale({ custId: 'C1', pays: [{ m: 'credit', amt: 220 }] }); const u = (await up('sales', [s])).body.results[0]; assert.equal(u.status, 'accepted', JSON.stringify(u));
  const r = ret(s.id, [{ i: 0, q: 1 }]); const x = (await rt('sales', [r])).body; assert.equal(x.accepted, 1);
  const rec = (await sql(`select data from records where coll='returns' and id=$1`, [r.id])).rows[0].data; assert.equal(rec.credit, 110); assert.equal(rec.docKind, 'inv');
  const j = (await sql(`select data from records where coll='journals' and data->>'ref'=$1`, [r.no])).rows[0].data; assert.ok(j.lines.some((l) => l.acc === '1100' && l.cr === 110)); assert.ok(!j.lines.some((l) => l.acc === '1000'));
});
test('loyalty: the server posts earn/redeem points itself, reverses points on return and restores redeemed ones', async () => {
  const s = sale({ custId: 'C1', lines: [{ p: 'P1', q: 4, price: 100, d: 0, net: 400, tax: 40, tr: 10 }], gross: 400, net: 400, tax: 40, total: 440, pays: [{ m: 'cash', amt: 440 }], earned: 4 });
  const u = (await up('sales', [s])).body.results[0]; assert.equal(u.points, 1);
  const pts = async () => Number((await sql(`select coalesce(sum((data->>'pts')::numeric),0) s from records where coll='points' and data->>'cust'='C1'`)).rows[0].s);
  const p0 = await pts(); const r = (await rt('sales', [ret(s.id, [{ i: 0, q: 2 }], { apprBy: 'M' })])).body.results[0]; assert.equal(r.points, 1);
  assert.equal(await pts(), p0 - 2);
  assert.equal((await up('sales', [s])).body.duplicate, 1); assert.equal(await pts(), p0 - 2);
  const w = sale({ custId: 'C1', lines: [{ p: 'P2', q: 1, price: 50, d: 0, net: 40, tax: 0, tr: 0, rv: 10 }], gross: 50, disc: 10, net: 40, tax: 0, total: 40, pays: [{ m: 'cash', amt: 40 }], redeemPts: 10, earned: 0 });
  assert.equal((await up('sales', [w])).body.results[0].status, 'accepted'); const p1 = await pts(); assert.equal(p1, p0 - 2 - 10);
  await rt('sales', [ret(w.id, [{ i: 0, q: 1 }])]); assert.equal(await pts(), p1 + 10);
});
