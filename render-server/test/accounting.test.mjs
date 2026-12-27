// Run: node --test test/accounting.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_acc?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_acc' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { buyer: '00000000-0000-0000-0000-0000000000e9', acct: '00000000-0000-0000-0000-0000000000e8', admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', whs: '00000000-0000-0000-0000-0000000000b1', sales: '00000000-0000-0000-0000-0000000000c1', b2: '00000000-0000-0000-0000-0000000000e1', other: '00000000-0000-0000-0000-0000000000d1' };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into erp_company(id,name) values ('CO2','Second')`);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'a','Admin','admin','ALL',true,'MAIN'),($2,'m','Mgr','manager','B1',true,'MAIN'),($3,'w','Whs','warehouse','B1',true,'MAIN'),($4,'s','Sales','sales','B1',true,'MAIN'),($5,'e','B2','warehouse','B2',true,'MAIN'),($6,'o','Other','admin','ALL',true,'CO2')`, [ID.admin, ID.mgr, ID.whs, ID.sales, ID.b2, ID.other]);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'ac','Acct','accounts','B1',true,'MAIN')`, [ID.acct]);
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

const AC = '/erp/v1/accounting';
for (const [id, nm, t] of [['1000', 'Cash', 'asset'], ['1010', 'Bank', 'asset'], ['1100', 'Receivable', 'asset'], ['2100', 'Payable', 'liability'], ['3100', 'Retained', 'equity'], ['4000', 'Sales', 'income'], ['5000', 'Rent', 'expense']]) await rec('accounts', id, { name: nm, type: t });
const J = (who, lines, extra = {}) => call('POST', AC + '/journals', who, { branch: 'B1', memo: 'Test entry', lines, ...extra });
test('chart of accounts: create, rename, type locked after postings, roles', async () => {
  assert.equal((await call('POST', AC + '/accounts', 'acct', { id: '6000', name: 'Fuel', type: 'expense' })).status, 200);
  assert.equal((await call('POST', AC + '/accounts', 'acct', { id: '6001', name: 'Bad', type: 'cost' })).status, 422);
  assert.equal((await call('POST', AC + '/accounts', 'acct', { id: 'a b', name: 'Bad', type: 'asset' })).status, 422);
  assert.equal((await call('POST', AC + '/accounts', 'sales', { id: '6002', name: 'X', type: 'asset' })).status, 403);
  assert.equal((await call('POST', AC + '/accounts', 'acct', { id: '6000', name: 'Fuel and oil' })).body.account.name, 'Fuel and oil');
  assert.equal((await J('acct', [{ acc: '6000', dr: 50 }, { acc: '1000', cr: 50 }])).status, 201);
  assert.equal((await call('POST', AC + '/accounts', 'acct', { id: '6000', name: 'Fuel', type: 'income' })).status, 409);
  const l = await call('GET', AC + '/accounts', 'mgr'); assert.ok(l.body.rows.some((a) => a.id === '6000'));
});
test('manual journals: balanced, server numbered, validated, never edited', async () => {
  const ok = await J('acct', [{ acc: '5000', dr: 100 }, { acc: '1010', cr: 100 }], { memo: 'January rent' }); assert.equal(ok.status, 201); assert.match(ok.body.journal.no, /^JE-MAIN-S-?\d{4}$/); assert.equal(ok.body.journal.manual, true);
  assert.equal((await J('acct', [{ acc: '5000', dr: 100 }, { acc: '1010', cr: 90 }])).status, 422);                         // unbalanced
  assert.equal((await J('acct', [{ acc: '5000', dr: 100, cr: 100 }, { acc: '1010', cr: 0, dr: 0 }])).status, 422);          // debit and credit on one line
  assert.equal((await J('acct', [{ acc: '5000', dr: -5 }, { acc: '1010', cr: -5 }])).status, 422);
  assert.equal((await J('acct', [{ acc: '9999', dr: 5 }, { acc: '1010', cr: 5 }])).status, 422);                            // unknown account
  assert.equal((await J('acct', [{ acc: '5000', dr: 5 }])).status, 422);                                                    // one line
  assert.equal((await J('acct', [{ acc: '5000', dr: 5 }, { acc: '1010', cr: 5 }], { memo: 'x' })).status, 422);             // memo too short
  assert.equal((await J('sales', [{ acc: '5000', dr: 5 }, { acc: '1010', cr: 5 }])).status, 403);
  assert.equal((await call('POST', AC + '/journals', 'acct', { branch: 'B2', memo: 'Other branch', lines: [{ acc: '5000', dr: 5 }, { acc: '1010', cr: 5 }] })).status, 403);
  await call('POST', AC + '/accounts', 'acct', { id: '5000', name: 'Rent', active: false });
  assert.equal((await J('acct', [{ acc: '5000', dr: 5 }, { acc: '1010', cr: 5 }])).status, 422);                            // switched off
  await call('POST', AC + '/accounts', 'acct', { id: '5000', name: 'Rent', active: true });
  const put = await call('PUT', AC + '/journals/' + ok.body.journal.id, 'admin', {}); assert.ok(put.status >= 400);          // no edit route
  const del = await call('DELETE', AC + '/journals/' + ok.body.journal.id, 'admin'); assert.ok(del.status >= 400);
});
test('reversal: once only, links to the original, trial balance stays balanced', async () => {
  const o = (await J('acct', [{ acc: '5000', dr: 40 }, { acc: '1000', cr: 40 }], { memo: 'Posted by mistake' })).body.journal;
  assert.equal((await call('POST', `${AC}/journals/${o.id}/reverse`, 'acct', {})).status, 422);                              // reason needed
  const r = await call('POST', `${AC}/journals/${o.id}/reverse`, 'acct', { reason: 'Wrong account' }); assert.equal(r.status, 201); assert.equal(r.body.journal.reverses, o.id); assert.equal(r.body.journal.lines.find((l) => l.acc === '5000').cr, 40);
  assert.equal((await call('POST', `${AC}/journals/${o.id}/reverse`, 'acct', { reason: 'Again' })).status, 409);
  assert.equal((await call('POST', `${AC}/journals/${r.body.journal.id}/reverse`, 'acct', { reason: 'Reverse the reversal' })).status, 409);
  const tb = await call('GET', AC + '/trial-balance', 'acct'); assert.equal(tb.body.balanced, true); assert.ok(tb.body.total_dr > 0);
});
test('account statement has opening balance and running balance', async () => {
  await J('acct', [{ acc: '1000', dr: 1000 }, { acc: '4000', cr: 1000 }], { date: '2021-03-10', memo: 'Cash sale March' });
  await J('acct', [{ acc: '1000', dr: 500 }, { acc: '4000', cr: 500 }], { date: '2021-04-10', memo: 'Cash sale April' });
  const l = await call('GET', `${AC}/ledger/4000?from=2021-04-01&to=2021-04-30`, 'mgr'); assert.equal(l.body.opening, -1000); assert.equal(l.body.rows.length, 1); assert.equal(l.body.closing, -1500);
  const t = await call('GET', `${AC}/trial-balance?to=2021-03-31`, 'mgr'); assert.equal(t.body.rows.find((x) => x.acc === '4000').balance, -1000);
  assert.equal((await call('GET', AC + '/trial-balance', 'sales')).status, 403);
  const jl = await call('GET', `${AC}/journals?acc=4000&from=2021-01-01&to=2021-12-31`, 'mgr'); assert.equal(jl.body.rows.length, 2);
});
test('periods: generate, close rules, posting is blocked inside a closed period, reopen by admin with a reason', async () => {
  const g = await call('POST', AC + '/periods/generate', 'acct', { fy: 2020 }); assert.equal(g.body.made, 12); assert.equal((await call('POST', AC + '/periods/generate', 'acct', { fy: 2020 })).body.made, 0);
  assert.equal((await call('POST', AC + '/periods/PD_2020-02-01', 'acct', { status: 'closed' })).status, 409);              // January still open
  assert.equal((await call('POST', AC + '/periods/PD_2020-01-01', 'acct', { status: 'closed' })).status, 200);
  assert.equal((await call('POST', AC + '/periods/PD_2020-02-01', 'acct', { status: 'closed' })).status, 200);
  const x = await J('acct', [{ acc: '5000', dr: 5 }, { acc: '1010', cr: 5 }], { date: '2020-01-15' }); assert.equal(x.status, 409); assert.match(x.body.error, /closed/i);
  assert.equal((await call('POST', AC + '/periods/PD_2020-01-01', 'acct', { status: 'open', reason: 'Need to fix' })).status, 403);   // accountant cannot reopen
  assert.equal((await call('POST', AC + '/periods/PD_2020-01-01', 'admin', { status: 'open' })).status, 422);                // reason needed
  assert.equal((await call('POST', AC + '/periods/PD_2020-01-01', 'admin', { status: 'open', reason: 'Late invoice' })).status, 200);
  assert.equal((await J('acct', [{ acc: '5000', dr: 5 }, { acc: '1010', cr: 5 }], { date: '2020-01-15' })).status, 201);
  assert.equal((await call('POST', AC + '/periods/PD_2099-01-01', 'acct', { status: 'closed' })).status, 404);
  const fut = await call('POST', AC + '/periods/generate', 'acct', { fy: 2099 }); assert.equal(fut.body.made, 12); assert.equal((await call('POST', AC + '/periods/PD_2099-01-01', 'acct', { status: 'closed' })).status, 409);   // not ended
});
test('payments: bills and invoices, overpayment refused, journal posted, credits counted', async () => {
  await rec('bills', 'BL1', { id: 'BL1', no: 'BILL-1', branchId: 'B1', total: 100, vendorId: 'V1' }); await rec('invoices', 'IN1', { id: 'IN1', no: 'INV-1', branchId: 'B1', total: 200, custId: 'C1' });
  await sql(`update records set branch_id = 'B1' where id in ('BL1','IN1')`);
  const P = (who, b) => call('POST', AC + '/payments', who, b);
  assert.equal((await P('sales', { kind: 'bill', doc: 'BL1', amt: 10, acc: '1000' })).status, 403);
  assert.equal((await P('acct', { kind: 'bill', doc: 'BL1', amt: 150, acc: '1000' })).status, 422);                         // more than due
  assert.equal((await P('acct', { kind: 'bill', doc: 'BL1', amt: 10, acc: '4000' })).status, 422);                          // not a cash or bank account
  assert.equal((await P('acct', { kind: 'bill', doc: 'NOPE', amt: 10, acc: '1000' })).status, 404);
  const a = await P('acct', { kind: 'bill', doc: 'BL1', amt: 60, acc: '1010', ref: 'TRF-9' }); assert.equal(a.status, 201); assert.equal(a.body.due_after, 40);
  await rec('returns', 'RT1', { kind: 'vend', docKind: 'bill', docId: 'BL1', credit: 30 });
  assert.equal((await P('acct', { kind: 'bill', doc: 'BL1', amt: 20, acc: '1010' })).status, 422);                          // only 10 left after the 30 credit
  assert.equal((await P('acct', { kind: 'bill', doc: 'BL1', amt: 10, acc: '1010' })).body.due_after, 0);
  const b = await P('acct', { kind: 'inv', doc: 'IN1', amt: 200, acc: '1000' }); assert.equal(b.status, 201);
  const j = (await sql(`select data from records where coll='journals' and data->>'ref' = 'Receipt INV-1'`)).rows[0].data; assert.equal(j.lines.find((l) => l.acc === '1100').cr, 200); assert.equal(j.lines.find((l) => l.acc === '1000').dr, 200);
  assert.equal((await P('acct', { kind: 'inv', doc: 'IN1', amt: 1, acc: '1000' })).status, 422);                            // fully paid
});
