// Run: node --test test/wms_replenish.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_wms7?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_wms7' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4' };
await sql(`insert into auth.users(id) values ($1),($2),($3)`, Object.values(ID));
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'w','Wh','warehouse','B1',true),($3,'s','Sa','sales','B1',true)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,data,u) values ($1,$2,$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' });
await rec('locations', 'IB', { name: 'ISSUING', type: 'issuing' }); await rec('locations', 'RB', { name: 'RECEIVING', type: 'receiving' });
await rec('locations', 'PF', { name: 'PICK-01', type: 'bin', capacity: 50 }); await rec('locations', 'PF2', { name: 'PICK-02', type: 'bin', capacity: 20 });
for (const [id, n] of [['S1', 'BULK-1'], ['S2', 'BULK-2']]) await rec('locations', id, { name: n, type: 'bin' });
await rec('products', 'P1', { name: 'Bolt', sku: 'B1', cost: 5 }); await rec('products', 'P2', { name: 'Milk', sku: 'M1', track: 'lot', cost: 5 }); await rec('products', 'P3', { name: 'Nut', sku: 'N1', cost: 2 });
await rec('partners', 'C1', { name: 'Acme Ltd', type: 'customer' });
await rec('lots', 'T1', { p: 'P2', no: 'OLD', exp: '2099-01-01' }); await rec('lots', 'T2', { p: 'P2', no: 'NEW', exp: '2099-06-01' }); await rec('lots', 'T3', { p: 'P2', no: 'EXP', exp: '2000-01-01' });

const mvIns = (id, p, loc, q, lot = '') => rec('moves', id, { type: 'opening', p, loc, q, lot, cost: 5 });

const mkdo = (id, lines, t, status = 'draft') => rec('dos', id, { no: 'DO-' + id, custId: 'C1', status, lines, picks: [], t });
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
const rp = (b, k) => call('POST', '/wms/v1/xdock/apply', 'wh', b, k);

test('cross-dock plan: whole lines only, oldest order first', async () => {
  await mvIns('x1', 'P3', 'RB', 50);
  await mkdo('X1', [{ p: 'P3', q: 30 }], 100); await mkdo('X2', [{ p: 'P3', q: 30 }], 200); await mkdo('X3', [{ p: 'P3', q: 20 }], 300);
  const p = (await call('GET', '/wms/v1/xdock/plan', 'wh')).body;
  assert.deepEqual(p.map((x) => [x.do, x.qty]), [['X1', 30], ['X3', 20]], 'X2 does not fit after X1; X3 does');
  assert.equal((await call('GET', '/wms/v1/xdock/plan', 'sales')).status, 403);
});
test('cross-dock apply holds receiving stock; refuses short or repeated; replay safe', async () => {
  assert.equal((await rp({ do: 'X1', product: 'P3' })).status, 400, 'key');
  const r = await rp({ do: 'X1', product: 'P3' }, 'k1'); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.qty, 30);
  assert.equal((await rp({ do: 'X1', product: 'P3' }, 'k1')).body.replay, true);
  assert.equal((await rp({ do: 'X1', product: 'P3' }, 'k2')).body.code, 'WMS_ALREADY_RESERVED');
  assert.equal((await rp({ do: 'X2', product: 'P3' }, 'k3')).body.code, 'WMS_SHORT', 'only 20 left free');
  assert.equal((await rp({ do: 'X3', product: 'P1' }, 'k4')).body.code, 'WMS_NOT_FOUND');
  const plan = (await call('GET', '/wms/v1/xdock/plan', 'wh')).body; assert.deepEqual(plan.map((x) => x.do), ['X3']);
  const h = (await sql(`select loc, qty::float8 q from wms_reservation where do_id='X1' and status='active'`)).rows; assert.deepEqual(h, [{ loc: 'RB', q: 30 }]);
});
test('a cross-docked line is skipped by normal reserve; picked from the receiving bay', async () => {
  await mvIns('x2', 'P1', 'S1', 100); await mkdo('X4', [{ p: 'P3', q: 5 }, { p: 'P1', q: 10 }], 400);
  assert.equal((await rp({ do: 'X4', product: 'P3' }, 'k5')).status, 200);
  const r = await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'X4' }, 'k6'); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.already_held_lines, 1);
  assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'X1' }, 'k7')).body.code, 'WMS_ALREADY_RESERVED', 'every line already held');
  const list = (await call('GET', '/wms/v1/picking/list?do=X1', 'wh')).body; assert.equal(list.length, 1); assert.equal(list[0].loc, 'RB');
  const c = await call('POST', '/wms/v1/picking/confirm', 'wh', { reservation: list[0].id, loc: 'RB', qty: 30 }, 'k8'); assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(await onHand('P3', 'RB'), 20); assert.equal(await onHand('P3', 'IB'), 30); assert.equal((await dos('X1')).status, 'picked');
});
test('put-away refuses stock that is held for an order', async () => {
  await mkdo('X5', [{ p: 'P3', q: 10 }], 500); assert.equal((await rp({ do: 'X5', product: 'P3' }, 'k9')).status, 200, JSON.stringify(await call('GET', '/wms/v1/xdock/plan', 'wh')));
  const r = await call('POST', '/wms/v1/inbound/putaway', 'wh', { product: 'P3', from: 'RB', to: 'S2', qty: 6 }, 'pa1'); assert.equal(r.body.code, 'WMS_HELD', JSON.stringify(r.body)); assert.equal(r.status, 409);
});

