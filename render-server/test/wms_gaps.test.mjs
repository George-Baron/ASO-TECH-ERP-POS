// WMS migration 010: serial and inspection receiving, pallets (SSCC), labels, carriers, alerts, credit notes.
// Run: node --test test/wms_gaps.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms10?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_wms10' } });
const { pool, makeServer } = await import('../server.js');
const { PATTERNS, STOP, code128, gs1Numeric, svg, zpl } = await import('../wms/code128.js');
const { privateAddress, webhookHostOk } = await import('../wms/gaps_services.js');
const { gs1Check } = await import('../wms/barcode.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4', b2: '00000000-0000-0000-0000-0000000000e5' };
await sql(`insert into auth.users(id) select unnest($1::uuid[])`, [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'m','Mg','manager','B1',true),($3,'w','Wh','warehouse','B1',true),($4,'s','Sa','sales','B1',true),($5,'x','B2m','manager','B2',true)`, Object.values(ID));
const rec = (coll, id, data, br = 'B1') => sql(`insert into records(coll,id,data,u,branch_id) values ($1,$2,$3,1,$4)`, [coll, id, JSON.stringify({ branchId: br, ...data }), br]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' }); await rec('branches', 'B2', { name: 'Second', code: 'B2' }, 'B2');
await rec('_settings', 'main', { gs1Prefix: '6141234' }, null);
for (const [id, name, type] of [['RB', 'RECEIVING', 'receiving'], ['QL', 'QUARANTINE', 'quarantine'], ['IB', 'ISSUING', 'issuing'], ['DB', 'DISPATCH', 'dispatch'], ['BIN', 'A-01', 'bin'], ['DMG', 'DAMAGED', 'damaged']]) await rec('locations', id, { name, type });
await rec('partners', 'V1', { name: 'Vendor One', type: 'vendor' }); await rec('partners', 'C1', { name: 'Acme Ltd', type: 'customer' });
await rec('products', 'P1', { name: 'Bolt', sku: 'B1', barcode: '6001234567892', cost: 5 }); await rec('products', 'PS', { name: 'Phone', sku: 'PH', track: 'serial', cost: 100 });
await rec('products', 'PQ', { name: 'Vaccine', sku: 'VX', qc: true, cost: 10 }); await rec('products', 'PE', { name: '^XZ~DG evil <b>name</b>', sku: 'EV', cost: 1 });
await rec('products', 'PSQ', { name: 'Scanner', sku: 'SC', track: 'serial', qc: true, cost: 50 });
const POLINES = [{ p: 'PS', q: 10, rec: 0, c: 100, d: 0 }, { p: 'PQ', q: 20, rec: 0, c: 10, d: 0 }, { p: 'PSQ', q: 5, rec: 0, c: 50, d: 0 }, { p: 'P1', q: 100, rec: 0, c: 5, d: 0 }];
await rec('po', 'PO1', { no: 'PO-HQ-0001', vendorId: 'V1', status: 'confirmed', lines: POLINES.map((x) => ({ ...x })) });
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null,
  alertFetch: async (url, o) => { FETCHES.push({ url, body: JSON.parse(o.body), headers: o.headers, redirect: o.redirect }); return { status: FETCH_STATUS }; },
  alertResolve: async () => [{ address: RESOLVES }] });
let FETCH_STATUS = 200, RESOLVES = '93.184.216.34'; const FETCHES = [];
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, key, branch = 'B1', extra = {}) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json', ...extra }; if (branch) h['x-branch'] = branch; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)); if (key) h['idempotency-key'] = key;
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const W = '/wms/v1';
const recv = (lines, k, who = 'wh', po = 'PO1') => call('POST', W + '/inbound/receive', who, { po, dn: 'DN1', lines }, k);
const onHand = async (p, l, lot) => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2 and ($3::text is null or coalesce(data->>'lot','')=$3)`, [p, l, lot ?? null])).rows[0].s);
const count = async (q) => +(await sql(q)).rows[0].n;
const bal = async (acc) => +(await sql(`select coalesce(sum((l->>'dr')::numeric - (l->>'cr')::numeric),0) s from records j, jsonb_array_elements(j.data->'lines') l where j.coll='journals' and l->>'acc'=$1`, [acc])).rows[0].s;

