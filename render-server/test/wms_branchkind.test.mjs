// WMS migration 011: branch types (warehouse has put-away, shop receives onto the shop floor).
// Run: node --test test/wms_branchkind.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms11b?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_wms11b' } });
const { pool, makeServer } = await import('../server.js');
const { PATTERNS, STOP, code128, gs1Numeric, svg, zpl } = await import('../wms/code128.js');
const { privateAddress, webhookHostOk } = await import('../wms/gaps_services.js');
const { gs1Check } = await import('../wms/barcode.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4', b2: '00000000-0000-0000-0000-0000000000e5' };
await sql(`insert into auth.users(id) select unnest($1::uuid[])`, [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'m','Mg','manager','B1',true),($3,'w','Wh','warehouse','B1',true),($4,'s','Sa','sales','B1',true),($5,'x','B2m','manager','B2',true)`, Object.values(ID));
const rec = (coll, id, data, br = 'B1') => sql(`insert into records(coll,id,data,u,branch_id) values ($1,$2,$3,1,$4)`, [coll, id, JSON.stringify({ branchId: br, ...data }), br]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' }); await rec('branches', 'B2', { name: 'Shop Two', code: 'B2' }, 'B2'); await rec('branches', 'B3', { name: 'Shop Three', code: 'B3', kind: 'shop' }, 'B3');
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


await rec('locations', 'SF2', { name: 'SHOP FLOOR', type: 'shop' }, 'B2'); await rec('locations', 'QL2', { name: 'QUARANTINE', type: 'quarantine' }, 'B2');
await rec('locations', 'SFX', { name: 'SHOP FLOOR', type: 'shop' }, 'B1');
await rec('locations', 'RB2', { name: 'OLD RECEIVING', type: 'receiving' }, 'B3'); await rec('locations', 'SF3', { name: 'SHOP FLOOR', type: 'shop' }, 'B3');
await rec('po', 'PO2', { no: 'PO-B2-0001', vendorId: 'V1', status: 'confirmed', lines: [{ p: 'P1', q: 50, rec: 0, c: 5, d: 0 }, { p: 'PQ', q: 10, rec: 0, c: 10, d: 0 }] }, 'B2');
await rec('po', 'PO3', { no: 'PO-B3-0001', vendorId: 'V1', status: 'confirmed', lines: [{ p: 'P1', q: 50, rec: 0, c: 5, d: 0 }] }, 'B3');
const stock = async (p, l) => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2`, [p, l])).rows[0].s);

test('helpers: warehouse only when the branch record says so', async () => {
  const w = async (b) => (await sql(`select wms_is_warehouse($1) w, wms_recv_loc($1) r`, [b])).rows[0];
  assert.deepEqual(await w('B1'), { w: true, r: 'RB' });
  assert.deepEqual(await w('B2'), { w: false, r: 'SF2' }); assert.deepEqual(await w('B3'), { w: false, r: 'SF3' });
  assert.equal((await w('NOPE')).w, false);
  for (const role of ['anon', 'authenticated']) await assert.rejects(() => sql(`set role ${role}; select wms_is_warehouse('B1')`), /permission denied/).finally(() => sql('reset role'));
});

test('warehouse branch keeps the receiving bay and put-away', async () => {
  const r = await recv([{ line: 3, accept: 40 }], 'k1'); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await stock('P1', 'RB'), 40); assert.equal(await stock('P1', 'SFX'), 0);
  const pa = await call('POST', W + '/inbound/putaway', 'wh', { product: 'P1', qty: 10, to: 'BIN' }, 'pa1'); assert.equal(pa.status, 200, JSON.stringify(pa.body));
  assert.equal(await stock('P1', 'BIN'), 10);
});

test('shop branch: goods land on the shop floor, nothing in a receiving bay', async () => {
  const r = await call('POST', W + '/inbound/receive', 'admin', { po: 'PO2', dn: 'D1', lines: [{ line: 0, accept: 30 }] }, 'k2', 'B2'); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await stock('P1', 'SF2'), 30);
  assert.equal(await count(`select count(*) n from records where coll='moves' and branch_id='B2' and data->>'loc' not in ('SF2')`), 0, 'only the shop floor was touched');
  assert.equal(r.body.po_status, 'partial');
});

