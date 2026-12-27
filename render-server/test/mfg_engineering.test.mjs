// Run: node --test test/mfg_engineering.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_mfg1?host=/tmp';
process.env.PGSSL = 'off'; process.env.CRON_SECRET = 'test-cron-secret-0123456789';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_mfg1' } });
execSync(`psql -h /tmp -p 5444 -U pgt -d asor_mfg1 -v ON_ERROR_STOP=1 -q -X -f ${dir}../../supabase_mfg_001_engineering.sql`, { stdio: 'ignore' });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', mgr: '00000000-0000-0000-0000-0000000000a2', prod: '00000000-0000-0000-0000-0000000000b1', wh: '00000000-0000-0000-0000-0000000000b2', sales: '00000000-0000-0000-0000-0000000000d4', gone: '00000000-0000-0000-0000-0000000000e5' };
await sql(`insert into auth.users(id) select unnest($1::uuid[])`, [Object.values(ID)]);
await sql(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ad','admin','ALL',true),($2,'m','Mg','manager','B1',true),($3,'p','Pr','production','B1',true),($4,'w','Wh','warehouse','B1',true),($5,'s','Sa','sales','B1',true),($6,'g','Go','production','B1',false)`, Object.values(ID));
const rec = (coll, id, data) => sql(`insert into records(coll,id,branch_id,data,u) values ($1,$2,'B1',$3,1)`, [coll, id, JSON.stringify({ branchId: 'B1', ...data })]);
await rec('branches', 'B1', { name: 'Main', code: 'HQ', kind: 'warehouse' });
for (const [id, c] of [['FG', 0], ['FG2', 0], ['PH', 0], ['SUB', 0], ['RM1', 5], ['RM2', 2], ['RM3', 1], ['RM4', 3], ['A', 0], ['B', 0]]) await rec('products', id, { name: id, sku: id, cost: c });
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, key, branch = 'B1') => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (branch) h['x-branch'] = branch; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length)); if (key) h['idempotency-key'] = key;
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res({ status: r.statusCode, body: d ? JSON.parse(d) : null })); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
const onHand = async (p, l, lot) => +((await sql(`select coalesce(sum((data->>'q')::numeric),0) s from records where coll='moves' and data->>'p'=$1 and data->>'loc'=$2 and ($3::text is null or coalesce(data->>'lot','')=$3)`, [p, l, lot ?? null])).rows[0].s);
const dos = async (id) => (await sql(`select data from records where coll='dos' and id=$1`, [id])).rows[0].data;
const M = (method, path, who, body, key) => call(method, '/mfg/v1' + path, who, body, key);
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b);
const TODAY = (await sql("select to_char(current_date,'YYYY-MM-DD') d")).rows[0].d;
const S = {};
// builds, submits and approves a BOM: made by prod, approved by mgr
async function bom(product, name, head, lines, outs, opts = {}) {
  const c = ok(await M('POST', '/boms', 'prod', { product, name, phantom: !!opts.phantom }));
  ok(await M('POST', `/boms/versions/${c.ver}/save`, 'prod', { head, lines, outs: outs || [] }));
  ok(await M('POST', `/boms/versions/${c.ver}/submit`, 'prod', {}));
  ok(await M('POST', `/boms/versions/${c.ver}/approve`, 'mgr', {}));
  return c;
}

test('health, sign-in and role checks', async () => {
  assert.equal((await M('GET', '/health')).body.schema, 1);
  assert.equal((await M('GET', '/boms')).status, 401);
  assert.equal((await M('GET', '/boms', 'gone')).status, 403, 'deactivated user');
  assert.equal((await M('GET', '/boms', 'sales')).status, 403, 'sales has no manufacturing access');
  assert.equal((await M('GET', '/boms', 'wh')).status, 200, 'warehouse may view');
  assert.equal((await M('POST', '/boms', 'wh', { product: 'FG', name: 'x' })).status, 403, 'warehouse cannot edit');
  assert.equal((await M('POST', '/plants', 'prod', { code: 'P1', name: 'x' })).status, 403, 'production cannot configure');
  assert.equal((await M('GET', '/boms', 'admin', null, null)).status, 200);
  assert.deepEqual((await M('GET', '/me', 'prod')).body.perms, ['mfg.view', 'mfg.edit', 'mfg.plan', 'mfg.order', 'mfg.stock', 'mfg.floor']);
  assert.equal((await M('GET', '/nothing', 'mgr')).status, 404);
});

