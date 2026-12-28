// Run: node --test test/hr.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_hr?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_hr' } });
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
await rec('_settings', 'main', { payDays: 30, payPension: 10, payTax: 5 });
const H = '/erp/v1/hr';
let e1, e2;
test('employees: HR only, branch scope, validation, salary history, number', async () => {
  const mk = (who, o = {}) => call('POST', H + '/employees', who, { branchId: 'B1', name: 'Ife', title: 'Cashier', salary: 30000, start: '2026-01-01', ...o });
  const a = await mk('mgr'); assert.equal(a.status, 201); e1 = a.body.employee; assert.match(e1.no, /^EMP-MAIN-S-?\d{4}$/); assert.equal(e1.salaryHistory.length, 1);
  e2 = (await mk('mgr', { name: 'Tolu', salary: 60000, start: '2026-11-16' })).body.employee;
  assert.equal((await mk('sales')).status, 403); assert.equal((await mk('acct')).status, 403); assert.equal((await mk('mgr', { branchId: 'B2' })).status, 403);
  assert.equal((await mk('mgr', { name: '' })).status, 422); assert.equal((await mk('mgr', { salary: -1 })).status, 422); assert.equal((await mk('mgr', { start: '' })).status, 422); assert.equal((await mk('mgr', { end: '2025-01-01' })).status, 422); assert.equal((await mk('mgr', { email: 'bad' })).status, 422);
  const u = await call('POST', H + '/employees/' + e1.id, 'mgr', { salary: 33000 }); assert.equal(u.body.employee.salaryHistory.length, 2);
  await call('POST', H + '/employees/' + e1.id, 'mgr', { salary: 30000 });
  assert.equal((await call('GET', H + '/employees', 'sales')).status, 403); assert.equal((await call('GET', H + '/employees', 'mgr')).body.rows.length, 2);
  assert.equal((await call('GET', H + '/employees', 'b2')).status, 403);
});
test('attendance: statuses, future day, not-employed day, clear', async () => {
  const at = (o) => call('POST', H + '/attendance', 'mgr', { emp: e1.id, date: '2026-11-03', status: 'absent', ...o });
  assert.equal((await at({})).status, 200); assert.equal((await at({ date: '2026-11-04' })).status, 200); assert.equal((await at({ date: '2026-11-05' })).status, 200);
  assert.equal((await at({ status: 'bogus' })).status, 422); assert.equal((await at({ date: '2099-01-01' })).status, 422); assert.equal((await at({ emp: e2.id, date: '2026-11-03' })).status, 422);
  assert.equal((await call('GET', H + '/attendance?branch=B1&date=2026-11-03', 'mgr')).body.rows.find((r) => r.emp === e1.id).status, 'absent');
  assert.equal((await at({ date: '2026-11-05', status: '' })).body.cleared, true); assert.equal((await at({ date: '2026-11-05' })).status, 200);
  assert.equal((await call('POST', H + '/attendance', 'sales', { emp: e1.id, date: '2026-11-03', status: 'present' })).status, 403);
});
let lv;
test('leave: overlap, dates, decision once, approve overlap', async () => {
  const rq = (o = {}) => call('POST', H + '/leaves', 'mgr', { emp: e1.id, from: '2026-11-10', to: '2026-11-11', type: 'unpaid', ...o });
  const a = await rq(); assert.equal(a.status, 201); lv = a.body.leave; assert.equal(lv.days, 2);
  assert.equal((await rq({ from: '2026-11-11', to: '2026-11-12' })).body.code, 'HR_LEAVE_OVERLAP'); assert.equal((await rq({ from: '2026-11-12', to: '2026-11-11' })).status, 422); assert.equal((await rq({ type: 'party', from: '2026-12-01', to: '2026-12-01' })).status, 422);
  assert.equal((await call('POST', H + '/leaves/' + lv.id + '/decide', 'sales', { decision: 'approve' })).status, 403);
  assert.equal((await call('POST', H + '/leaves/' + lv.id + '/decide', 'mgr', { decision: 'maybe' })).status, 422);
  assert.equal((await call('POST', H + '/leaves/' + lv.id + '/decide', 'mgr', { decision: 'approve' })).body.leave.status, 'approved'); assert.equal((await call('POST', H + '/leaves/' + lv.id + '/decide', 'mgr', { decision: 'reject' })).status, 409);
  const rej = (await rq({ from: '2026-12-01', to: '2026-12-02', type: 'annual' })).body.leave; await call('POST', H + '/leaves/' + rej.id + '/decide', 'mgr', { decision: 'reject' });
  assert.equal((await rq({ from: '2026-12-01', to: '2026-12-02', type: 'annual' })).status, 201);               // a rejected request does not block
});
let run;
test('payroll: server calculation, one run per branch and month, future month refused', async () => {
  assert.equal((await call('POST', H + '/payroll', 'sales', { branch: 'B1', month: '2026-11' })).status, 403); assert.equal((await call('POST', H + '/payroll', 'admin', { branch: 'B1', month: '2027-06' })).status, 422); assert.equal((await call('POST', H + '/payroll', 'admin', { branch: 'B1', month: 'nov' })).status, 422);
  assert.equal((await call('POST', H + '/payroll', 'admin', { branch: 'B1', month: '2025-01' })).status, 422);        // nobody employed yet
  const r = await call('POST', H + '/payroll', 'admin', { branch: 'B1', month: '2026-11', totals: { net: 1 }, lines: [] }); assert.equal(r.status, 201); run = r.body.payroll;
  assert.match(run.no, /^PAY-MAIN-S-?\d{4}$/); assert.deepEqual(run.totals, { gross: 55000, pension: 5500, tax: 2475, net: 47025 });
  const l1 = run.lines.find((l) => l.emp === e1.id), l2 = run.lines.find((l) => l.emp === e2.id); assert.equal(l1.offDays, 5); assert.equal(l1.net, 21375); assert.equal(l2.offDays, 15); assert.equal(l2.net, 25650);
  assert.equal((await call('POST', H + '/payroll', 'admin', { branch: 'B1', month: '2026-11' })).body.code, 'HR_PAY_EXISTS');
});
test('maker-checker, posting to accounts, paying, and locking', async () => {
  const P = H + '/payroll/' + run.id + '/';
  assert.equal((await call('POST', P + 'post', 'mgr', {})).status, 409);                                              // not verified yet
  assert.equal((await call('POST', P + 'verify', 'admin', {})).body.code, 'HR_SAME_PERSON');                           // preparer cannot verify while another HR manager exists
  assert.equal((await call('POST', P + 'verify', 'sales', {})).status, 403);
  assert.equal((await call('POST', P + 'verify', 'mgr', {})).body.payroll.status, 'verified');
  const po = await call('POST', P + 'post', 'admin', {}); assert.equal(po.status, 200); assert.equal(po.body.payroll.status, 'posted');
  const j = (await sql(`select data from records where coll='journals' and data->>'ref'=$1`, ['Payroll ' + run.no])).rows[0].data; const by = Object.fromEntries(j.lines.map((l) => [l.acc, l.dr || -l.cr])); assert.deepEqual(by, { 6020: 55000, 2320: -47025, 2310: -7975 });
  assert.equal((await call('POST', P + 'post', 'admin', {})).status, 409); assert.equal((await call('POST', P + 'cancel', 'admin', {})).status, 409);
  assert.equal((await call('POST', H + '/attendance', 'mgr', { emp: e1.id, date: '2026-11-20', status: 'absent' })).body.code, 'HR_PAY_LOCKED');
  assert.equal((await call('POST', H + '/leaves', 'mgr', { emp: e1.id, from: '2026-11-25', to: '2026-11-26' })).body.code, 'HR_PAY_LOCKED');
  assert.equal((await call('POST', P + 'pay', 'admin', { account: '5000' })).status, 422);
  const pd = await call('POST', P + 'pay', 'admin', { account: '1010' }); assert.equal(pd.body.payroll.status, 'paid');
  const bal = (await sql(`select sum(case when l->>'acc'='2320' then coalesce((l->>'dr')::numeric,0)-coalesce((l->>'cr')::numeric,0) end) as b from records j, jsonb_array_elements(j.data->'lines') l where j.coll='journals'`)).rows[0].b; assert.equal(Number(bal), 0);   // payable cleared
  assert.equal((await call('POST', P + 'pay', 'admin', {})).status, 409);
});
test('cancel a draft, a sole HR manager may verify their own run (flagged), summary and lists', async () => {
  const d = (await call('POST', H + '/payroll', 'mgr', { month: '2026-12' })).body.payroll; assert.equal((await call('POST', H + '/payroll/' + d.id + '/cancel', 'mgr', { reason: 'wrong' })).body.payroll.status, 'cancelled');
  assert.equal((await call('POST', H + '/payroll', 'mgr', { month: '2026-12' })).status, 201);                           // a cancelled run does not block a new one
  await sql(`update profiles set active = false where id = $1`, [ID.admin]);
  const n = (await call('POST', H + '/payroll', 'mgr', { month: '2026-10' })).body.payroll; assert.equal(n.lines.length, 1);
  const v = await call('POST', H + '/payroll/' + n.id + '/verify', 'mgr', {}); assert.equal(v.body.payroll.selfVerified, true);
  const s = await call('GET', H + '/summary', 'mgr'); assert.equal(s.body.headcount, 2); assert.equal(s.body.monthlySalaryBill, 90000); assert.equal(s.body.pendingLeave, 1);
  assert.ok((await call('GET', H + '/payroll', 'mgr')).body.rows.length >= 3); assert.equal((await call('GET', H + '/payroll/' + run.id, 'whs')).status, 403);
  assert.equal((await call('GET', H + '/leaves?status=pending', 'mgr')).body.rows[0].employee, 'Ife');
});
