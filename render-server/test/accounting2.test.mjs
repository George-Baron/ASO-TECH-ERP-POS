// Run: node --test test/accounting2.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_ac2?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_ac2' } });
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
for (const [id, nm, t] of [['1000', 'Cash', 'asset'], ['1010', 'Bank', 'asset'], ['1100', 'Receivable', 'asset'], ['1500', 'Fixed assets', 'asset'], ['1510', 'Accumulated depreciation', 'asset'], ['2100', 'Payable', 'liability'], ['3100', 'Retained earnings', 'equity'], ['4000', 'Sales', 'income'], ['5000', 'Rent', 'expense'], ['6100', 'Depreciation expense', 'expense'], ['6200', 'Loss on disposal', 'expense']]) await rec('accounts', id, { name: nm, type: t });
const J = (who, lines, extra = {}) => call('POST', AC + '/journals', who, { branch: 'B1', memo: 'Test entry', lines, ...extra });
const G = (path, who = 'acct') => call('GET', AC + path, who);
const P = (path, who, body) => call('POST', AC + path, who, body);
test('profit and loss and balance sheet agree', async () => {
  await J('acct', [{ acc: '1000', dr: 1000 }, { acc: '4000', cr: 1000 }], { date: '2018-05-10', memo: 'Sale' });
  await J('acct', [{ acc: '5000', dr: 300 }, { acc: '1000', cr: 300 }], { date: '2018-06-10', memo: 'Rent' });
  await J('acct', [{ acc: '1000', dr: 5000 }, { acc: '3100', cr: 5000 }], { date: '2018-01-02', memo: 'Opening capital' });
  const pl = (await G('/reports/pl?from=2018-01-01&to=2018-12-31')).body; assert.equal(pl.total_income, 1000); assert.equal(pl.total_expenses, 300); assert.equal(pl.net_profit, 700);
  const bs = (await G('/reports/bs?asof=2018-12-31')).body; assert.equal(bs.balanced, true); assert.equal(bs.current_earnings, 700); assert.equal(bs.total_assets, 5700);
  assert.equal((await G('/reports/pl', 'sales')).status, 403); assert.equal((await G('/reports/pl?from=2018-01-01&to=2018-12-31&branch=B2', 'admin')).body.net_profit, 0);
});
test('year-end closing: once per branch, profit moves to retained earnings, reports still agree', async () => {
  assert.equal((await P('/year-end', 'acct', { fy: 2018, branch: 'B1' })).status, 409);                                      // no periods yet
  await P('/periods/generate', 'acct', { fy: 2018 });
  assert.equal((await P('/year-end', 'mgr', { fy: 2018 })).status, 403);
  const ye = await P('/year-end', 'acct', { fy: 2018 }); assert.equal(ye.status, 201); assert.equal(ye.body.net_profit, 700); assert.equal(ye.body.journal.closing, true);
  assert.equal((await P('/year-end', 'acct', { fy: 2018 })).status, 409);                                                    // already done
  const pl = (await G('/reports/pl?from=2018-01-01&to=2018-12-31')).body; assert.equal(pl.net_profit, 700);                    // closing entry is not counted as income or expense
  const bs = (await G('/reports/bs?asof=2019-01-01')).body; assert.equal(bs.balanced, true); assert.equal(bs.equity.find((x) => x.acc === '3100').amount, 5700); assert.equal(bs.current_earnings, 0);
  await P('/periods/generate', 'acct', { fy: 2099 }); assert.equal((await P('/year-end', 'acct', { fy: 2099 })).status, 409);   // year not ended
  await P('/periods/generate', 'acct', { fy: 2017 }); assert.equal((await P('/year-end', 'acct', { fy: 2017 })).status, 409);   // nothing to close
});
test('budgets: saved per account, variance against actual', async () => {
  assert.equal((await P('/budgets', 'mgr', { fy: 2018, rows: [] })).status, 403);
  assert.equal((await P('/budgets', 'acct', { fy: 2018, rows: [{ acc: '1000', m: Array(12).fill(1) }] })).status, 422);        // not an income or expense account
  assert.equal((await P('/budgets', 'acct', { fy: 2018, rows: [{ acc: '5000', m: [1, 2] }] })).status, 422);
  assert.equal((await P('/budgets', 'acct', { fy: 2018, rows: [{ acc: '5000', m: Array(12).fill(20) }, { acc: '4000', m: Array(12).fill(100) }] })).body.saved, 2);
  assert.equal((await P('/budgets', 'acct', { fy: 2018, rows: [{ acc: '5000', m: Array(12).fill(25) }] })).body.saved, 1);        // update in place
  const r = (await G('/budgets?fy=2018')).body.rows; const rent = r.find((x) => x.acc === '5000'), sales = r.find((x) => x.acc === '4000');
  assert.equal(rent.budget, 300); assert.equal(rent.actual, 300); assert.equal(rent.variance, 0); assert.equal(sales.budget, 1200); assert.equal(sales.actual, 1000); assert.equal(sales.variance, -200);
});
test('fixed assets: purchase, monthly depreciation in one go, disposal with gain or loss', async () => {
  assert.equal((await P('/assets', 'mgr', { name: 'X', cost: 1, date: '2026-01-01', life: 12 })).status, 403);
  assert.equal((await P('/assets', 'acct', { name: 'Van', cost: 0, date: '2026-01-01', life: 12 })).status, 422);
  assert.equal((await P('/assets', 'acct', { name: 'Van', cost: 100, salvage: 100, date: '2026-01-01', life: 12 })).status, 422);
  const a = await P('/assets', 'acct', { branch: 'B1', name: 'Delivery van', cat: 'Vehicles', cost: 12000, salvage: 0, date: '2026-01-15', method: 'sl', life: 12, src: '1010' }); assert.equal(a.status, 201); assert.match(a.body.asset.no, /^FA-S-/);
  assert.equal((await P('/depreciation', 'acct', { branch: 'B1', through: '2099-01' })).status, 422);
  const run = await P('/depreciation', 'acct', { branch: 'B1', through: '2026-03' }); assert.equal(run.body.months, 3); assert.equal(run.body.total, 3000);
  assert.equal((await P('/depreciation', 'acct', { branch: 'B1', through: '2026-03' })).body.months, 0);                       // nothing new
  const l = (await G('/assets?branch=B1')).body.rows.find((x) => x.id === a.body.asset.id); assert.equal(l.accumulated, 3000); assert.equal(l.nbv, 9000);
  const sch = (await G(`/assets/${a.body.asset.id}/schedule`)).body; assert.equal(sch.plan.length, 12); assert.equal(sch.plan[11].nbv, 0);
  const b = await P('/assets', 'acct', { branch: 'B1', name: 'Generator', cost: 6000, salvage: 0, date: '2026-01-10', method: 'sl', life: 12 }); await P('/depreciation', 'acct', { branch: 'B1', through: '2026-04' });
  assert.equal((await P(`/assets/${b.body.asset.id}/dispose`, 'acct', { date: '2026-03-20', proceeds: 100, acc: '1010' })).status, 409);   // April already depreciated
  const d = await P(`/assets/${a.body.asset.id}/dispose`, 'acct', { date: '2026-04-20', proceeds: 7000, acc: '1010' }); assert.equal(d.status, 200);
  assert.equal(d.body.gain_loss, -1000); assert.equal(d.body.asset.status, 'disposed');
  const dj = (await sql(`select data from records where coll='journals' and data->>'ref'='DISP-${a.body.asset.no}'`)).rows[0].data;
  assert.equal(dj.lines.reduce((s, x) => s + x.dr, 0), dj.lines.reduce((s, x) => s + x.cr, 0)); assert.equal(dj.lines.find((x) => x.acc === '6200').dr, 1000);
  assert.equal((await P(`/assets/${a.body.asset.id}/dispose`, 'acct', { date: '2026-04-21', proceeds: 0 })).status, 409);       // already disposed
  assert.equal((await G('/trial-balance')).body.balanced, true);
});
test('bank reconciliation: import lines, auto-match, finish only at zero difference, undo the latest', async () => {
  await J('acct', [{ acc: '1010', dr: 500 }, { acc: '4000', cr: 500 }], { date: '2026-11-02', memo: 'Customer transfer' });
  await J('acct', [{ acc: '5000', dr: 200 }, { acc: '1010', cr: 200 }], { date: '2026-11-05', memo: 'Rent transfer' });
  const before = (await G('/bank?acc=1010')).body.book_balance;
  assert.equal((await P('/bank/statement', 'mgr', { acc: '1010', lines: [{ date: '2026-11-03', amt: 500 }] })).status, 403);
  assert.equal((await P('/bank/statement', 'acct', { branch: 'B1', acc: '4000', lines: [{ date: '2026-11-03', amt: 500 }] })).status, 422);   // not a bank account
  const st = await P('/bank/statement', 'acct', { branch: 'B1', acc: '1010', lines: [{ date: '2026-11-03', desc: 'Transfer in', amt: 500 }, { date: '2026-11-05', desc: 'Transfer out', amt: -200 }, { date: '2026-11-30', desc: 'Interest', amt: 9 }] }); assert.equal(st.body.added, 3);
  assert.equal((await P('/bank/statement', 'acct', { branch: 'B1', acc: '1010', lines: [{ date: '2026-11-03', desc: 'Transfer in', amt: 500 }] })).body.skipped, 1);   // duplicate
  const m = await P('/bank/match', 'acct', { acc: '1010', date: '2026-11-30' }); assert.equal(m.body.matched, 2);
  const keys = m.body.keys;
  assert.equal((await P('/bank/reconcile', 'acct', { acc: '1010', date: '2026-11-30', end_balance: 999, keys })).status, 409);       // difference not zero
  const base = (await G('/bank?acc=1010')).body; const preCleared = base.reconciled_balance;
  const ok = await P('/bank/reconcile', 'acct', { acc: '1010', date: '2026-11-30', end_balance: preCleared + 300, keys }); assert.equal(ok.status, 201);
  assert.equal((await P('/bank/reconcile', 'acct', { acc: '1010', date: '2026-11-30', end_balance: preCleared + 300, keys })).status, 409);   // already reconciled
  const after = (await G('/bank?acc=1010')).body; assert.equal(after.reconciled_balance, preCleared + 300); assert.equal(after.statement_lines.length, 1);     // only the interest line is left
  const undo = await P(`/bank/reconcile/${ok.body.reconciliation.id}/undo`, 'acct', {}); assert.equal(undo.status, 200);
  assert.equal((await P(`/bank/reconcile/${ok.body.reconciliation.id}/undo`, 'acct', {})).status, 409);
  assert.equal((await G('/bank?acc=1010')).body.reconciled_balance, preCleared); assert.ok(before !== undefined);
});