test('plants, work centres and machines: validation, duplicates, availability', async () => {
  const pl = ok(await M('POST', '/plants', 'mgr', { code: 'PL1', name: 'Main plant' }));
  assert.equal((await M('POST', '/plants', 'mgr', { code: 'PL1', name: 'Again' })).body.code, 'MFG_DUPLICATE');
  assert.equal((await M('POST', '/plants', 'mgr', { code: '', name: 'x' })).status, 422);
  const wc = ok(await M('POST', '/workcentres', 'mgr', { code: 'WC1', name: 'Press', plant_id: pl.id, capacity_h_day: 16, cost_h: 60, efficiency: 80 })); S.wc = wc.id;
  ok(await M('POST', '/workcentres', 'mgr', { code: 'WC2', name: 'Pack', cost_h: 30 })); S.wc2 = (await sql(`select id from mfg_workcentre where code='WC2'`)).rows[0].id;
  assert.equal((await M('POST', '/workcentres', 'mgr', { code: 'WC3', name: 'Bad', capacity_h_day: 30 })).body.code, 'MFG_BAD_INPUT');
  assert.equal((await M('POST', '/workcentres', 'mgr', { code: 'WC4', name: 'Bad', efficiency: 0 })).body.code, 'MFG_BAD_INPUT');
  const mc = ok(await M('POST', '/machines', 'mgr', { code: 'M1', name: 'Press 1', workcentre_id: wc.id }));
  assert.equal(ok(await M('GET', `/machines/${mc.id}/check`, 'prod')).available, true);
  ok(await M('POST', `/machines/${mc.id}`, 'mgr', { code: 'M1', name: 'Press 1', workcentre_id: wc.id, status: 'maintenance', restriction: 'Guard rail broken' }));
  const c = ok(await M('GET', `/machines/${mc.id}/check`, 'prod')); assert.equal(c.available, false); assert.equal(c.reason, 'maintenance');
  assert.equal((await M('POST', `/machines/${mc.id}`, 'mgr', { code: 'M1', name: 'x', workcentre_id: wc.id, status: 'exploded' })).body.code, 'MFG_BAD_INPUT');
  assert.equal((await M('POST', '/machines', 'mgr', { code: 'M9', name: 'x', workcentre_id: 'nope' })).status, 404);
  assert.equal((await M('GET', '/machines/nope/check', 'prod')).status, 404);
});

test('product profile and engineering change: maker is not checker, active products change only through an ECO', async () => {
  for (const p of ['FG', 'FG2', 'PH', 'SUB', 'RM1', 'RM2', 'RM3', 'RM4', 'A', 'B']) ok(await M('POST', `/products/${p}`, 'prod', { kind: p.startsWith('RM') ? 'raw' : 'finished', uom: 'kg', weight_kg: 2 }));
  assert.equal((await M('POST', '/products/NOPE', 'prod', { kind: 'raw' })).body.code, 'MFG_NO_PRODUCT');
  assert.equal((await M('POST', '/products/FG', 'prod', { kind: 'spaceship' })).body.code, 'MFG_BAD_INPUT');
  const ch = ok(await M('POST', '/changes', 'mgr', { product: 'FG', kind: 'ECO', reason: 'Go live', patch: { lifecycle: 'active', weight_kg: 5 } }));
  assert.match(ch.no, /^ECO-HQ-\d{4}$/);
  assert.equal((await M('POST', '/changes', 'mgr', { product: 'FG', kind: 'ECO', reason: 'x', patch: { revision: 9 } })).body.code, 'MFG_BAD_INPUT', 'only whitelisted fields');
  assert.equal((await M('POST', `/changes/${ch.id}/approve`, 'mgr', {})).body.code, 'MFG_STATE', 'not submitted yet');
  ok(await M('POST', `/changes/${ch.id}/submit`, 'mgr', {}));
  assert.equal((await M('POST', `/changes/${ch.id}/approve`, 'mgr', {})).body.code, 'MFG_SELF_APPROVAL');
  assert.equal((await M('POST', `/changes/${ch.id}/approve`, 'prod', {})).status, 403);
  assert.equal((await M('POST', `/changes/${ch.id}/implement`, 'admin', {})).body.code, 'MFG_STATE', 'must be approved first');
  ok(await M('POST', `/changes/${ch.id}/approve`, 'admin', {}));
  const done = ok(await M('POST', `/changes/${ch.id}/implement`, 'admin', {})); assert.equal(done.status, 'implemented');
  const p = (await M('GET', '/products', 'prod')).body.find((x) => x.product_id === 'FG'); assert.equal(p.lifecycle, 'active'); assert.equal(p.revision, 2); assert.equal(+p.weight_kg, 5);
  assert.equal((await M('POST', '/products/FG', 'prod', { kind: 'finished' })).body.code, 'MFG_CHANGE_REQUIRED');
  const rej = ok(await M('POST', '/changes', 'prod', { product: 'FG2', kind: 'ECR', reason: 'try', patch: { dims: '1x1' } }));
  ok(await M('POST', `/changes/${rej.id}/submit`, 'prod', {}));
  assert.equal((await M('POST', `/changes/${rej.id}/reject`, 'mgr', {})).body.code, 'MFG_REASON_REQUIRED');
  assert.equal(ok(await M('POST', `/changes/${rej.id}/reject`, 'mgr', { comment: 'No need' })).status, 'rejected');
});

