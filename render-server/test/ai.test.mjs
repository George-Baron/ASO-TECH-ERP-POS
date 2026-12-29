// Run: node --test test/ai.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_ai?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_ai' } });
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


import { readFileSync } from 'node:fs';
import { assertAiWritable, AI_WRITABLE } from '../erp/ai.js';
const AI = '/erp/v1/ai';
test('an agent may write only tasks and purchase requests; the agent code never touches money, stock, permissions or the audit log', () => {
  assert.deepEqual(AI_WRITABLE, ['tasks', 'preqs']); for (const c of ['tasks', 'preqs']) assert.equal(assertAiWritable(c), true);
  for (const c of ['journals', 'payments', 'moves', 'invoices', 'bills', 'profiles', 'erp_audit', 'accounts', 'employees']) assert.throws(() => assertAiWritable(c), /may not write/);
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8'); const a = src.indexOf('export async function runAgent'), b = src.indexOf('/* ---------------- scheduler');
  const agent = src.slice(a, b);
  for (const bad of ['wms_post_move', 'ledger', 'journals', 'payments', 'erp_audit', 'profiles', "'moves'", "'invoices'", "'bills'", 'erp_approval', 'delete from']) assert.equal(agent.includes(bad), false, 'agent code must not mention ' + bad);
  assert.equal(/insertRecord\('(?!tasks|preqs)/.test(src) || /saveRecord\('(?!tasks|preqs)/.test(src), false);
});
test('only an administrator sets agents up and runs them; admin, manager and auditor may read', async () => {
  for (const who of ['mgr']) { assert.equal((await call('GET', AI + '/agents', who)).status, 200); assert.equal((await call('POST', AI + '/agents/inventory', who, { enabled: true })).status, 403); assert.equal((await call('POST', AI + '/agents/inventory/run', who)).status, 403); }
  for (const who of ['sales', 'whs', 'acct']) { assert.equal((await call('GET', AI + '/agents', who)).status, 403); assert.equal((await call('GET', AI + '/suggestions', who)).status, 403); }
  assert.equal((await call('GET', AI + '/agents')).status, 401);
  const r = (await call('GET', AI + '/agents', 'admin')).body; assert.equal(r.rows.length, 5); assert.equal(r.rows.every((x) => x.enabled === false), true, 'all start switched off'); assert.equal(r.never.length >= 6, true);
});
test('configure: level 0-4, daily limit 1-50, audited, unknown agent refused; a run while off does nothing', async () => {
  const set = (b, n = 'inventory') => call('POST', AI + '/agents/' + n, 'admin', b);
  assert.equal((await set({ level: 9 })).status, 422); assert.equal((await set({ level: 1.5 })).status, 422); assert.equal((await set({ dailyCap: 0 })).status, 422); assert.equal((await set({ dailyCap: 99 })).status, 422); assert.equal((await set({ enabled: true }, 'wizard')).status, 404);
  const off = await call('POST', AI + '/agents/inventory/run', 'admin'); assert.equal(off.body.status, 'disabled');
  assert.equal((await set({ enabled: true, level: 2, dailyCap: 5, reason: 'pilot' })).status, 200);
  const a = (await call('GET', AI + '/agents', 'admin')).body.rows.find((x) => x.agent === 'inventory'); assert.deepEqual([a.enabled, a.level, a.dailyCap], [true, 2, 5]);
  const au = (await sql(`select before, after, reason from erp_audit where module = 'ai' and action = 'configure'`)).rows; assert.equal(au.length, 1); assert.equal(au[0].before.level, 1); assert.equal(au[0].after.level, 2);
});
test('running an agent without a model key is a recorded error, not a crash; the run is audited as AI', async () => {
  const r = await call('POST', AI + '/agents/inventory/run', 'admin'); assert.equal(r.status, 200); assert.ok(['error', 'ok'].includes(r.body.status));
  const au = (await sql(`select source, action from erp_audit where module = 'ai' and action = 'run'`)).rows; assert.equal(au.length, 2, 'the switched-off run and this run are both recorded'); assert.equal(au.every((x) => x.source === 'ai'), true);
  const runs = (await call('GET', AI + '/runs', 'auditor' in ID ? 'auditor' : 'mgr')).body.rows; assert.equal(runs.length >= 1, true);
});
test('a person accepts or dismisses each suggestion; agents cannot; double decisions refused', async () => {
  const now = Date.now(), mk = (id, o = {}) => sql(`insert into records(coll,id,data,u) values ('tasks',$1,$2,1)`, [id, JSON.stringify({ id, no: 'T-' + id, kind: 'ai', key: 'ai:inventory:' + id, title: 'Reorder ' + id, desc: 'Because low', priority: 'normal', status: 'open', t: now, u: now, comments: [], ...o })]);
  await mk('S1'); await mk('S2'); await sql(`insert into records(coll,id,data,u) values ('tasks','H1','{"id":"H1","kind":"manual","status":"open","t":1}',1)`);
  const l = (await call('GET', AI + '/suggestions', 'mgr')).body; assert.equal(l.rows.length, 2); assert.equal(l.rows[0].agent, 'inventory');
  const dec = (id, b, who = 'mgr') => call('POST', AI + '/suggestions/' + id + '/decide', who, b);
  assert.equal((await dec('S1', { decision: 'accept' }, 'sales')).status, 403); assert.equal((await dec('S1', { decision: 'maybe' })).status, 422); assert.equal((await dec('S1', { decision: 'dismiss' })).status, 422); assert.equal((await dec('H1', { decision: 'accept' })).status, 404); assert.equal((await dec('NOPE', { decision: 'accept' })).status, 404);
  assert.equal((await dec('S1', { decision: 'accept', note: 'go ahead' })).status, 200); assert.equal((await sql(`select data->>'status' s, data->>'owner' o from records where id = 'S1'`)).rows[0].s, 'doing');
  assert.equal((await dec('S2', { decision: 'dismiss', note: 'not needed' })).status, 200); assert.equal((await sql(`select data->>'status' s from records where id = 'S2'`)).rows[0].s, 'cancelled');
  assert.equal((await dec('S1', { decision: 'accept' })).status, 409); assert.equal((await sql(`select count(*)::int c from erp_audit where module = 'ai' and entity = 'suggestion'`)).rows[0].c, 2);
});
