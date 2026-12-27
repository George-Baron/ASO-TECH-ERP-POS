// Run: node --test test/report.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_rep?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_rep' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', sales: '00000000-0000-0000-0000-0000000000c1', wh: '00000000-0000-0000-0000-0000000000c2', acc: '00000000-0000-0000-0000-0000000000c3' };
await sql(`insert into auth.users(id) select unnest($1::uuid[])`, [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'m','Mg','manager','B1',true),($3,'s','Sa','sales','B2',true),($4,'w','Wh','warehouse','B1',true),($5,'c','Ac','accounts','ALL',true)`, [ID.admin, ID.mgr, ID.sales, ID.wh, ID.acc]);
await sql(`insert into records(coll,id,branch_id,data,u) values ('branches','B1','B1','{"name":"Main"}',1),('branches','B2','B2','{"name":"Shop 2"}',1)`);
// 60 days of data in two branches
await sql(`insert into records(coll,id,branch_id,data,u) select 'sales','S'||g,'B'||(1+g%2), jsonb_build_object('date',to_char(current_date-(g%60),'YYYY-MM-DD'),'branchId','B'||(1+g%2),'total',(g%40)+1,'lines',jsonb_build_array(1),'t',g),1 from generate_series(1,6000) g`);
await sql(`insert into records(coll,id,branch_id,data,u) select 'moves','M'||g,'B'||(1+g%2), jsonb_build_object('date',to_char(current_date-(g%60),'YYYY-MM-DD'),'branchId','B'||(1+g%2),'p',case when g%97=0 then '=cmd' else 'P'||(g%12) end,'loc','L1','q',-((g%4)+1),'type','sale','cost',10,'t',g),1 from generate_series(1,6000) g`);
await sql(`insert into records(coll,id,branch_id,data,u) select 'journals','J'||g,'B1', jsonb_build_object('date',to_char(current_date-(g%60),'YYYY-MM-DD'),'lines',jsonb_build_array(jsonb_build_object('acc','1100','dr',(g%9)+1,'cr',0),jsonb_build_object('acc','4000','dr',0,'cr',(g%9)+1))),1 from generate_series(1,3000) g`);
for (let i = 0; i < 20; i++) { const r = (await sql('select gr_backfill(2000) n')).rows[0].n; if (!r) break; }
await sql('select gr_enable()'); await sql('select gr_refresh_all()');
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, branch) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (branch) h['x-branch'] = branch; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length));
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => { let b = d; try { b = JSON.parse(d); } catch {} res({ status: r.statusCode, body: b, type: r.headers['content-type'] }); }); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const D = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const run = (who, b, br) => call('POST', '/report/v1/run', who, b, br);
test.after(async () => { srv.close(); await pool.end(); });

test('sales by day equals the raw records, and is served from the summary', async () => {
  const r = await run('admin', { report: 'sales', from: D(59), to: D(0), group: 'day' }, 'ALL');
  assert.equal(r.status, 200);
  const raw = (await sql(`select count(*)::int n, sum((data->>'total')::numeric) t from records where coll='sales'`)).rows[0];
  assert.equal(r.body.total.n, raw.n); assert.equal(r.body.total.total, Number(raw.t));
  assert.ok(r.body.rows.length >= 59); assert.ok(r.body.meta.summary_upto);
});
test('branch is forced for branch users, head office can choose', async () => {
  const mine = await run('mgr', { report: 'sales', from: D(59), to: D(0), group: 'branch', branch: 'B2' });
  assert.deepEqual(mine.body.rows.map((x) => x.k), ['B1']);
  const own = await run('sales', { report: 'sales', from: D(59), to: D(0), group: 'branch' });
  assert.deepEqual(own.body.rows.map((x) => x.k), ['B2']);
  const one = await run('admin', { report: 'sales', from: D(59), to: D(0), group: 'branch', branch: 'B2' }, 'ALL');
  assert.deepEqual(one.body.rows.map((x) => x.k), ['B2']);
  const raw = (await sql(`select sum((data->>'total')::numeric) t from records where coll='sales' and branch_id='B2'`)).rows[0].t;
  assert.equal(one.body.total.total, Number(raw));
});
test('roles: sales cannot read the ledger, warehouse cannot read sales, accounts can read all', async () => {
  assert.equal((await run('sales', { report: 'trial', from: D(5), to: D(0) })).status, 403);
  assert.equal((await run('wh', { report: 'sales', from: D(5), to: D(0) })).status, 403);
  assert.equal((await run('wh', { report: 'moves', from: D(5), to: D(0) })).status, 200);
  assert.equal((await run('acc', { report: 'trial', from: D(5), to: D(0) }, 'ALL')).status, 200);
  const c = (await call('GET', '/report/v1/catalog', 'sales')).body; assert.deepEqual(c.reports.map((x) => x.id).sort(), ['sales', 'top_products']);
});
test('trial balance balances and equals the raw journals', async () => {
  const r = await run('admin', { report: 'trial', from: D(59), to: D(0) }, 'ALL');
  assert.equal(r.body.total.dr, r.body.total.cr);
  const raw = (await sql(`select sum((l->>'dr')::numeric) d from records, jsonb_array_elements(data->'lines') l where coll='journals'`)).rows[0].d;
  assert.equal(r.body.total.dr, Number(raw));
});
test('stock movements by type and month', async () => {
  const r = await run('admin', { report: 'moves', from: D(59), to: D(0), group: 'type' }, 'ALL');
  assert.equal(r.body.rows.length, 1); assert.equal(r.body.rows[0].k, 'sale');
  const raw = (await sql(`select sum((data->>'q')::numeric) q from records where coll='moves'`)).rows[0].q; assert.equal(r.body.rows[0].qty, Number(raw));
  assert.equal((await run('admin', { report: 'moves', from: D(59), to: D(0), group: 'month' }, 'ALL')).status, 200);
});
test('a late-syncing shop: old day changes show at once and the nightly job rebuilds them', async () => {
  const before = (await run('admin', { report: 'sales', from: D(30), to: D(30), group: 'day' }, 'ALL')).body.total.total;
  await sql(`insert into records(coll,id,branch_id,data,u) values ('sales','LATE1','B1',$1,1)`, [JSON.stringify({ date: D(30), branchId: 'B1', total: 1000, lines: [1], t: 1 })]);
  assert.equal((await sql('select count(*)::int n from gr_dirty where day = $1', [D(30)])).rows[0].n, 1);
  const mid = (await run('admin', { report: 'sales', from: D(30), to: D(30), group: 'day' }, 'ALL')).body.total.total;
  assert.equal(mid, before + 1000);
  const j = (await call('POST', '/jobs/reports', null, null)); assert.equal(j.status, 403);
  const n = await new Promise((res) => { const rq = http.request({ port, method: 'POST', path: '/jobs/reports', headers: { 'x-cron-secret': process.env.CRON_SECRET } }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res(JSON.parse(d))); }); rq.end(); });
  assert.ok(n.dirty_days_rebuilt >= 1, JSON.stringify(n)); assert.equal(n.dirty_left, 0);
  const after = (await run('admin', { report: 'sales', from: D(30), to: D(30), group: 'day' }, 'ALL')).body;
  assert.equal(after.total.total, before + 1000); assert.equal(after.meta.dirty_days, 0);
});
test("today's sales are included straight away", async () => {
  const b = (await run('admin', { report: 'sales', from: D(0), to: D(0) }, 'ALL')).body.total.total;
  await sql(`insert into records(coll,id,branch_id,data,u) values ('sales','NOW1','B1',$1,1)`, [JSON.stringify({ date: D(0), branchId: 'B1', total: 55, lines: [1], t: 1 })]);
  assert.equal((await run('admin', { report: 'sales', from: D(0), to: D(0) }, 'ALL')).body.total.total, b + 55);
});
test('top products, product history, csv safety, injection', async () => {
  const t = await run('admin', { report: 'top_products', from: D(59), to: D(0), limit: 3 }, 'ALL'); assert.equal(t.body.rows.length, 3);
  assert.ok(t.body.rows[0].qty >= t.body.rows[1].qty);
  const h = await run('wh', { report: 'product_history', from: D(59), to: D(0), product: 'P2' }); assert.equal(h.status, 200);
  assert.ok(h.body.rows.length > 0 && h.body.rows.every((x) => x.branch_id === 'B1'));
  assert.equal((await run('wh', { report: 'product_history', from: D(59), to: D(0) })).status, 400);
  const csv = await run('admin', { report: 'top_products', from: D(59), to: D(0), limit: 100, format: 'csv' }, 'ALL');
  assert.match(csv.type, /text\/csv/); assert.ok(String(csv.body).includes("'=cmd"), 'formula-looking text is neutralised');
  const inj = await run('admin', { report: 'product_history', from: D(5), to: D(0), product: "x'; drop table records;--" }, 'ALL'); assert.equal(inj.status, 200); assert.equal(inj.body.rows.length, 0);
  assert.ok((await sql('select count(*)::int n from records')).rows[0].n > 0);
});
test('bad requests are refused cleanly', async () => {
  assert.equal((await run('admin', { report: 'nope', from: D(1), to: D(0) }, 'ALL')).status, 400);
  assert.equal((await run('admin', { report: 'sales', from: 'x', to: D(0) }, 'ALL')).status, 400);
  assert.equal((await run('admin', { report: 'sales', from: D(0), to: D(5) }, 'ALL')).status, 400);
  assert.equal((await run('admin', { report: 'sales', from: D(5), to: D(0), group: 'zzz' }, 'ALL')).status, 400);
  assert.equal((await run('admin', { report: 'top_products', from: D(200), to: D(0) }, 'ALL')).status, 400);
  assert.equal((await run(null, { report: 'sales', from: D(1), to: D(0) })).status, 401);
});
test('archived months are flagged in detail reports and summary reports still work', async () => {
  const mo = new Date(); mo.setUTCMonth(mo.getUTCMonth() - 4); const m = mo.toISOString().slice(0, 7);
  await sql(`insert into records(coll,id,branch_id,data,u) values ('moves','OLDM','B1',$1,1),('sales','OLDS','B1',$2,1)`, [JSON.stringify({ date: m + '-10', branchId: 'B1', p: 'PX', q: -1, type: 'sale', cost: 5, t: 1 }), JSON.stringify({ date: m + '-10', branchId: 'B1', total: 77, lines: [1], t: 1 })]);
  await sql('select gr_nightly()'); await sql(`select gr_archive_month($1::date)`, [m + '-01']);
  const d = await run('admin', { report: 'top_products', from: m + '-01', to: m + '-28' }, 'ALL'); assert.equal(d.status, 200); assert.ok(d.body.warnings.some((w) => w.includes(m)));
  const s = await run('admin', { report: 'sales', from: m + '-01', to: m + '-28' }, 'ALL'); assert.equal(s.body.total.total, 77);
});
test('speed: 12,000 rows over 60 days answers from the summary in milliseconds', async () => {
  const t0 = Date.now(); for (let i = 0; i < 20; i++) await run('admin', { report: 'sales', from: D(59), to: D(2), group: 'day' }, 'ALL'); const ms = (Date.now() - t0) / 20;
  console.log('INFO average sales report', ms.toFixed(1), 'ms'); assert.ok(ms < 500);
});