test('BOM: exact explosion with loss, scrap and yield; versions lock; maker is not checker', async () => {
  const c = ok(await M('POST', '/boms', 'prod', { product: 'FG', name: 'FG main' })); S.fgBom = c.bom; S.fgV1 = c.ver;
  assert.equal((await M('POST', `/boms/versions/${c.ver}/submit`, 'prod', {})).body.code, 'MFG_EMPTY');
  const saved = ok(await M('POST', `/boms/versions/${c.ver}/save`, 'prod', { head: { out_qty: 10, yield_pct: 80, scrap_pct: 5, labour: 40, overhead: 10 }, lines: [{ component: 'RM1', qty: 2, loss_pct: 10 }, { component: 'RM2', qty: 3 }] }));
  assert.equal(saved.lines.length, 2);
  assert.equal((await M('POST', `/boms/versions/${c.ver}/save`, 'wh', { lines: [] })).status, 403);
  assert.equal((await M('POST', `/boms/versions/${c.ver}/save`, 'prod', { lines: [{ component: 'RM1', qty: 1 }, { component: 'RM1', qty: 2 }] })).body.code, 'MFG_BAD_LINES', 'duplicate component');
  assert.equal((await M('POST', `/boms/versions/${c.ver}/save`, 'prod', { lines: [{ component: 'RM1', qty: 0 }] })).body.code, 'MFG_BAD_INPUT');
  assert.equal((await M('POST', `/boms/versions/${c.ver}/save`, 'prod', { lines: [{ component: 'GHOST', qty: 1 }] })).body.code, 'MFG_NO_PRODUCT');
  assert.equal((await M('POST', `/boms/versions/${c.ver}/save`, 'prod', { lines: [{ component: 'FG', qty: 1 }] })).body.code, 'MFG_CYCLE');
  assert.equal((await M('POST', `/boms/versions/${c.ver}/save`, 'prod', { head: { yield_pct: 150 }, lines: [{ component: 'RM1', qty: 1 }] })).body.code, 'MFG_BAD_INPUT');
  ok(await M('POST', `/boms/versions/${c.ver}/save`, 'prod', { head: { out_qty: 10, yield_pct: 80, scrap_pct: 5, labour: 40, overhead: 10 }, lines: [{ component: 'RM1', qty: 2, loss_pct: 10 }, { component: 'RM2', qty: 3 }] }));
  assert.equal((await M('GET', '/products/FG/explode?qty=10', 'prod')).body.code, 'MFG_NO_BOM', 'a draft is not usable');
  ok(await M('POST', `/boms/versions/${c.ver}/submit`, 'prod', {}));
  assert.equal((await M('POST', `/boms/versions/${c.ver}/save`, 'prod', { lines: [{ component: 'RM1', qty: 9 }] })).body.code, 'MFG_LOCKED', 'submitted is frozen');
  assert.equal((await M('POST', `/boms/versions/${c.ver}/approve`, 'prod', {})).status, 403);
  const sb = ok(await M('POST', '/boms', 'mgr', { product: 'SUB', name: 'Sub by mgr' })); ok(await M('POST', `/boms/versions/${sb.ver}/save`, 'mgr', { lines: [{ component: 'RM2', qty: 1 }] })); ok(await M('POST', `/boms/versions/${sb.ver}/submit`, 'mgr', {}));
  assert.equal((await M('POST', `/boms/versions/${sb.ver}/approve`, 'mgr', {})).body.code, 'MFG_SELF_APPROVAL');
  ok(await M('POST', `/boms/versions/${sb.ver}/approve`, 'admin', {}));
  assert.equal((await M('POST', `/boms/versions/${c.ver}/reject`, 'mgr', {})).body.code, 'MFG_REASON_REQUIRED');
  assert.equal(ok(await M('POST', `/boms/versions/${c.ver}/approve`, 'mgr', {})).ver.status, 'approved');
  // 1000 units: 2 x (1000/10) x 1.10 x 1.05 x (100/80) = 288.75 ; RM2 3 x 100 x 1.05 x 1.25 = 393.75
  const e = ok(await M('GET', '/products/FG/explode?qty=1000', 'prod'));
  const f = Object.fromEntries(e.flat.map((x) => [x.product, x.qty])); near(f.RM1, 288.75); near(f.RM2, 393.75);
  assert.equal((await M('GET', '/products/FG/explode?qty=0', 'prod')).status, 422);
  assert.equal((await M('GET', '/products/FG/explode?qty=5&date=banana', 'prod')).status, 422);
  // frozen at database level too: even a direct update is refused
  await assert.rejects(sql(`update mfg_bom_ver set out_qty = 99 where id = $1`, [c.ver]), /MFG_LOCKED/);
  await assert.rejects(sql(`delete from mfg_bom_line where ver_id = $1`, [c.ver]), /MFG_LOCKED/);
  await assert.rejects(sql(`delete from mfg_bom_ver where id = $1`, [c.ver]), /MFG_LOCKED/);
});

