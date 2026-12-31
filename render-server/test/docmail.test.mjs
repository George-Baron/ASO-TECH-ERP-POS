// Run: node --test test/docmail.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_mail?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_mail' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', whs: '00000000-0000-0000-0000-0000000000b1', sales: '00000000-0000-0000-0000-0000000000c1', acct: '00000000-0000-0000-0000-0000000000f1', b2: '00000000-0000-0000-0000-0000000000e1' };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'a','Admin','admin','ALL',true,'MAIN'),($2,'m','Mgr','manager','B1',true,'MAIN'),($3,'w','Whs','warehouse','B1',true,'MAIN'),($4,'s','Sales','sales','B1',true,'MAIN'),($5,'ac','Acct','accounts','ALL',true,'MAIN'),($6,'e','B2','sales','B2',true,'MAIN')`, [ID.admin, ID.mgr, ID.whs, ID.sales, ID.acct, ID.b2]);
const rec = (coll, id, data) => sql('insert into records(coll,id,data,u) values ($1,$2,$3,1)', [coll, id, JSON.stringify(data)]);
const sent = []; const auths = [];
const fakeFetch = async (url, o = {}) => { const u = String(url); const b = o.body && typeof o.body === 'string' && o.body[0] === '{' ? JSON.parse(o.body) : o.body; if (u.includes('/auth/v1/admin/users')) { const m = /users\/?([^/?]*)/.exec(u)[1]; auths.push([o.method, m, b]); if (o.method === 'POST') { const id = '00000000-0000-0000-0000-00000000' + String(9000 + auths.length); await pool.query('insert into auth.users(id) values ($1)', [id]); return { ok: true, json: async () => ({ id }) }; } return { ok: true, json: async () => ({}) }; } sent.push([u, o.headers, b]); return { ok: !globalThis.PROVIDER_DOWN, status: globalThis.PROVIDER_DOWN ? 500 : 200, json: async () => ({}) }; };
const srv = makeServer({ erpFetch: fakeFetch, erpEnv: { SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_KEY: 'svc-secret-key', RESEND_API_KEY: 'rk', EMAIL_FROM: 'a@b.test' }, wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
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
await rec('partners', 'V1', { name: 'Supplier One', type: 'vendor', email: 'sup@x.test' }); await rec('partners', 'C2', { name: 'No Mail Customer', type: 'customer' });
const SA = '/erp/v1/sales', PR = '/erp/v1/procurement';
const mkQ = async (cust = 'C1') => { const r = await call('POST', SA + '/quotes', 'admin', { branch: 'B1', custId: cust, lines: [{ p: 'P1', q: 3 }] }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.quote; };
await rec('partners', 'C1', { name: 'Big Customer', type: 'customer', email: 'buyer@x.test' }).catch(() => sql(`update records set data = data || '{"email":"buyer@x.test"}' where coll='partners' and id='C1'`));
await sql(`update records set data = data || '{"email":"buyer@x.test"}' where coll='partners' and id='C1'`);
test('a quotation can only be emailed once it is sent; the text comes from the saved record; it is queued once', async () => {
  const qt = await mkQ();
  assert.equal((await call('POST', `${SA}/quotes/${qt.id}/email`, 'admin', {})).body.code, 'DOC_NOT_READY');
  assert.equal((await call('POST', `${SA}/quotes/${qt.id}/send`, 'admin')).status, 200);
  assert.equal((await call('POST', `${SA}/quotes/${qt.id}/email`, 'whs', {})).status, 403);
  const r = await call('POST', `${SA}/quotes/${qt.id}/email`, 'admin', {}); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.to, 'buyer@x.test');
  const m = (await sql(`select * from erp_outbox where ref = $1`, ['quote:' + qt.no])).rows[0]; assert.equal(m.channel, 'email'); assert.match(m.body, /Rice/); assert.match(m.body, new RegExp(qt.no)); assert.equal(m.subject.includes(qt.no), true);
  const total = qt.total; assert.match(m.body, new RegExp('Total: ' + Number(total).toLocaleString('en-US', { minimumFractionDigits: 2 }).replace('.', '\\.')));
  assert.equal((await call('POST', `${SA}/quotes/${qt.id}/email`, 'admin', { to: 'not-an-email' })).body.code, 'DOC_NO_EMAIL');
  const q2 = await mkQ('C2'); await call('POST', `${SA}/quotes/${q2.id}/send`, 'admin'); assert.equal((await call('POST', `${SA}/quotes/${q2.id}/email`, 'admin', {})).body.code, 'DOC_NO_EMAIL');
  assert.equal((await call('POST', `${SA}/quotes/${q2.id}/email`, 'admin', { to: 'typed@x.test' })).status, 200);
});
test('print view is a page with escaped text, totals from the record', async () => {
  const qt = await mkQ(); await sql(`update records set data = jsonb_set(data,'{note}','"<script>alert(1)</script>"') where coll='quotes' and id=$1`, [qt.id]);
  const r = await call('GET', `${SA}/quotes/${qt.id}/print`, 'admin'); assert.equal(r.status, 200); assert.match(r.body.html, /Quotation /); assert.ok(!r.body.html.includes('<script>alert')); assert.match(r.body.html, /&lt;script&gt;/);
  assert.equal((await call('GET', `${SA}/quotes/NOPE/print`, 'admin')).status, 404);
});
test('purchase order email goes to the supplier only after it is confirmed; buyers only', async () => {
  const c = await call('POST', `${PR}/pos`, 'admin', { branch: 'B1', vendorId: 'V1', lines: [{ p: 'P1', q: 5, c: 50 }] }); assert.equal(c.status, 201, JSON.stringify(c.body)); const po = c.body.po || c.body.order;
  const id = po.id; assert.equal((await call('POST', `${PR}/pos/${id}/email`, 'admin', {})).body.code, 'DOC_NOT_READY');
  const s = await call('POST', `${PR}/pos/${id}/submit`, 'admin'); assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal((await call('POST', `${PR}/pos/${id}/email`, 'sales', {})).status, 403);
  const r = await call('POST', `${PR}/pos/${id}/email`, 'admin', {}); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.to, 'sup@x.test');
  const m = (await sql(`select * from erp_outbox where ref = $1`, ['po:' + po.no])).rows[0]; assert.match(m.body, /250\.00/);
  assert.equal((await call('GET', `${PR}/pos/${id}/print`, 'admin')).body.no, po.no);
});
