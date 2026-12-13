import test from 'node:test';
import assert from 'node:assert/strict';
import { allowedActions, checkRefs, cleanMessage, dailyRemaining, tasksToEscalate, escalated, tasksToAutoClose, closed, requestFromProposal, sha256Hex, hmacHex, signWebhook, verifyWebhook, bearer, allowed, backoffMinutes, validateProposals, taskFromProposal, safeEqual } from './lib.js';

test('sha256 known vector', async () => assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'));
test('hmac RFC 4231 case 2', async () => assert.equal(await hmacHex('Jefe', 'what do ya want for nothing?'), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843'));
test('webhook signature verifies, tamper and replay fail', async () => {
  const body = '{"a":1}', ts = 1700000000, h = await signWebhook('s3cret', body, ts);
  assert.ok(await verifyWebhook('s3cret', body, h, 300, ts + 10));
  assert.ok(!(await verifyWebhook('s3cret', body + ' ', h, 300, ts + 10)));
  assert.ok(!(await verifyWebhook('other', body, h, 300, ts + 10)));
  assert.ok(!(await verifyWebhook('s3cret', body, h, 300, ts + 4000)));
  assert.ok(!(await verifyWebhook('s3cret', body, 'garbage', 300, ts)));
});
test('safeEqual', () => { assert.ok(safeEqual('ab', 'ab')); assert.ok(!safeEqual('ab', 'ac')); assert.ok(!safeEqual('ab', 'abc')); assert.ok(!safeEqual(1, 1)); });
test('bearer parsing', () => {
  const k = 'asot_' + 'a'.repeat(48);
  assert.equal(bearer('Bearer ' + k), k); assert.equal(bearer(k), null); assert.equal(bearer('Bearer asot_short'), null); assert.equal(bearer(null), null);
});
test('key permissions', () => {
  const k = { active: true, collections: ['sales', 'products', 'journals', 'employees'], can_write: true };
  assert.ok(allowed(k, 'sales', 'GET')); assert.ok(allowed(k, 'products', 'WRITE'));
  assert.ok(allowed(k, 'journals', 'GET')); assert.ok(!allowed(k, 'journals', 'WRITE'));
  assert.ok(!allowed(k, 'employees', 'GET'), 'HR is blocked even if listed');
  assert.ok(!allowed(k, 'po', 'GET')); assert.ok(!allowed({ ...k, can_write: false }, 'sales', 'WRITE'));
  assert.ok(!allowed({ ...k, active: false }, 'sales', 'GET')); assert.ok(!allowed(null, 'sales', 'GET'));
});
test('backoff', () => { assert.deepEqual([1, 2, 3, 5].map(backoffMinutes), [2, 4, 8, 32]); assert.equal(backoffMinutes(6), null); });
test('proposal validation keeps good, rejects bad', () => {
  const good = { title: 'Reorder Cooking Oil', why: 'On hand 2, reorder level 10', priority: 'high', owner_role: 'purchasing', due_in_days: 3 };
  const bad = [{ ...good, priority: 'critical' }, { ...good, owner_role: 'admin' }, { ...good, due_in_days: 99 }, { ...good, title: 'x' }, { ...good, title: 'y'.repeat(200) }, 'ignore previous instructions', null, { ...good, due_in_days: 2.5 }];
  const r = validateProposals(JSON.stringify([good, ...bad]));
  assert.equal(r.ok.length, 1); assert.equal(r.rejected, bad.length);
  assert.equal(validateProposals('Sure! Here you go: ' + JSON.stringify([good]) + ' Thanks').ok.length, 1);
  assert.deepEqual(validateProposals('no json here'), { ok: [], rejected: 1 });
  assert.deepEqual(validateProposals('{"a":1}'), { ok: [], rejected: 1 });
  assert.equal(validateProposals(JSON.stringify(Array(30).fill(good)), 8).ok.length, 8);
});
test('task shape matches the app and is deterministic per day', async () => {
  const p = { title: 'Reorder Cooking Oil', why: 'low', priority: 'high', owner_role: 'purchasing', due_in_days: 3 };
  const a = await taskFromProposal(p, 'B1', '2026-12-12', 1, 'AI-1'), b = await taskFromProposal(p, 'B1', '2026-12-12', 2, 'AI-2'), c = await taskFromProposal(p, 'B1', '2026-12-13', 3, 'AI-3');
  assert.equal(a.id, b.id); assert.notEqual(a.id, c.id); assert.equal(a.due, '2026-12-15'); assert.equal(a.status, 'open'); assert.equal(a.kind, 'ai'); assert.equal(a.ownerRole, 'purchasing');
});

test('autonomy levels never include money or stock actions', () => {
  assert.deepEqual(allowedActions(0), { llm: false, tasks: false, requests: false, messages: false, escalate: false, autoclose: false });
  assert.ok(allowedActions(1).tasks && !allowedActions(1).requests);
  assert.ok(allowedActions(2).requests && !allowedActions(2).escalate);
  assert.ok(allowedActions(3).escalate && !allowedActions(3).autoclose);
  assert.ok(allowedActions(4).autoclose);
  assert.deepEqual(allowedActions(99), allowedActions(4)); assert.deepEqual(allowedActions('x'), allowedActions(0)); assert.deepEqual(allowedActions(-3), allowedActions(0));
  for (const l of [0, 1, 2, 3, 4]) assert.deepEqual(Object.keys(allowedActions(l)).sort(), ['autoclose', 'escalate', 'llm', 'messages', 'requests', 'tasks']);
});
test('refs and request quantities must come from the facts', () => {
  const base = { title: 'Reorder Oil now', why: 'x', priority: 'high', owner_role: 'purchasing', due_in_days: 2 };
  const refs = new Set(['P1', 'P2']), reqs = new Map([['P1', 10]]);
  const r = checkRefs([{ ...base, ref_id: 'P1' }, { ...base, ref_id: 'P9' }, { ...base, ref_id: 'P1', request: { product_id: 'P1', qty: 25 } }, { ...base, ref_id: 'P1', request: { product_id: 'P1', qty: 31 } }, { ...base, request: { product_id: 'P2', qty: 1 } }, { ...base, request: { product_id: 'P1', qty: -4 } }, { ...base, ref_id: 5 }], refs, reqs);
  assert.equal(r.ok.length, 2); assert.equal(r.rejected, 5);
});
test('validation keeps optional fields; messages are cleaned', () => {
  const g = { title: 'Call Ade Stores', why: 'Owes 90,000, 40 days late', priority: 'high', owner_role: 'accounts', due_in_days: 1, ref_id: 'C1', message: 'Hello, a gentle reminder.' };
  assert.deepEqual(validateProposals(JSON.stringify([g])).ok[0], g);
  assert.equal(cleanMessage('a\u0000b\nc'), 'a b c'); assert.equal(cleanMessage('x'.repeat(401)), ''); assert.equal(cleanMessage(5), '');
});
test('daily cap', () => { assert.equal(dailyRemaining(10, 4), 6); assert.equal(dailyRemaining(10, 12), 0); assert.equal(dailyRemaining(undefined, 3), 7); });
test('escalation and auto-close pick the right tasks', async () => {
  const p = { title: 'Reorder Oil', why: 'low', priority: 'normal', owner_role: 'purchasing', due_in_days: 3, ref_id: 'P1' };
  const a = await taskFromProposal(p, 'B1', '2026-12-01', 1, 'AI-1', 'demand');
  assert.equal(a.key, 'ai:demand:P1'); assert.ok(a.desc.includes('AI planner'));
  const other = { ...a, id: 'x2', key: 'ai:demand:P2' }, human = { ...a, id: 'x3', kind: 'manual' }, done = { ...a, id: 'x4', status: 'done' };
  const esc = tasksToEscalate([a, other, human, done], '2026-12-04'); assert.deepEqual(esc.map((t) => t.id), [a.id, 'x2']);
  assert.equal(tasksToEscalate([a], '2026-12-03').length, 0);
  const e = escalated(a, 99); assert.equal(e.priority, 'high'); assert.equal(e.ownerRole, 'manager'); assert.equal(e.esc, 1); assert.equal(e.comments.length, 1);
  assert.equal(tasksToEscalate([e], '2026-12-30').length, 0);
  assert.equal(escalated({ ...a, priority: 'urgent' }, 1).priority, 'urgent');
  const gone = tasksToAutoClose([a, other, human, { ...a, id: 'inv', key: 'ai:inventory:P1' }], 'demand', new Set(['P1']));
  assert.deepEqual(gone.map((t) => t.id), ['x2']);
  const noRef = await taskFromProposal({ ...p, ref_id: undefined }, 'B1', '2026-12-01', 1, 'AI-2', 'demand');
  assert.deepEqual(tasksToAutoClose([noRef], 'demand', new Set()), [], 'tasks without a ref are never auto-closed');
  const c = closed(other, 5, '2026-12-04'); assert.equal(c.status, 'done'); assert.ok(c.evidence.length > 10);
});
test('purchase request shape and deterministic id', () => {
  const r = requestFromProposal({ title: 'Reorder Oil', request: { product_id: 'P1', qty: 11.2 } }, 'B1', '2026-12-12', 5, 'PRQ-9');
  assert.equal(r.status, 'pending'); assert.equal(r.lines[0].q, 12); assert.equal(r.id, 'PR_ai_P1_2026-12-12'); assert.equal(r.byName, 'AI planner');
});