test('versions and effective dates; a new draft copies the approved one', async () => {
  const d = ok(await M('POST', `/boms/${S.fgBom}/draft`, 'prod')); S.fgV2 = d.ver; assert.equal(d.number, 2);
  assert.equal((await M('POST', `/boms/${S.fgBom}/draft`, 'prod')).body.code, 'MFG_OPEN_DRAFT');
  const cur = ok(await M('GET', `/boms/versions/${d.ver}`, 'prod')); assert.equal(cur.lines.length, 2, 'copied'); assert.equal(+cur.ver.out_qty, 10);
  ok(await M('POST', `/boms/versions/${d.ver}/save`, 'prod', { head: { eff_from: '2099-01-01' }, lines: [{ component: 'RM1', qty: 4 }, { component: 'RM3', qty: 1 }] }));
  ok(await M('POST', `/boms/versions/${d.ver}/submit`, 'prod', {})); ok(await M('POST', `/boms/versions/${d.ver}/approve`, 'mgr', {}));
  const v1 = ok(await M('GET', `/boms/versions/${S.fgV1}`, 'prod')); assert.equal(v1.ver.eff_to.slice(0, 10), '2098-12-31', 'old version ends the day before');
  const today = Object.fromEntries(ok(await M('GET', '/products/FG/explode?qty=10', 'prod')).flat.map((x) => [x.product, x.qty])); assert.ok(today.RM2 > 0 && !today.RM3, 'today uses version 1');
  const later = Object.fromEntries(ok(await M('GET', '/products/FG/explode?qty=10&date=2099-06-01', 'prod')).flat.map((x) => [x.product, x.qty])); near(later.RM1, 4 * 1.05 * 1.25);
  assert.ok(later.RM3 > 0 && !later.RM2, 'version 2 applies from 2099');
  const cmp = ok(await M('GET', `/boms/compare?a=${S.fgV1}&b=${d.ver}`, 'prod'));
  assert.deepEqual(cmp.added.map((x) => x.component), ['RM3']); assert.deepEqual(cmp.removed.map((x) => x.component), ['RM2']); assert.equal(cmp.changed[0].component, 'RM1');
  assert.equal((await M('GET', `/boms/compare?a=${S.fgV1}&b=nope`, 'prod')).status, 404);
  const wu = ok(await M('GET', '/products/RM1/where-used', 'prod')); assert.ok(wu.some((x) => x.parent === 'FG'));
});