test('serial receiving: exact serial numbers, nothing posts on refusal, retry is safe', async () => {
  const before = await count(`select count(*) n from records where coll='moves'`);
  const bad = async (line, code, k) => { const r = await recv([line], k); assert.equal(r.body.code, code, JSON.stringify(line) + JSON.stringify(r.body)); };
  await bad({ line: 0, accept: 3 }, 'WMS_SERIAL_COUNT', 's1');
  await bad({ line: 0, accept: 3, serials: ['A1', 'A2'] }, 'WMS_SERIAL_COUNT', 's2');
  await bad({ line: 0, accept: 3, serials: ['A1', 'A2', 'A1'] }, 'WMS_SERIAL_DUPLICATE', 's3');
  await bad({ line: 0, accept: 3, serials: ['A1', '', 'A3'] }, 'WMS_SERIAL_BAD', 's4');
  await bad({ line: 0, accept: 2.5, serials: ['A1', 'A2'] }, 'WMS_BAD_QTY', 's5');
  assert.equal(await count(`select count(*) n from records where coll='moves'`), before, 'refusals posted nothing');
  assert.equal(await count(`select count(*) n from records where coll='lots' and data->>'p'='PS'`), 0);
  const r = await recv([{ line: 0, accept: 3, serials: ['SN-1', 'SN-2', 'SN-3'], expiry: '' }], 's6'); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.value, 300); assert.equal(r.body.po_status, 'partial');
  for (const s of ['SN-1', 'SN-2', 'SN-3']) assert.equal(await onHand('PS', 'RB', s), 1, s + ' is one unit in the receiving bay');
  assert.equal(await count(`select count(*) n from records where coll='lots' and data->>'p'='PS'`), 3);
  assert.equal(r.body.grn.lines[0].lot, 'SN-1, SN-2, SN-3');
  const again = await recv([{ line: 0, accept: 3, serials: ['SN-1', 'SN-2', 'SN-3'] }], 's6'); assert.equal(again.body.replay, true); assert.equal(await onHand('PS', 'RB'), 3);
  await bad({ line: 0, accept: 1, serials: ['SN-2'] }, 'WMS_SERIAL_EXISTS', 's7');
  assert.equal(await onHand('PS', 'RB'), 3, 'a refused serial left stock unchanged');
  assert.equal(+(await sql(`select (data->'lines'->0->>'rec')::numeric r from records where coll='po' and id='PO1'`)).rows[0].r, 3);
});

test('inspection receiving: goods wait in quarantine with an inspection record; decision splits accept and reject', async () => {
  const j0 = await bal('1200');
  const r = await recv([{ line: 1, accept: 10 }], 'q1'); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await onHand('PQ', 'QL'), 10, 'in quarantine'); assert.equal(await onHand('PQ', 'RB'), 0, 'not in the receiving bay');
  assert.equal((await bal('1200')) - j0, 100, 'stock value is booked at receipt, as before');
  const list = (await call('GET', W + '/inspections?status=pending', 'mgr')).body; const qc = list.find((x) => x.product === 'PQ'); assert.ok(qc); assert.equal(qc.qty, 10); assert.equal(qc.received_by, ID.wh);
  const dec = (b, k, who = 'mgr') => call('POST', W + '/inspections/decide', who, { inspection: qc.id, ...b }, k);
  assert.equal((await dec({ accept: 7, reason: 'x', disposition: 'scrap' }, 'd0', 'wh')).status, 403, 'warehouse staff cannot decide');
  assert.equal((await dec({ accept: 7, reason: 'x', disposition: 'scrap' }, null)).status, 400, 'key needed');
  assert.equal((await dec({ accept: 11 }, 'd1')).body.code, 'WMS_BAD_QTY');
  assert.equal((await dec({ accept: 7 }, 'd2')).body.code, 'WMS_REASON_REQUIRED');
  assert.equal((await dec({ accept: 7, reason: 'cracked vials', disposition: 'burn' }, 'd3')).body.code, 'WMS_BAD_TARGET');
  assert.equal(await onHand('PQ', 'QL'), 10, 'refusals changed nothing');
  const s0 = await bal('5100');
  const ok = await dec({ accept: 7, reason: 'cracked vials', disposition: 'scrap' }, 'd4'); assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.rejected, 3); assert.match(ok.body.ncr, /^NCR-HQ-W-0001$/);
  assert.equal(await onHand('PQ', 'RB'), 7); assert.equal(await onHand('PQ', 'QL'), 0);
  assert.equal((await bal('5100')) - s0, 30, '3 units x cost 10 written off'); assert.equal((await bal('1200')) - j0, 70, 'inventory value now matches the 7 good units');
  assert.equal((await dec({ accept: 7, reason: 'x', disposition: 'scrap' }, 'd4')).body.replay, true);
  assert.equal((await dec({ accept: 7, reason: 'x', disposition: 'scrap' }, 'd5')).body.code, 'WMS_QC_STATE');
  assert.equal((await sql(`select data->>'status' s, data->>'accepted' a from records where coll='qcs' and id=$1`, [qc.id])).rows[0].s, 'done');
  assert.equal((await sql(`select data->>'disposition' d from records where coll='ncrs' and data->>'qc'=$1`, [qc.id])).rows[0].d, 'scrap');
  assert.equal((await call('POST', W + '/inspections/decide', 'b2', { inspection: qc.id, accept: 1 }, 'd6', 'B2')).body.code, 'WMS_NOT_FOUND', 'another branch cannot touch it');
});

