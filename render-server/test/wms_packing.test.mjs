// Run: node --test test/wms_packing.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms6?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_wms6' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4' };
await sql(`insert into auth.users(id) values ($1),($2),($3)`, Object.values(ID));
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'w','Wh','warehouse','B1',true),($3,'s','Sa','sales','B1',true)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,data,u) values ($1,$2,$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' }); await rec('partners', 'C1', { name: 'Acme Ltd', type: 'customer' });
await rec('locations', 'IB', { name: 'ISSUING', type: 'issuing' }); await rec('locations', 'DB', { name: 'DISPATCH', type: 'dispatch' }); await rec('locations', 'LB1', { name: 'A-01', type: 'bin' });
await rec('products', 'P1', { name: 'Bolt', sku: 'B1', cost: 5 }); await rec('products', 'P2', { name: 'Milk', sku: 'M1', track: 'lot', cost: 5 });
const mv = (id, p, loc, q, lot = '') => rec('moves', id, { type: 'pick', p, loc, q, lot, cost: 0 });
await mv('m1', 'P1', 'IB', 30); await mv('m2', 'P2', 'IB', 10, 'L1'); await mv('m3', 'P1', 'IB', 5); await mv('m4', 'P1', 'LB1', 100);
const mkdo = (id, picks, status = 'picked') => rec('dos', id, { no: 'DO-' + id, custId: 'C1', status, lines: picks.map((x) => ({ p: x.p, q: x.q })), picks });
await mkdo('D1', [{ p: 'P1', loc: 'LB1', lot: '', q: 30 }, { p: 'P2', loc: 'LB1', lot: 'L1', q: 10 }]);
await mkdo('D2', [{ p: 'P1', loc: 'LB1', lot: '', q: 5 }]); await mkdo('D3', [{ p: 'P1', loc: 'LB1', lot: '', q: 1 }], 'draft');
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, key, branch = 'B1') => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (branch) h['x-branch'] = branch; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)); if (key) h['idempotency-key'] = key;
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const add = (b, k, who = 'wh') => call('POST', '/wms/v1/packing/add', who, b, k);
const onHand = async (p, l) => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2`, [p, l])).rows[0].s);
const dos = async (id) => (await sql(`select data from records where coll='dos' and id=$1`, [id])).rows[0].data;
let pk1, pk2;

test('pack orders list shows picked orders with packed progress', async () => {
  const o = (await call('GET', '/wms/v1/packing/orders', 'wh')).body; assert.deepEqual(o.map((x) => x.no).sort(), ['DO-D1', 'DO-D2']); const d1 = o.find((x) => x.id === 'D1'); assert.equal(d1.picked, 40); assert.equal(d1.packed, 0); assert.equal(d1.customer, 'Acme Ltd');
  const it = (await call('GET', '/wms/v1/packing/items/D1', 'wh')).body; assert.equal(it.length, 2); assert.equal(it.find((x) => x.product === 'P2').lot, 'L1');
});
test('packing: first add creates a numbered package; refusals', async () => {
  assert.equal((await add({ do: 'D1', product: 'P1', lot: '', qty: 10 }, 'k0', 'sales')).status, 403); assert.equal((await add({ do: 'D1', product: 'P1', qty: 10 })).status, 400, 'key required');
  const r = await add({ do: 'D1', product: 'P1', lot: '', qty: 20 }, 'k1'); assert.equal(r.status, 200, JSON.stringify(r.body)); pk1 = r.body; assert.match(pk1.no, /^PKG-HQ-W-0001$/); assert.equal(pk1.status, 'open'); assert.equal(pk1.lines[0].qty, 20);
  const bad = async (b, c) => assert.equal((await add({ do: 'D1', ...b }, 'bad' + Math.random())).body.code, c, JSON.stringify(b));
  await bad({ product: 'P1', qty: 11 }, 'WMS_OVER_PACK'); await bad({ product: 'P2', lot: 'XX', qty: 1 }, 'WMS_NOT_PICKED'); await bad({ product: 'P1', qty: 0 }, 'WMS_BAD_QTY'); await bad({ product: 'P9', qty: 1 }, 'WMS_NOT_PICKED');
  assert.equal((await add({ do: 'D3', product: 'P1', qty: 1 }, 'bd3')).body.code, 'WMS_DO_STATE', 'draft order cannot be packed'); assert.equal((await add({ do: 'nope', product: 'P1', qty: 1 }, 'bd4')).body.code, 'WMS_NO_DO');
  assert.equal((await add({ do: 'D2', package: pk1.id, product: 'P1', qty: 1 }, 'bd5')).body.code, 'WMS_NOT_FOUND', 'package belongs to another order');
});
test('packing: retry is safe; same item merges into one line; remove and over-pack by two packages', async () => {
  const a = await add({ do: 'D1', package: pk1.id, product: 'P1', lot: '', qty: 5 }, 'k2'); const b = await add({ do: 'D1', package: pk1.id, product: 'P1', lot: '', qty: 5 }, 'k2'); assert.equal(b.body.replay, true); assert.equal(a.body.lines[0].qty, 25);
  assert.equal((await call('GET', `/wms/v1/packing/packages/${pk1.id}`, 'wh')).body.lines[0].qty, 25);
  const r = await call('POST', '/wms/v1/packing/remove', 'wh', { package: pk1.id, product: 'P1', lot: '', qty: 5 }); assert.equal(r.body.lines[0].qty, 20);
  assert.equal((await call('POST', '/wms/v1/packing/remove', 'wh', { package: pk1.id, product: 'P1', lot: '', qty: 99 })).body.code, 'WMS_BAD_QTY');
  const second = await add({ do: 'D1', product: 'P1', lot: '', qty: 10 }, 'k3'); pk2 = second.body; assert.match(pk2.no, /0002$/);
  assert.equal((await add({ do: 'D1', product: 'P1', lot: '', qty: 1 }, 'k4')).body.code, 'WMS_OVER_PACK', '20 + 10 = all 30 packed');
  await add({ do: 'D1', package: pk2.id, product: 'P2', lot: 'L1', qty: 10 }, 'k5');
});
test('closing: needs items, sane weight; closed package cannot change; cancel frees its quantities', async () => {
  const empty = (await add({ do: 'D2', product: 'P1', qty: 5 }, 'k6')).body; await call('POST', '/wms/v1/packing/remove', 'wh', { package: empty.id, product: 'P1', lot: '', qty: 5 });
  assert.equal((await call('POST', '/wms/v1/packing/close', 'wh', { package: empty.id, weight: 2 })).body.code, 'WMS_EMPTY_PACKAGE');
  assert.equal((await call('POST', '/wms/v1/packing/close', 'wh', { package: pk1.id, weight: -3 })).body.code, 'WMS_BAD_WEIGHT'); assert.equal((await call('POST', '/wms/v1/packing/close', 'wh', { package: pk1.id, weight: 9000 })).body.code, 'WMS_BAD_WEIGHT');
  const c = await call('POST', '/wms/v1/packing/close', 'wh', { package: pk1.id, weight: 12.5, dims: '40x30x20' }); assert.equal(c.body.status, 'closed'); assert.equal(+c.body.weight_kg, 12.5);
  assert.equal((await add({ do: 'D1', package: pk1.id, product: 'P1', qty: 0.1 }, 'k7')).body.code, 'WMS_PKG_STATE'); assert.equal((await call('POST', '/wms/v1/packing/close', 'wh', { package: pk1.id })).body.code, 'WMS_PKG_STATE');
  const cx = await call('POST', '/wms/v1/packing/cancel', 'wh', { package: empty.id }); assert.equal(cx.body.status, 'cancelled');
  assert.equal((await call('POST', '/wms/v1/packing/add', 'wh', { do: 'D2', product: 'P1', qty: 5 }, 'k8')).status, 200, 'cancelled package freed its quantity'); 
  assert.equal((await call('GET', '/wms/v1/packing/packages?do=D2', 'wh')).body.length, 1, 'cancelled not listed');
});
test('shipment: create, add only closed packages, remove, refusals', async () => {
  const s = (await call('POST', '/wms/v1/shipments', 'wh', { vehicle: 'LND-12', driver: 'Ade', carrier: 'Own fleet' })).body; assert.match(s.no, /^SHP-HQ-W-0001$/);
  assert.equal((await call('POST', '/wms/v1/shipments', 'sales', {})).status, 403);
  assert.equal((await call('POST', `/wms/v1/shipments/${s.id}/add`, 'wh', { package: pk2.id })).body.code, 'WMS_PKG_STATE', 'open package');
  await call('POST', '/wms/v1/packing/close', 'wh', { package: pk2.id, weight: 3 });
  assert.equal((await call('POST', `/wms/v1/shipments/${s.id}/add`, 'wh', { package: pk1.id })).body.packages.length, 1);
  assert.equal((await call('POST', `/wms/v1/shipments/${s.id}/add`, 'wh', { package: pk1.id })).body.code, 'WMS_PKG_STATE', 'already on a shipment');
  const s2 = (await call('POST', '/wms/v1/shipments', 'wh', {})).body; assert.equal((await call('POST', `/wms/v1/shipments/${s2.id}/add`, 'wh', { package: pk1.id })).body.code, 'WMS_PKG_STATE');
  assert.equal((await call('POST', `/wms/v1/shipments/${s.id}/remove`, 'wh', { package: pk1.id })).body.packages.length, 0); assert.equal((await call('POST', `/wms/v1/shipments/${s.id}/remove`, 'wh', { package: pk1.id })).body.code, 'WMS_NOT_FOUND');
  assert.equal((await call('POST', `/wms/v1/shipments/${s2.id}/dispatch`, 'wh', {}, 'dq0')).body.code, 'WMS_EMPTY_SHIPMENT');
  global.S1 = s; global.S2 = s2;
});
test('dispatch: refused while an order is only partly on the shipment; nothing moves', async () => {
  const s = global.S1; await call('POST', `/wms/v1/shipments/${s.id}/add`, 'wh', { package: pk2.id });   // D1 has pk1 (not on shipment) and pk2
  const before = await onHand('P1', 'IB'); const r = await call('POST', `/wms/v1/shipments/${s.id}/dispatch`, 'wh', {}, 'dq1'); assert.equal(r.body.code, 'WMS_PARTIAL_DO'); assert.equal(await onHand('P1', 'IB'), before); assert.equal((await dos('D1')).status, 'picked');
  await call('POST', `/wms/v1/shipments/${s.id}/add`, 'wh', { package: pk1.id });
});
test('dispatch: a package set that does not cover the picks is refused; full set loads, moves stock, sets order to loaded', async () => {
  const s = global.S1;
  await call('POST', '/wms/v1/packing/remove', 'wh', { package: pk2.id, product: 'P2', lot: 'L1', qty: 1 }).then((x) => assert.equal(x.body.code, 'WMS_PKG_STATE', 'closed package cannot be edited'));
  // D2's package (5 bolts) joins; D2 fully packed
  const p3 = (await call('GET', '/wms/v1/packing/packages?do=D2', 'wh')).body[0]; await call('POST', '/wms/v1/packing/close', 'wh', { package: p3.id, weight: 1 });
  assert.equal((await call('POST', `/wms/v1/shipments/${s.id}/dispatch`, 'sales', {}, 'dq2')).status, 403);
  const ib = { p1: await onHand('P1', 'IB'), p2: await onHand('P2', 'IB') }, db = { p1: await onHand('P1', 'DB'), p2: await onHand('P2', 'DB') };
  await call('POST', `/wms/v1/shipments/${s.id}/add`, 'wh', { package: p3.id });
  const r = await call('POST', `/wms/v1/shipments/${s.id}/dispatch`, 'wh', {}, 'dq3'); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.orders.length, 2);
  assert.equal(await onHand('P1', 'IB'), ib.p1 - 35); assert.equal(await onHand('P2', 'IB'), ib.p2 - 10); assert.equal(await onHand('P1', 'DB'), db.p1 + 35); assert.equal(await onHand('P2', 'DB'), db.p2 + 10);
  const d = await dos('D1'); assert.equal(d.status, 'loaded'); assert.equal(d.shipment, s.no); assert.equal(d.driver, 'Ade'); assert.equal(d.picks.length, 2, 'picks kept for the app\'s Deliver step');
  assert.equal((await dos('D2')).status, 'loaded');
  const m = (await sql(`select data from records where coll='moves' and data->>'type'='load' and data->>'ref'='DO-D1'`)).rows; assert.equal(m.length, 4);
  assert.equal((await call('POST', `/wms/v1/shipments/${s.id}/dispatch`, 'wh', {}, 'dq3')).body.replay, true); assert.equal(await onHand('P1', 'DB'), db.p1 + 35, 'retry moved nothing');
  assert.equal((await call('POST', `/wms/v1/shipments/${s.id}/dispatch`, 'wh', {}, 'dq4')).body.code, 'WMS_SHIP_STATE');
  assert.equal((await call('GET', `/wms/v1/shipments/${s.id}`, 'wh')).body.packages.every((k) => k.status === 'loaded'), true);
  assert.deepEqual((await call('GET', '/wms/v1/stock/reconcile', 'wh')).body, { ok: true, differences: [] });
});
test('under-packed order cannot dispatch', async () => {
  await mkdo('D4', [{ p: 'P1', loc: 'LB1', lot: '', q: 3 }]); await sql(`insert into records(coll,id,data,u) values ('moves','m9',$1,1)`, [JSON.stringify({ branchId: 'B1', type: 'pick', p: 'P1', loc: 'IB', q: 3, lot: '', cost: 0 })]);
  const k = (await add({ do: 'D4', product: 'P1', qty: 2 }, 'u1')).body; await call('POST', '/wms/v1/packing/close', 'wh', { package: k.id });
  const s = (await call('POST', '/wms/v1/shipments', 'wh', {})).body; await call('POST', `/wms/v1/shipments/${s.id}/add`, 'wh', { package: k.id });
  assert.equal((await call('POST', `/wms/v1/shipments/${s.id}/dispatch`, 'wh', {}, 'u2')).body.code, 'WMS_NOT_FULLY_PACKED'); assert.equal((await dos('D4')).status, 'picked');
});
test('proof of delivery: only loaded orders, once, receiver name required', async () => {
  const l = (await call('GET', '/wms/v1/delivery/orders', 'wh')).body; assert.deepEqual(l.map((x) => x.no).sort(), ['DO-D1', 'DO-D2']); assert.equal(l[0].driver, 'Ade');
  assert.equal((await call('POST', '/wms/v1/delivery/pod', 'wh', { do: 'D1', receiver: ' ' })).body.code, 'WMS_BAD_NAME'); assert.equal((await call('POST', '/wms/v1/delivery/pod', 'wh', { do: 'D4', receiver: 'Bola' })).body.code, 'WMS_DO_STATE');
  assert.equal((await call('POST', '/wms/v1/delivery/pod', 'sales', { do: 'D1', receiver: 'Bola' })).status, 403);
  const r = await call('POST', '/wms/v1/delivery/pod', 'wh', { do: 'D1', receiver: 'Bola', note: 'Gate 2' }); assert.equal(r.status, 200); const d = await dos('D1'); assert.equal(d.podBy, 'Bola'); assert.ok(d.podAt); assert.equal(d.status, 'loaded', 'accounting delivery stays in the app');
  assert.equal((await call('POST', '/wms/v1/delivery/pod', 'wh', { do: 'D1', receiver: 'Bola' })).body.code, 'WMS_ALREADY_DONE'); assert.equal((await call('GET', '/wms/v1/delivery/orders', 'wh')).body.length, 1);
});
test('scan resolves a package number', async () => {
  const r = await call('POST', '/wms/v1/scan/resolve', 'wh', { code: pk1.no }); assert.equal(r.body.kind, 'package'); assert.equal(r.body.package.id, pk1.id); assert.equal(r.body.package.do_no, 'DO-D1');
});
test('browser guard: packing flag blocks browsers from marking orders loaded; ledger default no longer blocks delivery moves', async () => {
  assert.ok(!(await sql(`select data->'types' t from wms_flag where module='ledger'`)).rows[0].t.includes('delivery'), 'delivery stays with the app'); assert.ok((await sql(`select data->'types' t from wms_flag where module='ledger'`)).rows[0].t.includes('load'));
  await sql('grant select, update on records to authenticated'); await sql('create policy t_upd on records for update to authenticated using (true) with check (true)'); await mkdo('G1', [{ p: 'P1', loc: 'LB1', lot: '', q: 1 }]);
  const br = async (id, st) => { const c = await pool.connect(); try { await c.query('begin'); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claim.sub',$1,true)", [ID.wh]); const r = await c.query(`update records set data = jsonb_set(data,'{status}',to_jsonb($2::text)), u = 99999999999999 where coll='dos' and id=$1`, [id, st]); await c.query('commit'); return r.rowCount ? 'ok' : 'zero'; } catch (e) { await c.query('rollback'); return e.message; } finally { c.release(); } };
  assert.equal(await br('G1', 'loaded'), 'ok', 'flag off'); await sql(`update records set data = jsonb_set(data,'{status}','"picked"') where coll='dos' and id='G1'`);
  await call('POST', '/wms/v1/flags/packing', 'admin', { enabled: true }); assert.match(await br('G1', 'loaded'), /WMS_SERVER_ONLY/); assert.equal(await br('G1', 'cancelled'), 'ok'); assert.match(await br('D1', 'picked'), /WMS_SERVER_ONLY/, 'cannot move a loaded order back');
  await call('POST', '/wms/v1/flags/packing', 'admin', { enabled: false });
});
test('packing tables closed to browsers', async () => {
  for (const role of ['anon', 'authenticated']) for (const q of ['select * from wms_package', 'select * from wms_shipment', 'select * from wms_pod', "select wms_shipment_dispatch('k','a','r','B1','x')"]) {
    const c = await pool.connect(); try { await c.query('begin'); await c.query('set local role ' + role); await c.query(q); assert.fail(q); } catch (e) { assert.match(e.message, /permission denied/, q); } finally { await c.query('rollback'); c.release(); }
  }
});
test.after(async () => { srv.close(); await pool.end(); });