test('multi-level, phantom, alternatives, cycles', async () => {
  await bom('PH', 'Phantom kit', { out_qty: 1 }, [{ component: 'RM3', qty: 4 }], [], { phantom: true });
  const g = await bom('FG2', 'FG2', { out_qty: 1 }, [{ component: 'RM1', qty: 2 }, { component: 'PH', qty: 3 }, { component: 'SUB', qty: 2 }, { component: 'RM2', qty: 1, alt_group: 'G', alt_priority: 1 }, { component: 'RM4', qty: 1, alt_group: 'G', alt_priority: 2 }]);
  const e = ok(await M('GET', '/products/FG2/explode?qty=10', 'prod')); const f = Object.fromEntries(e.flat.map((x) => [x.product, x.qty]));
  near(f.RM1, 20); near(f.RM3, 120); near(f.RM2, 30);
  assert.ok(!('RM4' in f), 'the substitute is listed but not required'); assert.ok(e.tree.some((x) => x.product === 'RM4' && x.primary === false));
  assert.ok(e.tree.some((x) => x.product === 'PH' && x.phantom === true && x.level === 1) && e.tree.some((x) => x.product === 'RM3' && x.level === 2));
  assert.equal(e.tree.find((x) => x.product === 'SUB').expandable, true);
  // cycle: A needs B, then B needs A is refused
  await bom('A', 'A', { out_qty: 1 }, [{ component: 'B', qty: 1 }]);
  const b = ok(await M('POST', '/boms', 'prod', { product: 'B', name: 'B' }));
  const r = await M('POST', `/boms/versions/${b.ver}/save`, 'prod', { lines: [{ component: 'A', qty: 1 }] }); assert.equal(r.body.code, 'MFG_CYCLE', JSON.stringify(r.body));
});

test('cost roll-up and routing time', async () => {
  const wc = S.wc;
  const r = ok(await M('POST', '/routings', 'prod', { product: 'FG', name: 'FG route' })); S.rt = r;
  assert.equal((await M('POST', `/routings/versions/${r.ver}/submit`, 'prod', {})).body.code, 'MFG_EMPTY');
  assert.equal((await M('POST', `/routings/versions/${r.ver}/save`, 'prod', { ops: [{ name: 'x', workcentre_id: 'nope' }] })).status, 404);
  assert.equal((await M('POST', `/routings/versions/${r.ver}/save`, 'prod', { ops: [{ seq: 10, name: 'a', workcentre_id: wc }, { seq: 10, name: 'b', workcentre_id: wc }] })).body.code, 'MFG_BAD_LINES');
  assert.equal((await M('POST', `/routings/versions/${r.ver}/save`, 'prod', { ops: [{ name: 'a', workcentre_id: wc, run_min: -1 }] })).body.code, 'MFG_BAD_INPUT');
  ok(await M('POST', `/routings/versions/${r.ver}/save`, 'prod', { ops: [{ seq: 10, name: 'Press', workcentre_id: wc, setup_min: 30, run_min: 2, wait_min: 10, transfer_min: 5, inspection: true, tooling: 'Die 7' }, { seq: 20, name: 'Pack', workcentre_id: S.wc2, run_min: 1, alt_workcentre_id: wc }] }));
  ok(await M('POST', `/routings/versions/${r.ver}/submit`, 'prod', {}));
  assert.equal((await M('POST', `/routings/versions/${r.ver}/approve`, 'prod', {})).status, 403);
  ok(await M('POST', `/routings/versions/${r.ver}/approve`, 'mgr', {}));
  assert.equal((await M('POST', `/routings/versions/${r.ver}/save`, 'prod', { ops: [] })).body.code, 'MFG_LOCKED');
  await assert.rejects(sql(`update mfg_op set run_min = 0 where ver_id = $1`, [r.ver]), /MFG_LOCKED/);
  // Press: (30 + 2x100) / 0.8 = 287.5 min at 60/h = 287.5 ; Pack: 100 min at 30/h = 50
  const c = ok(await M('GET', '/products/FG/routing-calc?qty=100', 'prod'));
  near(c.ops[0].work_min, 287.5); near(c.ops[0].cost, 287.5); near(c.ops[1].work_min, 100); near(c.ops[1].cost, 50); near(c.cost, 337.5); near(c.queue_min, 15); near(c.lead_min, 402.5);
  assert.equal((await M('GET', '/products/FG2/routing-calc?qty=1', 'prod')).body.code, 'MFG_NO_ROUTING');
  // FG v1: out 10, yield 80, scrap 5, labour 40, overhead 10. For 1000: RM1 288.75 x5 + RM2 393.75 x2 + labour 4000 + overhead 1000 + routing
  const k = ok(await M('GET', '/products/FG/cost?qty=1000&date=' + TODAY, 'prod'));
  near(k.materials, 288.75 * 5 + 393.75 * 2); near(k.labour, 4000); near(k.overhead, 1000);
  const rt = ok(await M('GET', '/products/FG/routing-calc?qty=1000&date=' + TODAY, 'prod')).cost; near(k.routing, rt); near(k.total, k.materials + 5000 + rt); near(k.unit, k.total / 1000);
  assert.deepEqual(k.no_cost_recorded, [], 'every material has a cost');
  const k2 = ok(await M('GET', '/products/FG2/cost?qty=1', 'prod')); assert.deepEqual(k2.no_cost_recorded, [], 'SUB leaf RM2 has cost');
});

