// Helpdesk service (module 12): tickets with deadlines (SLA), assignment, notes, solve and close rules, service report.
// Records stay in the shape the app uses: tickets (notes inside). The server sets the deadline from priority and owns every status change.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const EDIT = ['admin', 'manager', 'sales', 'sales_mgr', 'supervisor'];
const VIEW = [...EDIT, 'accounts'];
const BOSS = ['admin', 'manager'];
const PRI = ['low', 'normal', 'high', 'urgent'];
const DEFAULT_HRS = { low: 72, normal: 24, high: 8, urgent: 2 };
// allowed moves: tickets can be reopened from solved, never from closed
const NEXT = { new: ['open', 'pending', 'solved'], open: ['pending', 'solved', 'new'], pending: ['open', 'solved'], solved: ['open', 'closed'], closed: [] };
const done = (s) => s === 'solved' || s === 'closed';

export function makeHelpdesk(pool, audit) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const rid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const branchOf = (user, b) => {
    const want = text(b, 60);
    if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; }
    if (!want) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); return want;
  };
  const seeBranch = (user, b) => !(user.branch && user.branch !== 'ALL' && b !== user.branch);
  const numberFor = async (db, user, branch, key) => { const code = text((await q(`select data from records where coll = 'branches' and id = $1`, [branch], db)).rows[0]?.data.code, 10) || branch; return (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, key, '', `${key}-${code}-S`, 4], db)).rows[0].n; };
  const hoursFor = async (db, user) => { const st = (await q(`select data from records where coll = '_settings' and company_id = $1 limit 1`, [user.company], db)).rows[0]?.data || {}; return { ...DEFAULT_HRS, ...Object.fromEntries(Object.entries(st.slaHrs || {}).filter(([, v]) => Number(v) > 0)) }; };
  const getT = async (db, user, id, lock) => {
    const r = (await q(`select data from records where coll = 'tickets' and id = $1 and company_id = $2${lock ? ' for update' : ''}`, [id, user.company], db)).rows[0];
    if (!r) throw E('TKT_NOT_FOUND', 'No such ticket', 404); if (!seeBranch(user, r.data.branchId)) throw E('ERP_FORBIDDEN', 'That ticket belongs to another branch', 403); return r.data;
  };
  const save = (db, user, t) => q(`update records set data = $2, u = $3 where coll = 'tickets' and id = $1 and company_id = $4`, [t.id, JSON.stringify(t), t.u, user.company], db);
  const late = (t, now = Date.now()) => t.due && (done(t.status) ? (t.solvedAt || 0) > t.due : now > t.due);
  const who = (u) => u.name || u.id;
  const assignee = async (db, user, id) => { const p = (await q(`select id, name, role from profiles where id::text = $1 and company_id = $2 and active`, [text(id, 60), user.company], db)).rows[0]; if (!p || !EDIT.includes(p.role)) throw E('TKT_BAD_ASSIGNEE', 'Assign to an active staff member who handles tickets', 422); return p; };

  async function create(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'open tickets'); const branch = branchOf(user, b.branch), title = text(b.title, 160), pri = text(b.priority, 10) || 'normal';
    if (!title) throw E('TKT_TITLE', 'Write a subject', 422); if (!PRI.includes(pri)) throw E('TKT_BAD_PRIORITY', 'Priority must be low, normal, high or urgent', 422);
    return tx(async (db) => {
      const custId = text(b.custId, 60); if (custId) { const c = (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [custId, user.company], db)).rows[0]; if (!c || c.data.type === 'vendor') throw E('TKT_NO_CUSTOMER', 'That customer does not exist', 422); }
      let asg = ''; if (b.asg) asg = String((await assignee(db, user, b.asg)).id);
      const hrs = await hoursFor(db, user), t0 = Date.now(), id = rid('TK'), no = await numberFor(db, user, branch, 'TKT');
      const t = { id, no, title, descr: text(b.descr, 2000), custId, ref: text(b.ref, 60), priority: pri, status: 'new', asg, branchId: branch, t: t0, due: t0 + hrs[pri] * 3600000, notes: [{ t: t0, by: who(user), txt: 'Ticket opened' + (asg ? ' and assigned' : '') }], by: user.id, u: t0, src: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('tickets',$1,$2,$3,$4,$5)`, [id, JSON.stringify(t), t0, branch, user.company], db);
      await audit(ctx, { module: 'helpdesk', entity: 'ticket', record: id, action: 'create', after: { no, priority: pri }, branch }, db);
      return { ticket: t };
    });
  }
  async function status(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'change tickets'); const to = text(b.status, 12), note = text(b.note, 1000);
    if (!NEXT[to]) throw E('TKT_BAD_STATUS', 'Unknown status', 422);
    return tx(async (db) => {
      const t = await getT(db, user, id, true);
      if (t.status === 'closed') throw E('TKT_CLOSED', 'A closed ticket is final', 409); if (to === t.status) throw E('TKT_SAME', 'The ticket is already at that status', 409);
      if (!NEXT[t.status].includes(to)) throw E('TKT_BAD_MOVE', `A ${t.status} ticket cannot go to ${to}`, 409);
      if (to === 'solved' && !note) throw E('TKT_NEED_NOTE', 'Write what was done to solve it', 422);
      if (to === 'closed' && !BOSS.includes(user.role)) throw E('ERP_FORBIDDEN', 'Only a manager can close a solved ticket', 403);
      const n = { ...t, status: to, u: Date.now() }; let line = 'Status: ' + to;
      if (to === 'solved') { n.solvedAt = Date.now(); if (t.due && n.solvedAt > t.due) line += ' (after the deadline)'; } else if (done(t.status)) { delete n.solvedAt; line += ' (reopened)'; }
      n.notes = [...t.notes, { t: Date.now(), by: who(user), txt: line + (note ? ': ' + note : '') }];
      await save(db, user, n); await audit(ctx, { module: 'helpdesk', entity: 'ticket', record: id, action: 'status', before: { status: t.status }, after: { status: to }, branch: t.branchId }, db);
      return { ticket: n };
    });
  }
  async function assign(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'assign tickets');
    return tx(async (db) => {
      const t = await getT(db, user, id, true); if (done(t.status)) throw E('TKT_CLOSED', 'This ticket is already solved', 409);
      let asg = '', nm = 'nobody'; if (b.asg) { const p = await assignee(db, user, b.asg); asg = String(p.id); nm = p.name || p.id; }
      const n = { ...t, asg, u: Date.now(), notes: [...t.notes, { t: Date.now(), by: who(user), txt: 'Assigned to ' + nm }] }; await save(db, user, n);
      await audit(ctx, { module: 'helpdesk', entity: 'ticket', record: id, action: 'assign', after: { asg }, branch: t.branchId }, db); return { ticket: n };
    });
  }
  async function priority(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'change priority'); const pri = text(b.priority, 10); if (!PRI.includes(pri)) throw E('TKT_BAD_PRIORITY', 'Priority must be low, normal, high or urgent', 422);
    return tx(async (db) => {
      const t = await getT(db, user, id, true); if (done(t.status)) throw E('TKT_CLOSED', 'This ticket is already solved', 409); if (t.priority === pri) throw E('TKT_SAME', 'Already at that priority', 409);
      const hrs = await hoursFor(db, user), n = { ...t, priority: pri, due: t.t + hrs[pri] * 3600000, u: Date.now(), notes: [...t.notes, { t: Date.now(), by: who(user), txt: `Priority changed to ${pri}. New deadline set from when the ticket was opened.` }] }; await save(db, user, n);
      await audit(ctx, { module: 'helpdesk', entity: 'ticket', record: id, action: 'priority', before: { priority: t.priority }, after: { priority: pri }, branch: t.branchId }, db); return { ticket: n };
    });
  }
  async function note(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'add notes'); const txt = text(b.text, 1000); if (!txt) throw E('TKT_TEXT', 'Write a note', 422);
    return tx(async (db) => {
      const t = await getT(db, user, id, true); if (t.status === 'closed') throw E('TKT_CLOSED', 'A closed ticket is final', 409);
      const n = { ...t, u: Date.now(), notes: [...t.notes, { t: Date.now(), by: who(user), txt }] }; await save(db, user, n); return { ticket: n };
    });
  }
  async function sla(ctx, b) {
    const user = ctx.user; need(user, BOSS, 'change deadlines'); const h = {};
    for (const p of PRI) { const v = Number(b[p]); if (!(v > 0 && v <= 720)) throw E('TKT_BAD_SLA', 'Every deadline must be above 0 and at most 720 hours', 422); h[p] = v; }
    return tx(async (db) => {
      const r = (await q(`select id from records where coll = '_settings' and company_id = $1 limit 1`, [user.company], db)).rows[0]; if (!r) throw E('ERP_NOT_FOUND', 'Settings record is missing', 404);
      await q(`update records set data = jsonb_set(data, '{slaHrs}', $2::jsonb), u = $3 where coll = '_settings' and id = $1`, [r.id, JSON.stringify(h), Date.now()], db);
      await audit(ctx, { module: 'helpdesk', entity: 'sla', record: 'slaHrs', action: 'update', after: h }, db); return { slaHrs: h };
    });
  }
  async function slaGet(user) { need(user, VIEW, 'see deadlines'); return { slaHrs: await hoursFor(pool, user) }; }
  async function list(user, P) {
    need(user, VIEW, 'see tickets'); const w = [`coll = 'tickets'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } else if (P.branch) { a.push(P.branch); w.push(`branch_id = $${a.length}`); }
    let rows = (await q(`select data from records where ${w.join(' and ')} order by u desc limit 1000`, a)).rows.map((r) => r.data);
    if (P.filter === 'open') rows = rows.filter((t) => !done(t.status)); if (P.filter === 'mine') rows = rows.filter((t) => !done(t.status) && t.asg === user.id); if (P.filter === 'late') rows = rows.filter((t) => !done(t.status) && late(t)); if (P.filter === 'solved') rows = rows.filter((t) => done(t.status));
    const names = Object.fromEntries((await q(`select id::text as id, name from profiles where company_id = $1`, [user.company])).rows.map((r) => [r.id, r.name]));
    const cust = Object.fromEntries((await q(`select id, data->>'name' as n from records where coll = 'partners' and company_id = $1`, [user.company])).rows.map((r) => [r.id, r.n]));
    return { rows: rows.map((t) => ({ ...t, assignedTo: names[t.asg] || '', customer: cust[t.custId] || '', late: !!late(t), leftHours: done(t.status) ? null : r2((t.due - Date.now()) / 3600000) })) };
  }
  async function get(user, id) { need(user, VIEW, 'see tickets'); return { ticket: await getT(pool, user, id) }; }
  async function report(user, P) {
    const { rows } = await list(user, P), sol = rows.filter((t) => done(t.status)), open = rows.filter((t) => !done(t.status));
    const inTime = sol.filter((t) => !late(t)).length, avg = sol.filter((t) => t.solvedAt).map((t) => (t.solvedAt - t.t) / 3600000);
    const by = Object.fromEntries(PRI.map((p) => [p, { open: open.filter((t) => t.priority === p).length, overdue: open.filter((t) => t.priority === p && t.late).length, solved: sol.filter((t) => t.priority === p).length }]));
    return { total: rows.length, open: open.length, overdue: open.filter((t) => t.late).length, unassigned: open.filter((t) => !t.asg).length, solved: sol.length, solvedInTimePct: sol.length ? Math.round((100 * inTime) / sol.length) : null, avgHoursToSolve: avg.length ? r2(avg.reduce((a, x) => a + x, 0) / avg.length) : null, byPriority: by };
  }
  const w = (f) => async (...a) => { try { return await f(...a); } catch (e) { throw e instanceof WmsError ? e : fromDb(e); } };
  return { create: w(create), status: w(status), assign: w(assign), priority: w(priority), note: w(note), sla: w(sla), slaGet: w(slaGet), list: w(list), get: w(get), report: w(report) };
}