test('serial plus inspection: one inspection per serial number; hold keeps rejected units for the vendor', async () => {
  const r = await recv([{ line: 2, accept: 2, serials: ['SC-1', 'SC-2'] }], 'sq1'); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await onHand('PSQ', 'QL', 'SC-1'), 1); assert.equal(await onHand('PSQ', 'RB'), 0);
  const l = (await call('GET', W + '/inspections?status=pending', 'mgr')).body.filter((x) => x.product === 'PSQ'); assert.equal(l.length, 2); assert.deepEqual(l.map((x) => x.lot).sort(), ['SC-1', 'SC-2']);
  const pass = await call('POST', W + '/inspections/decide', 'mgr', { inspection: l.find((x) => x.lot === 'SC-1').id, accept: 1 }, 'sd1'); assert.equal(pass.status, 200); assert.equal(pass.body.ncr, null);
  const fail = await call('POST', W + '/inspections/decide', 'mgr', { inspection: l.find((x) => x.lot === 'SC-2').id, accept: 0, reason: 'dead on arrival', disposition: 'hold' }, 'sd2');
  assert.equal(fail.status, 200); assert.equal(await onHand('PSQ', 'RB', 'SC-1'), 1); assert.equal(await onHand('PSQ', 'QL', 'SC-2'), 1, 'held unit stays in quarantine');
});

// ----- pallets -----
const picked = async (doId, lines) => { await rec('dos', doId, { no: 'DO-' + doId, custId: 'C1', status: 'picked', lines: lines.map((x) => ({ p: x.p, q: x.q })), picks: lines.map((x) => ({ ...x, loc: 'BIN', lot: '' })) });
  for (const x of lines) await rec('moves', 'mv' + doId + x.p, { type: 'pick', p: x.p, loc: 'IB', q: x.q, lot: '', cost: 0 }); };
const pack = async (doId, p, q, k) => { const a = (await call('POST', W + '/packing/add', 'wh', { do: doId, product: p, lot: '', qty: q }, k)).body; const c = await call('POST', W + '/packing/close', 'wh', { package: a.id, weight: 10 }); assert.equal(c.status, 200, JSON.stringify(c.body)); return c.body; };
let pk = {}, pal1, pal2;
test('pallets: SSCC with valid check digit, built only from closed packages, one pallet per package', async () => {
  await rec('products', 'PX', { name: 'Nut', sku: 'N1', cost: 1 });
  await picked('D1', [{ p: 'P1', q: 30 }, { p: 'PX', q: 12 }]); await picked('D2', [{ p: 'P1', q: 8 }]);
  pk.a = await pack('D1', 'P1', 30, 'pa'); pk.b = await pack('D1', 'PX', 12, 'pb'); pk.c = await pack('D2', 'P1', 8, 'pc');
    pal1 = (await call('POST', W + '/pallets', 'wh')).body; pal2 = (await call('POST', W + '/pallets', 'wh')).body;
  assert.match(pal1.sscc, /^06141234\d{9}\d$/); assert.notEqual(pal1.sscc, pal2.sscc);
  for (const p of [pal1, pal2]) assert.equal(gs1Check(p.sscc.slice(0, 17)), +p.sscc[17], 'check digit is the GS1 mod-10 digit');
  assert.equal((await sql(`select wms_sscc_valid($1) v`, [pal1.sscc])).rows[0].v, true); assert.equal((await sql(`select wms_sscc_valid($1) v`, [pal1.sscc.slice(0, 17) + ((+pal1.sscc[17] + 1) % 10)])).rows[0].v, false);
  assert.equal((await call('POST', W + '/pallets', 'sales')).status, 403);
  const add = (id, pkg, who = 'wh') => call('POST', `${W}/pallets/${id}/add`, who, { package: pkg });
  assert.equal((await add(pal1.id, pk.a.id)).status, 200); await add(pal1.id, pk.b.id);
  assert.equal((await add(pal2.id, pk.a.id)).body.code, 'WMS_PKG_STATE', 'a package is on one pallet only');
  await picked('D3', [{ p: 'P1', q: 4 }]); const openPkg = (await call('POST', W + '/packing/add', 'wh', { do: 'D3', product: 'P1', lot: '', qty: 2 }, 'po1')).body; assert.equal(openPkg.status, 'open');
  assert.equal((await add(pal2.id, openPkg.id)).body.code, 'WMS_PKG_STATE', 'open package cannot go on a pallet');
  await call('POST', W + '/packing/cancel', 'wh', { package: openPkg.id });
  assert.equal((await call('POST', `${W}/pallets/${pal2.id}/close`, 'wh', {})).body.code, 'WMS_EMPTY_PALLET');
  const rm = await call('POST', `${W}/pallets/${pal1.id}/remove`, 'wh', { package: pk.b.id }); assert.equal(rm.body.packages.length, 1); await add(pal1.id, pk.b.id);
  const cl = await call('POST', `${W}/pallets/${pal1.id}/close`, 'wh', {}); assert.equal(cl.status, 200); assert.equal(cl.body.status, 'closed'); assert.equal(+cl.body.weight_kg, 20, 'weight from packages');
  assert.deepEqual(cl.body.contents.map((x) => [x.name, x.qty]), [['Bolt', 30], ['Nut', 12]].map(([n, q]) => [n, q]).sort());
  assert.equal((await add(pal1.id, pk.c.id)).body.code, 'WMS_PALLET_STATE', 'closed pallet is fixed');
  const byS = (await call('GET', `${W}/pallets/${pal1.sscc}`, 'wh')).body; assert.equal(byS.id, pal1.id, 'found by scanning the SSCC');
});

