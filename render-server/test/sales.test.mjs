// Run: node --test test/sales.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_sal?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_sal' } });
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
for (const [id, nm] of [['1100','Receivables'],['4000','Sales'],['4030','Delivery income'],['2200','Output tax'],['5000','Cost of sales'],['1200','Inventory'],['1000','Cash']]) await rec('accounts', id, { name: nm, type: id[0] === '1' ? 'asset' : id[0] === '2' ? 'liability' : id[0] === '4' ? 'income' : 'expense' });
await rec('_settings', 'main', { taxRate: 10 });
await rec('partners', 'C1', { name: 'Big Customer', type: 'customer' }); await rec('partners', 'C2', { name: 'Small Customer', type: 'customer', limit: 150 }); await rec('partners', 'V1', { name: 'Vendor', type: 'vendor' });
await rec('products', 'P1', { name: 'Rice', sku: 'P1', cost: 60, price: 100 }); await rec('products', 'P2', { name: 'Beans', sku: 'P2', cost: 30, price: 50, tax: 0 }); await rec('products', 'P3', { name: 'Old', sku: 'P3', cost: 1, price: 5, archived: true });
const SA = '/erp/v1/sales';
const mkQ = (who = 'sales', lines = [{ p: 'P1', q: 10 }], extra = {}) => call('POST', SA + '/quotes', who, { branch: 'B1', custId: 'C1', lines, ...extra });

