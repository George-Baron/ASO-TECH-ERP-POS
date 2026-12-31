// Run: node --test test/hr_extras.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_hr2?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_hr2' } });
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
await rec('accounts', '1010', { name: 'Bank', type: 'asset' }); await rec('accounts', '1000', { name: 'Cash', type: 'asset' });
await rec('_settings', 'main', { payDays: 30, payPension: 10, payTax: 5, leaveAnnual: 21, leaveSick: 10, leaveCarry: 5 });
const H = '/erp/v1/hr';
const mk = (who, o = {}) => call('POST', H + '/employees', who, { branchId: 'B1', name: 'Ife', title: 'Cashier', salary: 30000, start: '2025-01-01', email: 'ife@example.com', ...o });
const lv = (who, o) => call('POST', H + '/leaves', who, { type: 'annual', ...o });
let e1, e2;
test('leave balances: entitlement, proration, carry-over, enforcement, override', async () => {
  e1 = (await mk('mgr')).body.employee; e2 = (await mk('mgr', { name: 'Tolu', start: '2026-07-01', email: '' })).body.employee;
  const b = (await call('GET', H + '/leaves/balances?year=2026', 'mgr')).body; const r1 = b.rows.find((r) => r.emp === e1.id), r2 = b.rows.find((r) => r.emp === e2.id);
  assert.equal(r1.annual.entitlement, 21); assert.equal(r1.annual.carried, 5); assert.equal(r1.annual.left, 26); assert.equal(r2.annual.entitlement, 10.5); assert.equal(r2.annual.carried, 0);
  assert.equal((await call('GET', H + '/leaves/balances', 'sales')).status, 403);
  const a = (await lv('mgr', { emp: e1.id, from: '2026-03-02', to: '2026-03-26' })).body.leave; // 25 days
  assert.equal((await call('POST', H + '/leaves/' + a.id + '/decide', 'mgr', { decision: 'approve' })).status, 200);
  assert.equal((await call('GET', H + '/leaves/balances?year=2026', 'mgr')).body.rows.find((r) => r.emp === e1.id).annual.left, 1);
  const c = (await lv('mgr', { emp: e1.id, from: '2026-05-04', to: '2026-05-08' })).body.leave; // 5 days, only 1 left
  const no = await call('POST', H + '/leaves/' + c.id + '/decide', 'mgr', { decision: 'approve' }); assert.equal(no.status, 409); assert.equal(no.body.code, 'HR_NO_BALANCE');
  assert.equal((await call('POST', H + '/leaves/' + c.id + '/decide', 'mgr', { decision: 'approve', override: true })).status, 409);
  assert.equal((await call('POST', H + '/leaves/' + c.id + '/decide', 'admin', { decision: 'approve', override: true })).status, 200);
  assert.equal((await sql(`select count(*)::int n from erp_audit where action = 'override'`)).rows[0].n, 1);
  const u = (await lv('mgr', { emp: e2.id, type: 'unpaid', from: '2026-09-01', to: '2026-09-30' })).body.leave; // unpaid is never limited
  assert.equal((await call('POST', H + '/leaves/' + u.id + '/decide', 'mgr', { decision: 'approve' })).status, 200);
  const r = (await lv('mgr', { emp: e2.id, from: '2026-10-05', to: '2026-10-09' })).body.leave; assert.equal((await call('POST', H + '/leaves/' + r.id + '/decide', 'mgr', { decision: 'reject' })).status, 200);
});
let pay;
test('payslips: only after posting, print page, email queue, missing email skipped', async () => {

  const pp = await call('POST', H + '/payroll', 'mgr', { branch: 'B1', month: '2026-11' }); assert.equal(pp.status, 201, JSON.stringify(pp.body)); pay = pp.body.payroll.id;
  { const g = await call('GET', H + `/payroll/${pay}/payslip?emp=${e1.id}`, 'mgr'); assert.equal(g.status, 409, JSON.stringify(g.body)); } assert.equal((await call('POST', H + `/payroll/${pay}/payslips/email`, 'mgr', {})).status, 409);
  for (const s of ['verify', 'post']) { const x = await call('POST', H + `/payroll/${pay}/${s}`, s === 'verify' ? 'admin' : 'admin', {}); assert.equal(x.status, 200, JSON.stringify(x.body)); }
  const pr = await call('GET', H + `/payroll/${pay}/payslip?emp=${e1.id}`, 'mgr'); assert.equal(pr.status, 200); assert.match(pr.body.html, /Net pay/); assert.match(pr.body.html, /Ife/);
  assert.equal((await call('GET', H + `/payroll/${pay}/payslip?emp=nobody`, 'mgr')).status, 404); assert.equal((await call('GET', H + `/payroll/${pay}/payslip?emp=${e1.id}`, 'sales')).status, 403);
  const em = await call('POST', H + `/payroll/${pay}/payslips/email`, 'mgr', {}); assert.equal(em.status, 200); assert.equal(em.body.queued, 1); assert.equal(em.body.skipped.length, 1);
  const m = (await sql(`select * from erp_outbox where ref like 'payslip:%'`)).rows; assert.equal(m.length, 1); assert.equal(m[0].to_addr || m[0].recipient || m[0].addr, 'ife@example.com'); assert.match(m[0].body, /Net pay/);
});
test('recruitment: jobs, applicants, duplicate guard, stages, hire creates employee and closes the job', async () => {
  assert.equal((await call('POST', H + '/jobs', 'sales', { title: 'x' })).status, 403); assert.equal((await call('POST', H + '/jobs', 'mgr', { branch: 'B1', title: '' })).status, 422);
  const j = (await call('POST', H + '/jobs', 'mgr', { branch: 'B1', title: 'Store keeper', dept: 'Ops', open: 1 })).body.job;
  const ap = (o) => call('POST', H + '/applicants', 'mgr', { job: j.id, name: 'Kemi', phone: '0801', ...o });
  const a = await ap({}); assert.equal(a.status, 201); assert.equal((await ap({})).status, 409); assert.equal((await ap({ name: 'Other', phone: '', email: '' })).status, 422);
  const id = a.body.applicant.id; assert.equal((await call('POST', H + `/applicants/${id}/stage`, 'mgr', { stage: 'interview' })).body.applicant.status, 'interview');
  assert.equal((await call('POST', H + `/applicants/${id}/stage`, 'mgr', { stage: 'hired' })).status, 422);
  assert.equal((await call('POST', H + `/applicants/${id}/hire`, 'mgr', { salary: 45000 })).status, 422); // start date missing
  const h = await call('POST', H + `/applicants/${id}/hire`, 'mgr', { salary: 45000, start: '2026-12-01' }); assert.equal(h.status, 200, JSON.stringify(h.body)); assert.equal(h.body.employee.title, 'Store keeper');
  assert.equal((await call('POST', H + `/applicants/${id}/hire`, 'mgr', { salary: 45000, start: '2026-12-01' })).status, 409);
  const jl = (await call('GET', H + '/jobs', 'mgr')).body.rows.find((x) => x.id === j.id); assert.equal(jl.status, 'closed'); assert.equal(jl.hired, 1);
  assert.equal((await ap({ name: 'Late', phone: '0802' })).status, 409); // job closed
  assert.equal((await call('GET', H + '/applicants?job=' + j.id, 'mgr')).body.rows[0].jobTitle, 'Store keeper');
  assert.equal((await call('GET', H + '/employees', 'mgr')).body.rows.some((e) => e.id === h.body.employee.id), true);
});
