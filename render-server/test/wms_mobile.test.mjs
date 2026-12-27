// Run: node --test test/wms_mobile.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms4?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_wms4' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4' };
await sql(`insert into auth.users(id) values ($1),($2),($3)`, Object.values(ID));
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'w','Wh','warehouse','B1',true),($3,'s','Sa','sales','B1',true)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,data,u) values ($1,$2,$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' }); await rec('_settings', 'main', {});
await rec('locations', 'RB', { name: 'RECEIVING', type: 'receiving' }); await rec('locations', 'BIN1', { name: 'A-01', type: 'bin', barcode: 'LOC-A01' }); await rec('locations', 'BIN2', { name: 'A-02', type: 'bin' });
await rec('products', 'P1', { name: 'Bolt', sku: 'BOLT-1', barcode: '4006381333931', barcodes: [{ code: 'CARTON-12', n: 12 }], packs: [{ n: 6, barcode: 'PACK-6' }], cost: 5 });
await rec('products', 'P2', { name: 'Milk', sku: 'MILK', barcode: '5012345678900', track: 'lot', cost: 5 });
await rec('products', 'P3', { name: 'Twin A', sku: 'TW-A', barcode: 'TWIN' }); await rec('products', 'P4', { name: 'Twin B', sku: 'TW-B', barcode: 'TWIN' });
await rec('po', 'PO1', { no: 'PO-1', vendorId: 'V', status: 'confirmed', lines: [{ p: 'P1', q: 50, rec: 0, c: 5, d: 0 }, { p: 'P2', q: 10, rec: 0, c: 5, d: 0 }] });
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, key, branch = 'B1') => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (branch) h['x-branch'] = branch; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)); if (key) h['idempotency-key'] = key;
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const rs = (code, expect, who = 'wh') => call('POST', '/wms/v1/scan/resolve', who, { code, expect, device: 'dev-1' }).then((r) => r.body);
const onHand = async (p, l) => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2`, [p, l])).rows[0].s);

test('/me returns the signed-in user and honours the branch header for head office', async () => {
  const w = (await call('GET', '/wms/v1/me', 'wh')).body; assert.equal(w.role, 'warehouse'); assert.equal(w.branch, 'B1');
  assert.equal((await call('GET', '/wms/v1/me', 'admin', null, null, 'B1')).body.branch, 'B1');
  assert.equal((await call('GET', '/wms/v1/me', 'admin', null, null, 'nope')).body.branch, 'ALL', 'unknown branch is not accepted');
  assert.equal((await call('GET', '/wms/v1/me')).status, 401);
});
test('resolve: main, extra (units), pack, sku, location, GS1, unknown, ambiguous, invalid, empty', async () => {
  let r = await rs('4006381333931'); assert.equal(r.kind, 'product'); assert.equal(r.product.id, 'P1'); assert.equal(r.units, 1);
  r = await rs('CARTON-12'); assert.equal(r.product.id, 'P1'); assert.equal(r.units, 12); assert.equal(r.via, 'extra');
  r = await rs('PACK-6'); assert.equal(r.units, 6); r = await rs('bolt-1'); assert.equal(r.product.id, 'P1'); assert.equal(r.via, 'sku');
  r = await rs('LOC-A01'); assert.equal(r.kind, 'location'); assert.equal(r.location.id, 'BIN1');
  r = await rs('A-02'); assert.equal(r.location.id, 'BIN2', 'by name');
  let g14 = '0' + '5012345678900';
  const d = g14.slice(0, 13); let s = 0; for (let i = d.length - 1, w = 3; i >= 0; i--, w = 4 - w) s += (+d[i]) * w; g14 = d + ((10 - (s % 10)) % 10);
  r = await rs('01' + g14 + '17271231' + '10LOT9\x1d'); assert.equal(r.kind, 'product', JSON.stringify(r)); assert.equal(r.product.id, 'P2'); assert.equal(r.lot, 'LOT9'); assert.equal(r.expiry, '2027-12-31');
  assert.equal((await rs('NOPE-123')).kind, 'unknown'); assert.equal((await rs('TWIN')).kind, 'ambiguous'); assert.equal((await rs('')).kind, 'empty');
  assert.equal((await rs('4006381333932')).kind, 'invalid'); assert.equal((await rs('00' + '123456789012345675')).kind, 'sscc');
  assert.equal((await call('POST', '/wms/v1/scan/resolve', 'admin', { code: 'x' }, null, null)).body.code, 'WMS_BRANCH_REQUIRED');
});
test('every scan is logged', async () => {
  const n = (await sql(`select count(*)::int n from wms_scan_log where device='dev-1'`)).rows[0].n; assert.ok(n >= 12);
  assert.ok((await sql(`select 1 from wms_scan_log where kind='unknown' and not ok`)).rowCount >= 1);
});
test('batch: receive, putaway and move in one send; replay changes nothing; bad items refused one by one', async () => {
  const id = (s) => 'item-' + s + '-0123456789';
  const items = [
    { id: id('a'), op: 'receive', body: { po: 'PO1', dn: 'D1', lines: [{ line: 0, accept: 50 }, { line: 1, accept: 10, lot: 'L1' }] } },
    { id: id('b'), op: 'putaway', body: { product: 'P1', qty: 30, to: 'BIN1' } },
    { id: id('c'), op: 'move', body: { product: 'P1', qty: 5, from: 'BIN1', to: 'BIN2' } },
    { id: id('d'), op: 'putaway', body: { product: 'P1', qty: 9999, to: 'BIN1' } },
    { id: 'x', op: 'putaway', body: {} }, { id: id('e'), op: 'hack', body: {} },
  ];
  const r1 = await call('POST', '/wms/v1/batch', 'wh', { device: 'dev-1', deviceName: 'Phone 1', items });
  assert.equal(r1.status, 200); const by = Object.fromEntries(r1.body.results.map((x) => [x.id, x]));
  assert.ok(by[id('a')].ok && by[id('b')].ok && by[id('c')].ok); assert.equal(by[id('d')].code, 'WMS_NEGATIVE'); assert.equal(by.x.code, 'WMS_BAD_REQUEST'); assert.equal(by[id('e')].code, 'WMS_BAD_REQUEST');
  assert.equal(r1.body.ok, 3); assert.equal(r1.body.failed, 3);
  assert.equal(await onHand('P1', 'BIN1'), 25); assert.equal(await onHand('P1', 'BIN2'), 5); assert.equal(await onHand('P1', 'RB'), 20);
  const r2 = await call('POST', '/wms/v1/batch', 'wh', { device: 'dev-1', items: items.slice(0, 3) });
  assert.ok(r2.body.results.every((x) => x.ok && x.result.replay === true), 'second send is a replay'); assert.equal(await onHand('P1', 'BIN1'), 25);
  const dev = (await sql(`select * from wms_device where id='dev-1'`)).rows[0]; assert.equal(dev.name, 'Phone 1'); assert.equal(+dev.ops_ok, 6); assert.equal(+dev.ops_failed, 3);
});
test('batch rules: permissions per item, size limit, empty', async () => {
  const it = { id: 'item-perm-0123456789', op: 'putaway', body: { product: 'P1', qty: 1, to: 'BIN1' } };
  assert.equal((await call('POST', '/wms/v1/batch', 'sales', { items: [it] })).body.results[0].code, 'WMS_FORBIDDEN');
  assert.equal((await call('POST', '/wms/v1/batch', 'wh', { items: [] })).status, 400);
  assert.equal((await call('POST', '/wms/v1/batch', 'wh', { items: Array.from({ length: 51 }, (_, i) => ({ id: 'item-many-' + i + '0123456', op: 'move', body: {} })) })).status, 400);
  assert.equal((await call('POST', '/wms/v1/batch', 'admin', { items: [it] }, null, null)).body.code, 'WMS_BRANCH_REQUIRED');
});
test('orders list carries product names; stock rows carry names', async () => {
  await rec('po', 'PO2', { no: 'PO-2', vendorId: 'V', status: 'confirmed', lines: [{ p: 'P1', q: 5, rec: 0, c: 5, d: 0 }, { p: 'P2', q: 5, rec: 0, c: 5, d: 0 }] });
  const o = (await call('GET', '/wms/v1/inbound/orders', 'wh')).body[0]; assert.equal(o.items[0].name, 'Bolt'); assert.equal(o.items[1].track, 'lot');
  const s = (await call('GET', '/wms/v1/stock?loc=BIN1', 'wh')).body; assert.equal(s[0].pname, 'Bolt'); assert.equal(s[0].loc_name, 'A-01');
});
test('scan tables are closed to browsers', async () => {
  for (const role of ['anon', 'authenticated']) for (const q of ['select * from wms_scan_log', 'select * from wms_device']) {
    const c = await pool.connect(); try { await c.query('begin'); await c.query('set local role ' + role); await c.query(q); assert.fail(q); } catch (e) { assert.match(e.message, /permission denied/); } finally { await c.query('rollback'); c.release(); }
  }
});
test.after(async () => { srv.close(); await pool.end(); });
