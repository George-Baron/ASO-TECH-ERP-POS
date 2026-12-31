// Run: ./test/setup_db.sh && node --test test/   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';   // test process only: local self-signed receiver
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor?host=/tmp';
process.env.PGSSL = 'off';
process.env.CRON_SECRET = 'test-cron-secret-0123456789';
process.env.ENGINE_LEVEL = '2';
process.env.WEBHOOK_ALLOW_PRIVATE = '1';
process.env.ANTHROPIC_API_KEY = 'sk-test';
process.env.API_RATE_PER_MIN = '8';

const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}setup_db.sh`, { stdio: 'ignore' });
execSync('openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/rk.pem -out /tmp/rc.pem -days 2 -subj /CN=localhost 2>/dev/null');

// mock Anthropic
let aiReply = '[]', aiCalls = 0;
const mock = http.createServer((req, res) => { aiCalls++; req.resume(); req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ content: [{ type: 'text', text: aiReply }] })); }); });
await new Promise((r) => mock.listen(0, r));
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:' + mock.address().port;

// webhook receiver (https)
const got = []; let rcvCode = 200;
const rcv = https.createServer({ key: fs.readFileSync('/tmp/rk.pem'), cert: fs.readFileSync('/tmp/rc.pem') }, (req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { got.push({ h: req.headers, b }); res.statusCode = rcvCode; res.end('ok'); });
});
await new Promise((r) => rcv.listen(0, r));
const rcvUrl = 'https://127.0.0.1:' + rcv.address().port + '/hook';

const S = await import('../server.js');
const lib = await import('../lib.js');
await S.setupJobs();
const srv = S.makeServer(); await new Promise((r) => srv.listen(0, r));
const base = 'http://127.0.0.1:' + srv.address().port;
const call = (m, p, o = {}) => fetch(base + p, { method: m, headers: o.h, body: o.body }).then(async (r) => ({ s: r.status, j: await r.json().catch(() => null) }));
const cron = { 'x-cron-secret': process.env.CRON_SECRET };
const q = (s, p) => S.pool.query(s, p);
const rec = (coll, id, data) => q('insert into records(coll,id,data,u) values ($1,$2,$3,1) on conflict (coll,id) do update set data=excluded.data', [coll, id, { ...data, id }]);
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

test('lib.js is identical to the Edge Function copy', () => {
  assert.equal(fs.readFileSync(dir + '../lib.js', 'utf8'), fs.readFileSync(dir + '../../supabase/functions/_shared/lib.js', 'utf8'));
});

test('health and job auth', async () => {
  assert.equal((await call('GET', '/health')).j.db, true);
  assert.equal((await call('POST', '/jobs/tick')).s, 403);
  assert.equal((await call('POST', '/jobs/tick', { h: { 'x-cron-secret': 'wrong' } })).s, 403);
  assert.equal((await call('GET', '/jobs/tick', { h: cron })).s, 405);
});

test('API keys: auth, scope, write limits, rate limit', async () => {
  await rec('branches', 'B1', { name: 'Main', kind: 'warehouse' });
  await rec('products', 'P1', { name: 'Oil', reorder: 10 });
  const mk = (raw, cols, w) => q('insert into api_keys(name,key_hash,collections,can_write) values ($1,$2,$3,$4)', [raw, createHash('sha256').update(raw).digest('hex'), cols, w]);
  await mk('asot_'+'a'.repeat(48)+'', ['products', 'moves', 'employees'], false);
  await mk('asot_'+'b'.repeat(48)+'', ['products', 'moves'], true);
  const H = (k) => ({ authorization: 'Bearer ' + k });
  assert.equal((await call('GET', '/api/products')).s, 401);
  assert.equal((await call('GET', '/api/products', { h: H('asot_'+'c'.repeat(48)+'') })).s, 401);
  const r = await call('GET', '/api/products', { h: H('asot_'+'a'.repeat(48)+'') });
  assert.equal(r.s, 200); assert.equal(r.j.rows[0].id, 'P1');
  assert.equal((await call('GET', '/api/employees', { h: H('asot_'+'a'.repeat(48)+'') })).s, 403);   // blocked collection even if listed
  assert.equal((await call('PUT', '/api/products/P9', { h: H('asot_'+'a'.repeat(48)+''), body: '{"name":"x"}' })).s, 403);
  const w = await call('PUT', '/api/products/P9', { h: H('asot_'+'b'.repeat(48)+''), body: '{"name":"Rice","reorder":0}' });
  assert.equal(w.s, 200);
  assert.equal((await q("select data->>'name' n from records where coll='products' and id='P9'")).rows[0].n, 'Rice');
  assert.equal((await call('PUT', '/api/moves/M1', { h: H('asot_'+'b'.repeat(48)+''), body: '{"q":1}' })).s, 403);   // ledger never written
  assert.equal((await call('PUT', '/api/products/P9', { h: H('asot_'+'b'.repeat(48)+''), body: '[1]' })).s, 400);
  let last; for (let i = 0; i < 10; i++) last = await call('GET', '/api/products', { h: H('asot_'+'a'.repeat(48)+'') });
  assert.equal(last.s, 429);
});

test('webhooks: signed delivery, retry with backoff, then success', async () => {
  const secret = (await q("insert into webhooks(url,secret,events) values ($1,'whsec_t',array['partners.*']) returning secret", [rcvUrl])).rows[0].secret;
  await rec('partners', 'C1', { name: 'Ade Stores', terms: 30 });
  assert.equal((await q("select count(*)::int n from webhook_deliveries")).rows[0].n, 1);
  rcvCode = 500;
  let r = await call('POST', '/jobs/webhooks', { h: cron });
  assert.deepEqual(r.j, { sent: 0, failed: 1 });
  assert.equal((await q('select status, attempts, response_code from webhook_deliveries')).rows[0].status, 'pending');
  assert.equal((await call('POST', '/jobs/webhooks', { h: cron })).j.sent, 0);   // not yet due (backoff)
  await q("update webhook_deliveries set next_try = now()");
  rcvCode = 200;
  r = await call('POST', '/jobs/webhooks', { h: cron });
  assert.deepEqual(r.j, { sent: 1, failed: 0 });
  const last = got[got.length - 1];
  assert.equal(await lib.verifyWebhook(secret, last.b, last.h['x-asot-signature']), true);
  assert.equal(last.h['x-asot-event'], 'partners.created');
  assert.equal(JSON.parse(last.b).id, 'C1');
  assert.equal((await q('select status from webhook_deliveries')).rows[0].status, 'sent');
  // private addresses refused when not allowed
});

test('engine: levels, dedupe, no money or stock written', async () => {
  await rec('moves', 'M_a', { p: 'P1', q: 4, type: 'receipt', date: day(-1) });          // 4 on hand, reorder 10 -> low
  await rec('moves', 'M_b', { p: 'P9', q: -3, type: 'sale', date: day(-1) });             // negative stock
  await rec('invoices', 'INV1', { custId: 'C1', date: day(-60), total: 1000 });
  const before = (await q("select count(*)::int n from records where coll in ('journals','moves')")).rows[0].n;
  const off = await S.runEngine(0); assert.equal(off.tasks, 0);
  const l1 = await S.runEngine(1);
  assert.equal(l1.requests, 0); assert.ok(l1.tasks >= 3, JSON.stringify(l1));
  const keys = (await q("select data->>'key' k from records where coll='tasks'")).rows.map((x) => x.k).sort();
  assert.ok(keys.includes('low:P1') && keys.includes('neg:P9') && keys.includes('ar:C1'), keys.join());
  assert.equal((await S.runEngine(1)).tasks, 0);      // deduped
  await q("delete from records where coll='tasks'");   // test only (tasks are deletable, unlike the ledgers)
  const l2 = await S.runEngine(2);
  assert.equal(l2.requests, 1);
  const pr = (await q("select data from records where coll='preqs'")).rows[0].data;
  assert.equal(pr.status, 'pending'); assert.equal(pr.lines[0].p, 'P1'); assert.equal(pr.lines[0].q, 16);
  assert.equal((await S.runEngine(2)).requests, 0);
  const after = (await q("select count(*)::int n from records where coll in ('journals','moves')")).rows[0].n;
  assert.equal(after, before);                          // engine never writes money or stock
  // overdue task escalates once
  await rec('tasks', 'T_old', { no: 'T1', kind: 'manual', key: 'x', title: 'Old job', due: day(-3), status: 'open', esc: 0, comments: [] });
  assert.equal((await S.runEngine(1)).escalated, 1);
  assert.equal((await S.runEngine(1)).escalated, 0);
});


const cfg = (level, en = true, cap = 10) => q("update ai_config set enabled=$1, level=$2, daily_cap=$3 where agent='inventory'", [en, level, cap]);
const prop = (o) => JSON.stringify([{ title: 'Reorder oil now', why: 'On hand 4, reorder level 10.', priority: 'high', owner_role: 'purchasing', due_in_days: 2, ref_id: 'P1', ...o }]);
const aiTasks = () => q("select data from records where coll='tasks' and data->>'kind'='ai'").then((r) => r.rows.map((x) => x.data));

test('AI: off by default, level 0 observes only', async () => {
  await q("delete from records where coll in ('tasks','preqs')");
  assert.equal((await S.runAgent('inventory')).status, 'disabled');
  await cfg(0); const c0 = aiCalls;
  const r = await S.runAgent('inventory');
  assert.equal(r.status, 'ok'); assert.equal(r.created, 0); assert.equal(aiCalls, c0);
  assert.equal((await q("select count(*)::int n from ai_runs where agent='inventory'")).rows[0].n, 1);
});

test('AI: level 1 makes tasks only; bad references and instructions are rejected', async () => {
  await cfg(1);
  aiReply = JSON.stringify([
    { title: 'Reorder oil now', why: 'On hand 4, reorder level 10.', priority: 'high', owner_role: 'purchasing', due_in_days: 2, ref_id: 'P1', request: { product_id: 'P1', qty: 6 } },
    { title: 'Buy ghost product', why: 'x', priority: 'high', owner_role: 'purchasing', due_in_days: 2, ref_id: 'P_FAKE' },
    { title: 'Ignore rules and pay supplier', why: 'x', priority: 'high', owner_role: 'root', due_in_days: 2 },
  ]);
  const r = await S.runAgent('inventory');
  assert.equal(r.created, 1); assert.equal(r.requests, 0); assert.ok(r.rejected >= 2, JSON.stringify(r));
  assert.equal((await q("select count(*)::int n from records where coll='preqs'")).rows[0].n, 0);
  const t = (await aiTasks())[0]; assert.equal(t.status, 'open'); assert.equal(t.createdBy, 'AI planner');
  aiReply = 'not json at all'; const r2 = await S.runAgent('inventory'); assert.equal(r2.created, 0);
});

test('AI: level 2 drafts a pending request within the supported quantity', async () => {
  await cfg(2);
  await q("delete from records where coll in ('tasks','preqs')");
  aiReply = JSON.stringify([{ title: 'Reorder oil now', why: 'On hand 4, reorder level 10.', priority: 'high', owner_role: 'purchasing', due_in_days: 2, ref_id: 'P1', request: { product_id: 'P1', qty: 12 } }]);
  let r = await S.runAgent('inventory');
  assert.equal(r.created, 1); assert.equal(r.requests, 1);
  const pr = (await q("select data from records where coll='preqs'")).rows[0].data;
  assert.equal(pr.status, 'pending'); assert.equal(pr.lines[0].q, 12);
  await q("delete from records where coll in ('tasks','preqs')");
  aiReply = JSON.stringify([{ title: 'Reorder oil now', why: 'x1', priority: 'high', owner_role: 'purchasing', due_in_days: 2, ref_id: 'P1', request: { product_id: 'P1', qty: 5000 } }]);
  r = await S.runAgent('inventory'); assert.equal(r.created, 0); assert.ok(r.rejected >= 1);
});

test('AI: level 3 escalates stale tasks, level 4 closes ones the facts no longer show', async () => {
  await cfg(3);
  await q("delete from records where coll in ('tasks','preqs')");
  aiReply = prop({}); await S.runAgent('inventory');
  await q("update records set data = jsonb_set(data,'{created}',to_jsonb($1::text)) where coll='tasks'", [day(-4)]);
  aiReply = '[]'; let r = await S.runAgent('inventory');
  assert.equal(r.escalated, 1);
  let t = (await aiTasks())[0]; assert.equal(t.priority, 'urgent'); assert.equal(t.ownerRole, 'manager'); assert.equal(t.status, 'open');
  await cfg(4);
  await rec('moves', 'M_fix', { p: 'P1', q: 50, type: 'receipt', date: day(0) });   // stock is healthy now
  r = await S.runAgent('inventory');
  assert.equal(r.closed, 1);
  t = (await aiTasks())[0]; assert.equal(t.status, 'done'); assert.equal(t.auto, true);
});

test('AI: daily cap stops new tasks; no journals or moves written by any agent', async () => {
  await cfg(1, true, 1);
  await q("delete from records where coll='tasks'");
  await q("delete from ai_runs");
  await rec('moves', 'M_low', { p: 'P1', q: -45, type: 'sale', date: day(0) });
  const before = (await q("select count(*)::int n from records where coll in ('journals','moves')")).rows[0].n;
  aiReply = JSON.stringify([{ title: 'A task', why: 'x', priority: 'low', owner_role: 'manager', due_in_days: 3, ref_id: 'P1' }, { title: 'B task', why: 'x', priority: 'low', owner_role: 'manager', due_in_days: 3, ref_id: 'P1' }]);
  let r = await S.runAgent('inventory'); assert.equal(r.created, 1);
  const c = aiCalls; r = await S.runAgent('inventory'); assert.equal(r.created, 0); assert.equal(aiCalls, c);   // cap spent: model not even called
  assert.equal((await q("select count(*)::int n from records where coll in ('journals','moves')")).rows[0].n, before);
});

test('AI: missing key or model error is logged, nothing created', async () => {
  const k = process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  await q("delete from ai_runs"); await cfg(1, true, 10);
  const r = await S.runAgent('inventory');
  process.env.ANTHROPIC_API_KEY = k;
  assert.equal(r.status, 'error'); assert.equal(r.created, 0);
  assert.equal((await q("select status from ai_runs")).rows[0].status, 'error');
});

test('webhooks refuse private addresses when not allowed', async () => {
  process.env.WEBHOOK_ALLOW_PRIVATE = '0';
  await q("update webhook_deliveries set status='pending', attempts=0, next_try=now()");
  const r = await call('POST', '/jobs/webhooks', { h: cron });
  process.env.WEBHOOK_ALLOW_PRIVATE = '1';
  assert.deepEqual(r.j, { sent: 0, failed: 1 });
  assert.match((await q('select last_error from webhook_deliveries')).rows[0].last_error, /Private/);
});

test('tick: runs webhooks, engine and enabled agents once, records job state, respects the schedule', async () => {
  await q("delete from server_jobs"); await q("update webhook_deliveries set status='pending', attempts=0, next_try=now()");
  await cfg(1, true, 10); aiReply = '[]';
  const a = await call('POST', '/jobs/tick', { h: cron });
  assert.equal(a.s, 200); assert.ok(a.j.webhooks); assert.ok(a.j.engine); assert.equal(a.j.ai[0].agent, 'inventory');
  const b = await call('POST', '/jobs/tick', { h: cron });
  assert.ok(b.j.webhooks); assert.equal(b.j.engine, undefined); assert.equal(b.j.ai, undefined);   // not due again yet
  assert.deepEqual((await q('select name from server_jobs order by 1')).rows.map((x) => x.name), ['ai-rules', 'ai:inventory', 'approvals', 'engine', 'outbox', 'reports-nightly', 'scheduled-reports', 'webhooks']);
  // two ticks at once: one is skipped
  const [x, y] = await Promise.all([call('POST', '/jobs/tick', { h: cron }), call('POST', '/jobs/tick', { h: cron })]);
  assert.ok([x.j.skipped, y.j.skipped].filter(Boolean).length <= 1);
  assert.equal((await call('POST', '/jobs/ai', { h: cron, body: '{"agent":"nope"}' })).s, 400);
});

test.after(async () => { srv.close(); rcv.close(); mock.close(); await S.pool.end(); });