test('shop branch: put-away and its suggestion are refused', async () => {
  const pa = await call('POST', W + '/inbound/putaway', 'admin', { product: 'P1', qty: 1, to: 'SF2', from: 'SF2' }, 'pa2', 'B2');
  assert.equal(pa.status, 409, JSON.stringify(pa.body)); assert.equal(pa.body.code, 'WMS_NOT_WAREHOUSE');
  assert.equal(await stock('P1', 'SF2'), 30, 'nothing moved');
  assert.equal(await count(`select count(*) n from wms_idempotency where key='pa2'`), 0, 'refusal did not burn the key');
  const s = await call('GET', W + '/inbound/suggest/P1?qty=1', 'admin', null, null, 'B2'); assert.equal(s.status, 200); assert.ok(!s.body.location && !s.body.id, JSON.stringify(s.body));
});

test('shop branch: zones, bins and a receiving bay cannot be created; shop floor and quarantine can', async () => {
  for (const type of ['storage', 'bin', 'receiving', 'zone']) {
    const r = await call('POST', W + '/locations', 'admin', { name: 'X-' + type, type }, null, 'B2'); assert.equal(r.body.code, 'WMS_NOT_WAREHOUSE', type + JSON.stringify(r.body));
  }
  assert.equal((await call('POST', W + '/locations', 'admin', { name: 'BACK STORE', type: 'dispatch' }, null, 'B2')).status, 200);
  const wh = await call('POST', W + '/locations', 'admin', { name: 'Z-1', type: 'storage' }, null, 'B1'); assert.equal(wh.status, 200, JSON.stringify(wh.body));
});

test('shop branch: inspection receiving puts the accepted goods on the shop floor', async () => {
  const r = await call('POST', W + '/inbound/receive', 'admin', { po: 'PO2', dn: 'D2', lines: [{ line: 1, accept: 10, lot: 'L1' }] }, 'k3', 'B2'); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await stock('PQ', 'QL2'), 10);
  const q = (await call('GET', W + '/inspections', 'admin', null, null, 'B2')).body.find((x) => x.status === 'open' || x.status === 'pending' || !x.status); assert.ok(q, 'inspection exists');
  const d = await call('POST', W + '/inspections/decide', 'admin', { inspection: q.id, accept: 10 }, 'd1', 'B2'); assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.equal(await stock('PQ', 'SF2'), 10); assert.equal(await stock('PQ', 'QL2'), 0);
});

test('shop with an old receiving bay: new stock still goes to the shop floor', async () => {
  const r = await call('POST', W + '/inbound/receive', 'admin', { po: 'PO3', dn: 'D3', lines: [{ line: 0, accept: 5 }] }, 'k4', 'B3'); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await stock('P1', 'SF3'), 5); assert.equal(await stock('P1', 'RB2'), 0);
});

test('assistant: the put-away agent ignores shops', async () => {
  await sql(`insert into records(coll,id,data,u,branch_id) values ('moves','OLDM',$1,1,'B3')`, [JSON.stringify({ p: 'P1', loc: 'RB2', q: 5, type: 'receipt', branchId: 'B3', t: Date.now() - 3 * 86400000, date: '2020-01-01' })]);
  await sql(`select wms_agent_run('t','admin','B3','putaway')`);
  assert.equal(await count(`select count(*) n from wms_finding where branch_id='B3' and agent='putaway'`), 0);
  await sql(`insert into records(coll,id,data,u,branch_id) values ('moves','OLDM1',$1,1,'B1')`, [JSON.stringify({ p: 'P1', loc: 'RB', q: 1, type: 'receipt', branchId: 'B1', t: Date.now() - 3 * 86400000, date: '2020-01-01' })]);
  await sql(`select wms_agent_run('t','admin','B1','putaway')`);
  assert.ok(await count(`select count(*) n from wms_finding where branch_id='B1' and agent='putaway'`) >= 1, 'a warehouse still gets the finding');
});

test('switching a branch to warehouse brings the old behaviour back', async () => {
  await sql(`update records set data = data || '{"kind":"warehouse"}' where coll='branches' and id='B3'`);
  assert.equal((await sql(`select wms_recv_loc('B3') r`)).rows[0].r, 'RB2');
  const z = await call('POST', W + '/locations', 'admin', { name: 'Z-9', type: 'storage' }, null, 'B3'); assert.equal(z.status, 200, JSON.stringify(z.body));
});

test('migration 012: the stock-by-product index exists and a stock check can use it', async () => {
  assert.equal(await count(`select count(*) n from pg_indexes where indexname='records_moves_prod_idx'`), 1);
  await sql('set enable_seqscan = off');
  const plan = (await sql(`explain select sum((data->>'q')::numeric) from records where coll='moves' and branch_id='B1' and data->>'p'='P1'`)).rows.map((r) => Object.values(r)[0]).join('\n');
  await sql('reset enable_seqscan'); assert.match(plan, /records_moves_prod_idx/);
});

test.after(async () => { srv.close(); await pool.end(); });
