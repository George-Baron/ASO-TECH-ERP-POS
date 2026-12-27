// Run: node --test test/wms_inbound.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms3?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_wms3' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', wh: '00000000-0000-0000-0000-0000000000b2', buy: '00000000-0000-0000-0000-0000000000c3', sales: '00000000-0000-0000-0000-0000000000d4' };
await sql(`insert into auth.users(id) values ($1),($2),($3),($4)`, Object.values(ID));
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'w','Wh','warehouse','B1',true),($3,'b','Bu','purchasing','B1',true),($4,'s','Sa','sales','B1',true)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,data,u) values ($1,$2,$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' });
await rec('_settings', 'main', { overRecvPct: 10, dnRequired: true });
await rec('locations', 'RB', { name: 'RECEIVING', type: 'receiving' });
await rec('locations', 'BIN1', { name: 'A-01', type: 'bin' }); await rec('locations', 'BIN2', { name: 'A-02', type: 'bin', capacity: 30 }); await rec('locations', 'BIN3', { name: 'A-03', type: 'bin', status: 'blocked', blockReason: 'x' });
await rec('products', 'P1', { name: 'Bolt', cost: 10, category: 'Hardware' }); await rec('products', 'P2', { name: 'Milk', cost: 100, track: 'lot' });
await rec('products', 'P3', { name: 'Vaccine', cost: 1, qc: true }); await rec('products', 'P4', { name: 'Phone', cost: 1, track: 'serial' });
await rec('moves', 'M0', { type: 'opening', p: 'P1', loc: 'BIN1', q: 10, lot: '', cost: 10 });
const lines = () => [{ p: 'P1', q: 100, rec: 0, c: 5, d: 0 }, { p: 'P2', q: 20, rec: 0, c: 50, d: 10 }, { p: 'P3', q: 5, rec: 0, c: 1, d: 0 }, { p: 'P4', q: 5, rec: 0, c: 1, d: 0 }];
await rec('po', 'PO1', { no: 'PO-HQ-0001', vendorId: 'V1', status: 'confirmed', lines: lines() });
await rec('po', 'PO2', { no: 'PO-HQ-0002', vendorId: 'V1', status: 'draft', lines: lines() });
await rec('po', 'PO3', { no: 'PO-HQ-0003', vendorId: 'V1', status: 'confirmed', lines: lines() });
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, key) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json', 'x-branch': 'B1' }; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)); if (key) h['idempotency-key'] = key;
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const recv = (b, k, who = 'wh') => call('POST', '/wms/v1/inbound/receive', who, b, k);
const onHand = async (p, l, lot = '') => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2 and coalesce(data->>'lot','')=$3`, [p, l, lot])).rows[0].s);
const po = async (id) => (await sql(`select data from records where coll='po' and id=$1`, [id])).rows[0].data;
let dock1, dock2, asn1;

test('docks: create, duplicate name, permissions', async () => {
  dock1 = (await call('POST', '/wms/v1/docks', 'wh', { name: 'Door 1' })).body; dock2 = (await call('POST', '/wms/v1/docks', 'wh', { name: 'Door 2' })).body;
  assert.ok(dock1.id); assert.equal((await call('POST', '/wms/v1/docks', 'wh', { name: 'door 1' })).body.code, 'WMS_DUPLICATE');
  assert.equal((await call('POST', '/wms/v1/docks', 'sales', { name: 'X' })).status, 403); assert.equal((await call('POST', '/wms/v1/docks', 'wh', { name: '' })).status, 422);
  assert.equal((await call('GET', '/wms/v1/docks', 'sales')).body.length, 2);
});
test('ASN: purchasing creates; warehouse cannot; over-quantity and bad order state refused', async () => {
  const mk = (b, who = 'buy') => call('POST', '/wms/v1/asn', who, b);
  assert.equal((await mk({ po: 'PO1', lines: [{ line: 0, qty: 10 }] }, 'wh')).status, 403);
  assert.equal((await mk({ po: 'PO2', lines: [{ line: 0, qty: 10 }] })).body.code, 'WMS_PO_STATE');
  assert.equal((await mk({ po: 'nope', lines: [{ line: 0, qty: 10 }] })).body.code, 'WMS_NO_PO');
  assert.equal((await mk({ po: 'PO1', lines: [] })).body.code, 'WMS_BAD_LINES'); assert.equal((await mk({ po: 'PO1', lines: [{ line: 9, qty: 1 }] })).body.code, 'WMS_BAD_LINES');
  assert.equal((await mk({ po: 'PO1', lines: [{ line: 0, qty: 111 }] })).body.code, 'WMS_ASN_OVER', '100 + 10 percent tolerance = 110');
  assert.equal((await mk({ po: 'PO1', lines: [{ line: 0, qty: 5 }, { line: 0, qty: 5 }] })).body.code, 'WMS_BAD_LINES', 'duplicate line');
  const a = await mk({ po: 'PO1', ref: 'SHIP-1', carrier: 'DHL', lines: [{ line: 0, qty: 60 }, { line: 1, qty: 20, lot: 'L1', expiry: '2027-06-30' }] });
  assert.equal(a.status, 200); asn1 = a.body; assert.match(asn1.no, /^ASN-HQ-0001$/); assert.equal(asn1.lines.length, 2); assert.equal(asn1.status, 'expected');
  assert.equal((await mk({ po: 'PO1', lines: [{ line: 0, qty: 51 }] })).body.code, 'WMS_ASN_OVER', 'other notice already expects 60 of 110');
  assert.equal((await mk({ po: 'PO1', lines: [{ line: 0, qty: 50 }] })).status, 200);
});
test('dock appointments: no overlap, adjacent ok, bad windows refused, cancel frees the slot', async () => {
  const sch = (id, d, s, e, who = 'wh') => call('POST', `/wms/v1/asn/${id}/schedule`, who, { dock: d, start: s, end: e });
  const asn2 = (await call('GET', '/wms/v1/asn', 'wh')).body.find((x) => x.id !== asn1.id);
  assert.equal((await sch(asn1.id, dock1.id, '2027-01-05T08:00:00Z', '2027-01-05T09:00:00Z', 'sales')).status, 403);
  assert.equal((await sch(asn1.id, dock1.id, '2027-01-05T08:00:00Z', '2027-01-05T09:00:00Z')).body.dock_id, dock1.id);
  assert.equal((await sch(asn2.id, dock1.id, '2027-01-05T08:30:00Z', '2027-01-05T09:30:00Z')).body.code, 'WMS_DOCK_BUSY');
  assert.equal((await sch(asn2.id, dock1.id, '2027-01-05T09:00:00Z', '2027-01-05T10:00:00Z')).status, 200, 'back to back is allowed');
  assert.equal((await sch(asn2.id, dock2.id, '2027-01-05T08:30:00Z', '2027-01-05T09:30:00Z')).status, 200, 'other door is free');
  assert.equal((await sch(asn1.id, dock1.id, '2027-01-05T10:00:00Z', '2027-01-05T09:00:00Z')).body.code, 'WMS_BAD_WINDOW');
  assert.equal((await sch(asn1.id, dock1.id, '2027-01-05T00:00:00Z', '2027-01-05T13:00:00Z')).body.code, 'WMS_BAD_WINDOW');
  assert.equal((await call('POST', `/wms/v1/asn/${asn2.id}/cancel`, 'wh')).body.status, 'cancelled');
  assert.equal((await sch(asn1.id, dock1.id, '2027-01-05T08:00:00Z', '2027-01-05T10:00:00Z')).status, 200, 'cancelled notice freed the door');
  assert.equal((await call('POST', `/wms/v1/asn/${asn2.id}/arrive`, 'wh')).body.code, 'WMS_ASN_STATE');
  assert.equal((await call('POST', `/wms/v1/asn/${asn1.id}/arrive`, 'wh')).body.status, 'arrived');
});
test('receive: refused cases change nothing (all or nothing)', async () => {
  const snap = async () => JSON.stringify([(await sql(`select count(*) from records where coll in ('moves','grns','journals')`)).rows, await po('PO1')]);
  const before = await snap();
  const bad = async (b, code, k) => { const r = await recv({ po: 'PO1', dn: 'DN1', ...b }, k); assert.equal(r.body.code, code, JSON.stringify(b) + ' ' + JSON.stringify(r.body)); };
  await bad({ dn: '', lines: [{ line: 0, accept: 5 }] }, 'WMS_DN_REQUIRED', 'r1');
  await bad({ lines: [{ line: 0, accept: 111 }] }, 'WMS_OVER_RECEIPT', 'r2');
  await bad({ lines: [{ line: 0, accept: 5, reject: 1 }] }, 'WMS_REASON_REQUIRED', 'r3');
  await bad({ lines: [{ line: 1, accept: 5 }] }, 'WMS_LOT_REQUIRED', 'r4');
  await bad({ lines: [{ line: 0, accept: 5 }, { line: 1, accept: 5 }] }, 'WMS_LOT_REQUIRED', 'r5');   // first line valid, second not: nothing may post
  await bad({ lines: [{ line: 2, accept: 1 }] }, 'WMS_NO_LOCATION', 'r6');   // needs a quality check but this branch has no quarantine location
  await bad({ lines: [{ line: 3, accept: 1 }] }, 'WMS_SERIAL_COUNT', 'r7');   // serial-tracked goods need their serial numbers
  await bad({ lines: [{ line: 0, accept: -1 }] }, 'WMS_BAD_QTY', 'r8'); await bad({ lines: [{ line: 0, accept: 0 }] }, 'WMS_BAD_LINES', 'r9'); await bad({ lines: [{ line: 7, accept: 1 }] }, 'WMS_BAD_LINES', 'r10');
  await bad({ po: 'PO2', lines: [{ line: 0, accept: 1 }] }, 'WMS_PO_STATE', 'r11'); await bad({ po: 'zzz', lines: [{ line: 0, accept: 1 }] }, 'WMS_NO_PO', 'r12');
  assert.equal((await recv({ po: 'PO1', dn: 'D', lines: [{ line: 0, accept: 1 }] }, 'r13', 'sales')).status, 403);
  assert.equal((await recv({ po: 'PO1', dn: 'D', lines: [{ line: 0, accept: 1 }] })).status, 400, 'key required');
  assert.equal(await snap(), before, 'nothing changed');
});
test('receive: stock, PO, journal, GRN, average cost, lot record, notice progress', async () => {
  const r = await recv({ po: 'PO1', asn: asn1.id, dn: 'DN-77', header: { driver: 'Ade', vehicle: 'LND-12' }, lines: [{ line: 0, accept: 60, reject: 2, why: 'damaged' }, { line: 1, accept: 20, lot: 'L1', expiry: '2027-06-30' }] }, 'ok1');
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.po_status, 'partial');
  assert.equal(await onHand('P1', 'RB'), 60); assert.equal(await onHand('P2', 'RB', 'L1'), 20);
  const p = await po('PO1'); assert.equal(p.lines[0].rec, 60); assert.equal(p.lines[1].rec, 20); assert.equal(p.status, 'partial'); assert.equal(p.lines[1].recLots[0].lot, 'L1');
  // value = 60*5 + 20*(50*0.9) = 300 + 900
  const j = (await sql(`select data from records where coll='journals'`)).rows.map((x) => x.data); assert.equal(j.length, 1);
  assert.deepEqual(j[0].lines.map((l) => [l.acc, l.dr, l.cr]), [['1200', 1200, 0], ['2110', 0, 1200]]); assert.match(j[0].no, /^JE-HQ-W-0001$/);
  const g = (await sql(`select data from records where coll='grns'`)).rows[0].data; assert.equal(g.dn, 'DN-77'); assert.equal(g.lines[0].rej, 2); assert.equal(g.lines[0].why, 'damaged'); assert.equal(g.driver, 'Ade'); assert.match(g.no, /^GRN-HQ-W-0001$/);
  const pc = (await sql(`select data->>'cost' c from records where coll='products' and id='P1'`)).rows[0].c; assert.equal(+pc, 5.71, '(10*10 + 60*5) / 70');
  assert.equal(+(await sql(`select data->>'cost' c from records where coll='products' and id='P2'`)).rows[0].c, 45);
  const lot = (await sql(`select data from records where coll='lots'`)).rows[0].data; assert.equal(lot.no, 'L1'); assert.equal(lot.exp, '2027-06-30');
  const a = (await call('GET', `/wms/v1/asn/${asn1.id}`, 'wh')).body; assert.equal(a.status, 'closed'); assert.deepEqual(a.lines.map((l) => +l.received), [60, 20]);
});
test('receive: retry returns the first result; tolerance honoured; lot expiry conflict; recall; closed period', async () => {
  const r2 = await recv({ po: 'PO1', asn: asn1.id, dn: 'DN-77', lines: [{ line: 0, accept: 60 }] }, 'ok1'); assert.equal(r2.body.replay, true); assert.equal(await onHand('P1', 'RB'), 60);
  assert.equal((await recv({ po: 'PO1', dn: 'D', lines: [{ line: 0, accept: 51 }] }, 'o2')).body.code, 'WMS_OVER_RECEIPT', '110 - 60 = 50 left');
  assert.equal((await recv({ po: 'PO1', dn: 'D', lines: [{ line: 1, accept: 1, lot: 'L1', expiry: '2028-01-01' }] }, 'o3')).body.code, 'WMS_LOT_CONFLICT');
  await rec('recalls', 'RC1', { status: 'open', p: 'P2', lots: ['L1'], no: 'RC1' });
  assert.equal((await recv({ po: 'PO1', dn: 'D', lines: [{ line: 1, accept: 1, lot: 'L1' }] }, 'o4')).body.code, 'WMS_RECALL');
  await sql(`insert into records(coll,id,data,u) values ('periods','PR1',$1,1)`, [JSON.stringify({ status: 'closed', start: '2000-01-01', end: '2099-12-31', name: 'all', branchId: 'B1' })]);
  assert.equal((await recv({ po: 'PO1', dn: 'D', lines: [{ line: 0, accept: 1 }] }, 'o5')).body.code, 'WMS_PERIOD_CLOSED');
  await sql(`delete from records where id='PR1'`);
  assert.equal((await recv({ po: 'PO1', dn: 'D', lines: [{ line: 0, accept: 50 }] }, 'o6')).status, 200, 'exactly the tolerance limit');
  assert.equal((await po('PO1')).lines[0].rec, 110);
});
test('receive: two clerks racing for the last quantity, one wins', async () => {
  const rs = await Promise.all([1, 2, 3].map((i) => recv({ po: 'PO3', dn: 'D', lines: [{ line: 0, accept: 80 }] }, 'race' + i)));
  assert.equal(rs.filter((r) => r.status === 200).length, 1); assert.equal(rs.filter((r) => r.body.code === 'WMS_OVER_RECEIPT').length, 2);
  assert.equal((await po('PO3')).lines[0].rec, 80);
});
test('put-away: waiting list, suggestion, capacity, blocked, move out of receiving', async () => {
  const w = (await call('GET', '/wms/v1/inbound/waiting', 'wh')).body; assert.ok(w.find((x) => x.product === 'P1'));
  assert.equal((await call('GET', '/wms/v1/inbound/suggest/P1?qty=5', 'wh')).body.loc, 'BIN1', 'bin that already holds the product');
  await rec('putrules', 'PU1', { kind: 'category', ref: 'hardware', locId: 'BIN2', cap: 0, prio: 1, active: true });
  assert.equal((await call('GET', '/wms/v1/inbound/suggest/P1?qty=5', 'wh')).body.loc, 'BIN2', 'rule wins');
  assert.equal((await call('GET', '/wms/v1/inbound/suggest/P1?qty=31', 'wh')).body.loc, 'BIN1', 'rule bin lacks room, falls back');
  const pa = (b, k, who = 'wh') => call('POST', '/wms/v1/inbound/putaway', who, { product: 'P1', ...b }, k);
  assert.equal((await pa({ qty: 20, to: 'BIN2' }, 'pa1')).status, 200); assert.equal(await onHand('P1', 'RB'), 170 - 5 * 0, 'receiving bay: 110 + 80 - 20');
  assert.equal(await onHand('P1', 'BIN2'), 20);
  assert.equal((await pa({ qty: 11, to: 'BIN2' }, 'pa2')).body.code, 'WMS_CAPACITY'); assert.equal((await pa({ qty: 1, to: 'BIN3' }, 'pa3')).body.code, 'WMS_BLOCKED');
  assert.equal((await pa({ qty: 1, to: 'RB' }, 'pa4')).body.code, 'WMS_BAD_TARGET'); assert.equal((await pa({ qty: 1, to: 'nope' }, 'pa5')).body.code, 'WMS_NO_LOCATION');
  assert.equal((await pa({ qty: 99999, to: 'BIN1' }, 'pa6')).body.code, 'WMS_NEGATIVE'); assert.equal((await pa({ qty: 1, to: 'BIN1' }, 'pa7', 'sales')).status, 403);
  const a = await pa({ qty: 5, to: 'BIN1' }, 'pa8'), b = await pa({ qty: 5, to: 'BIN1' }, 'pa8'); assert.equal(b.body.replay, true); assert.equal(b.body.out, a.body.out);
  assert.equal(await onHand('P1', 'BIN1'), 15, '10 opening + 5');
});
test('put-away leaves the failed half nowhere: a refused move writes no rows', async () => {
  const n0 = (await sql(`select count(*)::int n from records where coll='moves'`)).rows[0].n;
  await call('POST', '/wms/v1/inbound/putaway', 'wh', { product: 'P1', qty: 1, to: 'BIN3' }, 'pa9');
  assert.equal((await sql(`select count(*)::int n from records where coll='moves'`)).rows[0].n, n0);
});
test('books and ledger agree after all of it', async () => {
  const j = (await sql(`select data from records where coll='journals'`)).rows; for (const x of j) assert.equal(x.data.lines.reduce((a, l) => a + l.dr - l.cr, 0), 0);
  const rc = await call('GET', '/wms/v1/stock/reconcile', 'wh'); assert.deepEqual(rc.body, { ok: true, differences: [] });
  const grnValue = (await sql(`select sum((l->>'acc')::numeric * (l->>'cost')::numeric) v from records, jsonb_array_elements(data->'lines') l where coll='grns'`)).rows[0].v;
  const jv = (await sql(`select sum((l->>'dr')::numeric) v from records, jsonb_array_elements(data->'lines') l where coll='journals'`)).rows[0].v; assert.equal(+grnValue, +jv);
});
test('browsers cannot call the inbound functions or read its tables', async () => {
  for (const role of ['anon', 'authenticated']) for (const q of ["select wms_receive('k','a','admin','B1','PO1',null,'d','{}','[]')", 'select * from wms_asn', 'select * from wms_dock', "select wms_putaway('k','a','r','B1','P1','',1,null,'BIN1')"]) {
    const c = await pool.connect(); try { await c.query('begin'); await c.query('set local role ' + role); await c.query(q); assert.fail(role + ' ran ' + q); } catch (e) { assert.match(e.message, /permission denied/, q); } finally { await c.query('rollback'); c.release(); }
  }
});
test.after(async () => { srv.close(); await pool.end(); });
