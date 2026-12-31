// Run: node --test test/ai_extras.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_ai2x?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_ai2x' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', whs: '00000000-0000-0000-0000-0000000000b1', sales: '00000000-0000-0000-0000-0000000000c1', acct: '00000000-0000-0000-0000-0000000000f1', b2: '00000000-0000-0000-0000-0000000000e1' };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'a','Admin','admin','ALL',true,'MAIN'),($2,'m','Mgr','manager','B1',true,'MAIN'),($3,'w','Whs','warehouse','B1',true,'MAIN'),($4,'s','Sales','sales','B1',true,'MAIN'),($5,'ac','Acct','accounts','ALL',true,'MAIN'),($6,'e','B2','sales','B2',true,'MAIN')`, [ID.admin, ID.mgr, ID.whs, ID.sales, ID.acct, ID.b2]);
const rec = (coll, id, data) => sql('insert into records(coll,id,data,u) values ($1,$2,$3,1)', [coll, id, JSON.stringify(data)]);
const asked = []; let fail = false;
const fakeAi = async (url, o) => { asked.push(JSON.parse(o.body)); if (fail) return { ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) }; return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: 'Big Customer owes the most.' }] }) }; };
const srv = makeServer({ erpFetch: fakeAi, erpEnv: { ANTHROPIC_API_KEY: 'k-test' }, wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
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

const RP = '/erp/v1/insights', d = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10), today = d(0);
await rec('partners', 'V1', { name: 'Old Vendor', type: 'vendor' });
await rec('invoices', 'IN1', { no: 'I1', custId: 'C1', branchId: 'B1', date: d(10), total: 1000 });
await rec('invoices', 'IN2', { no: 'I2', custId: 'C1', branchId: 'B1', date: d(70), total: 500 });
await rec('invoices', 'IN3', { no: 'I3', custId: 'C1', branchId: 'B1', date: d(120), total: 300 });
await rec('invoices', 'IN4', { no: 'I4', custId: 'C1', branchId: 'B2', date: d(5), total: 80 });
await rec('payments', 'PY1', { kind: 'inv', doc: 'IN1', amt: 400, date: d(2), acc: '1010' });
await rec('payments', 'PY2', { kind: 'inv', doc: 'IN3', amt: 300, date: d(1), acc: '1010' });
await rec('returns', 'R1', { docKind: 'inv', docId: 'IN2', credit: 100, date: d(3) });
await rec('bills', 'B_1', { no: 'B1', vendorId: 'V1', branchId: 'B1', date: d(40), total: 700 });
await rec('payments', 'PY3', { kind: 'bill', doc: 'B_1', amt: 200, date: d(1), acc: '1010' });
await rec('sales', 'S1', { branchId: 'B1', date: today, lines: [{ p: 'P1', q: 2, price: 100, d: 0, net: 200, cost: 60 }, { p: 'P1', q: 1, price: 100, d: 10 }] });
await rec('sales', 'S2', { branchId: 'B2', date: today, custId: 'C1', lines: [{ p: 'P1', q: 1, price: 100, d: 0, net: 100, cost: 60 }] });

const AI = '/erp/v1/ai';
test('chat: read-only, sends only permitted figures, limits, failure is plain', async () => {
  assert.equal((await call('POST', AI + '/chat', 'acct', { question: '' })).status, 422);
  const r = await call('POST', AI + '/chat', 'acct', { question: 'Who owes us the most?' }); assert.equal(r.status, 200); assert.equal(r.body.readOnly, true); assert.match(r.body.answer, /Big Customer/);
  const sent = asked.at(-1); assert.ok(!('tools' in sent)); assert.match(sent.messages[0].content, /whoOwesUs/); assert.match(sent.system, /read-only/);
  assert.equal((await call('POST', AI + '/chat', 'whs', { question: 'hi' })).status, 403); assert.equal(asked.length, 1);
  fail = true; const f = await call('POST', AI + '/chat', 'acct', { question: 'again' }); assert.equal(f.status, 502); fail = false;
  assert.equal((await sql(`select count(*)::int n from erp_audit where module = 'ai' and entity = 'chat'`)).rows[0].n, 1);
  for (let i = 0; i < 29; i++) await call('POST', AI + '/chat', 'acct', { question: 'q' + i }); assert.equal((await call('POST', AI + '/chat', 'acct', { question: 'one more' })).status, 429);
});
test('rules: admin builds, tasks only, no duplicates, off switch, run as owner', async () => {
  const mk = (who, o) => call('POST', AI + '/rules', who, { name: 'Old debts', type: 'overdue_invoices', threshold: 60, ...o });
  assert.equal((await mk('mgr', {})).status, 403); assert.equal((await mk('admin', { name: '' })).status, 422); assert.equal((await mk('admin', { type: 'x' })).status, 422); assert.equal((await mk('admin', { threshold: 0 })).status, 422); assert.equal((await mk('admin', { assignee: 'nope' })).status, 404);
  const r = (await mk('admin', { assignee: ID.mgr, priority: 'high' })); assert.equal(r.status, 201); const id = r.body.rule.id;
  assert.equal((await call('GET', AI + '/rules', 'acct')).status, 403); assert.equal((await call('GET', AI + '/rules', 'mgr')).body.rows[0].what.includes('60'), true);
  const a = await call('POST', AI + '/rules/run', 'admin'); assert.equal(a.body.created, 1, JSON.stringify(a.body)); const t = (await sql(`select data from records where coll = 'tasks' and data->>'kind' = 'rule'`)).rows; assert.equal(t.length, 1); assert.equal(t[0].data.owner, ID.mgr); assert.match(t[0].data.title, /customer/); assert.equal(t[0].data.priority, 'high');
  assert.equal((await call('POST', AI + '/rules/run', 'admin')).body.created, 0);
  assert.equal((await call('POST', AI + '/rules/run', 'mgr')).status, 403);
  assert.equal((await call('POST', AI + `/rules/${id}/toggle`, 'admin')).body.rule.active, false); await sql(`delete from records where coll = 'tasks'`); assert.equal((await call('POST', AI + '/rules/run', 'admin')).body.created, 0);
  const hi = (await mk('admin', { name: 'Huge', threshold: 300 })); assert.equal((await call('POST', AI + '/rules/run', 'admin')).body.created, 0);
  assert.equal((await call('POST', AI + `/rules/${id}/delete`, 'admin')).body.rule.del, true); assert.equal((await call('GET', AI + '/rules', 'admin')).body.rows.length, 1);
  assert.equal((await sql(`select count(*)::int n from records where coll not in ('tasks','airules','partners','invoices','payments','returns','bills','sales','products','accounts','branches','locations','_settings')`)).rows[0].n, 0);
});
