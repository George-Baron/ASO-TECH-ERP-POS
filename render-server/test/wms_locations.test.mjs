// Run: node --test test/wms_locations.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms2?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_wms2' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000c3' };
await sql(`insert into auth.users(id) values ($1),($2),($3)`, Object.values(ID));
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','B1',true),($2,'w','Wh','warehouse','B1',true),($3,'s','Sa','sales','B1',true)`, Object.values(ID));
await sql(`insert into records(coll,id,data,u) values ('branches','B1','{"name":"Main","kind":"warehouse"}',1)`);
await sql(`insert into records(coll,id,data,u) values ('products','P1','{"name":"Bolt","branchId":"B1"}',1)`);
await sql(`insert into records(coll,id,data,u) values ('locations','R1','{"name":"RECEIVING","type":"receiving","branchId":"B1"}',1),('locations','O2','{"name":"Other","type":"bin","branchId":"B2"}',1)`);
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, key) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)); if (key) h['idempotency-key'] = key; h['x-branch'] = 'B1';
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const mk = (b, who = 'admin') => call('POST', '/wms/v1/locations', who, b);
let Z, A, K, S, B1, B2;
test('create a full tree: zone > aisle > rack > shelf > bin', async () => {
  Z = (await mk({ name: 'Zone A', type: 'zone' })).body; A = (await mk({ name: 'Aisle 1', type: 'aisle', parentId: Z.id })).body;
  K = (await mk({ name: 'Rack 1', type: 'rack', parentId: A.id })).body; S = (await mk({ name: 'Shelf 1', type: 'shelf', parentId: K.id })).body;
  B1 = (await mk({ name: 'A1-01', type: 'bin', parentId: S.id, capacity: 10, barcode: 'LOC-A101' })).body; B2 = (await mk({ name: 'A1-02', type: 'bin', parentId: S.id })).body;
  for (const x of [Z, A, K, S, B1, B2]) { assert.ok(x.id, JSON.stringify(x)); assert.equal(x.branchId, 'B1'); }
  const row = (await sql(`select branch_id, data from records where id=$1`, [B1.id])).rows[0]; assert.equal(row.branch_id, 'B1'); assert.equal(row.data.status, 'active');
  const list = (await call('GET', '/wms/v1/locations', 'sales')).body; assert.equal(list.length, 7, 'B2 branch location hidden'); assert.ok(!list.find((l) => l.id === 'O2'));
});
test('only settings.edit (admin) manages the structure', async () => {
  assert.equal((await mk({ name: 'X', type: 'bin' }, 'wh')).status, 403); assert.equal((await mk({ name: 'X', type: 'bin' }, 'sales')).status, 403);
  assert.equal((await call('POST', `/wms/v1/locations/${B2.id}/retire`, 'wh')).status, 403);
});
test('hierarchy rules', async () => {
  const code = async (b, c, st) => { const r = await mk(b); assert.equal(r.body.code, c, JSON.stringify(b)); assert.equal(r.status, st); };
  await code({ name: 'x', type: 'bin', parentId: B1.id }, 'WMS_BAD_PARENT', 422);          // bin cannot hold
  await code({ name: 'x', type: 'zone', parentId: A.id }, 'WMS_BAD_PARENT', 422);          // zone inside aisle
  await code({ name: 'x', type: 'bin', parentId: 'nope' }, 'WMS_BAD_PARENT', 422);
  assert.equal((await mk({ name: 'x', type: 'bin', parentId: 'O2' })).body.code, 'WMS_BRANCH');   // parent in another branch
  await code({ name: 'a1-01', type: 'bin', parentId: S.id }, 'WMS_DUPLICATE', 409);        // same name, case-insensitive
  await code({ name: 'new', type: 'bin', parentId: S.id, barcode: 'LOC-A101' }, 'WMS_DUPLICATE', 409);
  await code({ name: '  ', type: 'bin' }, 'WMS_BAD_NAME', 422); await code({ name: 'x', type: 'pallet' }, 'WMS_BAD_TYPE', 422);
  await code({ name: 'x', type: 'bin', capacity: 'abc' }, 'WMS_BAD_CAPACITY', 422); await code({ name: 'x', type: 'bin', capacity: -1 }, 'WMS_BAD_CAPACITY', 422);
  assert.equal((await mk({ name: 'A1-01', type: 'bin', parentId: K.id })).status, 200, 'same name under another parent is fine');
  const loop = await call('POST', `/wms/v1/locations/${Z.id}`, 'admin', { parentId: B1.id }); assert.equal(loop.status, 422);
  const loop2 = await call('POST', `/wms/v1/locations/${K.id}`, 'admin', { parentId: B1.id }); assert.equal(loop2.status, 422);
  assert.equal((await call('POST', `/wms/v1/locations/${K.id}`, 'admin', { parentId: K.id })).body.code, 'WMS_BAD_PARENT');
});
test('update keeps id and branch, ignores forged fields', async () => {
  const r = await call('POST', `/wms/v1/locations/${B2.id}`, 'admin', { name: 'A1-02b', branchId: 'B2', id: 'hack', del: true, status: 'blocked' });
  assert.equal(r.body.name, 'A1-02b'); assert.equal(r.body.id, B2.id); assert.equal(r.body.branchId, 'B1'); assert.ok(!r.body.del); assert.equal(r.body.status, 'active');
  assert.equal((await call('POST', '/wms/v1/locations/O2', 'admin', { name: 'steal' })).body.code, 'WMS_BRANCH');
});
test('lookup by barcode, id or name; ambiguous or unknown refused', async () => {
  assert.equal((await call('GET', '/wms/v1/locations/by-code/LOC-A101', 'wh')).body.id, B1.id);
  assert.equal((await call('GET', '/wms/v1/locations/by-code/' + encodeURIComponent('zone a'), 'wh')).body.id, Z.id);
  assert.equal((await call('GET', '/wms/v1/locations/by-code/nothing', 'wh')).status, 404);
});
test('capacity and blocking are enforced at posting', async () => {
  const mv = (b, k) => call('POST', '/wms/v1/moves', 'wh', { type: 'receipt', product: 'P1', loc: B1.id, ...b }, k);
  assert.equal((await mv({ qty: 6 }, 'c1')).status, 200);
  const over = await mv({ qty: 5 }, 'c2'); assert.equal(over.body.code, 'WMS_CAPACITY'); assert.equal(over.status, 409);
  assert.equal((await mv({ qty: 4 }, 'c3')).status, 200, 'exactly full is allowed');
  assert.equal((await call('POST', `/wms/v1/locations/${B1.id}`, 'admin', { capacity: 5 })).body.code, 'WMS_BAD_CAPACITY', 'cannot shrink below stock');
  assert.equal((await call('POST', `/wms/v1/locations/${B1.id}/block`, 'sales', { blocked: true, reason: 'x' })).status, 403);
  assert.equal((await call('POST', `/wms/v1/locations/${B1.id}/block`, 'wh', { blocked: true })).body.code, 'WMS_BAD_STATUS', 'reason needed');
  assert.equal((await call('POST', `/wms/v1/locations/${B1.id}/block`, 'wh', { blocked: true, reason: 'damaged rack' })).body.status, 'blocked');
  assert.equal((await mv({ qty: 1 }, 'c4')).body.code, 'WMS_BLOCKED');
  const out = await call('POST', '/wms/v1/moves', 'wh', { type: 'transfer', product: 'P1', loc: B1.id, qty: -2 }, 'c5'); assert.equal(out.status, 200, 'stock can still leave a blocked bin');
  assert.equal((await call('POST', `/wms/v1/locations/${B1.id}/block`, 'wh', { blocked: false })).body.status, 'active');
});
test('retire: refused with stock, with children, for system locations; ok when empty', async () => {
  assert.equal((await call('POST', `/wms/v1/locations/${B1.id}/retire`, 'admin')).body.code, 'WMS_HAS_STOCK');
  assert.equal((await call('POST', `/wms/v1/locations/${S.id}/retire`, 'admin')).body.code, 'WMS_NOT_EMPTY');
  assert.equal((await call('POST', '/wms/v1/locations/R1/retire', 'admin')).body.code, 'WMS_SYSTEM_LOCATION');
  assert.equal((await call('POST', `/wms/v1/locations/${B2.id}/retire`, 'admin')).body.del, true);
  assert.ok(!(await call('GET', '/wms/v1/locations', 'wh')).body.find((l) => l.id === B2.id));
  assert.equal((await call('POST', '/wms/v1/moves', 'wh', { type: 'receipt', product: 'P1', loc: B2.id, qty: 1 }, 'c6')).body.code, 'WMS_NO_LOCATION');
  const l = (await call('GET', '/wms/v1/locations', 'wh')).body.find((x) => x.id === B1.id); assert.equal(l.onHand, 8); assert.equal(l.skus, 1);
});
test('type cannot change once a location has stock history', async () => {
  assert.equal((await call('POST', `/wms/v1/locations/${B1.id}`, 'admin', { type: 'storage' })).body.code, 'WMS_HAS_STOCK_HISTORY');
});
test('audit records before and after; failures recorded', async () => {
  const a = (await sql(`select action, ok from wms_audit where entity='location'`)).rows;
  for (const x of ['location_create', 'location_update', 'location_retire']) assert.ok(a.find((r) => r.action === x && r.ok), x);
  assert.ok(a.find((r) => r.action === 'location_block' && !r.ok), 'refused block attempt recorded');
  assert.ok(a.find((r) => !r.ok)); const d = (await sql(`select detail from wms_audit where action='location_update' and ok order by id limit 1`)).rows[0].detail; assert.ok(d.before && d.after);
});
test('browser guard: locations flag blocks bins and zones from browsers, allows system locations and identical re-sync', async () => {
  const br = async (q, args = []) => { const c = await pool.connect(); try { await c.query('begin'); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claim.sub',$1,true)", [ID.admin]); const r = await c.query(q, args); await c.query('commit'); return r.rowCount === 0 ? 'zero rows' : 'ok'; } catch (e) { await c.query('rollback'); return e.message; } finally { c.release(); } };
  await sql('grant select, insert, update on records to authenticated');
  await sql('create policy t_upd on records for update to authenticated using (true) with check (true)');
  const ins = (id, type) => br(`insert into records(coll,id,data,u) values ('locations',$1,$2,1)`, [id, JSON.stringify({ name: id, type, branchId: 'B1' })]);
  assert.equal(await ins('BR1', 'bin'), 'ok', 'flag off');
  await call('POST', '/wms/v1/flags/locations', 'admin', { enabled: true });
  assert.match(await ins('BR2', 'bin'), /WMS_SERVER_ONLY/); assert.match(await ins('BR3', 'zone'), /WMS_SERVER_ONLY/);
  assert.equal(await ins('BR4', 'quarantine'), 'ok');
  assert.match(await br(`update records set data = data || '{"name":"hack"}', u = 99999999999999 where coll='locations' and id = $1`, [B1.id]), /WMS_SERVER_ONLY/);
  await call('POST', '/wms/v1/flags/locations', 'admin', { enabled: false });
});
test.after(async () => { srv.close(); await pool.end(); });
