// Run: node --test test/wms_picking.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms5?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_wms5' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4' };
await sql(`insert into auth.users(id) values ($1),($2),($3)`, Object.values(ID));
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'w','Wh','warehouse','B1',true),($3,'s','Sa','sales','B1',true)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,data,u) values ($1,$2,$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' });
await rec('locations', 'IB', { name: 'ISSUING', type: 'issuing' }); await rec('locations', 'RB', { name: 'RECEIVING', type: 'receiving' });
for (const [id, n] of [['B2', 'A-10'], ['B1', 'A-02'], ['B3', 'A-03'], ['BX', 'A-04']]) await rec('locations', 'L' + id, { name: n, type: 'bin' });
await rec('locations', 'LBLK', { name: 'A-05', type: 'bin', status: 'blocked', blockReason: 'x' });
await rec('products', 'P1', { name: 'Bolt', sku: 'B1', cost: 5 }); await rec('products', 'P2', { name: 'Milk', sku: 'M1', track: 'lot', cost: 5 });
await rec('partners', 'C1', { name: 'Acme Ltd', type: 'customer' });
const mvIns = (id, p, loc, q, lot = '') => rec('moves', id, { type: 'opening', p, loc, q, lot, cost: 5 });
await mvIns('m1', 'P1', 'LB1', 30); await mvIns('m2', 'P1', 'LB2', 50); await mvIns('m3', 'P1', 'LBLK', 100); await mvIns('m4', 'P1', 'RB', 100);
await mvIns('m5', 'P2', 'LB1', 10, 'OLD'); await mvIns('m6', 'P2', 'LB2', 10, 'NEW'); await mvIns('m7', 'P2', 'LB3', 10, 'EXP');
await rec('lots', 'T1', { p: 'P2', no: 'OLD', exp: '2099-01-01' }); await rec('lots', 'T2', { p: 'P2', no: 'NEW', exp: '2099-06-01' }); await rec('lots', 'T3', { p: 'P2', no: 'EXP', exp: '2000-01-01' });
const mkdo = (id, lines, status = 'draft') => rec('dos', id, { no: 'DO-' + id, custId: 'C1', status, lines, picks: [] });
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, key, branch = 'B1') => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (branch) h['x-branch'] = branch; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)); if (key) h['idempotency-key'] = key;
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const onHand = async (p, l, lot) => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2 and ($3::text is null or coalesce(data->>'lot','')=$3)`, [p, l, lot ?? null])).rows[0].s);
const dos = async (id) => (await sql(`select data from records where coll='dos' and id=$1`, [id])).rows[0].data;
const holds = async (d) => (await sql(`select product, loc, lot, qty::float8 q, status from wms_reservation where do_id=$1 and status in ('active','short','picked') order by created_at`, [d])).rows;
const pick = (b, k, who = 'wh') => call('POST', '/wms/v1/picking/confirm', who, b, k);

test('availability counts storage bins only, skips blocked bins and expired lots', async () => {
  const a = (await call('GET', '/wms/v1/available/P1', 'sales')).body; assert.equal(a.on_hand, 280); assert.equal(a.available, 80, '30 + 50; blocked bin and receiving bay excluded'); assert.equal(a.reserved, 0);
  assert.equal((await call('GET', '/wms/v1/available/P2', 'sales')).body.available, 20, 'expired lot left out');
});
test('reserve: first-expiry-first-out across bins, holds reduce availability, permissions', async () => {
  await mkdo('D1', [{ p: 'P2', q: 15 }, { p: 'P1', q: 40 }]);
  assert.equal((await call('POST', '/wms/v1/picking/reserve', 'sales', { do: 'D1' }, 'r0')).status, 403);
  assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'D1' })).status, 400, 'key needed');
  const r = await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'D1' }, 'r1'); assert.equal(r.status, 200, JSON.stringify(r.body));
  const h = await holds('D1'); const milk = h.filter((x) => x.product === 'P2'); assert.deepEqual(milk.map((x) => [x.lot, x.q]), [['OLD', 10], ['NEW', 5]], 'earliest expiry first, expired lot skipped');
  assert.equal(h.filter((x) => x.product === 'P1').reduce((a, x) => a + x.q, 0), 40); assert.ok(!h.find((x) => x.loc === 'LBLK' || x.loc === 'RB'));
  const a = (await call('GET', '/wms/v1/available/P1', 'sales')).body; assert.equal(a.reserved, 40); assert.equal(a.available, 40);
  assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'D1' }, 'r2')).body.code, 'WMS_ALREADY_RESERVED');
  assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'D1' }, 'r1')).body.replay, true);
});
test('reserve refusals: short stock, wrong state, unknown, no lines; nothing is held on failure', async () => {
  await mkdo('D2', [{ p: 'P1', q: 41 }]); const r = await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'D2' }, 'r3'); assert.equal(r.body.code, 'WMS_SHORT'); assert.equal(r.status, 409);
  assert.equal((await holds('D2')).length, 0);
  await mkdo('D3', [{ p: 'P1', q: 20 }, { p: 'P2', q: 99 }]); assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'D3' }, 'r4')).body.code, 'WMS_SHORT'); assert.equal((await holds('D3')).length, 0, 'all or nothing');
  await mkdo('D4', [{ p: 'P1', q: 1 }], 'picked'); assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'D4' }, 'r5')).body.code, 'WMS_DO_STATE');
  await mkdo('D5', []); assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'D5' }, 'r6')).body.code, 'WMS_BAD_LINES');
  assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'nope' }, 'r7')).body.code, 'WMS_NO_DO');
});
test('two orders cannot hold the same stock (race)', async () => {
  await mkdo('R1', [{ p: 'P1', q: 30 }]); await mkdo('R2', [{ p: 'P1', q: 30 }]); await mkdo('R3', [{ p: 'P1', q: 30 }]);
  const rs = await Promise.all(['R1', 'R2', 'R3'].map((d, i) => call('POST', '/wms/v1/picking/reserve', 'wh', { do: d }, 'race' + i)));
  assert.equal(rs.filter((r) => r.status === 200).length, 1, 'only 40 free: one 30 fits'); assert.equal(rs.filter((r) => r.body.code === 'WMS_SHORT').length, 2);
  for (const d of ['R1', 'R2', 'R3']) await call('POST', '/wms/v1/picking/release', 'wh', { do: d }).catch(() => {});
});
test('release frees the stock; a cancelled order stops holding stock by itself', async () => {
  assert.equal((await call('POST', '/wms/v1/picking/release', 'wh', { do: 'D3' })).body.code, 'WMS_NOT_FOUND');
  await mkdo('D6', [{ p: 'P1', q: 40 }]); assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'D6' }, 'r8')).status, 200, '80 - 40 held by D1 = 40 free');
  assert.equal((await call('GET', '/wms/v1/available/P1', 'wh')).body.available, 0);
  await mkdo('D7', [{ p: 'P1', q: 1 }]); assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'D7' }, 'r9')).body.code, 'WMS_SHORT');
  assert.equal((await call('POST', '/wms/v1/picking/release', 'wh', { do: 'D6' })).body.released, 2, 'two bins');
  assert.equal((await call('GET', '/wms/v1/available/P1', 'wh')).body.available, 40, 'released');
  await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'D6' }, 'r10'); assert.equal((await call('GET', '/wms/v1/available/P1', 'wh')).body.available, 0);
  await sql(`update records set data = jsonb_set(data,'{status}','"cancelled"') where coll='dos' and id='D6'`);
  assert.equal((await call('GET', '/wms/v1/available/P1', 'wh')).body.available, 40, 'cancelling the order in the app frees its hold with no extra step');
});
test('pick: wrong bin refused, bad qty refused, right bin moves stock to ISSUING, order becomes picked like the app does', async () => {
  const list = (await call('GET', '/wms/v1/picking/list?do=D1', 'wh')).body; assert.equal(list.length, 3, 'milk OLD, milk NEW, bolts from one bin');
  assert.deepEqual(list.map((x) => x.loc_name), [...list.map((x) => x.loc_name)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), 'sorted by bin name'); assert.ok(list[0].pname && list[0].sku);
  const first = list[0];
  assert.equal((await pick({ reservation: first.id, loc: 'LBX', qty: 1 }, 'p0')).body.code, 'WMS_WRONG_LOCATION');
  assert.equal((await pick({ reservation: first.id, loc: first.loc, qty: first.qty + 1 }, 'p1')).body.code, 'WMS_BAD_QTY');
  assert.equal((await pick({ reservation: first.id, loc: first.loc, qty: 1 }, 'p2', 'sales')).status, 403);
  assert.equal((await pick({ reservation: 'zzz', loc: first.loc, qty: 1 }, 'p3')).body.code, 'WMS_NOT_FOUND');
  const before = { sup: await onHand('P1', 'IB') };
  for (const l of list) { const r = await pick({ reservation: l.id, loc: l.loc, qty: l.qty }, 'ok-' + l.id); assert.equal(r.status, 200, JSON.stringify(r.body)); if (l !== list[list.length - 1]) assert.equal(r.body.order_complete, false); else assert.equal(r.body.order_complete, true); }
  assert.equal(await onHand('P1', 'IB'), 40); assert.equal(await onHand('P2', 'IB', 'OLD'), 10); assert.equal(await onHand('P2', 'IB', 'NEW'), 5);
  assert.equal(await onHand('P1', 'LB1') + await onHand('P1', 'LB2'), 40, '80 - 40');
  const d = await dos('D1'); assert.equal(d.status, 'picked'); assert.equal(d.picks.reduce((a, x) => a + x.q, 0), 55); assert.ok(d.picks.every((x) => x.p && x.loc && 'lot' in x && x.q > 0));
  const m = (await sql(`select data from records where coll='moves' and data->>'type'='pick' and data->>'ref'='DO-D1'`)).rows; assert.equal(m.length, 6, '3 lines x out and in');
  assert.equal((await pick({ reservation: first.id, loc: first.loc, qty: 1 }, 'again')).body.code, 'WMS_RES_STATE');
  const r2 = await pick({ reservation: first.id, loc: first.loc, qty: first.qty }, 'ok-' + first.id); assert.equal(r2.body.replay, true);
  assert.equal(await onHand('P1', 'IB'), 40, 'retry posted nothing');
});
test('short pick: remainder moves to another bin when possible', async () => {
  await sql(`insert into records(coll,id,data,u) values ('moves','malt',$1,1)`, [JSON.stringify({ branchId: 'B1', type: 'opening', p: 'P1', loc: 'LB3', q: 20, lot: '', cost: 5 })]);
  await mkdo('S1', [{ p: 'P1', q: 40 }]); await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'S1' }, 's-r');
  const l = (await call('GET', '/wms/v1/picking/list?do=S1', 'wh')).body; const first = l[0];
  const r = await pick({ reservation: first.id, loc: first.loc, qty: first.qty - 5 }, 's-p1'); assert.equal(r.body.short, 5); assert.equal(r.body.reallocated, true, JSON.stringify(r.body)); assert.equal(r.body.order_complete, false);
  const l2 = (await call('GET', '/wms/v1/picking/list?do=S1', 'wh')).body.filter((x) => x.status === 'active'); assert.ok(l2.length >= 1 && l2.reduce((a, x) => a + x.qty, 0) === l.reduce((a, x) => a + x.qty, 0) - (first.qty - 5));
  for (const x of l2) { const rr = await pick({ reservation: x.id, loc: x.loc, qty: x.qty }, 's-' + x.id); assert.equal(rr.status, 200); }
  assert.equal((await dos('S1')).status, 'picked'); assert.equal((await dos('S1')).picks.reduce((a, x) => a + x.q, 0), 40);
});
test('short pick with nowhere else: order stays unpicked until released', async () => {
  const free = (await call('GET', '/wms/v1/available/P1', 'wh')).body.available; assert.ok(free > 0);
  await mkdo('S2', [{ p: 'P1', q: free }]); assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'S2' }, 's2-r')).status, 200);
  const l = (await call('GET', '/wms/v1/picking/list?do=S2', 'wh')).body;
  const r = await pick({ reservation: l[0].id, loc: l[0].loc, qty: 0 }, 's2-p'); assert.equal(r.body.short, l[0].qty); assert.equal(r.body.reallocated, false); assert.equal(r.body.order_complete, false);
  for (const x of l.slice(1)) { const rr = await pick({ reservation: x.id, loc: x.loc, qty: x.qty }, 's2-' + x.id); assert.equal(rr.body.order_complete, false, 'unresolved shortage blocks completion'); }
  assert.equal((await dos('S2')).status, 'draft');
  const rel = await call('POST', '/wms/v1/picking/release', 'wh', { do: 'S2' }); assert.equal(rel.status, 200); assert.equal((await holds('S2')).length, 0);
  if (l.length > 1) assert.ok(rel.body.left_in_issuing.length >= 1, 'partly picked stock is reported as left in the issuing bay');
});
test('waves: all-or-nothing reservation, pick list across orders, wave closes when every order is picked', async () => {
  await sql(`insert into records(coll,id,data,u) values ('moves','mw',$1,1)`, [JSON.stringify({ branchId: 'B1', type: 'opening', p: 'P1', loc: 'LB1', q: 100, lot: '', cost: 5 })]);
  await mkdo('W1', [{ p: 'P1', q: 10 }]); await mkdo('W2', [{ p: 'P1', q: 10 }, { p: 'P2', q: 3 }]); await mkdo('W3', [{ p: 'P1', q: 100000 }]);
  const bad = await call('POST', '/wms/v1/picking/waves', 'wh', { dos: ['W1', 'W3'] }, 'wv0'); assert.equal(bad.body.code, 'WMS_SHORT'); assert.equal((await holds('W1')).length, 0, 'W1 not held when W3 failed');
  assert.equal((await sql(`select count(*)::int n from wms_wave`)).rows[0].n, 0, 'no wave row either');
  assert.equal((await call('POST', '/wms/v1/picking/waves', 'wh', { dos: ['W1', 'W1'] }, 'wv1')).body.code, 'WMS_BAD_LINES');
  const w = await call('POST', '/wms/v1/picking/waves', 'wh', { dos: ['W1', 'W2'] }, 'wv2'); assert.equal(w.status, 200, JSON.stringify(w.body)); assert.match(w.body.no, /^WAVE-HQ-W-0001$/);
  assert.equal((await call('POST', '/wms/v1/picking/waves', 'wh', { dos: ['W1', 'W2'] }, 'wv2')).body.replay, true);
  assert.equal((await call('GET', '/wms/v1/picking/waves', 'wh')).body.length, 1);
  const o = (await call('GET', '/wms/v1/picking/orders', 'wh')).body.find((x) => x.id === 'W1'); assert.equal(o.customer, 'Acme Ltd'); assert.equal(o.held, 10); assert.equal(o.wave, w.body.no);
  const list = (await call('GET', `/wms/v1/picking/list?wave=${w.body.wave}`, 'wh')).body; assert.ok(new Set(list.map((x) => x.do_no)).size === 2);
  for (const x of list) await pick({ reservation: x.id, loc: x.loc, qty: x.qty }, 'wv-' + x.id);
  assert.equal((await dos('W1')).status, 'picked'); assert.equal((await dos('W2')).status, 'picked');
  assert.equal((await sql(`select status from wms_wave where id=$1`, [w.body.wave])).rows[0].status, 'picked'); assert.equal((await call('GET', '/wms/v1/picking/waves', 'wh')).body.length, 0);
});
test('order lines edited after reservation are caught at completion', async () => {
  await mkdo('E1', [{ p: 'P1', q: 5 }]); await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'E1' }, 'e-r');
  await sql(`update records set data = jsonb_set(data, '{lines,0,q}', '6') where coll='dos' and id='E1'`);
  const x = (await call('GET', '/wms/v1/picking/list?do=E1', 'wh')).body[0]; const r = await pick({ reservation: x.id, loc: x.loc, qty: x.qty }, 'e-p'); assert.equal(r.body.code, 'WMS_DO_CHANGED');
  assert.equal((await dos('E1')).status, 'draft', 'refusal rolled back, nothing moved'); assert.equal((await sql(`select count(*)::int n from records where coll='moves' and data->>'ref'='DO-E1'`)).rows[0].n, 0);
});
test('batch carries pick operations from a phone', async () => {
  await mkdo('B1', [{ p: 'P1', q: 4 }]); await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'B1' }, 'b-r'); const x = (await call('GET', '/wms/v1/picking/list?do=B1', 'wh')).body[0];
  const items = [{ id: 'pick-batch-0123456789', op: 'pick', body: { reservation: x.id, loc: x.loc, qty: x.qty } }];
  const r = await call('POST', '/wms/v1/batch', 'wh', { items }); assert.ok(r.body.results[0].ok, JSON.stringify(r.body)); assert.equal((await dos('B1')).status, 'picked');
  assert.equal((await call('POST', '/wms/v1/batch', 'wh', { items })).body.results[0].result.replay, true);
});
test('browser guard: with the picking flag ON browsers cannot mark orders picked or un-pick them', async () => {
  await mkdo('G1', [{ p: 'P1', q: 1 }]); await sql('grant select, update on records to authenticated'); await sql('create policy t_upd on records for update to authenticated using (true) with check (true)');
  const br = async (q, a = []) => { const c = await pool.connect(); try { await c.query('begin'); await c.query('set local role authenticated'); await c.query("select set_config('request.jwt.claim.sub',$1,true)", [ID.wh]); const r = await c.query(q, a); await c.query('commit'); return r.rowCount ? 'ok' : 'zero rows'; } catch (e) { await c.query('rollback'); return e.message; } finally { c.release(); } };
  const setSt = (id, st) => br(`update records set data = jsonb_set(data,'{status}',to_jsonb($2::text)), u = 99999999999999 where coll='dos' and id=$1`, [id, st]);
  assert.equal(await setSt('G1', 'picked'), 'ok', 'flag off: old behaviour'); await sql(`update records set data = jsonb_set(data,'{status}','"draft"') where id='G1' and coll='dos'`);
  await call('POST', '/wms/v1/flags/picking', 'admin', { enabled: true });
  assert.match(await setSt('G1', 'picked'), /WMS_SERVER_ONLY/); assert.equal(await setSt('G1', 'delivered'), 'ok', 'other transitions stay open');
  assert.match(await setSt('D1', 'draft'), /WMS_SERVER_ONLY/, 'cannot regress a picked order');
  await call('POST', '/wms/v1/flags/picking', 'admin', { enabled: false });
});
test('ledger still reconciles; picking tables closed to browsers', async () => {
  assert.deepEqual((await call('GET', '/wms/v1/stock/reconcile', 'wh')).body, { ok: true, differences: [] });
  for (const role of ['anon', 'authenticated']) for (const q of ['select * from wms_reservation', 'select * from wms_wave', "select wms_pick_confirm('k','a','r','B1','x','y',1)", "select * from wms_free('B1','P1')"]) {
    const c = await pool.connect(); try { await c.query('begin'); await c.query('set local role ' + role); await c.query(q); assert.fail(q); } catch (e) { assert.match(e.message, /permission denied/, q); } finally { await c.query('rollback'); c.release(); }
  }
});
test.after(async () => { srv.close(); await pool.end(); });