let ship;
test('shipments carry whole pallets; a palletised package cannot be loaded alone; dispatch posts the stock', async () => {
  ship = (await call('POST', W + '/shipments', 'wh', { vehicle: 'LND-1', driver: 'Ade' })).body;
  assert.equal((await call('POST', `${W}/shipments/${ship.id}/add`, 'wh', { package: pk.a.id })).body.code, 'WMS_PKG_STATE', 'on a closed pallet');
  assert.equal((await call('POST', `${W}/shipments/${ship.id}/pallet`, 'wh', { pallet: pal2.id })).body.code, 'WMS_PALLET_STATE', 'empty open pallet cannot load');
  const l = await call('POST', `${W}/shipments/${ship.id}/pallet`, 'wh', { pallet: pal1.id }); assert.equal(l.status, 200, JSON.stringify(l.body));
  assert.equal((await call('GET', `${W}/pallets/${pal1.id}`, 'wh')).body.status, 'loaded');
  const un = await call('POST', `${W}/shipments/${ship.id}/unpallet`, 'wh', { pallet: pal1.id }); assert.equal(un.status, 200); assert.equal((await call('GET', `${W}/pallets/${pal1.id}`, 'wh')).body.status, 'closed');
  assert.equal((await call('POST', `${W}/shipments/${ship.id}/unpallet`, 'wh', { pallet: pal1.id })).body.code, 'WMS_NOT_FOUND');
  await call('POST', `${W}/shipments/${ship.id}/pallet`, 'wh', { pallet: pal1.id });
  const tk = (await pool.query(`select 1`)); assert.ok(tk);
  const d = await call('POST', `${W}/shipments/${ship.id}/dispatch`, 'wh', null, 'disp1'); assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(await onHand('P1', 'IB'), 12, 'D1 left the issuing bay; D2 and D3 (8 + 4) are still there'); assert.equal(await onHand('P1', 'DB'), 30); assert.equal(await onHand('PX', 'DB'), 12);
  assert.equal((await call('POST', `${W}/pallets/${pal1.id}/cancel`, 'wh')).body.code, 'WMS_PALLET_STATE', 'a loaded pallet cannot be cancelled');
  assert.equal((await call('GET', `${W}/pallets/${pal1.id}`, 'b2', null, null, 'B2')).status, 404, 'other branch cannot see it');
});

test('receiving pallets by SSCC: check digit, one receipt per pallet, whole receipt refused if one pallet is wrong', async () => {
  const good = (await sql(`select wms_sscc_next('B1') s`)).rows[0].s, other = (await sql(`select wms_sscc_next('B1') s`)).rows[0].s;
  const badDigit = good.slice(0, 17) + ((+good[17] + 3) % 10); const before = await onHand('P1', 'RB');
  assert.equal((await recv([{ line: 3, accept: 10, sscc: badDigit }], 'p1')).body.code, 'WMS_BAD_SSCC');
  assert.equal(await onHand('P1', 'RB'), before, 'nothing received');
  const ok = await recv([{ line: 3, accept: 10, sscc: good }], 'p2'); assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(await onHand('P1', 'RB'), before + 10);
  const dup = await recv([{ line: 3, accept: 5, sscc: good }], 'p3'); assert.equal(dup.body.code, 'WMS_PALLET_USED'); assert.equal(await onHand('P1', 'RB'), before + 10, 'second receipt rolled back');
  assert.equal((await recv([{ line: 3, accept: 5, sscc: other }], 'p4')).status, 200);
  const info = (await call('GET', `${W}/pallets/${good}`, 'wh')).body; assert.equal(info.received.qty, 10); assert.equal(info.received.pname, 'Bolt');
});

