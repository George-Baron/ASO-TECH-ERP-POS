// Run: node --test test/erp.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_erp?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '40';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_erp' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', cash: '00000000-0000-0000-0000-0000000000c1', other: '00000000-0000-0000-0000-0000000000d1', off: '00000000-0000-0000-0000-0000000000e1', aud: '00000000-0000-0000-0000-0000000000f1' };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into erp_company(id,name) values ('CO2','Second company')`);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'a','Admin','admin','ALL',true,'MAIN'),($2,'m','Mgr','manager','B1',true,'MAIN'),($3,'c','Cash','sales','B1',true,'MAIN'),($4,'o','OtherCo','admin','ALL',true,'CO2'),($5,'x','Off','manager','B1',false,'MAIN'),($6,'au','Auditor','auditor','ALL',true,'MAIN')`, [ID.admin, ID.mgr, ID.cash, ID.other, ID.off, ID.aud]);
await sql(`insert into records(coll,id,branch_id,data,u) values ('branches','B1','B1','{"name":"Main"}',1),('branches','B2','B2','{"name":"Shop 2"}',1)`);
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, hdr = {}) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json', ...hdr }; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length));
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => { let b = d; try { b = JSON.parse(d); } catch {} res({ status: r.statusCode, body: b, headers: r.headers }); }); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
test.after(async () => { srv.close(); await pool.end(); });

