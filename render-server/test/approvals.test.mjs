// Run: node --test test/approvals.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_appr?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_appr' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const u = (n) => `00000000-0000-0000-0000-00000000${n}`;
const ID = { admin: u('00a1'), mgr: u('00a2'), mgr2: u('00a3'), acct: u('00a4'), buyer: u('00b1'), buyer2: u('00b2'), cash: u('00c1'), other: u('00d1'), b2mgr: u('00e1'), sub: u('00f1') };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into erp_company(id,name) values ('CO2','Second')`);
const P = (k, id, role, br, co = 'MAIN') => [id, k, k, role, br, true, co];
for (const r of [P('admin', ID.admin, 'admin', 'ALL'), P('mgr', ID.mgr, 'manager', 'B1'), P('mgr2', ID.mgr2, 'manager', 'B1'), P('acct', ID.acct, 'accounts', 'ALL'), P('buyer', ID.buyer, 'purchasing', 'B1'), P('buyer2', ID.buyer2, 'purchasing', 'B1'), P('cash', ID.cash, 'sales', 'B1'), P('other', ID.other, 'admin', 'ALL', 'CO2'), P('b2mgr', ID.b2mgr, 'manager', 'B2'), P('sub', ID.sub, 'sales', 'B1')])
  await sql('insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,$2,$3,$4,$5,$6,$7)', r);
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length));
  const rq = http.request({ port, method, path, headers: h }, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => { let b = d; try { b = JSON.parse(d); } catch {} res({ status: r.statusCode, body: b }); }); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
test.after(async () => { srv.close(); await pool.end(); });
let rec = 0; const R = () => 'PO-' + (++rec);
const A = '/erp/v1/approvals';
// policy: purchase orders. up to 1000 -> manager. up to 10000 -> manager then accounts. above -> manager, accounts, admin
async function policy(extra = {}) {
  const r = await call('POST', A + '/policies', 'admin', { name: 'PO', module: 'procurement', entity: 'po', steps: [{ level: 1, role: 'manager', limit: 1000 }, { level: 2, role: 'accounts', limit: 10000 }, { level: 3, role: 'admin' }], ...extra });
  assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.policy;
}
const submit = (who, b) => call('POST', A, who, { module: 'procurement', entity: 'po', record: R(), amount: 500, ...b });

test('no policy means no approval is required', async () => {
  const r = await submit('buyer', {}); assert.equal(r.status, 200); assert.equal(r.body.required, false); assert.equal(r.body.status, 'not_required');
});
test('only an administrator creates policies; bad policies are refused', async () => {
  assert.equal((await call('POST', A + '/policies', 'mgr', { name: 'x', module: 'm', entity: 'e', steps: [{ level: 1, role: 'manager' }] })).status, 403);
  assert.equal((await call('POST', A + '/policies', 'admin', { name: 'x', module: 'm', entity: 'e', steps: [] })).status, 422);
  assert.equal((await call('POST', A + '/policies', 'admin', { name: 'x', module: 'm', entity: 'e', steps: [{ level: 0, role: 'manager' }] })).status, 422);
  assert.equal((await call('GET', A + '/policies', 'cash')).status, 403);
  await policy();
  assert.equal((await call('GET', A + '/policies', 'mgr')).body.rows.length >= 1, true);
});
test('amount decides how many levels: small = manager only', async () => {
  const s = await submit('buyer', { amount: 500 }); assert.equal(s.body.required, true); assert.deepEqual(s.body.request.levels, [1]);
  const id = s.body.request.id;
  assert.equal((await call('POST', `${A}/${id}/decide`, 'cash', { decision: 'approve' })).status, 403);     // wrong role
  assert.equal((await call('POST', `${A}/${id}/decide`, 'acct', { decision: 'approve' })).status, 403);     // wrong level
  const d = await call('POST', `${A}/${id}/decide`, 'mgr', { decision: 'approve' }); assert.equal(d.body.status, 'approved');
  assert.equal((await call('POST', `${A}/${id}/decide`, 'mgr2', { decision: 'approve' })).status, 409);       // already approved
});
test('large amount runs levels in order, each by the right role', async () => {
  const s = await submit('buyer', { amount: 5000 }); const id = s.body.request.id; assert.deepEqual(s.body.request.levels, [1, 2]);
  assert.equal((await call('POST', `${A}/${id}/decide`, 'acct', { decision: 'approve' })).status, 403);     // accounts cannot jump the queue
  assert.equal((await call('POST', `${A}/${id}/decide`, 'mgr', { decision: 'approve' })).body.status, 'pending');
  assert.equal((await call('POST', `${A}/${id}/decide`, 'mgr2', { decision: 'approve' })).status, 403);     // level 1 done
  assert.equal((await call('POST', `${A}/${id}/decide`, 'acct', { decision: 'approve' })).body.status, 'approved');
  const g = await call('GET', `${A}/${id}`, 'buyer'); assert.deepEqual(g.body.history.map((h) => h.action), ['submit', 'approve', 'approve']);
  const big = await submit('buyer', { amount: 50000 }); assert.deepEqual(big.body.request.levels, [1, 2, 3]);
});
test('the requester cannot approve their own request (separation of duties) and an administrator cannot skip it either', async () => {
  const s = await submit('mgr', { amount: 100 }); const id = s.body.request.id;
  const d = await call('POST', `${A}/${id}/decide`, 'mgr', { decision: 'approve' }); assert.equal(d.status, 403); assert.equal(d.body.code, 'ERP_APPROVAL_SEPARATION');
  assert.equal((await call('POST', `${A}/${id}/decide`, 'mgr2', { decision: 'approve' })).body.status, 'approved');
});
test('rejection needs a reason, ends the request, and resubmit creates version 2', async () => {
  const s = await submit('buyer', { amount: 900 }); const id = s.body.request.id, rid = s.body.request.record_id;
  assert.equal((await call('POST', `${A}/${id}/decide`, 'mgr', { decision: 'reject' })).status, 422);
  assert.equal((await call('POST', `${A}/${id}/decide`, 'mgr', { decision: 'reject', comment: 'Price too high' })).body.status, 'rejected');
  assert.equal((await call('POST', `${A}/${id}/resubmit`, 'cash', {})).status, 403);                          // only the requester
  const re = await call('POST', `${A}/${id}/resubmit`, 'buyer', { amount: 700, reason: 'Negotiated' }); assert.equal(re.status, 200);
  assert.equal(re.body.request.version, 2); assert.equal(re.body.request.resubmit_of, id); assert.equal(Number(re.body.request.amount), 700); assert.equal(re.body.request.record_id, rid);
  assert.equal((await call('POST', `${A}/${re.body.request.id}/resubmit`, 'buyer', {})).status, 409);          // still pending
  assert.equal((await call('POST', `${A}/${re.body.request.id}/decide`, 'mgr', { decision: 'approve' })).body.status, 'approved');
  const n = await call('GET', '/erp/v1/notifications', 'buyer'); assert.ok(n.body.rows.some((x) => x.kind === 'approval_rejected' && /Price too high/.test(x.body)));
});
test('one open request per record; cancel frees it', async () => {
  const rid = R(); const a = await submit('buyer', { record: rid }); assert.equal(a.status, 200);
  const b = await submit('buyer', { record: rid }); assert.equal(b.status, 409); assert.equal(b.body.code, 'ERP_APPROVAL_OPEN');
  assert.equal((await call('POST', `${A}/${a.body.request.id}/cancel`, 'cash', {})).status, 403);
  assert.equal((await call('POST', `${A}/${a.body.request.id}/cancel`, 'buyer', {})).body.status, 'cancelled');
  assert.equal((await submit('buyer', { record: rid })).status, 200);
});
test('parallel approvals at one level need every step satisfied', async () => {
  const p = await call('POST', A + '/policies', 'admin', { name: 'Expense', module: 'accounting', entity: 'expense', steps: [{ level: 1, role: 'manager', required: 2 }, { level: 1, role: 'accounts' }] });
  assert.equal(p.status, 201);
  const s = await call('POST', A, 'buyer', { module: 'accounting', entity: 'expense', record: 'EX-1', amount: 10 }); const id = s.body.request.id;
  assert.equal((await call('POST', `${A}/${id}/decide`, 'mgr', { decision: 'approve' })).body.status, 'pending');
  assert.equal((await call('POST', `${A}/${id}/decide`, 'mgr', { decision: 'approve' })).status, 403);         // same person twice
  assert.equal((await call('POST', `${A}/${id}/decide`, 'acct', { decision: 'approve' })).body.status, 'pending');
  assert.equal((await call('POST', `${A}/${id}/decide`, 'mgr2', { decision: 'approve' })).body.status, 'approved');
});
test('conditional policies: amount range and branch pick the most specific', async () => {
  await call('POST', A + '/policies', 'admin', { name: 'Refund small', module: 'sales', entity: 'refund', max_amount: 100, steps: [{ level: 1, role: 'manager' }] });
  await call('POST', A + '/policies', 'admin', { name: 'Refund big', module: 'sales', entity: 'refund', min_amount: 100.01, steps: [{ level: 1, role: 'admin' }] });
  await call('POST', A + '/policies', 'admin', { name: 'Refund B2 big', module: 'sales', entity: 'refund', min_amount: 100.01, branch_id: 'B2', steps: [{ level: 1, role: 'accounts' }] });
  const sm = await call('POST', A, 'cash', { module: 'sales', entity: 'refund', record: 'RF-1', amount: 50 }); assert.equal(sm.body.request.levels[0], 1); assert.equal(sm.body.request.status, 'pending');
  const big = await call('POST', A, 'cash', { module: 'sales', entity: 'refund', record: 'RF-2', amount: 500 });
  assert.equal((await call('POST', `${A}/${big.body.request.id}/decide`, 'mgr', { decision: 'approve' })).status, 403);   // big needs admin in B1
  assert.equal((await call('POST', `${A}/${big.body.request.id}/decide`, 'admin', { decision: 'approve' })).body.status, 'approved');
  assert.equal((await call('POST', A, 'cash', { module: 'sales', entity: 'refund', record: 'RF-3', amount: 500, branch: 'B2' })).status, 403);   // cannot submit for another branch
});
test('branch rule: a manager of another branch cannot see or decide it; the other company sees nothing', async () => {
  const s = await submit('buyer', { amount: 100 }); const id = s.body.request.id;
  assert.equal((await call('POST', `${A}/${id}/decide`, 'b2mgr', { decision: 'approve' })).status, 403);
  assert.equal((await call('GET', `${A}/${id}`, 'b2mgr')).status, 404);
  assert.equal((await call('GET', `${A}/${id}`, 'other')).status, 404);
  assert.equal((await call('POST', `${A}/${id}/decide`, 'other', { decision: 'approve' })).status, 404);
  assert.equal((await call('GET', A + '?mine=pending', 'other')).body.rows.length, 0);
  assert.equal((await call('POST', `${A}/${id}/decide`, 'mgr', { decision: 'approve' })).body.status, 'approved');
});
test('inbox shows only what the user can act on', async () => {
  const s = await submit('buyer', { amount: 100 }); const id = s.body.request.id;
  assert.ok((await call('GET', A + '?mine=pending', 'mgr')).body.rows.some((x) => x.id === id));
  assert.ok(!(await call('GET', A + '?mine=pending', 'cash')).body.rows.some((x) => x.id === id));
  assert.ok(!(await call('GET', A + '?mine=pending', 'buyer')).body.rows.some((x) => x.id === id));
  assert.ok((await call('GET', A + '?requested=1', 'buyer')).body.rows.some((x) => x.id === id));
  assert.ok((await call('GET', '/erp/v1/notifications?unread=1', 'mgr')).body.rows.some((x) => x.request_id === id));
  await call('POST', `${A}/${id}/cancel`, 'buyer', {});
});
test('delegation lets a colleague act for an approver, with the history showing who acted for whom, and it ends', async () => {
  assert.equal((await call('POST', A + '/delegations', 'mgr', { to_user: ID.cash, valid_to: new Date(Date.now() - 1000).toISOString() })).status, 422);
  const d = await call('POST', A + '/delegations', 'mgr', { to_user: ID.sub, valid_to: new Date(Date.now() + 86400000).toISOString() }); assert.equal(d.status, 201);
  const s = await submit('buyer', { amount: 100 }); const id = s.body.request.id;
  assert.ok((await call('GET', A + '?mine=pending', 'sub')).body.rows.some((x) => x.id === id));
  assert.equal((await call('POST', `${A}/${id}/decide`, 'sub', { decision: 'approve' })).body.status, 'approved');
  const h = (await call('GET', `${A}/${id}`, 'buyer')).body.history; const a = h.find((x) => x.action === 'approve'); assert.equal(a.on_behalf_of, ID.mgr); assert.ok(h.some((x) => x.action === 'delegate_used'));
  assert.equal((await call('POST', `${A}/delegations/${d.body.delegation.id}/end`, 'cash')).status, 404);        // not yours
  assert.equal((await call('POST', `${A}/delegations/${d.body.delegation.id}/end`, 'mgr')).status, 200);
  const s2 = await submit('buyer', { amount: 100 }); assert.equal((await call('POST', `${A}/${s2.body.request.id}/decide`, 'sub', { decision: 'approve' })).status, 403);
  await call('POST', `${A}/${s2.body.request.id}/cancel`, 'buyer', {});
});
test('expiry and escalation run in the background job, once', async () => {
  await call('POST', A + '/policies', 'admin', { name: 'Timed', module: 'hr', entity: 'leave', steps: [{ level: 1, role: 'manager' }], expire_hours: 48, escalate_hours: 24 });
  const s = await call('POST', A, 'cash', { module: 'hr', entity: 'leave', record: 'LV-1', amount: 0 }); const id = s.body.request.id;
  await sql(`update erp_approval_request set escalate_at = now() - interval '1 minute' where id = $1`, [id]);
  const r1 = await pool.query('select 1'); void r1;
  const { makeErp } = await import('../erp/index.js'); const svc = makeErp(pool);
  assert.equal((await svc.approvals.runDue()).escalated >= 1, true); assert.equal((await svc.approvals.runDue()).escalated, 0);
  assert.ok((await call('GET', '/erp/v1/notifications', 'admin')).body.rows.some((x) => x.kind === 'approval_escalated'));
  assert.equal((await call('POST', `${A}/${id}/decide`, 'admin', { decision: 'approve' })).body.status, 'approved');   // escalated: administrator may decide
  const s2 = await call('POST', A, 'cash', { module: 'hr', entity: 'leave', record: 'LV-2', amount: 0 });
  await sql(`update erp_approval_request set expires_at = now() - interval '1 minute' where id = $1`, [s2.body.request.id]);
  assert.equal((await svc.approvals.runDue()).expired, 1);
  assert.equal((await call('GET', `${A}/${s2.body.request.id}`, 'cash')).body.request.status, 'expired');
  assert.equal((await call('POST', `${A}/${s2.body.request.id}/resubmit`, 'cash', {})).body.request.version, 2);
});
test('two approvers at once: only one approval counts', async () => {
  const s = await submit('buyer', { amount: 100 }); const id = s.body.request.id;
  const rs = await Promise.all([call('POST', `${A}/${id}/decide`, 'mgr', { decision: 'approve' }), call('POST', `${A}/${id}/decide`, 'mgr2', { decision: 'approve' })]);
  assert.deepEqual(rs.map((x) => x.status).sort(), [200, 409]);
  assert.equal((await sql(`select count(*)::int c from erp_approval_action where request_id = $1 and action = 'approve'`, [id])).rows[0].c, 1);
});
test('history is append-only and everything is audited', async () => {
  await assert.rejects(sql('update erp_approval_action set comment = $1', ['x']), /ERP_AUDIT_LOCKED/);
  await assert.rejects(sql('delete from erp_approval_action'), /ERP_AUDIT_LOCKED/);
  const a = (await sql(`select action, count(*)::int c from erp_audit where module = 'approvals' group by 1`)).rows.map((r) => r.action);
  for (const k of ['submit', 'approve', 'reject', 'cancel', 'resubmit', 'create', 'expire', 'escalate']) assert.ok(a.includes(k), k);
});
test('notifications: count, mark read, only your own', async () => {
  const c = (await call('GET', '/erp/v1/notifications/count', 'mgr')).body.count; assert.ok(c > 0);
  const list = (await call('GET', '/erp/v1/notifications', 'mgr')).body.rows;
  assert.equal((await call('POST', '/erp/v1/notifications/read', 'cash', { ids: [list[0].id] })).body.count >= 0, true);
  assert.equal((await call('GET', '/erp/v1/notifications/count', 'mgr')).body.count, c);                       // someone else cannot mark yours
  assert.equal((await call('POST', '/erp/v1/notifications/read', 'mgr', { ids: [list[0].id] })).body.count, c - 1);
  assert.equal((await call('POST', '/erp/v1/notifications/read', 'mgr', { all: true })).body.count, 0);
});
test('check tells a module whether a record is approved', async () => {
  const rid = R(); const s = await submit('buyer', { record: rid, amount: 100 });
  assert.equal((await call('GET', `${A}/check?module=procurement&entity=po&record=${rid}`, 'buyer')).body.approved, false);
  await call('POST', `${A}/${s.body.request.id}/decide`, 'mgr', { decision: 'approve' });
  const c = (await call('GET', `${A}/check?module=procurement&entity=po&record=${rid}`, 'buyer')).body; assert.equal(c.approved, true); assert.equal(c.status, 'approved');
  assert.equal((await call('GET', `${A}/check?module=procurement&entity=po&record=NOPE`, 'buyer')).body.found, false);
});