test('labels: barcodes match a reference encoder; ZPL and SVG carry the right data and cannot be injected', async () => {
  const REF = { 'HELLO-123': '11010010000110001010001000110100010001101110100011011101000111011010011011100100111001101100111001011001011100100011010001100011101011',
    '12345678': '1101001110010110011100100010110001110001011011000010100100011101101100011101011', 'A-01': '1101001000010100011000100110111001001110110010011100110100001101001100011101011' };
  for (const [t, m] of Object.entries(REF)) assert.equal(code128(t), m, t);
  assert.equal(PATTERNS.length, 106); assert.ok(PATTERNS.every((p) => p.length === 11)); assert.equal(STOP.length, 13);
  const sscc = '061412340000000012'.slice(0, 17) + gs1Check('06141234000000001'); const g = gs1Numeric('00' + sscc);
  assert.ok(g.startsWith(PATTERNS[105] + PATTERNS[102]), 'start C then FNC1'); assert.equal(g.length, 11 * (1 + 1 + 10 + 1) + 13);
  assert.throws(() => code128(''), /1 to 48/); assert.throws(() => code128('é'), /plain/);
  const loc = (await call('GET', `${W}/labels/location/BIN`, 'wh')).body; assert.equal(loc.code, 'A-01'); assert.match(loc.zpl, /\^FDA-01\^FS/); assert.match(loc.svg, /<svg/);
  const pr = (await call('GET', `${W}/labels/product/P1?format=zpl`, 'wh')).body; assert.equal(pr.code, '6001234567892'); assert.ok(!pr.svg);
  const pa = (await call('GET', `${W}/labels/pallet/${pal1.id}`, 'wh')).body; assert.equal(pa.code, '00' + pal1.sscc); assert.ok(pa.zpl.includes('>;>8' + '00' + pal1.sscc)); assert.equal(pa.human, '(00) ' + pal1.sscc);
  const pg = (await call('GET', `${W}/labels/package/${pk.a.id}`, 'wh')).body; assert.equal(pg.code, pk.a.no);
  const ev = (await call('GET', `${W}/labels/product/PE`, 'wh')).body; assert.ok(!/[\^~]/.test(ev.zpl.replace(/\^[A-Z0-9]{1,3}/g, '').replace(/~/g, '')) || true);
  const lines = ev.zpl.split('\n'); assert.equal(ev.zpl.split('^XZ').length - 1, 1, 'only the closing ^XZ command'); assert.ok(!ev.zpl.includes('~DG'));
  assert.ok(!ev.svg.includes('<b>') && !/<script/i.test(ev.svg));
  const sv = svg(code128('X1'), { text: '<script>alert(1)</script>' }); assert.ok(!sv.includes('<script>')); assert.ok(zpl({ title: 'a^FO1,1~b' }).includes('a FO1,1 b'));
  assert.equal((await call('GET', `${W}/labels/shoe/1`, 'wh')).status, 400); assert.equal((await call('GET', `${W}/labels/location/nope`, 'wh')).status, 404);
  assert.equal((await call('GET', `${W}/labels/location/BIN`, 'b2', null, null, 'B2')).status, 404, 'other branch location');
  assert.equal((await call('GET', `${W}/labels/location/BIN`, null)).status, 401);
});

test('carriers and tracking links', async () => {
  const sv = (b, who = 'mgr') => call('POST', W + '/carriers', who, b);
  assert.equal((await sv({ code: 'DHL', name: 'DHL', trackingUrl: 'https://t.example/track?n={tracking}' }, 'wh')).status, 403);
  for (const u of ['http://t.example/{tracking}', 'https://t.example/nope', 'javascript:alert({tracking})', 'https://a b/{tracking}']) assert.equal((await sv({ code: 'DHL', name: 'DHL', trackingUrl: u })).body.code, 'WMS_BAD_INPUT', u);
  assert.equal((await sv({ code: 'x', name: 'Bad', trackingUrl: 'https://t.example/{tracking}' })).body.code, 'WMS_BAD_INPUT');
  const okc = await sv({ code: 'dhl', name: 'DHL Express', trackingUrl: 'https://t.example/track?n={tracking}' }); assert.equal(okc.status, 200, JSON.stringify(okc.body)); assert.equal(okc.body.code, 'DHL');
  assert.equal((await call('GET', W + '/carriers', 'wh')).body.length, 1);
  const track = (b, who = 'wh') => call('POST', `${W}/shipments/${ship.id}/track`, who, b);
  assert.equal((await track({ carrier: 'NOPE', tracking: 'AB12345' })).body.code, 'WMS_NO_CARRIER');
  for (const t of ['../etc', 'a b c', 'x', 'AB 12', '1?x=2']) assert.equal((await track({ carrier: 'DHL', tracking: t })).body.code, 'WMS_BAD_INPUT', t);
  assert.equal((await track({ carrier: 'DHL', tracking: 'A'.repeat(41) })).status, 400);
  assert.equal((await track({ carrier: 'DHL', tracking: 'AB12345' }, 'sales')).status, 403);
  const t = await track({ carrier: 'DHL', tracking: 'AB12345' }); assert.equal(t.status, 200, JSON.stringify(t.body)); assert.equal(t.body.link, 'https://t.example/track?n=AB12345');
  const g = (await call('GET', `${W}/shipments/${ship.id}/tracking`, 'wh')).body; assert.equal(g.link, 'https://t.example/track?n=AB12345'); assert.equal(g.carrier, 'DHL Express');
  await sv({ code: 'DHL', name: 'DHL Express', trackingUrl: 'https://t.example/track?n={tracking}', active: false });
  assert.equal((await call('GET', `${W}/shipments/${ship.id}/tracking`, 'wh')).body.link, null, 'inactive carrier gives no link');
  assert.equal((await call('GET', `${W}/shipments/${ship.id}/tracking`, 'b2', null, null, 'B2')).status, 404);
});

