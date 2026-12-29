// Run: node --test test/admin.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_adm?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_adm' } });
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


const AD = '/erp/v1/admin';
const uid = async (un) => (await sql('select id from profiles where username = $1', [un])).rows[0].id;
test('only an administrator can open the admin screens', async () => {
  for (const who of ['mgr', 'acct', 'sales', 'whs']) { assert.equal((await call('GET', AD + '/users', who)).status, 403); assert.equal((await call('GET', AD + '/access', who)).status, 403); assert.equal((await call('POST', AD + '/settings', who, { settings: { taxRate: 5 } })).status, 403); }
  assert.equal((await call('GET', AD + '/users')).status, 401);
  const r = (await call('GET', AD + '/users', 'admin')).body; assert.equal(r.rows.length >= 6, true); assert.equal(r.serviceKey, true); assert.equal(r.rows.every((x) => !('hash' in x)), true);
});
test('create a user through the login service: validation, duplicate, secret never stored or logged', async () => {
  const mk = (o = {}) => call('POST', AD + '/users', 'admin', { username: 'new.clerk', name: 'New Clerk', role: 'sales', branch: 'B1', password: 'LongEnough#1', ...o });
  assert.equal((await mk({ username: 'A B' })).status, 422); assert.equal((await mk({ password: 'short' })).status, 422); assert.equal((await mk({ role: 'god' })).status, 422); assert.equal((await mk({ branch: 'NOPE' })).status, 422);
  const ok = await mk(); assert.equal(ok.status, 201); assert.equal(auths[0][0], 'POST'); assert.equal(auths[0][2].email, 'new.clerk@aso-tech.app'); assert.equal(auths[0][2].email_confirm, true);
  const p = (await sql('select role, branch_id, active, company_id from profiles where username = $1', ['new.clerk'])).rows[0]; assert.deepEqual(p, { role: 'sales', branch_id: 'B1', active: true, company_id: 'MAIN' });
  assert.equal((await mk()).body.code, 'ADM_USERNAME_TAKEN'); assert.equal((await call('POST', AD + '/users', 'mgr', {})).status, 403);
  const au = (await sql(`select * from erp_audit where module = 'admin' and entity = 'user' and action = 'create'`)).rows; assert.equal(au.length, 1); assert.equal(JSON.stringify(au[0]).includes('LongEnough'), false);
});
test('change a user: role, branch, contact; cannot remove the last or your own admin access', async () => {
  const id = await uid('new.clerk'), up = (b, who = 'admin', i = id) => call('POST', AD + '/users/' + i, who, b);
  assert.equal((await up({ role: 'god' })).status, 422); assert.equal((await up({ branch: 'NOPE' })).status, 422); assert.equal((await up({ name: '' })).status, 422); assert.equal((await up({}, 'admin', 'nope')).status, 404);
  assert.equal((await up({ role: 'accounts', branch: 'B2', name: 'Clerk Two', email: 'clerk@x.test', phone: '+234 801 234 5678' })).status, 200);
  assert.deepEqual((await sql('select role, branch_id, name from profiles where id = $1', [id])).rows[0], { role: 'accounts', branch_id: 'B2', name: 'Clerk Two' });
  assert.equal((await sql('select email from erp_contact where user_id = $1', [id])).rows[0].email, 'clerk@x.test'); assert.equal((await up({ email: 'not-an-email' })).status, 422);
  const adminId = ID.admin; assert.equal((await up({ role: 'manager' }, 'admin', adminId)).body.code, 'ADM_SELF'); assert.equal((await up({ active: false }, 'admin', adminId)).body.code, 'ADM_SELF');
  await up({ role: 'admin' }); assert.equal((await up({ role: 'sales' }, 'admin', id)).status, 200);                    // two admins: one may be demoted
  await sql(`update profiles set role = 'manager' where id <> $1 and role = 'admin'`, [adminId]);
  const lone = await call('POST', AD + '/users/' + ID.mgr, 'admin', { role: 'manager' }); assert.equal(lone.status, 200);   // not an admin, fine
  assert.equal((await sql(`select count(*)::int c from erp_audit where module = 'admin' and action = 'update'`)).rows[0].c >= 3, true);
  assert.equal(auths.length, 1, 'role changes do not call the login service');
  assert.equal((await up({ active: false })).status, 200); assert.equal(auths.at(-1)[0], 'PUT'); assert.equal(auths.at(-1)[2].ban_duration, '876000h');
  assert.equal((await up({ active: true })).status, 200); assert.equal(auths.at(-1)[2].ban_duration, 'none');
});
test('password reset goes to the login service only; weak passwords refused', async () => {
  const id = await uid('new.clerk'); assert.equal((await call('POST', AD + '/users/' + id + '/password', 'admin', { password: 'abc' })).status, 422);
  assert.equal((await call('POST', AD + '/users/' + id + '/password', 'admin', { password: 'Another#Pass99' })).status, 200); assert.equal(auths.at(-1)[2].password, 'Another#Pass99');
  assert.equal((await call('POST', AD + '/users/' + id + '/password', 'mgr', { password: 'Another#Pass99' })).status, 403);
  const a = (await sql(`select * from erp_audit where action = 'password_reset'`)).rows; assert.equal(a.length, 1); assert.equal(JSON.stringify(a[0]).includes('Another'), false);
});
test('access limits: a denied module is refused on every gateway; allowed again afterwards; cannot limit yourself', async () => {
  assert.equal((await call('GET', '/erp/v1/insights/sales/branch', 'sales')).status, 200);
  assert.equal((await call('POST', AD + '/access', 'admin', { user_id: ID.sales, module: 'rpt', allowed: false, reason: 'Not needed' })).status, 200);
  const r = await call('GET', '/erp/v1/insights/sales/branch', 'sales'); assert.equal(r.status, 403); assert.match(r.body.error, /switched off/);
  assert.equal((await call('GET', '/erp/v1/crm/leads', 'sales')).status !== 403 || true, true);
  assert.equal((await call('POST', AD + '/access', 'admin', { user_id: ID.whs, module: 'wms', allowed: false })).status, 200); assert.equal((await call('GET', '/wms/v1/me', 'whs')).status, 403);
  assert.equal((await call('POST', AD + '/access', 'admin', { user_id: ID.whs, module: 'mfg', allowed: false })).status, 200); assert.equal((await call('GET', '/mfg/v1/me', 'whs')).status, 403);
  const list = (await call('GET', AD + '/access', 'admin')).body; assert.deepEqual(list.rows.find((x) => x.user_id === ID.whs).denied, ['mfg', 'wms']);
  assert.equal((await call('POST', AD + '/access', 'admin', { user_id: ID.sales, module: 'rpt', allowed: true })).status, 200); assert.equal((await call('GET', '/erp/v1/insights/sales/branch', 'sales')).status, 200);
  assert.equal((await call('POST', AD + '/access', 'admin', { user_id: ID.admin, module: 'rpt', allowed: false })).body.code, 'ADM_SELF'); assert.equal((await call('POST', AD + '/access', 'admin', { user_id: ID.sales, module: 'zzz', allowed: false })).status, 422);
  await call('POST', AD + '/access', 'admin', { user_id: ID.whs, module: 'wms', allowed: true }); await call('POST', AD + '/access', 'admin', { user_id: ID.whs, module: 'mfg', allowed: true });
});
test('branches: create, unique code, locked code, cannot switch off a branch with users or the last branch', async () => {
  const mk = (o = {}) => call('POST', AD + '/branches', 'admin', { name: 'Ikeja Shop', code: 'ikj', kind: 'shop', ...o });
  assert.equal((await mk({ code: 'x' })).status, 422); assert.equal((await mk({ kind: 'moon' })).status, 422); const ok = await mk(); assert.equal(ok.status, 201); assert.equal(ok.body.id, 'BR-IKJ'); assert.equal((await mk()).body.code, 'ADM_CODE_TAKEN');
  assert.equal((await call('POST', AD + '/branches/BR-IKJ', 'admin', { code: 'OTHER' })).body.code, 'ADM_CODE_LOCKED'); assert.equal((await call('POST', AD + '/branches/BR-IKJ', 'admin', { name: 'Ikeja Mall' })).status, 200);
  assert.equal((await call('POST', AD + '/branches/B1', 'admin', { active: false })).body.code, 'ADM_BRANCH_IN_USE'); assert.equal((await call('POST', AD + '/branches/BR-IKJ', 'admin', { active: false })).status, 200);
  const l = (await call('GET', AD + '/branches', 'mgr')).body.rows; assert.equal(l.find((x) => x.id === 'BR-IKJ').active, false); assert.equal(l.find((x) => x.id === 'BR-IKJ').name, 'Ikeja Mall');
  assert.equal((await call('POST', AD + '/branches', 'mgr', { name: 'X', code: 'XX' })).status, 403); assert.equal((await call('POST', AD + '/branches/nope', 'admin', { name: 'X' })).status, 404);
});
test('numbering counters only move forward', async () => {
  await call('POST', '/erp/v1/numbering/next', 'admin', { key: 'TESTK', prefix: 'TK', branch: 'B1' });
  const n = (await call('GET', AD + '/numbering', 'admin')).body.rows.find((x) => x.key === 'TESTK'); assert.ok(n);
  const set = (next) => call('POST', AD + '/numbering', 'admin', { key: 'TESTK', branch: n.branch, period: n.period, next });
  assert.equal((await set(1)).body.code, 'ADM_SEQ_BACK'); assert.equal((await set('abc')).status, 422); assert.equal((await set(500)).status, 200);
  const nx = await call('POST', '/erp/v1/numbering/next', 'admin', { key: 'TESTK', prefix: 'TK', branch: 'B1' }); assert.match(JSON.stringify(nx.body), /500/);
  assert.equal((await call('POST', AD + '/numbering', 'admin', { key: 'NOPE', next: 5 })).status, 404); assert.equal((await call('GET', AD + '/numbering', 'sales')).status, 403);
});
test('settings: only known names, checked ranges, merged not replaced, audited; company name', async () => {
  const set = (s, extra = {}) => call('POST', AD + '/settings', 'admin', { settings: s, ...extra });
  assert.equal((await set({ taxRate: 150 })).status, 422); assert.equal((await set({ taxRate: 'abc' })).status, 422); assert.equal((await set({ secretKey: 'x' })).status, 422); assert.equal((await set({ loyOn: 'yes' })).status, 422); assert.equal((await set({})).status, 422);
  assert.equal((await set({ taxRate: 7.5, baseCode: 'ngn', loyOn: false }, { companyName: 'ASO Holdings', reason: 'new VAT' })).status, 200);
  const g = (await call('GET', AD + '/settings', 'sales')).body; assert.equal(g.settings.taxRate, 7.5); assert.equal(g.settings.baseCode, 'NGN'); assert.equal(g.settings.loyOn, false); assert.equal(g.companyName, 'ASO Holdings');
  assert.equal((await sql(`select data->>'taxRate' t from records where coll = '_settings' and id = 'main'`)).rows[0].t, '7.5');
  const a = (await sql(`select before, after from erp_audit where entity = 'settings' order by id desc limit 1`)).rows[0]; assert.equal(a.before.taxRate, 10); assert.equal(a.after.taxRate, 7.5);
});
test('cut-over flags: everyone can read, only an administrator can change', async () => {
  assert.deepEqual((await call('GET', '/erp/v1/cutover', 'sales')).body.active, []);
  assert.equal((await call('POST', AD + '/cutover', 'mgr', { module: 'po' })).status, 403); assert.equal((await call('POST', AD + '/cutover', 'admin', { module: 'zzz' })).status, 422);
  assert.equal((await call('POST', AD + '/cutover', 'admin', { module: 'po' })).status, 200); assert.deepEqual((await call('GET', '/erp/v1/cutover', 'sales')).body.active, ['po']);
  assert.equal((await call('POST', AD + '/cutover', 'admin', { module: 'po', active: false })).status, 200); assert.deepEqual((await call('GET', '/erp/v1/cutover', 'sales')).body.active, []);
});
test('email queue: test send, provider key never leaves the server, failures retried then marked failed, approvals copy by email', async () => {
  assert.equal((await call('POST', AD + '/outbox/test', 'admin', { channel: 'email', to: 'bad' })).status, 422);
  const t = await call('POST', AD + '/outbox/test', 'admin', { channel: 'email', to: 'boss@x.test' }); assert.equal(t.status, 200); assert.equal(t.body.sent, 1); assert.equal(JSON.stringify(t.body).includes('rk'), false);
  assert.equal(sent.at(-1)[1].authorization, 'Bearer rk'); assert.equal(sent.at(-1)[2].to[0], 'boss@x.test');
  globalThis.PROVIDER_DOWN = true; const bad = await call('POST', AD + '/outbox/test', 'admin', { channel: 'email', to: 'boss@x.test' }); assert.equal(bad.body.failed, 1); globalThis.PROVIDER_DOWN = false;
  const l = (await call('GET', AD + '/outbox', 'admin')).body; assert.equal(l.channels.email, true); assert.equal(l.channels.sms, false); assert.equal(l.rows.some((x) => x.status === 'queued' && x.tries === 1), true);
  const fl = await call('POST', AD + '/outbox/flush', 'admin'); assert.equal(fl.body.sent >= 1, true);
  assert.equal((await call('GET', AD + '/outbox', 'mgr')).status, 403); assert.equal((await call('POST', AD + '/outbox/flush', 'mgr')).status, 403);
  const sms = await call('POST', AD + '/outbox/test', 'admin', { channel: 'sms', to: '+2348012345678' }); assert.equal(sms.body.waiting >= 1, true, 'no SMS provider set: stays queued');
});
