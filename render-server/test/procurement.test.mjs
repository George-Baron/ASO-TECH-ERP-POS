// Run: node --test test/procurement.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_pro?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_pro' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { buyer: '00000000-0000-0000-0000-0000000000e9', admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', whs: '00000000-0000-0000-0000-0000000000b1', sales: '00000000-0000-0000-0000-0000000000c1', b2: '00000000-0000-0000-0000-0000000000e1', other: '00000000-0000-0000-0000-0000000000d1' };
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
await rec('products', 'P1', { name: 'Rice', sku: 'P1', cost: 10 }); await rec('products', 'P2', { name: 'Beans', sku: 'P2', cost: 20, vendor: 'V2' }); await rec('products', 'P3', { name: 'Oil', sku: 'P3', cost: 0 });
const PR = '/erp/v1/procurement';
const mk = (who = 'mgr', lines = [{ p: 'P1', q: 10, c: 10 }], extra = {}) => call('POST', PR + '/pos', who, { branch: 'B1', vendorId: 'V1', lines, ...extra });

test('create: server numbers, totals and prices; the browser total is not trusted', async () => {
  const r = await mk('mgr', [{ p: 'P1', q: 10, c: 10, d: 10 }, { p: 'P2', q: 5 }], { total: 1, status: 'confirmed', no: 'FAKE' });
  assert.equal(r.status, 201); const o = r.body.order;
  assert.equal(o.status, 'draft'); assert.match(o.no, /^PO-MAIN-S-?\d{4}$/); assert.equal(o.total, 190);             // 10*9 + 5*20 (cost from product)
  const r2 = await mk(); assert.notEqual(r2.body.order.no, o.no);
  const g = await call('GET', PR + '/pos/' + o.id, 'whs'); assert.equal(g.body.order.total, 190);
});
test('validation and roles', async () => {
  assert.equal((await mk('mgr', [{ p: 'P1', q: 10, c: 10 }], { vendorId: 'C1' })).status, 422);                      // customer is not a vendor
  assert.equal((await mk('mgr', [{ p: 'P1', q: 10, c: 10 }], { vendorId: 'NOPE' })).status, 422);
  assert.equal((await mk('mgr', [{ p: 'P1', q: -1, c: 10 }])).status, 422);
  assert.equal((await mk('mgr', [{ p: 'P1', q: 1, c: 10, d: 150 }])).status, 422);
  assert.equal((await mk('mgr', [{ p: 'P1', q: 1, c: 10 }, { p: 'P1', q: 2, c: 10 }])).status, 422);                // duplicate line
  assert.equal((await mk('mgr', [{ p: 'GHOST', q: 1, c: 10 }])).status, 422);
  assert.equal((await mk('mgr', [])).status, 422);
  assert.equal((await mk('sales')).status, 403);
  assert.equal((await call('POST', PR + '/pos', 'b2', { branch: 'B1', vendorId: 'V1', lines: [{ p: 'P1', q: 1, c: 1 }] })).status, 403);   // another branch
  assert.equal((await call('GET', PR + '/pos', 'sales')).status, 403);
});
test('vendor prices: best price by quantity and dates is used when no cost is sent', async () => {
  assert.equal((await call('POST', PR + '/prices', 'mgr', { vendorId: 'V1', p: 'P3', price: 50, minq: 1 })).status, 200);
  assert.equal((await call('POST', PR + '/prices', 'mgr', { vendorId: 'V1', p: 'P3', price: 40, minq: 100 })).status, 200);
  assert.equal((await call('POST', PR + '/prices', 'mgr', { vendorId: 'V1', p: 'P3', price: 5, minq: 1, from: '2999-01-01' })).status, 200);   // not yet valid
  assert.equal((await call('POST', PR + '/prices', 'mgr', { vendorId: 'V1', p: 'P3', price: -1 })).status, 422);
  assert.equal((await call('POST', PR + '/prices', 'sales', { vendorId: 'V1', p: 'P3', price: 9 })).status, 403);
  let o = (await mk('mgr', [{ p: 'P3', q: 10 }])).body.order; assert.equal(o.lines[0].c, 50);
  o = (await mk('mgr', [{ p: 'P3', q: 100 }])).body.order; assert.equal(o.lines[0].c, 40);
  const best = await call('GET', PR + '/prices/best?product=P3&qty=100', 'buyer'); assert.equal(best.body.rows[0].price, 40);
});
test('confirm without a policy, then with an approval policy; rejection sends it back', async () => {
  const a = (await mk()).body.order; const s = await call('POST', `${PR}/pos/${a.id}/submit`, 'mgr'); assert.equal(s.body.order.status, 'confirmed'); assert.equal(s.body.approval.required, false);
  assert.equal((await call('POST', `${PR}/pos/${a.id}/submit`, 'mgr')).status, 409);                                    // already confirmed
  assert.equal((await call('POST', `${PR}/pos/${a.id}`, 'mgr', { lines: [{ p: 'P1', q: 1, c: 1 }] })).status, 409);      // only drafts change
  const pol = await call('POST', '/erp/v1/approvals/policies', 'admin', { name: 'PO', module: 'procurement', entity: 'po', steps: [{ level: 1, role: 'manager', limit: 1000 }, { level: 2, role: 'admin' }] }); assert.equal(pol.status, 201);
  const b = (await mk('buyer')).body.order;                                                                             // total 100, buyer is purchasing
  const sb = await call('POST', `${PR}/pos/${b.id}/submit`, 'buyer'); assert.equal(sb.body.order.status, 'awaiting'); assert.equal(sb.body.approval.required, true);
  assert.equal((await call('POST', `${PR}/pos/${b.id}/settle`, 'buyer')).status, 409);                                  // still pending
  const d = await call('POST', `/erp/v1/approvals/${sb.body.approval.request}/decide`, 'mgr', { decision: 'approve' }); assert.equal(d.body.status, 'approved');
  const st = await call('POST', `${PR}/pos/${b.id}/settle`, 'buyer'); assert.equal(st.body.order.status, 'confirmed');
  const c = (await mk('buyer')).body.order; const sc = await call('POST', `${PR}/pos/${c.id}/submit`, 'buyer');
  await call('POST', `/erp/v1/approvals/${sc.body.approval.request}/decide`, 'mgr', { decision: 'reject', comment: 'Too expensive' });
  const rj = await call('POST', `${PR}/pos/${c.id}/settle`, 'buyer'); assert.equal(rj.body.order.status, 'draft');
  const aud = await sql(`select count(*)::int as n from erp_audit where module = 'procurement' and record_id = $1`, [b.id]); assert.ok(aud.rows[0].n >= 3);
});
test('goods receipt through the existing WMS function works on a server-made order, then close short', async () => {
  const o = (await mk('mgr', [{ p: 'P1', q: 10, c: 10 }])).body.order;
  await sql(`update records set data = jsonb_set(data,'{status}','"confirmed"') where coll='po' and id=$1`, [o.id]);
  const rc = await sql(`select public.wms_receive($1,$2,$3,$4,$5,$6,$7,$8,$9) as r`, ['rcv-' + o.id, 'whs', 'warehouse', 'B1', o.id, null, 'DN1', '{}', JSON.stringify([{ line: 0, accept: 4, reject: 0 }])]);
  assert.ok(rc.rows[0].r);
  let g = (await call('GET', `${PR}/pos/${o.id}`, 'mgr')).body.order; assert.equal(g.lines[0].rec, 4); assert.equal(g.status, 'partial'); assert.equal(g.received_value, 40);
  assert.equal((await call('POST', `${PR}/pos/${o.id}/cancel`, 'mgr', { reason: 'changed my mind' })).status, 409);       // goods already received
  assert.equal((await call('POST', `${PR}/pos/${o.id}/close`, 'mgr', {})).status, 422);                                   // reason needed
  const cl = await call('POST', `${PR}/pos/${o.id}/close`, 'mgr', { reason: 'Vendor cannot supply the rest' }); assert.equal(cl.body.order.status, 'received'); assert.equal(cl.body.order.shortClosed, true);
  const mv = await sql(`select coalesce(sum((data->>'q')::numeric),0)::float8 as q from records where coll='moves' and data->>'p'='P1' and branch_id='B1'`); assert.equal(mv.rows[0].q, 4);
});
test('cancel rules', async () => {
  const o = (await mk()).body.order; const c = await call('POST', `${PR}/pos/${o.id}/cancel`, 'mgr', {}); assert.equal(c.body.order.status, 'cancelled');
  assert.equal((await call('POST', `${PR}/pos/${o.id}/cancel`, 'mgr', {})).status, 409);
  const o2 = (await mk()).body.order; await sql(`update records set data = jsonb_set(data,'{status}','"confirmed"') where coll='po' and id=$1`, [o2.id]);
  assert.equal((await call('POST', `${PR}/pos/${o2.id}/cancel`, 'mgr', {})).status, 422);                                 // reason needed once confirmed
  assert.equal((await call('POST', `${PR}/pos/${o2.id}/cancel`, 'mgr', { reason: 'Vendor closed down' })).body.order.status, 'cancelled');
});
test('edit conflict and edit of a draft', async () => {
  const o = (await mk()).body.order; const g = (await call('GET', `${PR}/pos/${o.id}`, 'mgr')).body;
  const u = await call('POST', `${PR}/pos/${o.id}`, 'mgr', { lines: [{ p: 'P1', q: 20, c: 10 }], expected_u: g.u }); assert.equal(u.status, 200); assert.equal(u.body.order.total, 200);
  assert.equal((await call('POST', `${PR}/pos/${o.id}`, 'mgr', { lines: [{ p: 'P1', q: 30, c: 10 }], expected_u: g.u })).status, 409);   // stale
  const l = await call('GET', PR + '/pos?status=draft&limit=5', 'whs'); assert.ok(l.body.rows.length > 0 && l.body.rows.every((x) => x.status === 'draft'));
});
test('purchase requests: approve, then orders are grouped by vendor', async () => {
  await rec('preqs', 'PRQ1', { no: 'PRQ-1', branchId: 'B1', lines: [{ p: 'P1', q: 5 }, { p: 'P2', q: 3 }], status: 'pending' });
  await sql(`update records set branch_id = 'B1' where coll = 'preqs'`);
  assert.equal((await call('POST', `${PR}/requests/PRQ1/orders`, 'buyer')).status, 409);                                  // not approved yet
  assert.equal((await call('POST', `${PR}/requests/PRQ1/decide`, 'buyer', { decision: 'approve' })).status, 403);
  assert.equal((await call('POST', `${PR}/requests/PRQ1/decide`, 'mgr', { decision: 'reject' })).status, 422);
  await call('POST', `${PR}/requests/PRQ1/decide`, 'mgr', { decision: 'approve' });
  const r = await call('POST', `${PR}/requests/PRQ1/orders`, 'buyer');                                                     // P1 has no vendor price or default: refused whole
  assert.equal(r.status, 422);
  await call('POST', PR + '/prices', 'mgr', { vendorId: 'V1', p: 'P1', price: 9, minq: 1 });
  const ok = await call('POST', `${PR}/requests/PRQ1/orders`, 'buyer'); assert.equal(ok.status, 201); assert.equal(ok.body.orders.length, 2);   // V1 for P1, V2 for P2
  assert.equal((await call('POST', `${PR}/requests/PRQ1/orders`, 'buyer')).status, 409);                                  // not twice
  const none = await sql(`select count(*)::int as n from records where coll='po' and data->>'note' like 'From request PRQ-1'`); assert.equal(none.rows[0].n, 2);
});

