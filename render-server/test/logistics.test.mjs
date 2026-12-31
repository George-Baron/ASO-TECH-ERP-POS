// Run: node --test test/logistics.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_log?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_log' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', whs: '00000000-0000-0000-0000-0000000000b1', sales: '00000000-0000-0000-0000-0000000000c1', acct: '00000000-0000-0000-0000-0000000000f1', b2: '00000000-0000-0000-0000-0000000000e1' };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'a','Admin','admin','ALL',true,'MAIN'),($2,'m','Mgr','manager','B1',true,'MAIN'),($3,'w','Whs','warehouse','B1',true,'MAIN'),($4,'s','Sales','sales','B1',true,'MAIN'),($5,'ac','Acct','accounts','ALL',true,'MAIN'),($6,'e','B2','sales','B2',true,'MAIN')`, [ID.admin, ID.mgr, ID.whs, ID.sales, ID.acct, ID.b2]);
const rec = (coll, id, data) => sql('insert into records(coll,id,data,u) values ($1,$2,$3,1)', [coll, id, JSON.stringify(data)]);
ID.drv = '00000000-0000-0000-0000-0000000000d1'; ID.drv2 = '00000000-0000-0000-0000-0000000000d2';
await sql('insert into auth.users(id) values ($1),($2)', [ID.drv, ID.drv2]);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'d','Driver One','driver','B1',true,'MAIN'),($2,'d2','Driver Two','driver','B1',true,'MAIN')`, [ID.drv, ID.drv2]);
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length));
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => { let b = d; try { b = JSON.parse(d); } catch {} res({ status: r.statusCode, body: b }); }); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
test.after(async () => { srv.close(); await pool.end(); });
await rec('branches', 'B1', { name: 'Main', code: 'MAIN', kind: 'warehouse' }); await rec('branches', 'B2', { name: 'Shop 2', code: 'S2', kind: 'shop' });
await rec('locations', 'DSP1', { name: 'DISPATCH', type: 'dispatch', branchId: 'B1' });
for (const [id, nm] of [['1100','Receivables'],['4000','Sales'],['4030','Delivery income'],['2200','Output tax'],['5000','Cost of sales'],['1200','Inventory'],['1000','Cash']]) await rec('accounts', id, { name: nm, type: id[0] === '1' ? 'asset' : id[0] === '2' ? 'liability' : id[0] === '4' ? 'income' : 'expense' });
await rec('_settings', 'main', { taxRate: 10 }); await rec('partners', 'C1', { name: 'Big Customer', type: 'customer', address: '12 Marina' }); await rec('products', 'P1', { name: 'Rice', sku: 'P1', cost: 60, price: 100 });
const SA = '/erp/v1/sales', LG = '/erp/v1/logistics';
const order = async (q = 3, status = 'loaded') => {
  const o = (await call('POST', SA + '/orders', 'sales', { branch: 'B1', custId: 'C1', lines: [{ p: 'P1', q }] })).body.order;
  await sql(`select public.wms_post_move($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [`seed:${o.id}`, ID.admin, 'admin', 'B1', 'P1', 'DSP1', q, 'adjust', 'seed', 1, '', false]);
  await sql(`update records set data = data || $2::jsonb where coll='dos' and id=$1`, [o.id, JSON.stringify({ status, picks: [{ p: 'P1', q, loc: 'BIN1', lot: '' }] })]); return o;
};
const today = new Date().toISOString().slice(0, 10), tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
let van, truck;
test('vehicles: manager-only, unique plate, capacity, cannot be taken off the road while on a trip', async () => {
  const v = (who, o = {}) => call('POST', LG + '/vehicles', who, { branch: 'B1', plate: 'abc-123xy', name: 'Hilux', type: 'van', capacity: 10, ...o });
  const a = await v('mgr'); assert.equal(a.status, 201); van = a.body.vehicle; assert.equal(van.plate, 'ABC-123XY'); assert.match(van.no, /^VEH-MAIN-S-?\d{4}$/);
  assert.equal((await v('mgr')).body.code, 'LOG_PLATE_DUP'); assert.equal((await v('mgr', { plate: '' })).status, 422); assert.equal((await v('mgr', { plate: 'Z1', capacity: -1 })).status, 422);
  assert.equal((await v('whs', { plate: 'Z2' })).status, 403); assert.equal((await v('sales', { plate: 'Z3' })).status, 403);
  truck = (await v('mgr', { plate: 'TRK-001', name: 'Truck', capacity: 0 })).body.vehicle;
  assert.equal((await call('GET', LG + '/vehicles', 'whs')).body.rows.length, 2); assert.equal((await call('GET', LG + '/vehicles', 'b2')).body.rows.length, 0);
});
let trip, o1, o2;
test('plan: today or later, active vehicle and driver, orders ready, no double booking, capacity', async () => {
  o1 = await order(3); o2 = await order(4); const draft = await order(2, 'draft'), big = await order(9);
  const plan = (who, o = {}) => call('POST', LG + '/trips', who, { branch: 'B1', date: today, vehicleId: van.id, driverId: ID.drv, orders: [o1.id, o2.id], ...o });
  assert.equal((await plan('sales')).status, 403); assert.equal((await plan('whs', { date: '2020-01-01' })).status, 422); assert.equal((await plan('whs', { orders: [] })).status, 422); assert.equal((await plan('whs', { driverId: ID.sales })).status, 422); assert.equal((await plan('whs', { vehicleId: 'nope' })).status, 404);
  assert.equal((await plan('whs', { orders: [draft.id] })).body.code, 'LOG_DO_STATE'); assert.equal((await plan('whs', { orders: [o1.id, o2.id, big.id] })).body.code, 'LOG_OVER_CAPACITY'); assert.equal((await plan('whs', { orders: [o1.id, o2.id, big.id], allowOver: true })).status, 403);
  const r = await plan('whs'); assert.equal(r.status, 201); trip = r.body.trip; assert.match(trip.no, /^TRP-MAIN-S-?\d{4}$/); assert.equal(trip.units, 7); assert.equal(trip.stops[0].cust, 'Big Customer'); assert.equal(trip.stops[0].address, '12 Marina');
  { const ids = trip.stops.map((x) => x.doId), seq = (who, order) => call('POST', LG + '/trips/' + trip.id + '/sequence', who, { order });
    assert.equal((await seq('sales', ids)).status, 403); assert.equal((await seq('whs', [ids[0]])).status, 422); assert.equal((await seq('whs', [ids[0], ids[0]])).status, 422);
    const rv = await seq('whs', [...ids].reverse()); assert.equal(rv.status, 200); assert.equal(rv.body.trip.stops[0].doId, ids[1]); assert.equal(rv.body.trip.stops[0].seq, 1);
    assert.equal((await seq('whs', ids)).body.trip.stops[0].doId, ids[0]); trip = (await call('GET', LG + '/trips/' + trip.id, 'whs')).body.trip; }
  assert.equal((await plan('whs', { orders: [big.id] })).body.code, 'LOG_DOUBLE_BOOKED');                       // same vehicle, same day
  assert.equal((await plan('whs', { vehicleId: truck.id, driverId: ID.drv2, orders: [o1.id] })).body.code, 'LOG_DO_TAKEN');
  assert.equal((await plan('whs', { vehicleId: truck.id, driverId: ID.drv })).body.code, 'LOG_DOUBLE_BOOKED'); // same driver
  const ok = await plan('mgr', { vehicleId: van.id, date: tomorrow, orders: [big.id], allowOver: true }); assert.equal(ok.status, 201);
  assert.equal((await call('POST', LG + '/vehicles/' + van.id, 'mgr', { status: 'maintenance' })).body.code, 'LOG_VEHICLE_BUSY');
  const ready = await call('GET', LG + '/trips/ready?branch=B1', 'whs'); assert.equal(ready.body.rows.some((x) => x.id === o1.id), false);
});
test('dispatch: loaded orders and odometer rules; cancel only before departure', async () => {
  const D = LG + '/trips/' + trip.id + '/dispatch';
  assert.equal((await call('POST', D, 'sales', { odometer: 100 })).status, 403); assert.equal((await call('POST', D, 'whs', {})).status, 422);
  await sql(`update records set data = jsonb_set(data,'{status}','"picked"') where coll='dos' and id=$1`, [o2.id]); assert.equal((await call('POST', D, 'whs', { odometer: 100 })).body.code, 'LOG_DO_NOT_LOADED');
  await sql(`update records set data = jsonb_set(data,'{status}','"loaded"') where coll='dos' and id=$1`, [o2.id]);
  const d = await call('POST', D, 'whs', { odometer: 1000 }); assert.equal(d.body.trip.status, 'out'); assert.equal(d.body.trip.odoStart, 1000); assert.equal((await call('POST', D, 'whs', { odometer: 1000 })).status, 409);
  assert.equal((await call('POST', LG + '/trips/' + trip.id + '/cancel', 'whs', { reason: 'x' })).status, 409);
  const o3 = await order(1); const p2 = await call('POST', LG + '/trips', 'whs', { branch: 'B1', date: tomorrow, vehicleId: truck.id, driverId: ID.drv2, orders: [o3.id] }); assert.equal((await call('POST', LG + '/trips/' + p2.body.trip.id + '/cancel', 'whs', {})).status, 422);
  assert.equal((await call('POST', LG + '/trips/' + p2.body.trip.id + '/cancel', 'whs', { reason: 'customer closed' })).body.trip.status, 'cancelled');
});
test('stops: delivered posts the delivery through Sales; failed needs a reason; completion needs every stop and a sane odometer', async () => {
  const S = LG + '/trips/' + trip.id + '/stop', C = LG + '/trips/' + trip.id + '/complete';
  assert.equal((await call('POST', S, 'whs', { seq: 1, result: 'delivered' })).status, 403);                  // posting accounts needs sales or manager
  assert.equal((await call('POST', S, 'whs', { seq: 1, result: 'failed' })).status, 422); assert.equal((await call('POST', S, 'whs', { seq: 9, result: 'failed', reason: 'x' })).status, 404); assert.equal((await call('POST', S, 'whs', { seq: 1, result: 'maybe' })).status, 422);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64'), up = (rec) => call('POST', '/erp/v1/documents', 'sales', { module: 'logistics', entity: 'stop', record: rec, filename: 'proof.png', data_base64: png });
  assert.equal((await call('POST', S, 'sales', { seq: 1, result: 'delivered', lat: 95, lng: 3 })).body.code, 'LOG_BAD_GPS'); assert.equal((await call('POST', S, 'sales', { seq: 1, result: 'delivered', proofDoc: 'nope' })).body.code, 'LOG_NO_PROOF');
  const wrong = await up('other:1'); assert.equal((await call('POST', S, 'sales', { seq: 1, result: 'delivered', proofDoc: wrong.body.document ? wrong.body.document.id : wrong.body.id })).body.code, 'LOG_NO_PROOF');
  const ph = await up(trip.id + ':1'); assert.equal(ph.status, 201, JSON.stringify(ph.body)); const phId = ph.body.document ? ph.body.document.id : ph.body.id;
  const d = await call('POST', S, 'sales', { seq: 1, result: 'delivered', receivedBy: 'Mrs Ade', lat: 6.4541, lng: 3.3947, proofDoc: phId }); assert.deepEqual(d.body.trip.stops[0].gps, { lat: 6.4541, lng: 3.3947 }); assert.equal(d.body.trip.stops[0].proofDoc, phId); assert.equal(d.status, 200); assert.equal(d.body.trip.stops[0].status, 'delivered');
  assert.equal((await sql(`select data->>'status' s from records where coll='dos' and id=$1`, [o1.id])).rows[0].s, 'delivered'); assert.equal((await sql(`select count(*)::int c from records where coll='invoices' and data->>'doId'=$1`, [o1.id])).rows[0].c, 1);
  assert.equal((await call('POST', S, 'sales', { seq: 1, result: 'delivered' })).status, 409);
  assert.equal((await call('POST', C, 'whs', { odometer: 1100 })).body.code, 'LOG_OPEN_STOPS');
  assert.equal((await call('POST', S, 'whs', { seq: 2, result: 'failed', reason: 'Nobody home' })).body.trip.stops[1].reason, 'Nobody home');
  assert.equal((await sql(`select data->>'status' s from records where coll='dos' and id=$1`, [o2.id])).rows[0].s, 'loaded');          // order stays loaded for another attempt
  assert.equal((await call('POST', C, 'whs', { odometer: 900 })).status, 422);
  const c = await call('POST', C, 'whs', { odometer: 1042.5 }); assert.equal(c.body.trip.status, 'completed'); assert.equal(c.body.trip.km, 42.5); assert.equal(c.body.trip.delivered, 1); assert.equal(c.body.trip.failed, 1);
  assert.equal((await call('POST', S, 'whs', { seq: 2, result: 'failed', reason: 'x' })).status, 409);
  const again = await call('POST', LG + '/trips', 'whs', { branch: 'B1', date: today, vehicleId: van.id, driverId: ID.drv, orders: [o2.id] }); assert.equal(again.status, 201);   // the failed order can go out again
  assert.equal((await call('POST', LG + '/trips/' + again.body.trip.id + '/dispatch', 'whs', { odometer: 1000 })).body.code, 'LOG_ODO_BACK');       // below the last end reading
});
test('fuel log, driver view and transport report', async () => {
  const F = LG + '/fuel', f = (o = {}) => call('POST', F, 'whs', { vehicleId: van.id, litres: 40, amount: 60000, odometer: 1050, ...o });
  assert.equal((await f()).status, 201); assert.equal((await f({ odometer: 1000 })).body.code, 'LOG_ODO_BACK'); assert.equal((await f({ litres: 0 })).status, 422); assert.equal((await f({ amount: 0 })).status, 422); assert.equal((await f({ date: '2099-01-01' })).status, 422); assert.equal((await call('POST', F, 'sales', { vehicleId: van.id, litres: 1, amount: 1, odometer: 2000 })).status, 403);
  const mine = await call('GET', LG + '/trips', 'drv'); assert.ok(mine.body.rows.length >= 1 && mine.body.rows.every((t) => t.driverId === ID.drv)); assert.equal((await call('GET', LG + '/trips/' + trip.id, 'drv2')).status, 403); assert.equal((await call('GET', LG + '/report', 'drv')).status, 403);
  const r = await call('GET', LG + '/report', 'mgr'); assert.equal(r.status, 200); assert.equal(r.body.completed, 1); assert.equal(r.body.successPct, 50); assert.equal(r.body.km, 42.5); assert.equal(r.body.fuelCost, 60000); assert.equal(r.body.byVehicle.find((x) => x.plate === 'ABC-123XY').litresPer100km, 94.12);
});