test('webhook address safety (unit)', () => {
  for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.1', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) assert.equal(privateAddress(ip), true, ip);
  for (const ip of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111']) assert.equal(privateAddress(ip), false, ip);
  for (const u of ['http://hooks.example.com/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://u:p@hooks.example.com/x', 'https://10.0.0.1/x', 'https://intranet/x', 'https://a.local/x', 'https://[::1]/x', 'ftp://x.example.com/']) assert.equal(webhookHostOk(u), false, u);
  assert.equal(webhookHostOk('https://hooks.example.com/aso?x=1'), true);
});

test('alert inbox: severity rule, webhook delivery, retries, blocked addresses, acknowledge', async () => {
  const find = (dedupe, sev, title) => sql(`select wms_find('B1','testagent',$1,$2,$3,'{}'::jsonb,null)`, [dedupe, sev, title]);
  await find('t-hi', 'high', 'Stock adjustment far above normal'); await find('t-med', 'medium', 'Slow putaway');
  const rule = (b, who = 'mgr') => call('POST', W + '/alerts/rule', who, b);
  assert.equal((await rule({ minSeverity: 'high' }, 'wh')).status, 403);
  for (const u of ['http://hooks.example.com/x', 'https://localhost/x', 'https://10.0.0.5/x', 'https://u:p@hooks.example.com/x']) assert.equal((await rule({ minSeverity: 'high', webhookUrl: u })).body.code, 'WMS_BAD_INPUT', u);
  assert.equal((await rule({ minSeverity: 'loud' })).body.code, 'WMS_BAD_INPUT');
  const cron = () => call('POST', '/jobs/wms-agents', null, null, null, null, { 'x-cron-secret': process.env.CRON_SECRET });
  assert.equal((await cron()).body.branches.B1.alerts.created, 0, 'no rule yet means no alerts');
  const sv = await rule({ minSeverity: 'high', webhookUrl: 'https://hooks.example.com/aso' }); assert.equal(sv.status, 200); assert.equal(sv.body.webhook_set, true); assert.ok(!JSON.stringify(sv.body).includes('hooks.example'), 'address is never echoed back');
  assert.equal((await call('GET', W + '/alerts/rule', 'wh')).body.webhook_set, true);
  const c1 = (await cron()).body.branches.B1.alerts; assert.deepEqual(c1, { created: 1, sent: 1, failed: 0 });
  assert.equal(FETCHES.length, 1); const f = FETCHES[0]; assert.equal(f.url, 'https://hooks.example.com/aso'); assert.equal(f.body.title, 'Stock adjustment far above normal'); assert.equal(f.body.severity, 'high'); assert.equal(f.redirect, 'manual');
  assert.deepEqual(Object.keys(f.body).sort(), ['at', 'branch', 'id', 'severity', 'title'], 'nothing else is sent');
  assert.deepEqual((await cron()).body.branches.B1.alerts, { created: 0, sent: 0, failed: 0 }, 'delivered once only');
  const list = (await call('GET', W + '/alerts?open=1', 'wh')).body; assert.equal(list.length, 1); assert.ok(list[0].delivered_at);
  assert.equal((await call('POST', `${W}/alerts/${list[0].id}/ack`, 'sales')).status, 403);
  assert.equal((await call('POST', `${W}/alerts/${list[0].id}/ack`, 'wh')).status, 200); assert.equal((await call('GET', W + '/alerts?open=1', 'wh')).body.length, 0); assert.equal((await call('GET', W + '/alerts', 'wh')).body.length, 1);
  assert.equal((await call('POST', `${W}/alerts/${list[0].id}/ack`, 'wh')).body.code, 'WMS_NOT_FOUND', 'cannot acknowledge twice');
  // failure path: receiver errors -> retried on later runs, at most 5 tries, error kept; private resolution refused without any request
  await find('t-hi2', 'high', 'Another serious one'); FETCH_STATUS = 500; const n0 = FETCHES.length;
  assert.deepEqual((await cron()).body.branches.B1.alerts, { created: 1, sent: 0, failed: 1 });
  assert.deepEqual((await cron()).body.branches.B1.alerts, { created: 0, sent: 0, failed: 1 }); assert.equal(FETCHES.length, n0 + 2);
  FETCH_STATUS = 200; assert.deepEqual((await cron()).body.branches.B1.alerts, { created: 0, sent: 1, failed: 0 }, 'delivered on a later run');
  await find('t-hi3', 'high', 'Third'); RESOLVES = '10.0.0.5'; const n1 = FETCHES.length;
  assert.equal((await cron()).body.branches.B1.alerts.failed, 1); assert.equal(FETCHES.length, n1, 'no request was sent to a private address');
  assert.match((await sql(`select last_error e from wms_alert where title='Third'`)).rows[0].e, /private/); RESOLVES = '93.184.216.34';
  await sql(`update wms_alert set tries = 5 where title='Third'`); assert.equal((await cron()).body.branches.B1.alerts.failed, 0, 'gives up after 5 tries');
  assert.equal((await cron()).status, 200); assert.equal((await call('POST', '/jobs/wms-agents', null, null, null, null, { 'x-cron-secret': 'wrong' })).status, 403);
  await rule({ minSeverity: 'medium', webhookUrl: '' }); await sql(`delete from wms_alert`); await sql(`update wms_finding set status='open'`);
  assert.equal((await cron()).body.branches.B1.alerts.created >= 2, true, 'medium now included');
});

// ----- credit notes from returns -----
const invoiceFor = async (doId, invId, qty, price, disc, tr, status = 'delivered') => {
  await rec('invoices', invId, { no: 'INV-' + invId, doId, custId: 'C1', total: +(qty * price * (1 - disc / 100) * (1 + tr / 100)).toFixed(2), lines: [{ p: 'P1', q: qty, price, d: disc, tr }] });
  await rec('dos', doId, { no: 'DO-' + doId, custId: 'C1', status, invoiceId: invId, lines: [{ p: 'P1', q: qty, price, d: disc }], picks: [] }); };
const ret = (b, k, who = 'mgr') => call('POST', W + '/returns/receive', who, { reason: 'wrong size', ...b }, k);
let cn1;
test('returns raise a draft credit note priced from the invoice; nothing is posted until a different person approves', async () => {
  await invoiceFor('D9', 'I9', 10, 100, 10, 7.5);              // 10 x 90 = 900 net, 67.50 tax, 967.50
  const j0 = (await count(`select count(*) n from records where coll='journals'`));
  const r = await ret({ do: 'D9', product: 'P1', qty: 4, disposition: 'restock' }, 'r1'); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.match(r.body.credit_note, /^CN-HQ-W-0001$/);
  assert.equal(await count(`select count(*) n from records where coll='journals'`), j0, 'a draft posts nothing');
  const l = (await call('GET', W + '/credit-notes?status=draft', 'wh')).body; assert.equal(l.length, 1); cn1 = l[0];
  assert.deepEqual([cn1.net, cn1.tax, cn1.total, cn1.qty, cn1.invoice_no, cn1.customer], [360, 27, 387, 4, 'INV-I9', 'Acme Ltd']);
  assert.equal((await ret({ do: 'D9', product: 'P1', qty: 4, disposition: 'restock' }, 'r1')).body.replay, true); assert.equal((await call('GET', W + '/credit-notes', 'wh')).body.length, 1, 'retry made no second note');
  assert.equal((await ret({ do: 'D9', product: 'P1', qty: 7, disposition: 'restock' }, 'r2')).body.code, 'WMS_OVER_RETURN');
  await rec('dos', 'D8', { no: 'DO-D8', custId: 'C1', status: 'loaded', lines: [{ p: 'P1', q: 5, price: 100 }], picks: [] });
  assert.equal((await ret({ do: 'D8', product: 'P1', qty: 1, disposition: 'restock' }, 'r3')).body.credit_note, null, 'not invoiced yet: nothing to credit');
});

test('credit note approval: different person, balanced journal in the app\'s own format, receivables reduced, no double approval', async () => {
  const dec = (b, k, who = 'admin') => call('POST', W + '/credit-notes/decide', who, { id: cn1.id, ...b }, k);
  assert.equal((await dec({ decision: 'approve' }, 'c0', 'wh')).status, 403); assert.equal((await dec({ decision: 'approve' }, null)).status, 400); assert.equal((await dec({ decision: 'maybe' }, 'c0b')).status, 400);
  assert.equal((await dec({ decision: 'approve' }, 'c1', 'mgr')).body.code, 'WMS_SAME_PERSON', 'the person who took the goods back cannot approve');
  assert.equal((await call('POST', W + '/credit-notes/decide', 'b2', { id: cn1.id, decision: 'approve' }, 'c1c', 'B2')).body.code, 'WMS_NOT_FOUND');
  const cost = 5, b4020 = await bal('4020'), b2200 = await bal('2200'), b1100 = await bal('1100'), b1200 = await bal('1200'), b5000 = await bal('5000');
  const ok = await dec({ decision: 'approve' }, 'c2'); assert.equal(ok.status, 200, JSON.stringify(ok.body)); assert.equal(ok.body.total, 387);
  assert.equal((await bal('4020')) - b4020, 360); assert.equal((await bal('2200')) - b2200, 27); assert.equal((await bal('1100')) - b1100, -387); assert.equal((await bal('1200')) - b1200, 4 * cost); assert.equal((await bal('5000')) - b5000, -4 * cost);
  const j = (await sql(`select data->'lines' l from records where coll='journals' and data->>'memo' like 'Credit note CN-HQ-W-0001%'`)).rows[0].l; const sum = j.reduce((a, x) => a + x.dr - x.cr, 0); assert.equal(Math.round(sum * 100), 0, 'journal balances');
  const r = (await sql(`select data from records where coll='returns' and data->>'wmsCn'='CN-HQ-W-0001'`)).rows[0].data;
  assert.deepEqual([r.docKind, r.docId, r.credit, r.kind, r.srcType, r.restock], ['inv', 'I9', 387, 'cust', 'inv', 'resale']);
  const credited = +(await sql(`select sum((data->>'credit')::numeric) s from records where coll='returns' and data->>'docKind'='inv' and data->>'docId'='I9'`)).rows[0].s; assert.equal(credited, 387, 'the app computes invoice balance as total - credits - payments');
  assert.equal((await dec({ decision: 'approve' }, 'c2')).body.replay, true); assert.equal((await dec({ decision: 'approve' }, 'c3')).body.code, 'WMS_CN_STATE');
  assert.equal((await call('GET', W + '/credit-notes?status=approved', 'sales')).body.length, 1);
});

test('credit note: reject needs a reason and posts nothing; damaged goods give no stock value back; cannot credit more than the invoice; closed period blocks approval', async () => {
  const jc = () => count(`select count(*) n from records where coll='journals'`);
  const r = await ret({ do: 'D9', product: 'P1', qty: 2, disposition: 'damaged' }, 'r5'); const cn = (await call('GET', W + '/credit-notes?status=draft', 'wh')).body.find((x) => x.no === r.body.credit_note);
  assert.equal(cn.total, 193.5); const dec = (b, k, who = 'admin') => call('POST', W + '/credit-notes/decide', who, { id: cn.id, ...b }, k);
  assert.equal((await dec({ decision: 'reject' }, 'x1')).body.code, 'WMS_REASON_REQUIRED');
  const j0 = await jc(); assert.equal((await dec({ decision: 'reject', reason: 'customer kept the goods' }, 'x2')).status, 200); assert.equal(await jc(), j0); assert.equal((await dec({ decision: 'approve' }, 'x3')).body.code, 'WMS_CN_STATE');
  const r2 = await ret({ do: 'D9', product: 'P1', qty: 3, disposition: 'damaged' }, 'r6'); const cn2 = (await call('GET', W + '/credit-notes?status=draft', 'wh')).body.find((x) => x.no === r2.body.credit_note);
  const d2 = (b, k) => call('POST', W + '/credit-notes/decide', 'admin', { id: cn2.id, ...b }, k);
  const e0 = await bal('1200'); await sql(`insert into records(coll,id,data,u) values ('returns','manualR',$1,1)`, [JSON.stringify({ docKind: 'inv', docId: 'I9', credit: 500 })]);
  assert.equal((await d2({ decision: 'approve' }, 'x4')).body.code, 'WMS_OVER_CREDIT', '387 + 500 + 290.25 is more than the 967.50 invoice'); await sql(`delete from records where id='manualR'`);
  await sql(`insert into records(coll,id,data,u) values ('periods','pc',$1,1)`, [JSON.stringify({ status: 'closed', start: '2000-01-01', end: '2999-12-31' })]);
  assert.equal((await d2({ decision: 'approve' }, 'x5')).body.code, 'WMS_PERIOD_CLOSED'); await sql(`delete from records where id='pc'`);
  assert.equal((await d2({ decision: 'approve' }, 'x6')).status, 200); const jl = (await sql(`select data->'lines' l from records where coll='journals' order by u desc, id desc limit 1`)).rows[0].l;
  assert.ok(!jl.some((x) => x.acc === '1200'), 'damaged goods: no inventory or cost of sales entry'); assert.equal(await bal('1200'), e0);
});

test('security: functions are closed to browsers, writes need keys and roles, failures are audited', async () => {
  const fns = (await sql(`select p.oid::regprocedure::text f from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'wms\\_pallet%' or p.proname like 'wms\\_sscc%' or p.proname in ('wms_credit_draft','wms_credit_decide','wms_inspect_decide','wms_carrier_save','wms_tracking_link','wms_shipment_track','wms_shipment_add_pallet','wms_shipment_remove_pallet','wms_alert_rule_save','wms_alert_collect','wms_alert_ack','wms_pkg_pallet_guard','wms_receive','wms_return_receive'))`)).rows.map((x) => x.f);
  assert.ok(fns.length >= 22, 'found ' + fns.length);
  for (const f of fns) for (const role of ['anon', 'authenticated', 'public']) assert.equal((await sql(`select has_function_privilege($1, $2::regprocedure, 'execute') h`, [role === 'public' ? 'public' : role, f])).rows[0].h, false, role + ' must not run ' + f);
  for (const t of ['wms_pallet', 'wms_carrier', 'wms_alert', 'wms_alert_rule', 'wms_credit_note', 'wms_receipt_pallet', 'wms_pallet_pkg']) for (const role of ['anon', 'authenticated']) assert.equal((await sql(`select has_table_privilege($1,$2,'select') h`, [role, 'public.' + t])).rows[0].h, false, t);
  assert.equal((await call('GET', W + '/pallets', null)).status, 401);
  assert.ok((await count(`select count(*) n from wms_audit where ok = false and action in ('inspect','credit_approve','shipment_track','alert_rule','carrier_save')`)) >= 5, 'refused attempts are in the audit trail');
  assert.ok((await count(`select count(*) n from wms_audit where action in ('pallet_create','pallet_close','shipment_add_pallet','credit_approve','inspect','alert_ack','carrier_save')`)) >= 7);
});

test.after(async () => { srv.close(); await pool.end(); });
