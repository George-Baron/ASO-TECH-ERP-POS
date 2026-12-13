// Pure helpers shared by the ASO-TECH edge functions. No network, no database: tested with `node --test`.
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256Hex(text) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}
export async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
// Webhook signature: header value "t=<unix seconds>,v1=<hmac of `${t}.${body}`>"
export async function signWebhook(secret, body, ts = Math.floor(Date.now() / 1000)) {
  return `t=${ts},v1=${await hmacHex(secret, `${ts}.${body}`)}`;
}
export async function verifyWebhook(secret, body, header, toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000)) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header || '');
  if (!m) return false;
  if (Math.abs(nowSec - Number(m[1])) > toleranceSec) return false;
  return safeEqual(await hmacHex(secret, `${m[1]}.${body}`), m[2]);
}
export function bearer(h) {
  const m = /^Bearer\s+(asot_[0-9a-f]{48})$/.exec(h || '');
  return m ? m[1] : null;
}
export const BLOCKED = ['employees', 'attend', 'leaves', 'payruns', 'users', '_settings', 'sessions', 'audit'];
export const LEDGER = ['journals', 'moves', 'audit'];
// May this key do this to this collection? method is GET or a write method.
export function allowed(key, coll, method) {
  if (!key || key.active === false) return false;
  if (BLOCKED.includes(coll)) return false;
  if (!Array.isArray(key.collections) || !key.collections.includes(coll)) return false;
  if (method === 'GET') return true;
  return key.can_write === true && !LEDGER.includes(coll);
}
export function backoffMinutes(attempts) {
  return attempts >= 6 ? null : 2 ** attempts;
}
const PRI = ['low', 'normal', 'high', 'urgent'];
const ROLE = ['manager', 'purchasing', 'warehouse', 'sales', 'accounts'];
// The model's answer is untrusted text. Accept only a small, strictly shaped list; drop anything else.
export function validateProposals(raw, max = 10) {
  let j = raw;
  if (typeof raw === 'string') {
    const s = raw.indexOf('['), e = raw.lastIndexOf(']');
    if (s < 0 || e < s) return { ok: [], rejected: 1 };
    try { j = JSON.parse(raw.slice(s, e + 1)); } catch { return { ok: [], rejected: 1 }; }
  }
  if (!Array.isArray(j)) return { ok: [], rejected: 1 };
  const ok = []; let rejected = 0;
  for (const p of j) {
    const good = p && typeof p === 'object' && typeof p.title === 'string' && p.title.trim().length >= 5 && p.title.length <= 120
      && typeof p.why === 'string' && p.why.length <= 500 && PRI.includes(p.priority) && ROLE.includes(p.owner_role)
      && Number.isInteger(p.due_in_days) && p.due_in_days >= 1 && p.due_in_days <= 14;
    if (good && ok.length < max) { const o = { title: p.title.trim(), why: p.why.trim(), priority: p.priority, owner_role: p.owner_role, due_in_days: p.due_in_days }; if (p.ref_id !== undefined) o.ref_id = p.ref_id; if (p.request !== undefined) o.request = p.request; if (p.message !== undefined) o.message = p.message; ok.push(o); }
    else rejected++;
  }
  return { ok, rejected };
}
const day = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
// Builds a task in the exact shape the app's Operations module reads. Deterministic id: one per title per day.
export async function taskFromProposal(p, branchId, today, nowMs, seqNo, agent = 'inventory') {
  const id = 'TA_ai_' + (await sha256Hex(agent + ':' + p.title.toLowerCase() + ':' + today)).slice(0, 16);
  return {
    id, no: seqNo, branchId, kind: 'ai', key: 'ai:' + agent + ':' + (p.ref_id || id), title: p.title, desc: p.why + (cleanMessage(p.message) ? '\n\nDraft message (not sent): ' + cleanMessage(p.message) : '') + '\n\n(Suggested by the AI planner, please check the facts before acting)',
    priority: p.priority, owner: '', ownerRole: p.owner_role, due: day(today, p.due_in_days), status: 'open', createdBy: 'AI planner',
    created: today, comments: [], evidence: '', esc: 0, ref: null, t: nowMs, u: nowMs,
  };
}