test('replenish rules: validation', async () => {
  const ok = await call('POST', '/wms/v1/replen/rules', 'wh', { product: 'P1', loc: 'PF', min: 10, max: 40 }); assert.equal(ok.status, 200, JSON.stringify(ok.body));
  for (const [b, code] of [[{ product: 'P1', loc: 'PF', min: 5, max: 20 }, 'WMS_DUPLICATE'], [{ product: 'P1', loc: 'PF2', min: 20, max: 10 }, 'WMS_BAD_RULE'], [{ product: 'P1', loc: 'PF2', min: -1, max: 10 }, 'WMS_BAD_RULE'],
    [{ product: 'P1', loc: 'PF2', min: 5, max: 30 }, 'WMS_BAD_RULE'], [{ product: 'P1', loc: 'RB', min: 5, max: 10 }, 'WMS_BAD_RULE'], [{ product: 'NOPE', loc: 'PF2', min: 5, max: 10 }, 'WMS_NO_PRODUCT'], [{ product: 'P1', loc: 'NOPE', min: 5, max: 10 }, 'WMS_NO_LOCATION']]) {
    const r = await call('POST', '/wms/v1/replen/rules', 'wh', b); assert.equal(r.body.code, code, JSON.stringify(b)); }
  assert.equal((await call('POST', '/wms/v1/replen/rules', 'sales', { product: 'P1', loc: 'PF2', min: 1, max: 5 })).status, 403);
  const edit = await call('POST', '/wms/v1/replen/rules/' + ok.body.id, 'wh', { product: 'P1', loc: 'PF', min: 10, max: 40 }); assert.equal(edit.status, 200);
  assert.equal((await call('GET', '/wms/v1/replen/rules', 'wh')).body.length, 1);
});
test('generate: tasks from free storage stock, capacity respected, idempotent, protects source', async () => {
  await mvIns('r1', 'P1', 'PF', 4);   // below min 10; need 36 to reach 40; capacity 50
  await sql(`delete from wms_reservation`);  // earlier cross-dock holds are irrelevant here
  const g = await call('POST', '/wms/v1/replen/generate', 'wh'); assert.equal(g.status, 200, JSON.stringify(g.body)); assert.equal(g.body.created, 1);
  const t = (await call('GET', '/wms/v1/replen/tasks?status=open', 'wh')).body; assert.equal(t.length, 1); assert.equal(t[0].qty, 36); assert.equal(t[0].from_loc, 'S1'); assert.equal(t[0].to_loc, 'PF'); assert.match(t[0].no, /^RPL-HQ-W-\d{4}$/);
  assert.equal((await call('POST', '/wms/v1/replen/generate', 'wh')).body.created, 0, 'open task counts as inflow');
  assert.equal((await call('GET', '/wms/v1/available/P1', 'wh')).body.available, 68, '100 in bulk plus 4 in the pick bin, minus 36 held by the task');
  await mkdo('G1', [{ p: 'P1', q: 70 }], 600); assert.equal((await call('POST', '/wms/v1/picking/reserve', 'wh', { do: 'G1' }, 'g1')).body.code, 'WMS_SHORT');
  const pa = await call('POST', '/wms/v1/inbound/putaway', 'wh', { product: 'P1', from: 'S1', to: 'S2', qty: 90 }, 'pa2'); assert.equal(pa.body.code, 'WMS_HELD');
});
test('confirm: wrong bin, bad qty, partial move, replay, already done', async () => {
  const t = (await call('GET', '/wms/v1/replen/tasks?status=open', 'wh')).body[0];
  assert.equal((await call('POST', '/wms/v1/replen/confirm', 'wh', { task: t.id, from: 'S2', to: 'PF', qty: 10 }, 'c1')).body.code, 'WMS_WRONG_LOCATION');
  assert.equal((await call('POST', '/wms/v1/replen/confirm', 'wh', { task: t.id, from: 'S1', to: 'PF', qty: 37 }, 'c2')).body.code, 'WMS_BAD_QTY');
  assert.equal((await call('POST', '/wms/v1/replen/confirm', 'sales', { task: t.id, from: 'S1', to: 'PF', qty: 10 }, 'c3')).status, 403);
  const r = await call('POST', '/wms/v1/replen/confirm', 'wh', { task: t.id, from: 'S1', to: 'PF', qty: 30 }, 'c4'); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.short, 6);
  assert.equal(await onHand('P1', 'PF'), 34); assert.equal(await onHand('P1', 'S1'), 70);
  assert.equal((await call('POST', '/wms/v1/replen/confirm', 'wh', { task: t.id, from: 'S1', to: 'PF', qty: 30 }, 'c4')).body.replay, true); assert.equal(await onHand('P1', 'PF'), 34, 'replay moved nothing');
  assert.equal((await call('POST', '/wms/v1/replen/confirm', 'wh', { task: t.id, from: 'S1', to: 'PF', qty: 1 }, 'c5')).body.code, 'WMS_TASK_STATE');
  assert.equal((await call('GET', '/wms/v1/replen/tasks?status=done', 'wh')).body[0].done_qty, 30);
});
test('cancel releases the held stock; no source is reported; lots go first-expiry-first', async () => {
  await sql(`update wms_repl_rule set min_qty = 40, max_qty = 45 where product='P1'`);
  const g = await call('POST', '/wms/v1/replen/generate', 'wh'); assert.equal(g.body.created, 1); const t = (await call('GET', '/wms/v1/replen/tasks?status=open', 'wh')).body[0]; assert.equal(t.qty, 11);
  assert.equal((await call('POST', '/wms/v1/replen/cancel', 'wh', { task: t.id })).body.status, 'cancelled');
  assert.equal((await call('POST', '/wms/v1/replen/cancel', 'wh', { task: t.id })).body.code, 'WMS_TASK_STATE');
  assert.equal((await call('GET', '/wms/v1/available/P1', 'wh')).body.available, 104, 'bulk 70 + pick bin 34, nothing held');
  await sql(`delete from wms_repl_rule`); await call('POST', '/wms/v1/replen/rules', 'wh', { product: 'P3', loc: 'PF2', min: 5, max: 15 });
  const n = await call('POST', '/wms/v1/replen/generate', 'wh'); assert.equal(n.body.created, 0, 'P3 only sits in the receiving bay and issuing, not storage'); assert.equal(n.body.no_source.length, 1);
  await call('POST', '/wms/v1/replen/rules', 'wh', { product: 'P2', loc: 'PF', min: 5, max: 20 });
  await mvIns('l1', 'P2', 'S1', 10, 'NEW'); await mvIns('l2', 'P2', 'S2', 10, 'OLD');
  await call('POST', '/wms/v1/replen/generate', 'wh'); const tk = (await call('GET', '/wms/v1/replen/tasks?status=open', 'wh')).body.filter((x) => x.product === 'P2');
  assert.deepEqual(tk.map((x) => [x.lot, x.qty]).sort(), [['OLD', 10], ['NEW', 6]].sort(), 'OLD first; bin capacity 50 with 34 bolts already in it leaves room for 16');
});
test('browser roles cannot call the new functions; ledger reconciles; audit written', async () => {
  for (const fn of ['wms_repl_generate', 'wms_xdock_plan', 'wms_free_t']) {
    const r = (await sql(`select has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') b from pg_proc p where p.proname=$1`, [fn])).rows[0]; assert.deepEqual(r, { a: false, b: false }, fn); }
  const rc = (await call('GET', '/wms/v1/stock/reconcile', 'admin')).body; assert.equal(rc.ok, true, JSON.stringify(rc));
  const au = (await sql(`select distinct action from wms_audit where action in ('xdock','repl_generate','repl_confirm','repl_cancel','repl_rule')`)).rows; assert.equal(au.length, 5);
});
test.after(async () => { srv.close(); await pool.end(); });