test('import of the earlier simple BOMs: version 1, idempotent, bad ones reported', async () => {
  await rec('boms', 'OLD1', { no: 'BOM-0001', p: 'SUB', qty: 5, comps: [{ p: 'RM3', q: 2 }, { p: 'RM4', q: 1 }], labour: 3, overhead: 1, active: true });
  await rec('boms', 'OLD2', { no: 'BOM-0002', p: 'GHOST', qty: 1, comps: [{ p: 'RM3', q: 1 }] });
  await rec('boms', 'OLD3', { no: 'BOM-0003', p: 'FG2', qty: 0, comps: [{ p: 'RM3', q: 1 }] });
  const before = (await sql(`select data from records where coll='boms' order by id`)).rows;
  const r = ok(await M('POST', '/boms/import', 'mgr')); assert.equal(r.imported, 1); assert.equal(r.skipped.length, 2);
  assert.equal(ok(await M('POST', '/boms/import', 'mgr')).imported, 0, 'second run adds nothing');
  assert.deepEqual((await sql(`select data from records where coll='boms' order by id`)).rows, before, 'old records untouched');
  assert.equal((await M('POST', '/boms/import', 'prod')).status, 403);
  const row = (await sql(`select v.status, v.imported, v.out_qty::float8 q from mfg_bom b join mfg_bom_ver v on v.bom_id=b.id where b.legacy_id='OLD1'`)).rows[0];
  assert.deepEqual(row, { status: 'approved', imported: true, q: 5 });
  assert.equal((await M('GET', '/products/SUB/explode?qty=10&date=' + TODAY, 'prod')).status, 200);
});

test('idempotency, failure audit and database lockdown', async () => {
  const a = ok(await M('POST', '/boms', 'prod', { product: 'RM4', name: 'Idem' }, 'idem-1')); const b = ok(await M('POST', '/boms', 'prod', { product: 'RM4', name: 'Idem' }, 'idem-1'));
  assert.deepEqual(a, b); assert.equal((await sql(`select count(*)::int n from mfg_bom where name='Idem'`)).rows[0].n, 1);
  assert.equal((await M('POST', '/boms', 'prod', { product: 'RM4', name: 'Different' }, 'idem-1')).body.code, 'MFG_STATE');
  assert.equal((await M('POST', '/boms', 'prod', { product: 'GHOST', name: 'x' })).status, 404);
  const fails = (await sql(`select count(*)::int n from mfg_audit where ok = false`)).rows[0].n; assert.ok(fails >= 5, 'refused actions are audited');
  assert.ok((await M('GET', '/audit', 'mgr')).body.length > 20); assert.equal((await M('GET', '/audit', 'prod')).status, 403);
  await assert.rejects(sql(`delete from mfg_audit`), /MFG_LOCKED/); await assert.rejects(sql(`update mfg_audit set ok = true`), /MFG_LOCKED/);
  for (const role of ['anon', 'authenticated']) {
    const c = await pool.connect();
    try { await c.query('set role ' + role);
      for (const t of ['mfg_bom', 'mfg_bom_ver', 'mfg_audit', 'mfg_product', 'mfg_change']) await assert.rejects(c.query('select * from ' + t), /permission denied/, role + ' ' + t);
      await assert.rejects(c.query(`select mfg_import_legacy('x','admin','B1')`), /permission denied/, role + ' function');
    } finally { await c.query('reset role'); c.release(); }
  }
  assert.equal((await sql(`select count(*)::int n from mfg_audit where action = 'bom.approve'`)).rows[0].n >= 3, true);
  assert.equal((await sql(`select count(*)::int n from pg_proc where proname like 'mfg\\_%' and has_function_privilege('anon', oid, 'execute')`)).rows[0].n, 0);
});
test('every mfg function pins its search_path and none is open to browsers', async () => {
  const r = await sql(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'mfg\\_%' and not exists (select 1 from unnest(coalesce(p.proconfig,'{}')) c where c like 'search_path=%')`);
  assert.deepEqual(r.rows, []);
  const t = await sql(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relname like 'mfg\\_%' and c.relkind='r' and not c.relrowsecurity`);
  assert.deepEqual(t.rows, [], 'row level security is on for every mfg table');
});
test.after(async () => { srv.close(); await pool.end(); });
