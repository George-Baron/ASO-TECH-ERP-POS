// Run: node --test test/claims.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_clm?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_clm' } });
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
await rec('locations', 'RCV1', { name: 'RCV1', type: 'receiving', branchId: 'B1' });
for (const [id, nm] of [['1100','Receivables'],['4000','Sales'],['4030','Delivery income'],['2200','Output tax'],['5000','Cost of sales'],['1200','Inventory'],['1000','Cash'],['1010','Bank'],['6020','Salaries']]) await rec('accounts', id, { name: nm, type: id[0] === '1' ? 'asset' : id[0] === '2' ? 'liability' : id[0] === '4' ? 'income' : 'expense' });
await rec('_settings', 'main', { taxRate: 10 }); await rec('partners', 'C1', { name: 'Big Customer', type: 'customer', address: '12 Marina' }); await rec('products', 'P1', { name: 'Rice', sku: 'P1', cost: 60, price: 100 });
for (const [id, t] of [['2100', 'liability'], ['5100', 'expense'], ['5200', 'expense'], ['1010', 'asset'], ['1000', 'asset']]) await sql(`insert into records(coll,id,data,u) values ('accounts',$1,$2,1) on conflict do nothing`, [id, JSON.stringify({ id, name: id, type: t, active: true })]);
await rec('partners', 'V1', { name: 'Supplier One', type: 'vendor', email: 'sup@x.test' }); await rec('partners', 'V2', { name: 'No Mail', type: 'vendor' });
const PR = '/erp/v1/procurement';
const mkPo = async (vendor = 'V1', rec_ = 8) => { const c = await call('POST', `${PR}/pos`, 'admin', { branch: 'B1', vendorId: vendor, lines: [{ p: 'P1', q: 10, c: 50 }] }); assert.equal(c.status, 201, JSON.stringify(c.body)); const id = c.body.order.id; await call('POST', `${PR}/pos/${id}/submit`, 'admin'); await sql(`update records set data = jsonb_set(jsonb_set(data,'{lines,0,rec}',$2::jsonb),'{status}','"partial"') where coll='po' and id=$1`, [id, String(rec_)]); return c.body.order; };
const net = async (acc) => { let d = 0; for (const j of (await sql(`select data from records where coll='journals'`)).rows) for (const l of j.data.lines) if (l.acc === acc) d += (l.dr || 0) - (l.cr || 0); return Math.round(d * 100) / 100; };
test('claims: damaged goods are limited to what arrived, short to what is missing, totals come from the order cost', async () => {
  const po = await mkPo(); const mk = (o, who = 'mgr') => call('POST', `${PR}/claims`, who, { poId: po.id, reason: 'Broken in transit', ...o });
  assert.equal((await mk({ kind: 'damaged', lines: [{ p: 'P1', q: 2 }] }, 'whs')).status, 403);
  assert.equal((await mk({ kind: 'weird' })).status, 422);
  assert.equal((await mk({ kind: 'damaged', lines: [{ p: 'P1', q: 9 }] })).body.code, 'CLM_OVER');
  assert.equal((await mk({ kind: 'damaged', lines: [{ p: 'NOPE', q: 1 }] })).body.code, 'CLM_BAD_LINE');
  const a = await mk({ kind: 'damaged', lines: [{ p: 'P1', q: 3 }] }); assert.equal(a.status, 201, JSON.stringify(a.body)); assert.equal(a.body.claim.amount, 150); assert.match(a.body.claim.no, /^VCL-MAIN-S/);
  assert.equal((await mk({ kind: 'damaged', lines: [{ p: 'P1', q: 6 }] })).body.code, 'CLM_OVER');   // 3 already claimed of 8 received
  const sh = await mk({ kind: "short", lines: [{ p: "P1", q: 2 }] }); assert.equal(sh.status, 201, JSON.stringify(sh.body)); assert.equal(sh.body.claim.amount, 100);
  assert.equal((await mk({ kind: 'short', lines: [{ p: 'P1', q: 1 }] })).body.code, 'CLM_OVER');   // 2 missing, 2 already claimed
  assert.equal((await mk({ kind: 'price' })).status, 422);
  assert.equal((await mk({ kind: 'price', amount: 75 })).body.claim.amount, 75);
});
test('claims: send queues an email once; settle posts a balanced journal; only accounts staff settle; only once', async () => {
  const po = await mkPo(); const c = (await call('POST', `${PR}/claims`, 'mgr', { poId: po.id, kind: 'damaged', reason: 'Cracked', lines: [{ p: 'P1', q: 4 }] })).body.claim;
  const s = await call('POST', `${PR}/claims/${c.id}/send`, 'mgr', {}); assert.equal(s.status, 200); assert.equal(s.body.emailed, true);
  assert.equal((await sql(`select count(*)::int n from erp_outbox where ref=$1`, ['claim:' + c.no])).rows[0].n, 1);
  assert.equal((await call('POST', `${PR}/claims/${c.id}/send`, 'mgr', {})).body.code, 'CLM_STATE');
  assert.equal((await call('POST', `${PR}/claims/${c.id}/settle`, 'mgr', {})).status, 403);
  assert.equal((await call('POST', `${PR}/claims/${c.id}/settle`, 'acct', { amount: 999 })).status, 422);
  assert.equal((await call('POST', `${PR}/claims/${c.id}/settle`, 'acct', { how: 'refund', account: '5100' })).status, 422);
  const p0 = await net('2100'), e0 = await net('5100');
  const r = await call('POST', `${PR}/claims/${c.id}/settle`, 'acct', { amount: 150 }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.claim.status, 'settled'); assert.equal(r.body.claim.written_off, 50);
  assert.equal(await net('2100') - p0, 150); assert.equal(await net('5100') - e0, -150);
  assert.equal((await call('POST', `${PR}/claims/${c.id}/settle`, 'acct', {})).body.code, 'CLM_STATE');
  const po2 = await mkPo('V2'); const c2 = (await call('POST', `${PR}/claims`, 'mgr', { poId: po2.id, kind: 'price', amount: 40, reason: 'Charged more than agreed' })).body.claim;
  const s2 = await call('POST', `${PR}/claims/${c2.id}/send`, 'mgr', {}); assert.equal(s2.body.emailed, false);
  const b0 = await net('1010'), v0 = await net('5200'); assert.equal((await call('POST', `${PR}/claims/${c2.id}/settle`, 'acct', { how: 'refund' })).status, 200); assert.equal(await net('1010') - b0, 40); assert.equal(await net('5200') - v0, -40);
});
test('claims: close with a reason, list, filter and CSV export (formula-safe)', async () => {
  const po = await mkPo(); const c = (await call('POST', `${PR}/claims`, 'mgr', { poId: po.id, kind: 'other', amount: 10, reason: '=HYPERLINK("x")' })).body.claim;
  assert.equal((await call('POST', `${PR}/claims/${c.id}/close`, 'mgr', {})).status, 422);
  assert.equal((await call('POST', `${PR}/claims/${c.id}/close`, 'mgr', { reason: 'Supplier disputes it' })).body.claim.status, 'rejected');
  assert.equal((await call('GET', `${PR}/claims?status=rejected`, 'acct')).body.rows.length >= 1, true);
  const x = (await call('GET', `${PR}/claims/export`, 'acct')).body; assert.match(x.filename, /^vendor-claims-/); assert.ok(x.csv.includes("'=HYPERLINK")); assert.equal((await call('GET', `${PR}/claims`, 'sales')).status, 403);
});

