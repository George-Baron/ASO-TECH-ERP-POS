// Run: node --test test/cutover_lock.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_lock?host=/tmp'; process.env.PGSSL = 'off';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_lock' } });
const { pool } = await import('../server.js');
const A = '00000000-0000-0000-0000-0000000000a1';
await pool.query('insert into auth.users(id) values ($1)', [A]);
await pool.query(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'a','Admin','admin','ALL',true,'MAIN')`, [A]);
await pool.query(`insert into records(coll,id,data,u) values ('leads','L0','{"name":"old"}',1),('invoices','I0','{"total":5}',1)`);
const as = async (sql, params = []) => { const c = await pool.connect(); try { await c.query('begin'); await c.query('set local role authenticated'); await c.query(`select set_config('request.jwt.claim.sub', $1, true)`, [A]); const r = await c.query(sql, params); await c.query('commit'); return { ok: true, n: r.rowCount, rows: r.rows }; } catch (e) { await c.query('rollback'); return { ok: false, err: e.message }; } finally { c.release(); } };
test.after(() => pool.end());
test('before the cut-over the browser can write a module\'s records', async () => {
  assert.equal((await as(`insert into records(coll,id,data,u) values ('leads','L1','{"name":"x"}',1)`)).ok, true);
});
test('after the cut-over the browser cannot add, change or delete that module\'s records, but can still read them and write other modules', async () => {
  await pool.query(`insert into erp_cutover(company_id,module,active) values ('MAIN','crm',true)`);
  assert.equal((await as(`insert into records(coll,id,data,u) values ('leads','L2','{"name":"y"}',1)`)).ok, false);
  const u = await as(`update records set data = '{"name":"z"}' where coll = 'leads' and id = 'L0'`); assert.equal(u.ok === false || u.n === 0, true);
  const d = await as(`delete from records where coll = 'leads' and id = 'L0'`); assert.equal(d.ok === false || d.n === 0, true);
  assert.equal((await pool.query(`select data->>'name' n from records where coll = 'leads' and id = 'L0'`)).rows[0].n, 'old');
  assert.equal((await as(`select * from records where coll = 'leads'`)).rows.length >= 1, true, 'reading is never blocked');
  assert.equal((await as(`insert into records(coll,id,data,u) values ('invoices','I1','{"total":1}',1)`)).ok, true, 'shared collections stay open');
  assert.equal((await as(`insert into records(coll,id,data,u) values ('tickets','T1','{"title":"x"}',1)`)).ok, true, 'another module is not locked');
});
test('the server role is not affected, and reverting opens the module again', async () => {
  assert.equal((await pool.query(`insert into records(coll,id,data,u) values ('leads','L3','{"name":"server"}',1) returning id`)).rows.length, 1);
  await pool.query(`update erp_cutover set active = false where module = 'crm'`);
  assert.equal((await as(`insert into records(coll,id,data,u) values ('leads','L4','{"name":"back"}',1)`)).ok, true);
});

test('optional till lock: off by default, and once on the browser cannot write till sales, points or exceptions', async () => {
  const before = await as(`insert into records(coll,id,data,u) values ('sales','SX0','{"no":"x"}',1)`); assert.equal(before.ok, true, 'open until the lock is switched on');
  await pool.query(`insert into erp_cutover(company_id,module,active) values ('MAIN','posgw',true) on conflict (company_id,module) do update set active = true`);
  for (const c of ['sales', 'points', 'pos_exceptions']) assert.equal((await as(`insert into records(coll,id,data,u) values ('${c}','SX1','{"a":1}',1)`)).ok, false, c + ' is locked');
  assert.equal((await as(`insert into records(coll,id,data,u) values ('returns','RX1','{"a":1}',1)`)).ok, true, 'returns stay open (invoice credit notes are still written by the browser)');
  assert.equal((await as(`select * from records where coll = 'sales'`)).rows.length >= 1, true, 'reading is never blocked');
  await pool.query(`update erp_cutover set active = false where module = 'posgw'`);
  assert.equal((await as(`insert into records(coll,id,data,u) values ('sales','SX2','{"a":1}',1)`)).ok, true);
});
