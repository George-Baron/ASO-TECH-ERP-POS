// Run: node --test test/wms.test.mjs   (needs local Postgres on 5444, user pgt)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms?host=/tmp';
process.env.PGSSL = 'off';
process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore' });
const { pool, makeServer } = await import('../server.js');
const { parseGs1, validEan, classify, gs1Check } = await import('../wms/barcode.js');
const { ROLE_PERMS } = await import('../wms/permissions.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000c3', off: '00000000-0000-0000-0000-0000000000d4' };
await sql(`insert into auth.users(id) values ($1),($2),($3),($4)`, Object.values(ID));
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','B1',true),($2,'w','Wh','warehouse','B1',true),($3,'s','Sa','sales','B1',true),($4,'o','Off','warehouse','B1',false)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,data,u) values ($1,$2,$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('products', 'P1', { name: 'Bolt' }); await rec('products', 'P2', { name: 'Nut' });
await rec('locations', 'L1', { name: 'Bin A1', type: 'bin' }); await rec('locations', 'LZ', { name: 'Zone A', type: 'zone' });
await rec('locations', 'LX', { name: 'Bin X', type: 'bin', branchId: 'B2' }); await rec('locations', 'LD', { name: 'Gone', type: 'bin', del: true });
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, key) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)); if (key) h['idempotency-key'] = key;
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const move = (who, b, k) => call('POST', '/wms/v1/moves', who, b, k);
const onHand = async (p, l) => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2`, [p, l])).rows[0].s);

test('health works without a login; everything else needs one', async () => {
  assert.equal((await call('GET', '/wms/v1/health')).body.schema, 23);
  assert.equal((await call('GET', '/wms/v1/stock')).status, 401);
  assert.equal((await call('GET', '/wms/v1/stock', 'nobody')).status, 401);
  assert.equal((await call('GET', '/wms/v1/stock', 'off')).status, 403, 'inactive account refused');
});
test('permissions: sales cannot post, warehouse can', async () => {
  assert.equal((await move('sales', { type: 'receipt', product: 'P1', loc: 'L1', qty: 5 }, 'k0')).status, 403);
  assert.equal((await call('POST', '/wms/v1/flags/ledger', 'wh', { enabled: true })).status, 403);
});
test('posting writes one ledger row in the app shape', async () => {
  const r = await move('wh', { type: 'receipt', product: 'P1', loc: 'L1', qty: 10, ref: 'GRN1', lot: 'A' }, 'k1');
  assert.equal(r.status, 200); assert.equal(r.body.replay, false);
  const row = (await sql(`select data,branch_id,u from records where id=$1`, [r.body.id])).rows[0];
  for (const k of ['id', 't', 'date', 'branchId', 'p', 'loc', 'q', 'type', 'ref', 'cost', 'lot', 'by']) assert.ok(k in row.data, 'field ' + k);
  assert.equal(row.branch_id, 'B1'); assert.equal(row.data.q, 10); assert.equal(row.data.by, ID.wh);
});
test('idempotent replay returns the first result and posts nothing new', async () => {
  const before = await onHand('P1', 'L1');
  const a = await move('wh', { type: 'receipt', product: 'P1', loc: 'L1', qty: 3, lot: 'A' }, 'k2');
  const b = await move('wh', { type: 'receipt', product: 'P1', loc: 'L1', qty: 3, lot: 'A' }, 'k2');
  assert.equal(b.body.replay, true); assert.equal(b.body.id, a.body.id);
  assert.equal(await onHand('P1', 'L1'), before + 3);
  assert.equal((await move('wh', { type: 'receipt', product: 'P1', loc: 'L1', qty: 1 })).status, 400, 'key required');
});
test('refused: container, missing, deleted, other-branch location; unknown product; zero qty; bad type', async () => {
  const bad = async (b, code, st) => { const r = await move('wh', { type: 'receipt', product: 'P1', loc: 'L1', qty: 1, ...b }, 'bad' + Math.random()); assert.equal(r.body.code, code, JSON.stringify(b)); assert.equal(r.status, st); };
  await bad({ loc: 'LZ' }, 'WMS_CONTAINER', 422); await bad({ loc: 'nope' }, 'WMS_NO_LOCATION', 404); await bad({ loc: 'LD' }, 'WMS_NO_LOCATION', 404);
  await bad({ loc: 'LX' }, 'WMS_BRANCH', 403); await bad({ product: 'nope' }, 'WMS_NO_PRODUCT', 404); await bad({ qty: 0 }, 'WMS_BAD_QTY', 422);
  await bad({ type: 'sale' }, 'WMS_BAD_TYPE', 422); await bad({ type: 'weird' }, 'WMS_BAD_TYPE', 422);
});
test('negative stock refused, exact removal allowed, lots are separate', async () => {
  const on = await onHand('P1', 'L1');
  const r = await move('wh', { type: 'adjust', product: 'P1', loc: 'L1', qty: -(on + 1), lot: 'A' }, 'n1'); assert.equal(r.body.code, 'WMS_NEGATIVE'); assert.equal(r.status, 409);
  assert.equal((await move('wh', { type: 'adjust', product: 'P1', loc: 'L1', qty: -1, lot: 'B' }, 'n2')).body.code, 'WMS_NEGATIVE', 'lot B has none');
  assert.equal((await move('wh', { type: 'adjust', product: 'P1', loc: 'L1', qty: -on, lot: 'A' }, 'n3')).status, 200); assert.equal(await onHand('P1', 'L1'), 0);
  assert.equal((await move('wh', { type: 'adjust', product: 'P1', loc: 'L1', qty: -1, lot: 'A', allowNegative: true }, 'n4')).status, 400, 'no override over the API');
});
test('two parallel removals of the last stock: exactly one wins', async () => {
  await move('wh', { type: 'receipt', product: 'P2', loc: 'L1', qty: 5 }, 'c0');
  const rs = await Promise.all([1, 2, 3, 4].map((i) => move('wh', { type: 'transfer', product: 'P2', loc: 'L1', qty: -5 }, 'c' + i)));
  assert.equal(rs.filter((r) => r.status === 200).length, 1); assert.equal(rs.filter((r) => r.status === 409).length, 3); assert.equal(await onHand('P2', 'L1'), 0);
});
test('same key sent twice at once posts once', async () => {
  const rs = await Promise.all([1, 2, 3].map(() => move('wh', { type: 'receipt', product: 'P2', loc: 'L1', qty: 7 }, 'same')));
  assert.ok(rs.every((r) => r.status === 200 || r.status === 409)); assert.equal(await onHand('P2', 'L1'), 7);
});
test('failed posts are audited, successful posts too, and the ledger reconciles', async () => {
  const a = (await sql(`select ok, count(*)::int n from wms_audit where action='post_move' group by ok`)).rows;
  assert.ok(a.find((x) => x.ok === true).n >= 4); assert.ok(a.find((x) => x.ok === false).n >= 5);
  const rc = await call('GET', '/wms/v1/stock/reconcile', 'wh'); assert.deepEqual(rc.body, { ok: true, differences: [] });
  const st = await call('GET', '/wms/v1/stock?product=P2', 'sales'); assert.equal(st.body[0].qty, 7);
  assert.equal((await call('GET', '/wms/v1/available/P2', 'sales')).body.available, 7);
  assert.equal((await call('GET', '/wms/v1/audit', 'sales')).status, 403); assert.ok((await call('GET', '/wms/v1/audit', 'admin')).body.length > 5);
});
test('browser guard: off by default, blocks warehouse move types once the ledger flag is ON, sales stay open', async () => {
  const asBrowser = async (type) => { const c = await pool.connect(); try { await c.query('begin'); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claim.sub',$1,true)", [ID.wh]); await c.query(`insert into records(coll,id,data,u) values ('moves','G${type}','{"type":"${type}","p":"P1","loc":"L1","q":1}',1)`); await c.query('commit'); return 'ok'; } catch (e) { await c.query('rollback'); return e.message; } finally { c.release(); } };
  const roleFix = async () => { await sql(`grant insert, select on records to authenticated`); };
  await roleFix();
  assert.equal(await asBrowser('receipt'), 'ok', 'flag off: old behaviour');
  assert.equal((await call('POST', '/wms/v1/flags/ledger', 'admin', { enabled: true })).status, 200);
  assert.match(await asBrowser('transfer'), /WMS_SERVER_ONLY/); assert.match(await asBrowser('adjust'), /WMS_SERVER_ONLY/);
  assert.equal(await asBrowser('sale'), 'ok', 'POS sale still posts on the till');
  assert.equal((await move('wh', { type: 'receipt', product: 'P1', loc: 'L1', qty: 2 }, 'after-flag')).status, 200, 'server still posts');
  await call('POST', '/wms/v1/flags/ledger', 'admin', { enabled: false });
  assert.equal(await asBrowser('pick'), 'ok', 'switched off again');
});
test('browsers cannot call the posting function or read wms tables', async () => {
  for (const role of ['anon', 'authenticated']) {
    for (const q of ["select wms_post_move('x','a','admin','B1','P1','L1',1,'receipt')", 'select * from wms_audit', 'select * from wms_stock_on_hand', 'select * from wms_flag']) {
      const c = await pool.connect(); try { await c.query('begin'); await c.query('set local role ' + role); await c.query(q); assert.fail(role + ' ran ' + q); } catch (e) { assert.match(e.message, /permission denied/, role + ': ' + q); } finally { await c.query('rollback'); c.release(); }
    }
  }
});
test('barcode: check digits, GS1 parsing, classification', () => {
  assert.equal(gs1Check('400638133393'), 1); assert.ok(validEan('4006381333931')); assert.ok(!validEan('4006381333932'));
  const p = parseGs1('01' + '04006381333931' + '17261231' + '10LOT42\x1d37' + '12'); assert.equal(p.gtin, '04006381333931'); assert.equal(p.expiry, '2026-12-31'); assert.equal(p.lot, 'LOT42'); assert.equal(p.qty, 12);
  assert.throws(() => parseGs1('0104006381333932')); assert.throws(() => parseGs1('99xyz'));
  assert.equal(classify('4006381333931').kind, 'ean'); assert.equal(classify('4006381333932').kind, 'invalid'); assert.equal(classify('BIN-A1').kind, 'text'); assert.equal(classify('').kind, 'empty');
});
test('server permission map equals the app ROLES for the warehouse permissions', () => {
  const s = fs.readdirSync(dir + '../../js').sort().map((f) => fs.readFileSync(dir + '../../js/' + f, 'utf8')).join(''); const m = /const ROLES=\{([\s\S]*?)\n\};/.exec(s)[1];
  for (const role of Object.keys(ROLE_PERMS)) {
    const body = new RegExp('\\n\\s*' + role + ":\\{label:'[^']*',p:\\[([^\\]]*)\\]").exec('\n' + m)[1];
    const appHas = (p) => body.includes("'*'") || body.includes("'" + p + "'");
    for (const p of ['stock.move', 'stock.adjust', 'po.receive', 'do.pick', 'putaway.edit', 'xfer', 'settings.edit', 'po.create', 'do.load', 'do.deliver']) assert.equal(ROLE_PERMS[role].includes('*') || ROLE_PERMS[role].includes(p), appHas(p), role + ' ' + p);
  }
});
test.after(async () => { srv.close(); await pool.end(); });