test('the server sets prices and tax; the browser price, total and number are ignored', async () => {
  const r = await mkQ('sales', [{ p: 'P1', q: 10, price: 100 }, { p: 'P2', q: 4 }], { total: 1, no: 'FAKE', status: 'accepted' });
  assert.equal(r.status, 201); const q = r.body.quote;
  assert.equal(q.status, 'draft'); assert.match(q.no, /^QUO-MAIN-S-?\d{4}$/);
  assert.equal(q.net, 1200); assert.equal(q.tax, 100); assert.equal(q.total, 1300);               // 1000 + 200 net; tax 10% on rice only
  assert.equal((await mkQ('sales', [{ p: 'P1', q: 10, price: 1 }])).status, 403);                // sales cannot change a price
  assert.equal((await mkQ('mgr', [{ p: 'P1', q: 10, price: 90 }])).status, 422);                 // a manager must give a reason
  const m = await mkQ('mgr', [{ p: 'P1', q: 10, price: 90, priceReason: 'bulk deal' }]); assert.equal(m.status, 201); assert.equal(m.body.quote.net, 900);
});
test('discount limit by role, archived product, validation, branch and role rules', async () => {
  assert.equal((await mkQ('sales', [{ p: 'P1', q: 1, d: 10 }])).status, 201);
  const hi = await mkQ('sales', [{ p: 'P1', q: 1, d: 15 }]); assert.equal(hi.status, 403); assert.equal(hi.body.code, 'SAL_DISCOUNT_LIMIT');
  assert.equal((await mkQ('mgr', [{ p: 'P1', q: 1, d: 15 }])).status, 201);
  assert.equal((await mkQ('sales', [{ p: 'P3', q: 1 }])).status, 422);                          // archived
  assert.equal((await mkQ('sales', [{ p: 'P1', q: 0 }])).status, 422); assert.equal((await mkQ('sales', [])).status, 422);
  assert.equal((await mkQ('sales', [{ p: 'P1', q: 1 }, { p: 'P1', q: 1 }])).status, 422);
  assert.equal((await mkQ('sales', [{ p: 'P1', q: 1 }], { custId: 'V1' })).status, 422);          // a vendor is not a customer
  assert.equal((await mkQ('whs')).status, 403); assert.equal((await mkQ('b2')).status, 403);   // warehouse role, other branch
  assert.equal((await call('GET', SA + '/quotes', 'whs')).status, 200);
});
test('price rules: only a manager sets them; live rule for customer and quantity gives the lowest price', async () => {
  assert.equal((await call('POST', SA + '/rules', 'sales', { scope: 'all', kind: 'pct', val: 10 })).status, 403);
  assert.equal((await call('POST', SA + '/rules', 'mgr', { scope: 'prod', key: 'GHOST', kind: 'pct', val: 10 })).status, 422);
  assert.equal((await call('POST', SA + '/rules', 'mgr', { name: 'Bulk', scope: 'prod', key: 'P1', minQ: 20, kind: 'pct', val: 10, cust: 'C1' })).status, 200);
  assert.equal((await call('POST', SA + '/rules', 'mgr', { name: 'Past', scope: 'prod', key: 'P1', kind: 'fixed', val: 1, to: '2000-01-01' })).status, 200);   // expired: ignored
  const a = await call('GET', SA + '/price?product=P1&qty=5&customer=C1', 'sales'); assert.equal(a.body.price, 100);
  const b = await call('GET', SA + '/price?product=P1&qty=20&customer=C1', 'sales'); assert.equal(b.body.price, 90); assert.ok(b.body.rule);
  const c = await call('GET', SA + '/price?product=P1&qty=20&customer=C2', 'sales'); assert.equal(c.body.price, 100);   // rule is for C1 only
  const r = await mkQ('sales', [{ p: 'P1', q: 20 }]); assert.equal(r.body.quote.lines[0].price, 90);
  assert.equal((await call('GET', SA + '/rules', 'sales')).body.rows.length, 2);
});
test('quotation flow: send, accept, convert once into a delivery order; expired is refused', async () => {
  const q = (await mkQ('sales', [{ p: 'P2', q: 6 }])).body.quote;
  assert.equal((await call('POST', SA + '/quotes/' + q.id + '/convert', 'sales')).status, 409);                // not sent yet
  const u = await call('POST', SA + '/quotes/' + q.id, 'sales', { lines: [{ p: 'P2', q: 8 }] }); assert.equal(u.body.quote.total, 400);
  assert.equal((await call('POST', SA + '/quotes/' + q.id + '/send', 'sales')).body.quote.status, 'sent');
  assert.equal((await call('POST', SA + '/quotes/' + q.id, 'sales', { lines: [{ p: 'P2', q: 1 }] })).status, 409);   // locked once sent
  assert.equal((await call('POST', SA + '/quotes/' + q.id + '/decide', 'sales', { decision: 'accept' })).body.quote.status, 'accepted');
  const c = await call('POST', SA + '/quotes/' + q.id + '/convert', 'sales'); assert.equal(c.status, 200);
  assert.match(c.body.order.no, /^DO-MAIN-S-?\d{4}$/); assert.equal(c.body.order.status, 'draft'); assert.equal(c.body.order.total, 400); assert.equal(c.body.quote.status, 'converted');
  assert.equal((await call('POST', SA + '/quotes/' + q.id + '/convert', 'sales')).status, 409);
  const e = (await mkQ('sales', [{ p: 'P2', q: 1 }], { valid: '2020-01-01' })).body.quote;
  await call('POST', SA + '/quotes/' + e.id + '/send', 'sales'); assert.equal((await call('POST', SA + '/quotes/' + e.id + '/decide', 'sales', { decision: 'accept' })).status, 409);
});
test('a quotation above the approval limit waits for approval', async () => {
  const pol = await call('POST', '/erp/v1/approvals/policies', 'admin', { name: 'Big quotes', module: 'sales', entity: 'quote', steps: [{ level: 1, role: 'manager', limit: 100000 }] }); assert.equal(pol.status, 201);
  const q = (await mkQ('sales', [{ p: 'P2', q: 2 }])).body.quote;
  const s = await call('POST', SA + '/quotes/' + q.id + '/send', 'sales'); assert.equal(s.body.quote.status, 'awaiting'); assert.equal(s.body.approval.required, true);
  assert.equal((await call('POST', SA + '/quotes/' + q.id + '/settle', 'sales')).status, 409);              // still pending
  const dec = await call('POST', '/erp/v1/approvals/' + s.body.approval.request + '/decide', 'mgr', { decision: 'approve' }); assert.equal(dec.status, 200);
  assert.equal((await call('POST', SA + '/quotes/' + q.id + '/settle', 'sales')).body.quote.status, 'sent');
});
const onHand = async (p, l) => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2`, [p, l])).rows[0].s);
const loadedOrder = async (lines, cust = 'C1', stock = true) => {
  const o = (await call('POST', SA + '/orders', 'sales', { branch: 'B1', custId: cust, lines })).body.order;
  if (stock) for (const l of o.lines) await sql(`select public.wms_post_move($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [`seed:${o.id}:${l.p}`, ID.admin, 'admin', 'B1', l.p, 'DSP1', l.q, 'adjust', 'seed', 1, '', false]);
  await sql(`update records set data = data || $2::jsonb where coll='dos' and id=$1`, [o.id, JSON.stringify({ status: 'loaded', picks: o.lines.map((l) => ({ p: l.p, q: l.q, loc: 'BIN1', lot: '' })) })]);
  return o;
};
test('delivery order: draft can change and cancel; delivery needs a loaded order', async () => {
  const o = (await call('POST', SA + '/orders', 'sales', { branch: 'B1', custId: 'C1', lines: [{ p: 'P1', q: 2 }], fee: 5 })).body.order;
  assert.equal(o.total, 225);                                                                       // 200 + 20 tax + 5 fee
  assert.equal((await call('POST', SA + '/orders/' + o.id, 'sales', { lines: [{ p: 'P1', q: 3 }] })).body.order.total, 335);
  assert.equal((await call('POST', SA + '/orders/' + o.id + '/deliver', 'sales')).status, 409);       // not picked or loaded
  assert.equal((await call('POST', SA + '/orders/' + o.id + '/cancel', 'sales', { reason: 'customer changed mind' })).body.order.status, 'cancelled');
  assert.equal((await call('POST', SA + '/orders/' + o.id, 'sales', { lines: [{ p: 'P1', q: 1 }] })).status, 409);
});
test('delivery: stock leaves the dispatch bin, invoice is numbered and journals balance, once only', async () => {
  const o = await loadedOrder([{ p: 'P1', q: 5 }, { p: 'P2', q: 2 }]);
  assert.equal(await onHand('P1', 'DSP1'), 5);
  assert.equal((await call('POST', SA + '/orders/' + o.id + '/deliver', 'whs')).status, 403);        // warehouse role cannot invoice
  const d = await call('POST', SA + '/orders/' + o.id + '/deliver', 'sales'); assert.equal(d.status, 200, JSON.stringify(d.body));
  const inv = d.body.invoice; assert.match(inv.no, /^INV-MAIN-S-?\d{4}$/); assert.equal(inv.net, 600); assert.equal(inv.tax, 50); assert.equal(inv.total, 650);
  assert.equal(await onHand('P1', 'DSP1'), 0); assert.equal(await onHand('P2', 'DSP1'), 0);
  const j = (await sql(`select data from records where coll='journals' and data->>'ref'=$1`, [inv.no])).rows[0].data;
  const dr = j.lines.reduce((a, l) => a + (l.dr || 0), 0), cr = j.lines.reduce((a, l) => a + (l.cr || 0), 0); assert.equal(dr, cr);
  assert.equal(j.lines.find((l) => l.acc === '1100').dr, 650); assert.equal(j.lines.find((l) => l.acc === '5000').dr, 360);   // 5*60 + 2*30
  const g = await call('GET', SA + '/orders/' + o.id, 'sales'); assert.equal(g.body.order.status, 'delivered'); assert.equal(g.body.order.invoiceNo, inv.no);
  assert.equal((await call('POST', SA + '/orders/' + o.id + '/deliver', 'sales')).status, 409);       // not twice
  assert.equal(await onHand('P1', 'DSP1'), 0);
});
test('delivery is refused when the pick does not match, stock is short, or the customer is over the credit limit', async () => {
  const a = await loadedOrder([{ p: 'P1', q: 3 }], 'C1', false); await sql(`update records set data = jsonb_set(data,'{picks,0,q}','2') where coll='dos' and id=$1`, [a.id]);
  assert.equal((await call('POST', SA + '/orders/' + a.id + '/deliver', 'sales')).body.code, 'SAL_PICK_MISMATCH');
  const b = await loadedOrder([{ p: 'P1', q: 3 }], 'C1', false);                                       // loaded but the dispatch bin is empty
  const r = await call('POST', SA + '/orders/' + b.id + '/deliver', 'sales'); assert.equal(r.status, 409);
  assert.equal((await call('GET', SA + '/orders/' + b.id, 'sales')).body.order.status, 'loaded');       // nothing half-done
  assert.equal((await sql(`select count(*) c from records where coll='invoices' and data->>'doId'=$1`, [b.id])).rows[0].c, '0');
  const c = await loadedOrder([{ p: 'P1', q: 2 }], 'C2');                                              // 220 > limit 150
  const lim = await call('POST', SA + '/orders/' + c.id + '/deliver', 'sales'); assert.equal(lim.status, 409); assert.equal(lim.body.code, 'SAL_CREDIT_LIMIT');
});
test('invoices, payments reduce what is due, statement shows the credit limit, report totals', async () => {
  const o = await loadedOrder([{ p: 'P2', q: 2 }], 'C2');                                              // 100, within the limit
  const inv = (await call('POST', SA + '/orders/' + o.id + '/deliver', 'sales')).body.invoice;
  let st = await call('GET', SA + '/statement/C2', 'acct'); assert.equal(st.body.owed, 100); assert.equal(st.body.available, 50);
  const pay = await call('POST', '/erp/v1/accounting/payments', 'acct', { kind: 'inv', doc: inv.id, amt: 40, acc: '1000' }); assert.equal(pay.status, 201, JSON.stringify(pay.body));
  st = await call('GET', SA + '/statement/C2', 'acct'); assert.equal(st.body.owed, 60);
  const list = await call('GET', SA + '/invoices?customer=C2', 'sales'); assert.equal(list.body.rows[0].status, 'part paid'); assert.equal(list.body.rows[0].due, 60);
  const rep = await call('GET', SA + '/report', 'mgr'); assert.equal(rep.body.invoices.count, 2); assert.equal(rep.body.invoices.total, 750);
  assert.equal((await call('GET', SA + '/report', 'whs')).status, 403);
  assert.equal((await call('GET', SA + '/statement/C2', 'b2')).status, 200);
});