test('procurement import: checked first, all or nothing, matches by id, SKU or barcode, updates in place, formula-safe export', async () => {
  const imp = (rows, o = {}, who = 'mgr') => call('POST', `${PR}/prices/import`, who, { rows, ...o });
  const good = [{ vendor: 'V1', product: 'P1', price: 55, minq: 1 }, { vendor: 'Supplier One', product: 'P1', price: 50, minq: 10, from: '2026-01-01' }];
  assert.equal((await imp(good, {}, 'whs')).status, 403);
  const dry = (await imp(good)).body; assert.equal(dry.dryRun, true); assert.equal(dry.added, 2); assert.equal((await sql(`select count(*)::int n from records where coll='vprices'`)).rows[0].n, 0);
  const bad = (await imp([...good, { vendor: 'Nobody', product: 'P1', price: 5 }, { vendor: 'V1', product: 'P1', price: 0 }, { vendor: 'V1', product: 'P1', price: 9, minq: 1 }], { commit: true })).body; assert.equal(bad.committed, false); assert.equal(bad.errors, 3); assert.equal((await sql(`select count(*)::int n from records where coll='vprices'`)).rows[0].n, 0);
  const ok = (await imp(good, { commit: true })).body; assert.equal(ok.committed, true); assert.equal(ok.added, 2);
  const again = (await imp([{ vendor: 'V1', product: 'P1', price: 58, minq: 1 }], { commit: true })).body; assert.equal(again.changed, 1); assert.equal(again.results[0].before, 55);
  assert.equal((await sql(`select count(*)::int n from records where coll='vprices'`)).rows[0].n, 2);
  const x = (await call('GET', `${PR}/prices/export`, 'acct')).body; assert.match(x.csv, /V1,P1,Rice,58/); assert.match((await call('GET', `${PR}/pos/export`, 'acct')).body.csv, /^order,date,supplier/);
  assert.equal((await call('GET', `${PR}/prices/export`, 'sales')).status, 403);
});