const bill = (who, po, lines, extra = {}) => call('POST', PR + '/bills', who, { poId: po, vref: 'INV-' + Math.random().toString(36).slice(2, 8), lines, ...extra });
test('vendor bill: 3-way match, ledger posting, limits', async () => {
  const o = (await mk('mgr', [{ p: 'P1', q: 10, c: 10 }, { p: 'P2', q: 5, c: 20 }])).body.order;
  assert.equal((await bill('buyer', o.id, [{ i: 0, q: 1, price: 10 }])).status, 409);                                     // draft: nothing to bill
  await sql(`update records set data = jsonb_set(data,'{status}','"confirmed"') where coll='po' and id=$1`, [o.id]);
  assert.equal((await bill('buyer', o.id, [{ i: 0, q: 1, price: 10 }])).status, 422);                                     // nothing received yet
  await sql(`select public.wms_receive($1,$2,$3,$4,$5,$6,$7,$8,$9)`, ['rb-' + o.id, 'whs', 'warehouse', 'B1', o.id, null, 'DN2', '{}', JSON.stringify([{ line: 0, accept: 10, reject: 0 }, { line: 1, accept: 2, reject: 0 }])]);
  const ok = await bill('buyer', o.id, [{ i: 0, q: 6, price: 10 }, { i: 1, q: 2, price: 20.2 }], { vref: 'INV-100' });              // 1% over on line 1: inside the 2% tolerance
  assert.equal(ok.status, 201); assert.equal(ok.body.bill.net, 100.4); assert.equal(ok.body.bill.match, 'matched'); assert.equal(ok.body.bill.variance, 0.4);
  const j = ok.body.journal; const dr = j.lines.reduce((a, l) => a + l.dr, 0), cr = j.lines.reduce((a, l) => a + l.cr, 0); assert.equal(Math.round(dr * 100), Math.round(cr * 100)); assert.equal(Math.round(cr * 100), 10040);
  assert.equal(j.lines.find((l) => l.acc === '2110').dr, 100); assert.equal(j.lines.find((l) => l.acc === '5200').dr, 0.4); assert.equal(j.lines.find((l) => l.acc === '2100').cr, 100.4);
  assert.equal((await bill('buyer', o.id, [{ i: 0, q: 1, price: 10 }], { vref: 'inv-100' })).status, 409);                // same vendor invoice number, any case
  assert.equal((await bill('buyer', o.id, [{ i: 0, q: 5, price: 10 }])).status, 422);                                     // only 4 left to bill on line 0
  const pv = await bill('buyer', o.id, [{ i: 0, q: 1, price: 12 }]); assert.equal(pv.status, 409); assert.match(pv.body.error, /price differs/i);   // 20% over, buyer cannot approve
  assert.equal((await bill('mgr', o.id, [{ i: 0, q: 1, price: 12 }])).status, 409);                                       // manager needs a reason
  const ov = await bill('mgr', o.id, [{ i: 0, q: 1, price: 12 }], { override_reason: 'Vendor price rise agreed by phone' }); assert.equal(ov.status, 201); assert.equal(ov.body.bill.match, 'override');
  const po = (await call('GET', `${PR}/pos/${o.id}`, 'mgr')).body.order; assert.equal(po.lines[0].billed, 7); assert.equal(po.lines[1].billed, 2);
  const l = await call('GET', `${PR}/bills?po=${o.id}`, 'mgr'); assert.equal(l.body.rows.length, 2);
  assert.equal((await call('POST', PR + '/bills', 'sales', { poId: o.id, vref: 'x', lines: [{ i: 0, q: 1, price: 10 }] })).status, 403);
  const aud = await sql(`select count(*)::int as n from erp_audit where module in ('procurement','accounting') and action in ('create','post') and entity in ('bill','journal')`); assert.ok(aud.rows[0].n >= 4);
});
test('a closed accounting period blocks billing and nothing is half-written', async () => {
  const o = (await mk('mgr', [{ p: 'P1', q: 5, c: 10 }])).body.order;
  await sql(`update records set data = jsonb_set(data,'{status}','"confirmed"') where coll='po' and id=$1`, [o.id]);
  await sql(`select public.wms_receive($1,$2,$3,$4,$5,$6,$7,$8,$9)`, ['rc-' + o.id, 'whs', 'warehouse', 'B1', o.id, null, 'DN3', '{}', JSON.stringify([{ line: 0, accept: 5, reject: 0 }])]);
  await rec('periods', 'PER1', { name: 'Jan 2020', start: '2020-01-01', end: '2020-01-31', status: 'closed' });
  const before = (await sql(`select count(*)::int as n from records where coll in ('bills','journals')`)).rows[0].n;
  const r = await bill('buyer', o.id, [{ i: 0, q: 5, price: 10 }], { date: '2020-01-15' }); assert.equal(r.status, 409); assert.match(r.body.error, /closed/);
  assert.equal((await sql(`select count(*)::int as n from records where coll in ('bills','journals')`)).rows[0].n, before);
  const po = (await call('GET', `${PR}/pos/${o.id}`, 'mgr')).body.order; assert.equal(po.lines[0].billed, 0);
  assert.equal((await bill('buyer', o.id, [{ i: 0, q: 5, price: 10 }])).status, 201);                                    // an open date works
});
const ret = (who, po, lines, extra = {}) => call('POST', PR + '/returns', who, { poId: po, loc: 'RCV1', reason: 'Defective', method: 'credit', lines, ...extra });
const stockAt = async (p, loc) => (await sql(`select coalesce(sum((data->>'q')::numeric),0)::float8 as q from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2`, [p, loc])).rows[0].q;
test('return to vendor: stock out, journal reversed, billed part credited, refund when already paid', async () => {
  const o = (await mk('mgr', [{ p: 'P1', q: 10, c: 10 }])).body.order;
  await sql(`update records set data = jsonb_set(data,'{status}','"confirmed"') where coll='po' and id=$1`, [o.id]);
  await sql(`select public.wms_receive($1,$2,$3,$4,$5,$6,$7,$8,$9)`, ['rr-' + o.id, 'whs', 'warehouse', 'B1', o.id, null, 'DN9', '{}', JSON.stringify([{ line: 0, accept: 10, reject: 0 }])]);
  const loc = (await sql(`select data->>'loc' as l from records where coll='moves' and data->>'ref' is not null and data->>'p'='P1' order by u desc limit 1`)).rows[0].l;
  const R = (who, lines, extra = {}) => call('POST', PR + '/returns', who, { poId: o.id, loc, reason: 'Defective', method: 'credit', lines, ...extra });
  assert.equal((await R('sales', [{ i: 0, k: 1 }])).status, 403);
  assert.equal((await R('mgr', [{ i: 0, k: 11 }])).status, 422);                                                          // more than received
  assert.equal((await R('mgr', [{ i: 0, k: 2 }], { loc: 'NOPE' })).status, 422);
  assert.equal((await R('mgr', [{ i: 0, k: 2 }], { method: '9999' })).status, 422);
  const before = await stockAt('P1', loc);
  const bl = await bill('mgr', o.id, [{ i: 0, q: 6, price: 10 }]); assert.equal(bl.status, 201);                          // 6 billed, 4 received but not yet billed
  const r1 = await R('mgr', [{ i: 0, k: 7 }]); assert.equal(r1.status, 201);                                              // 4 unbilled + 3 billed
  assert.equal(r1.body.return.total, 70); assert.equal(r1.body.return.credit, 30);
  assert.equal(await stockAt('P1', loc), before - 7);
  const po = (await call('GET', `${PR}/pos/${o.id}`, 'mgr')).body.order; assert.equal(po.lines[0].rec, 3); assert.equal(po.lines[0].billed, 3); assert.equal(po.status, 'partial');
  const jr = (await sql(`select data from records where coll='journals' and data->>'ref'=$1`, [r1.body.return.no])).rows[0].data;
  assert.equal(jr.lines.find((l) => l.acc === '1200').cr, 70); assert.equal(jr.lines.find((l) => l.acc === '2110').dr, 40); assert.equal(jr.lines.find((l) => l.acc === '2100').dr, 30);
  assert.equal((await R('mgr', [{ i: 0, k: 4 }])).status, 422);                                                           // only 3 left
  // already paid bill, return the rest for cash back
  await sql(`insert into records(coll,id,data,u,company_id) values ('payments','PYT1',$1,1,'MAIN')`, [JSON.stringify({ id: 'PYT1', kind: 'bill', doc: bl.body.bill.id, amt: 60, acc: '1000' })]);
  const r2_ = await R('mgr', [{ i: 0, k: 3 }], { method: '1000' }); assert.equal(r2_.status, 201); assert.equal(r2_.body.refund, 60);   // bill 60, fully credited (30 + 30), paid 60: all of it comes back
  const lst = await call('GET', `${PR}/returns?po=${o.id}`, 'mgr'); assert.equal(lst.body.rows.length, 2);
});
test('return needs the stock to be at the chosen location', async () => {
  const o = (await mk('mgr', [{ p: 'P2', q: 4, c: 20 }])).body.order;
  await sql(`update records set data = jsonb_set(data,'{status}','"confirmed"') where coll='po' and id=$1`, [o.id]);
  await sql(`select public.wms_receive($1,$2,$3,$4,$5,$6,$7,$8,$9)`, ['rs-' + o.id, 'whs', 'warehouse', 'B1', o.id, null, 'DN8', '{}', JSON.stringify([{ line: 0, accept: 4, reject: 0 }])]);
  const r = await call('POST', PR + '/returns', 'mgr', { poId: o.id, loc: 'BIN1', reason: 'Wrong item', method: 'credit', lines: [{ i: 0, k: 2 }] });
  assert.equal(r.status >= 400 && r.status < 500, true); const po = (await call('GET', `${PR}/pos/${o.id}`, 'mgr')).body.order; assert.equal(po.lines[0].rec, 4);   // nothing changed
});