/* ---------- slice 2: returns, coupons, gift cards, recurring, web orders ---------- */
await rec('accounts', '4020', { name: 'Sales returns', type: 'expense' }); await rec('accounts', '2300', { name: 'Gift cards', type: 'liability' }); await rec('accounts', '1010', { name: 'Bank', type: 'asset' }); await rec('accounts', '4100', { name: 'Services', type: 'income' });
await rec('locations', 'RCV1', { name: 'RCV', type: 'receiving', branchId: 'B1' }); await rec('locations', 'QRT1', { name: 'QUAR', type: 'quarantine', branchId: 'B1' });
const deliverInvoice = async (lines, cust = 'C1', gifts) => { const o = await loadedOrder(lines, cust); const d = await call('POST', SA + '/orders/' + o.id + '/deliver', 'sales', gifts ? { gifts } : {}); assert.equal(d.status, 200, JSON.stringify(d.body)); return d.body.invoice; };
test('customer return: stock back, credit note posted, invoice due drops, over-return refused', async () => {
  const inv = await deliverInvoice([{ p: 'P1', q: 10 }]);                                                // 1000 + 100 tax = 1100
  const before = await onHand('P1', 'RCV1');
  assert.equal((await call('POST', SA + '/returns', 'whs', { invoice: inv.id, reason: 'x', lines: [{ p: 'P1', q: 1 }] })).status, 403);
  assert.equal((await call('POST', SA + '/returns', 'sales', { invoice: inv.id, lines: [{ p: 'P1', q: 1 }] })).status, 422);             // reason needed
  assert.equal((await call('POST', SA + '/returns', 'sales', { invoice: inv.id, reason: 'x', lines: [{ p: 'P2', q: 1 }] })).body.code, 'SAL_NOT_ON_INVOICE');
  const r = await call('POST', SA + '/returns', 'sales', { invoice: inv.id, reason: 'Defective', lines: [{ p: 'P1', q: 4 }] }); assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.match(r.body.return.no, /^RTN-MAIN-S-?\d{4}$/); assert.equal(r.body.return.total, 440); assert.equal(r.body.due, 660);
  assert.equal(await onHand('P1', 'RCV1'), before + 4);
  const j = (await sql(`select data from records where coll='journals' and data->>'ref'=$1`, [r.body.return.no])).rows[0].data;
  assert.equal(j.lines.reduce((a, l) => a + (l.dr || 0), 0), j.lines.reduce((a, l) => a + (l.cr || 0), 0)); assert.equal(j.lines.find((l) => l.acc === '1100').cr, 440);
  assert.equal((await call('POST', SA + '/returns', 'sales', { invoice: inv.id, reason: 'x', lines: [{ p: 'P1', q: 7 }] })).body.code, 'SAL_OVER_RETURN');      // only 6 left
  const rl = await call('GET', SA + '/returns/returnable/' + inv.id, 'sales'); assert.equal(rl.body.lines[0].left, 6);
  const dm = await call('POST', SA + '/returns', 'sales', { invoice: inv.id, reason: 'Broken', restock: 'damaged', lines: [{ p: 'P1', q: 1 }] }); assert.equal(dm.status, 201);
  assert.equal(await onHand('P1', 'RCV1'), before + 4);                                                 // damaged goods are not put back
  const qr = await call('POST', SA + '/returns', 'sales', { invoice: inv.id, reason: 'Check', restock: 'inspect', lines: [{ p: 'P1', q: 1 }] }); assert.equal(qr.status, 201); assert.equal(await onHand('P1', 'QRT1'), 1);
});
test('refund of a paid invoice: only what was paid above what is owed; credit note otherwise', async () => {
  const inv = await deliverInvoice([{ p: 'P2', q: 4 }]);                                                // 200, no tax
  const nr = await call('POST', SA + '/returns', 'sales', { invoice: inv.id, reason: 'Refund', method: '1000', lines: [{ p: 'P2', q: 1 }] }); assert.equal(nr.body.code, 'SAL_NO_REFUND');   // nothing paid yet
  assert.equal((await call('POST', '/erp/v1/accounting/payments', 'acct', { kind: 'inv', doc: inv.id, amt: 200, acc: '1000' })).status, 201);
  const r = await call('POST', SA + '/returns', 'sales', { invoice: inv.id, reason: 'Refund', method: '1000', lines: [{ p: 'P2', q: 2 }] }); assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.refund, 100); assert.equal(r.body.due, 0);
  const st = await call('GET', SA + '/invoices?customer=C1', 'sales'); assert.equal(st.body.rows.find((i) => i.id === inv.id).due, 0);
});
test('coupons: manager makes them; discount comes off net before tax; used-up and expired are refused; gift cards pay at delivery', async () => {
  assert.equal((await call('POST', SA + '/vouchers/coupon', 'sales', { code: 'TEN', mode: 'pct', val: 10 })).status, 403);
  assert.equal((await call('POST', SA + '/vouchers/coupon', 'mgr', { code: 'TEN', mode: 'pct', val: 10, max: 1 })).status, 201);
  assert.equal((await call('POST', SA + '/vouchers/coupon', 'mgr', { code: 'TEN', mode: 'pct', val: 10 })).status, 409);
  assert.equal((await call('POST', SA + '/vouchers/coupon', 'mgr', { code: 'OLD', mode: 'amt', val: 5, to: '2000-01-01' })).status, 201);
  assert.equal((await call('GET', SA + '/vouchers/check?code=OLD&amount=100', 'sales')).body.ok, false);
  const chk = await call('GET', SA + '/vouchers/check?code=TEN&amount=200', 'sales'); assert.equal(chk.body.discount, 20);
  const o = await call('POST', SA + '/orders', 'sales', { branch: 'B1', custId: 'C1', coupon: 'TEN', lines: [{ p: 'P1', q: 10 }] }); assert.equal(o.status, 201, JSON.stringify(o.body));
  assert.equal(o.body.order.net, 900); assert.equal(o.body.order.tax, 90); assert.equal(o.body.order.total, 990);                // 10% off 1000, tax on 900
  assert.equal((await call('POST', SA + '/orders', 'sales', { branch: 'B1', custId: 'C1', coupon: 'TEN', lines: [{ p: 'P1', q: 1 }] })).body.code, 'SAL_COUPON');   // max uses 1, already held by the open order
  assert.equal((await call('POST', SA + '/orders', 'sales', { branch: 'B1', custId: 'C1', coupon: 'NOPE', lines: [{ p: 'P1', q: 1 }] })).status, 422);
  // sell a gift card and spend part of it on a delivery
  assert.equal((await call('POST', SA + '/vouchers/gift', 'sales', { branch: 'B1', amt: 0 })).status, 422);
  const g = await call('POST', SA + '/vouchers/gift', 'sales', { branch: 'B1', amt: 300, pay: '1000' }); assert.equal(g.status, 201); const code = g.body.voucher.code; assert.match(code, /^GC-[A-Z0-9]{8}$/);
  const inv = await deliverInvoice([{ p: 'P2', q: 4 }], 'C1', [{ code, amt: 120 }]);                      // invoice 200, gift pays 120
  const list = await call('GET', SA + '/vouchers', 'sales'); assert.equal(list.body.rows.find((v) => v.code === code).balance, 180);
  const over = await loadedOrder([{ p: 'P2', q: 4 }]); assert.equal((await call('POST', SA + '/orders/' + over.id + '/deliver', 'sales', { gifts: [{ code, amt: 181 }] })).body.code, 'SAL_GIFT');
  const il = await call('GET', SA + '/invoices?customer=C1', 'sales'); assert.equal(il.body.rows.find((i) => i.id === inv.id).due, 80);
  assert.equal((await call('POST', SA + '/vouchers/' + g.body.voucher.id + '/switch', 'mgr', { on: false })).body.voucher.on, false);
  assert.equal((await call('GET', SA + '/vouchers/check?code=' + code, 'sales')).body.ok, false);
});
test('recurring invoices: manager only, one invoice per template per run, the next date moves on', async () => {
  const lines = [{ desc: 'Monthly support', q: 1, price: 500, tr: 10 }];
  assert.equal((await call('POST', SA + '/recurring', 'sales', { branch: 'B1', customer: 'C1', lines })).status, 403);
  assert.equal((await call('POST', SA + '/recurring', 'mgr', { branch: 'B1', customer: 'C1', lines: [{ desc: '', q: 1, price: 5 }] })).status, 422);
  const t = await call('POST', SA + '/recurring', 'mgr', { branch: 'B1', customer: 'C1', every: 'month', next: '2020-01-01', lines }); assert.equal(t.status, 200);
  const r1 = await call('POST', SA + '/recurring/run', 'mgr', {}); assert.equal(r1.body.count, 1); assert.equal(r1.body.made[0].invoice.total, 550); assert.match(r1.body.made[0].invoice.no, /^INV-MAIN-S-/);
  const r2_ = await call('POST', SA + '/recurring/run', 'mgr', {}); assert.equal(r2_.body.count, 1);          // one invoice per template per run: it catches up a period at a time
  const l = await call('GET', SA + '/recurring', 'sales'); assert.equal(l.body.rows[0].next, '2020-03-01'); assert.equal(l.body.rows[0].runs, 2);
  assert.equal((await call('POST', SA + '/recurring/run', 'sales', {})).status, 403);
});
test('online-store orders: confirm makes a delivery order with the web prices; paid card orders arrive paid; cancel puts stock back', async () => {
  assert.equal((await call('GET', SA + '/web', 'sales')).status, 409);                                // tables not installed yet
  await sql(`create table public.web_products (id text primary key, stock numeric not null default 0, updated_at timestamptz default now())`);
  await sql(`create table public.web_orders (id uuid primary key default gen_random_uuid(), order_no text unique not null, created_at timestamptz default now(), updated_at timestamptz default now(), status text not null default 'new', customer_name text not null, phone text not null, email text not null default '', address text not null, city text not null default '', note text default '', items jsonb not null, subtotal numeric not null, delivery_fee numeric not null default 0, total numeric not null, pay_method text not null default 'cod', pay_status text not null default 'unpaid', pay_ref text not null default '', erp_do text not null default '', erp_cust text not null default '')`);
  await sql(`insert into public.web_products(id,stock) values ('P1', 5), ('P2', 5)`);
  const mkw = async (no, status = 'new', paid = false) => (await sql(`insert into public.web_orders(order_no,customer_name,phone,address,city,items,subtotal,delivery_fee,total,pay_method,pay_status,pay_ref,status) values ($1,'Ada Web','0803 111 2222','12 Road','Lagos',$2,200,50,275,$3,$4,$5,$6) returning id`, [no, JSON.stringify([{ p: 'P2', q: 4, price: 50, name: 'Beans' }]), paid ? 'paystack' : 'cod', paid ? 'paid' : 'unpaid', paid ? 'PSK-1' : '', status])).rows[0].id;
  const id1 = await mkw('W-1', 'new', true), id2 = await mkw('W-2'), id3 = await mkw('W-3', 'confirmed');
  const l = await call('GET', SA + '/web?status=new', 'sales'); assert.equal(l.body.rows.length, 2);
  assert.equal((await call('POST', SA + '/web/' + id3 + '/confirm', 'sales')).body.code, 'SAL_WEB_STATE');
  const c = await call('POST', SA + '/web/' + id1 + '/confirm', 'sales'); assert.equal(c.status, 200, JSON.stringify(c.body)); assert.equal(c.body.order.webFee, 50); assert.equal(c.body.order.total, 250);
  assert.equal((await sql(`select status, erp_do from public.web_orders where id=$1`, [id1])).rows[0].status, 'confirmed');
  const cust = (await sql(`select count(*) c from records where coll='partners' and data->>'name'='Ada Web'`)).rows[0].c; assert.equal(cust, '1');
  assert.equal((await call('POST', SA + '/web/' + id1 + '/confirm', 'sales')).status, 409);
  await sql(`select public.wms_post_move('webseed',$1,'admin','B1','P2','DSP1',4,'adjust','seed',1,'',false)`, [ID.admin]);
  await sql(`update records set data = data || $2::jsonb where coll='dos' and id=$1`, [c.body.order.id, JSON.stringify({ status: 'loaded', picks: [{ p: 'P2', q: 4, loc: 'BIN1', lot: '' }] })]);
  const d = await call('POST', SA + '/orders/' + c.body.order.id + '/deliver', 'sales'); assert.equal(d.status, 200, JSON.stringify(d.body)); assert.equal(d.body.invoice.total, 250);
  const il = await call('GET', SA + '/invoices?customer=' + c.body.order.custId, 'sales'); assert.equal(il.body.rows[0].due, 0); assert.equal(il.body.rows[0].status, 'paid');   // paid by card
  const x = await call('POST', SA + '/web/' + id2 + '/cancel', 'sales'); assert.equal(x.status, 200); assert.equal((await sql(`select stock from public.web_products where id='P2'`)).rows[0].stock, '9');
  assert.equal((await call('POST', SA + '/web/' + id2 + '/cancel', 'sales')).status, 409);
});
test('lowest selling price and inactive products are enforced', async () => {
  await sql(`update records set data = data || '{"minSell": 95}' where coll = 'products' and id = 'P1'`);
  const low = await mkQ('mgr', [{ p: 'P1', q: 1, d: 10 }]); assert.equal(low.status, 403); assert.equal(low.body.code, 'SAL_BELOW_MIN');
  assert.equal((await mkQ('admin', [{ p: 'P1', q: 1, d: 10 }])).status, 201);
  assert.equal((await mkQ('mgr', [{ p: 'P1', q: 1, d: 2 }])).status, 201);
  await sql(`update records set data = data || '{"status": "inactive"}' where coll = 'products' and id = 'P1'`);
  assert.equal((await mkQ('mgr', [{ p: 'P1', q: 1 }])).body.code, 'SAL_ARCHIVED');
  await sql(`update records set data = data - 'minSell' - 'status' where coll = 'products' and id = 'P1'`);
});