test('health is open, everything else needs a valid sign-in', async () => {
  assert.equal((await call('GET', '/erp/v1/health')).body.ok, true);
  assert.equal((await call('GET', '/erp/v1/me')).status, 401);
  const bad = await call('GET', '/erp/v1/me', null, null, { authorization: 'Bearer ' + 'x'.repeat(30) }); assert.equal(bad.status, 401);
  assert.equal((await call('GET', '/erp/v1/me', 'off')).status, 403);
});
test('me returns the identity the server derived, ignoring anything the browser claims', async () => {
  const r = await call('GET', '/erp/v1/me', 'cash', null, { 'x-role': 'admin', 'x-company': 'CO2', 'x-user': ID.admin, 'x-branch': 'B2' });
  assert.equal(r.body.user.role, 'sales'); assert.equal(r.body.user.branch, 'B1'); assert.equal(r.body.user.company, 'MAIN'); assert.equal(r.body.user.id, ID.cash);
  const o = await call('GET', '/erp/v1/me', 'other'); assert.equal(o.body.user.company, 'CO2'); assert.equal(o.body.company.name, 'Second company');
});
test('request ids: accepted when well formed, generated otherwise, echoed and in errors', async () => {
  const a = await call('GET', '/erp/v1/me', 'admin', null, { 'x-request-id': 'req-abcdef123456' }); assert.equal(a.headers['x-request-id'], 'req-abcdef123456'); assert.equal(a.body.request_id, 'req-abcdef123456');
  const b = await call('GET', '/erp/v1/me', 'admin', null, { 'x-request-id': 'bad id!!' }); assert.match(b.headers['x-request-id'], /^[0-9a-f-]{36}$/);
  const e = await call('GET', '/erp/v1/nope', 'admin'); assert.equal(e.status, 404); assert.ok(e.body.request_id);
});
test('numbering: atomic, per company, per branch, per period, validated, audited', async () => {
  const n1 = (await call('POST', '/erp/v1/numbering/next', 'admin', { key: 'INV', prefix: 'INV' })).body.number;
  const n2 = (await call('POST', '/erp/v1/numbering/next', 'admin', { key: 'INV', prefix: 'INV' })).body.number;
  assert.equal(n1, 'INV-00001'); assert.equal(n2, 'INV-00002');
  const other = (await call('POST', '/erp/v1/numbering/next', 'other', { key: 'INV', prefix: 'INV' })).body.number; assert.equal(other, 'INV-00001', 'another company has its own counter');
  const per = (await call('POST', '/erp/v1/numbering/next', 'mgr', { key: 'GRN', perBranch: true, period: '2026-12' })).body.number; assert.equal(per, 'GRN-2026-12-00001');
  assert.equal((await call('POST', '/erp/v1/numbering/next', 'admin', { key: 'bad key!' })).status, 422);
  assert.equal((await call('POST', '/erp/v1/numbering/next', 'admin', { key: 'GRN', perBranch: true })).status, 400, 'head office must pick a branch');
  assert.equal((await call('POST', '/erp/v1/numbering/next', 'aud', { key: 'INV' })).status, 403);
  // 25 parallel requests: no duplicates
  const all = await Promise.all(Array.from({ length: 25 }, () => call('POST', '/erp/v1/numbering/next', 'admin', { key: 'PAR' })));
  assert.equal(new Set(all.map((x) => x.body.number)).size, 25);
  const a = await sql(`select count(*)::int n from erp_audit where module='foundation' and action='next'`); assert.ok(a.rows[0].n >= 29);
});
test('idempotency: the same key returns the first answer, a different body with the same key is refused', async () => {
  const k = { 'idempotency-key': 'once-12345' };
  const a = await call('POST', '/erp/v1/numbering/next', 'admin', { key: 'IDM' }, k), b = await call('POST', '/erp/v1/numbering/next', 'admin', { key: 'IDM' }, k);
  assert.equal(a.body.number, b.body.number); assert.equal(b.body.replayed, true);
  assert.equal((await call('POST', '/erp/v1/numbering/next', 'admin', { key: 'IDX' }, k)).status, 409);
  assert.equal((await call('POST', '/erp/v1/numbering/next', 'admin', { key: 'IDM' })).body.number, 'IDM-00002');
});
test('audit log: scoped to the company, role-limited, filterable, and cannot be changed', async () => {
  const a = await call('GET', '/erp/v1/audit?module=foundation&limit=5', 'admin'); assert.equal(a.status, 200); assert.ok(a.body.rows.length > 0 && a.body.rows.length <= 5);
  assert.ok(a.body.rows.every((x) => x.module === 'foundation')); assert.ok(a.body.rows[0].request_id);
  assert.equal((await call('GET', '/erp/v1/audit', 'cash')).status, 403);
  assert.equal((await call('GET', '/erp/v1/audit', 'aud')).status, 200);
  const o = await call('GET', '/erp/v1/audit?limit=200', 'other'); assert.ok(o.body.rows.every((x) => x.user_name === 'OtherCo'), 'another company sees only its own events');
  const m = await call('GET', '/erp/v1/audit?limit=200', 'mgr'); assert.ok(m.body.rows.every((x) => x.branch_id === 'B1'), 'a branch manager sees only their branch');
  await assert.rejects(sql(`update erp_audit set action='x'`), /ERP_AUDIT_LOCKED/);
  await assert.rejects(sql(`delete from erp_audit`), /ERP_AUDIT_LOCKED/);
  await assert.rejects(sql(`truncate erp_audit`), /ERP_AUDIT_LOCKED/);
  await assert.rejects(sql(`set role authenticated; insert into erp_audit(module,entity,action) values ('x','y','z')`), /permission denied/);
  await sql('reset role');
});
test('rate limit answers 429 with Retry-After', async () => {
  let hit = null; for (let i = 0; i < 60 && !hit; i++) { const r = await call('GET', '/erp/v1/me', 'aud'); if (r.status === 429) hit = r; }
  assert.ok(hit, 'limit reached'); assert.ok(Number(hit.headers['retry-after']) >= 1); assert.equal(hit.body.code, 'ERP_RATE_LIMITED');
  assert.equal((await call('GET', '/erp/v1/me', 'admin')).status, 200, 'another user is not affected');
});
test('browser can call it from another origin (CORS preflight)', async () => {
  const r = await call('OPTIONS', '/erp/v1/me', null, null, { origin: 'https://example.test' }); assert.equal(r.status, 204);
  assert.match(String(r.headers['access-control-allow-headers']), /x-request-id/);
});
test('existing warehouse and report APIs still work next to it', async () => {
  assert.equal((await call('GET', '/wms/v1/health')).status, 200);
  assert.equal((await call('GET', '/report/v1/status', 'admin')).status, 200);
});