// ---------------- AI agent levels, guardrails and maintenance (pure logic) ----------------
// Level 0 observe (log facts only) · 1 suggest tasks · 2 also draft purchase requests and message text ·
// 3 also escalate stale AI tasks · 4 also close AI tasks that the facts no longer support.
// No level can post journals, pay, confirm or receive orders, or change stock. Those actions do not exist here.
export function allowedActions(level) {
  const l = Number.isInteger(level) ? Math.min(4, Math.max(0, level)) : 0;
  return { llm: l >= 1, tasks: l >= 1, requests: l >= 2, messages: l >= 2, escalate: l >= 3, autoclose: l >= 4 };
}
// refs: Set of ids present in the facts (products or customers). requests: Map(productId -> largest quantity the facts support).
export function checkRefs(items, refs, requests) {
  const ok = []; let rejected = 0;
  for (const p of items) {
    if (p.ref_id !== undefined && (typeof p.ref_id !== 'string' || !refs.has(p.ref_id))) { rejected++; continue; }
    const r = p.request;
    if (r !== undefined) {
      const cap = requests && requests.get(r && r.product_id);
      if (!r || typeof r !== 'object' || !cap || !(r.qty > 0) || r.qty > cap * 3 || !Number.isFinite(r.qty)) { rejected++; continue; }
    }
    ok.push(p);
  }
  return { ok, rejected };
}
export function cleanMessage(m) { return typeof m === 'string' && m.length <= 400 ? m.replace(/[\u0000-\u001f]/g, ' ').trim() : ''; }
export function dailyRemaining(cap, createdToday) { return Math.max(0, (Number.isInteger(cap) ? cap : 10) - (createdToday || 0)); }
const dd = (a, b) => Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5);
// AI tasks open for 3+ days that were never escalated.
export function tasksToEscalate(tasks, today) {
  return tasks.filter((t) => t.kind === 'ai' && t.status === 'open' && !(t.esc > 0) && t.created && dd(t.created, today) >= 3);
}
export function escalated(t, nowMs) {
  const up = { low: 'normal', normal: 'high', high: 'urgent', urgent: 'urgent' };
  return { ...t, priority: up[t.priority] || 'high', esc: 1, ownerRole: 'manager', owner: '', comments: [...(t.comments || []), { u: 'AI planner', at: nowMs, txt: 'Still open after 3 days. Raised to the manager.' }], u: nowMs, t: t.t };
}
// AI tasks (with a key like ai:<agent>:<id>) whose item no longer appears in the current facts.
export function tasksToAutoClose(tasks, agent, liveIds) {
  return tasks.filter((t) => t.kind === 'ai' && (t.status === 'open' || t.status === 'doing') && typeof t.key === 'string' && t.key.startsWith('ai:' + agent + ':') && !t.key.split(':')[2].startsWith('TA_ai_') && !liveIds.has(t.key.split(':')[2]));
}
export function closed(t, nowMs, today) {
  return { ...t, status: 'done', auto: true, doneOn: today, doneBy: 'AI planner', evidence: 'No longer needed: the latest facts no longer show this item.', u: nowMs };
}

// A purchase request in the exact shape the app's Purchases > Requests tab reads. Status stays "pending": a person approves it.
export function requestFromProposal(p, branchId, today, nowMs, seqNo) {
  return { id: 'PR_ai_' + p.request.product_id + '_' + today, no: seqNo, branchId, date: today, t: nowMs, by: '', byName: 'AI planner', lines: [{ p: p.request.product_id, q: Math.ceil(p.request.qty) }], note: 'Suggested by the AI planner: ' + p.title, status: 'pending', u: nowMs };
}
