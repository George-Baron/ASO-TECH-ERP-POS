// AI and automation governance (module 17). The AI agents themselves live in server.js (runAgent). This file is the rulebook around them:
// 1. what an agent may write (only tasks and purchase REQUESTS), enforced in code and by a test that reads the agent code;
// 2. who may switch agents on, set their level and cap, and run them (administrator), and who may read them (administrator, manager, auditor);
// 3. every change and run is audited, and a person (never an agent) accepts or dismisses each suggestion.
// An agent can never post journals, pay, confirm orders, receive goods, change stock, approve its own work, change permissions or delete audit records:
// those actions do not exist in the agent code, and `assertAiWritable` refuses any other record type.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
export const AI_WRITABLE = ['tasks', 'preqs'];
export const AI_NEVER = ['post journals', 'record payments', 'confirm or receive orders', 'change stock', 'approve its own suggestions', 'change permissions or users', 'delete or edit the audit log', 'send messages (drafts only)'];
export function assertAiWritable(coll) { if (!AI_WRITABLE.includes(coll)) throw E('AI_FORBIDDEN', `An AI agent may not write "${coll}" records`, 403); return true; }
const AGENTS = ['inventory', 'demand', 'finance', 'sales', 'hr'];

export function makeAi(pool, audit, hooks = {}) {
  const q = (s, p) => pool.query(s, p);
  const reader = (u) => { if (!['admin', 'manager', 'auditor'].includes(u.role)) throw E('ERP_FORBIDDEN', 'Your role cannot see the AI agents', 403); };
  const admin = (u) => { if (u.role !== 'admin') throw E('ERP_FORBIDDEN', 'Only an administrator can do this', 403); };
  async function agents(user) {
    reader(user);
    const cfg = (await q('select agent, enabled, level, daily_cap from public.ai_config order by agent')).rows;
    const last = Object.fromEntries((await q(`select distinct on (agent) agent, created_at, status, created_tasks, error from public.ai_runs order by agent, id desc`)).rows.map((r) => [r.agent, r]));
    const today = Object.fromEntries((await q(`select agent, coalesce(sum(created_tasks),0)::int n from public.ai_runs where created_at >= date_trunc('day', now()) group by 1`)).rows.map((r) => [r.agent, r.n]));
    return { rows: cfg.map((c) => ({ agent: c.agent, enabled: c.enabled, level: c.level, dailyCap: c.daily_cap, usedToday: today[c.agent] || 0, lastRun: last[c.agent] ? last[c.agent].created_at : null, lastStatus: last[c.agent] ? last[c.agent].status : null, lastError: last[c.agent] ? last[c.agent].error : null })), never: AI_NEVER, key: !!hooks.hasKey && hooks.hasKey() };
  }
  async function setAgent(ctx, name, b) {
    admin(ctx.user); if (!AGENTS.includes(name)) throw E('ERP_NOT_FOUND', 'Unknown agent', 404);
    const cur = (await q('select enabled, level, daily_cap from public.ai_config where agent = $1', [name])).rows[0]; if (!cur) throw E('ERP_NOT_FOUND', 'Unknown agent', 404);
    const next = { enabled: cur.enabled, level: cur.level, daily_cap: cur.daily_cap };
    if (b.enabled !== undefined) next.enabled = !!b.enabled;
    if (b.level !== undefined) { const l = Number(b.level); if (!Number.isInteger(l) || l < 0 || l > 4) throw E('AI_BAD_INPUT', 'Level must be a whole number from 0 to 4', 422); next.level = l; }
    if (b.dailyCap !== undefined) { const c = Number(b.dailyCap); if (!Number.isInteger(c) || c < 1 || c > 50) throw E('AI_BAD_INPUT', 'Daily limit must be a whole number from 1 to 50', 422); next.daily_cap = c; }
    await q('update public.ai_config set enabled = $2, level = $3, daily_cap = $4 where agent = $1', [name, next.enabled, next.level, next.daily_cap]);
    await audit(ctx, { module: 'ai', entity: 'agent', record: name, action: 'configure', before: cur, after: next, reason: text(b.reason, 200) || null });
    return { ok: true };
  }
  async function run(ctx, name) {
    admin(ctx.user); if (!AGENTS.includes(name)) throw E('ERP_NOT_FOUND', 'Unknown agent', 404);
    if (!hooks.runAgent) throw E('AI_UNAVAILABLE', 'Agents are not available on this server', 503);
    const r = await hooks.runAgent(name);
    await audit({ ...ctx, source: 'ai' }, { module: 'ai', entity: 'agent', record: name, action: 'run', after: { status: r.status, created: r.created || 0, requests: r.requests || 0, rejected: r.rejected || 0 }, reason: 'Started by ' + (ctx.user.name || ctx.user.id) });
    return r;
  }
  async function runs(user, p) {
    reader(user); const lim = Math.min(Math.max(parseInt(p.limit, 10) || 30, 1), 100);
    return { rows: (await q('select id, agent, created_at, created_tasks, model, status, error from public.ai_runs order by id desc limit $1', [lim])).rows };
  }
  // suggestions: tasks and purchase requests the agents created. People decide; agents never do.
  async function suggestions(user) {
    reader(user);
    const rows = (await q(`select id, data from records where coll = 'tasks' and data->>'kind' = 'ai' and data->>'status' = 'open' order by (data->>'t')::bigint desc limit 100`)).rows;
    const pre = (await q(`select id, data from records where coll = 'preqs' and data->>'status' = 'pending' and coalesce(data->>'by','') ilike '%AI%' order by (data->>'t')::bigint desc limit 50`).catch(() => ({ rows: [] }))).rows;
    return { rows: rows.map((r) => ({ id: r.id, no: r.data.no, title: r.data.title, why: String(r.data.desc || '').slice(0, 300), priority: r.data.priority, status: r.data.status, due: r.data.due, agent: String(r.data.key || '').split(':')[1] || '' })), requests: pre.map((r) => ({ id: r.id, no: r.data.no, lines: (r.data.lines || []).length, status: r.data.status })) };
  }
  async function decide(ctx, id, b) {
    const user = ctx.user; if (!['admin', 'manager'].includes(user.role)) throw E('ERP_FORBIDDEN', 'Only an administrator or manager can decide on an AI suggestion', 403);
    if (ctx.source === 'ai') throw E('AI_FORBIDDEN', 'An AI agent cannot approve its own suggestions', 403);
    const decision = b.decision; if (!['accept', 'dismiss'].includes(decision)) throw E('AI_BAD_INPUT', 'Decision must be accept or dismiss', 422);
    const row = (await q(`select id, data from records where coll = 'tasks' and id = $1 and data->>'kind' = 'ai' for update`, [id])).rows[0];
    if (!row) throw E('ERP_NOT_FOUND', 'Suggestion not found', 404);
    if (row.data.status !== 'open') throw E('AI_STATE', 'This suggestion was already decided', 409);
    const note = text(b.note, 300); if (decision === 'dismiss' && !note) throw E('AI_BAD_INPUT', 'Say why you are dismissing it', 422);
    const now = Date.now(), d = { ...row.data, status: decision === 'accept' ? 'doing' : 'cancelled', owner: decision === 'accept' ? user.id : row.data.owner, u: now, t: now,
      comments: [...(row.data.comments || []), { t: now, by: user.name || user.id, txt: (decision === 'accept' ? 'Accepted. ' : 'Dismissed. ') + note }] };
    await q(`update records set data = $2, u = $3 where coll = 'tasks' and id = $1`, [id, JSON.stringify(d), now]);
    await audit(ctx, { module: 'ai', entity: 'suggestion', record: id, action: decision, before: { status: row.data.status }, after: { status: d.status }, reason: note || null });
    return { ok: true };
  }
  const w = (f) => async (...a) => { try { return await f(...a); } catch (e) { throw e instanceof WmsError ? e : fromDb(e); } };
  return { agents: w(agents), setAgent: w(setAgent), run: w(run), runs: w(runs), suggestions: w(suggestions), decide: w(decide) };
}
