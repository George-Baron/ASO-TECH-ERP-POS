// Projects service (module 11): projects, project tasks, time and cost logging, budget health.
// Records stay in the shapes the app uses: projects, tasks (with a project field), ptime, pcosts.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const MANAGE = ['admin', 'manager'];
const VIEW = ['admin', 'manager', 'sales', 'purchasing', 'accounts'];
const day = () => new Date().toISOString().slice(0, 10);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
const OPEN = ['planning', 'active'];
const PRI = ['low', 'normal', 'high', 'urgent'];
const NEXT = { planning: ['active', 'cancelled'], active: ['on_hold', 'done', 'cancelled'], on_hold: ['active', 'cancelled'], done: [], cancelled: [] };

export function makeProjects(pool, audit) {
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
  const getP = async (db, user, id, lock) => {
    const r = (await q(`select data from records where coll = 'projects' and id = $1 and company_id = $2${lock ? ' for update' : ''}`, [id, user.company], db)).rows[0];
    if (!r) throw E('PRJ_NOT_FOUND', 'No such project', 404); if (!seeBranch(user, r.data.branchId)) throw E('ERP_FORBIDDEN', 'That project belongs to another branch', 403); return r.data;
  };
  const activeUser = async (db, user, id) => (await q(`select id, name from profiles where id::text = $1 and company_id = $2 and active`, [id, user.company], db)).rows[0];

  async function stats(db, p) {
    const T = (await q(`select data from records where coll = 'tasks' and data->>'project' = $1`, [p.id], db)).rows.map((r) => r.data).filter((t) => t.status !== 'cancelled');
    const time = (await q(`select coalesce(sum((data->>'hours')::numeric),0) as h, coalesce(sum((data->>'hours')::numeric*(data->>'rate')::numeric),0) as c from records where coll = 'ptime' and data->>'project' = $1`, [p.id], db)).rows[0];
    const oth = Number((await q(`select coalesce(sum((data->>'amount')::numeric),0) as s from records where coll = 'pcosts' and data->>'project' = $1`, [p.id], db)).rows[0].s);
    const done = T.filter((t) => t.status === 'done').length, od = T.filter((t) => ['open', 'doing'].includes(t.status) && t.due < day()).length;
    const lab = r2(time.c), act = r2(lab + oth), pct = T.length ? Math.round((done / T.length) * 100) : 0, used = p.budget > 0 ? Math.round((act / p.budget) * 100) : 0;
    const health = ['done', 'cancelled'].includes(p.status) ? 'closed' : p.budget > 0 && act > p.budget ? 'over budget' : od > 0 || (p.budget > 0 && used > pct + 20) ? 'at risk' : p.due && p.due < day() ? 'late' : 'on track';
    return { tasks: T.length, done, overdue: od, hours: r2(time.h), labour: lab, other: r2(oth), actual: act, pct, budgetUsed: used, health };
  }
  function clean(b, partial) {
    const o = {};
    if (!partial || b.name !== undefined) o.name = text(b.name, 120); if (!partial || b.notes !== undefined) o.notes = text(b.notes, 500);
    for (const k of ['start', 'due']) if (!partial || b[k] !== undefined) { if (!isDay(b[k])) throw E('PRJ_BAD_DATE', 'Choose a start date and a due date', 422); o[k] = b[k]; }
    for (const k of ['budget', 'rate']) if (!partial || b[k] !== undefined) { const v = b[k] === '' || b[k] == null ? 0 : num(b[k]); if (!(v >= 0)) throw E('PRJ_BAD_AMOUNT', 'Budget and rate cannot be negative', 422); o[k] = r2(v); }
    return o;
  }
  async function create(ctx, b) {
    const user = ctx.user; need(user, MANAGE, 'create projects'); const branch = branchOf(user, b.branch), o = clean(b, false);
    if (!o.name) throw E('PRJ_NAME', 'Project name is required', 422); if (o.due < o.start) throw E('PRJ_BAD_DATE', 'The due date must not be before the start date', 422);
    return tx(async (db) => {
      const custId = text(b.custId, 60); if (custId) { const c = (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [custId, user.company], db)).rows[0]; if (!c || c.data.type === 'vendor') throw E('PRJ_NO_CLIENT', 'The client does not exist', 422); }
      const ownerId = text(b.owner, 60) || user.id, ow = await activeUser(db, user, ownerId); if (!ow) throw E('PRJ_BAD_OWNER', 'The project manager must be an active user', 422);
      const stamp = Date.now(), id = rid('PJ'), no = await numberFor(db, user, branch, 'PRJ');
      const p = { id, no, branchId: branch, status: 'planning', ...o, custId, owner: String(ow.id), ownerName: ow.name || '', t: stamp, u: stamp, src: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('projects',$1,$2,$3,$4,$5)`, [id, JSON.stringify(p), stamp, branch, user.company], db);
      await audit(ctx, { module: 'projects', entity: 'project', record: id, action: 'create', after: { no, name: o.name, budget: o.budget }, branch }, db);
      return { project: p };
    });
  }
  async function update(ctx, id, b) {
    const user = ctx.user; need(user, MANAGE, 'change projects'); const o = clean(b, true);
    return tx(async (db) => {
      const p = await getP(db, user, id, true); if (!OPEN.includes(p.status) && p.status !== 'on_hold') throw E('PRJ_CLOSED', `This project is ${p.status}`, 409);
      if (o.name === '') throw E('PRJ_NAME', 'Project name is required', 422);
      const n = { ...p, ...o, u: Date.now() }; if (n.due < n.start) throw E('PRJ_BAD_DATE', 'The due date must not be before the start date', 422);
      if (b.owner !== undefined) { const ow = await activeUser(db, user, text(b.owner, 60)); if (!ow) throw E('PRJ_BAD_OWNER', 'The project manager must be an active user', 422); n.owner = String(ow.id); n.ownerName = ow.name || ''; }
      await q(`update records set data = $2, u = $3 where coll = 'projects' and id = $1`, [id, JSON.stringify(n), n.u], db);
      await audit(ctx, { module: 'projects', entity: 'project', record: id, action: 'update', before: { budget: p.budget, due: p.due }, after: { budget: n.budget, due: n.due }, branch: p.branchId }, db);
      return { project: n };
    });
  }
  async function status(ctx, id, b) {
    const user = ctx.user; need(user, MANAGE, 'change project status'); const to = text(b.status, 20);
    return tx(async (db) => {
      const p = await getP(db, user, id, true); if (!(NEXT[to] || NEXT[p.status]).length && !NEXT[to]) throw E('PRJ_BAD_STATUS', 'Unknown status', 422);
      if (!NEXT[p.status].includes(to)) throw E('PRJ_BAD_STATUS', `A ${p.status} project cannot go to ${to}`, 409);
      if (to === 'done') { const open = (await q(`select data->>'title' as t from records where coll = 'tasks' and data->>'project' = $1 and data->>'status' in ('open','doing')`, [id], db)).rows; if (open.length) throw E('PRJ_OPEN_TASKS', 'Finish or cancel these tasks first: ' + open.slice(0, 5).map((x) => x.t).join(', '), 409); }
      if (to === 'cancelled') await q(`update records set data = jsonb_set(data, '{status}', '"cancelled"'), u = $2 where coll = 'tasks' and data->>'project' = $1 and data->>'status' in ('open','doing')`, [id, Date.now()], db);
      const n = { ...p, status: to, u: Date.now(), ...(to === 'done' ? { doneOn: day() } : {}) };
      await q(`update records set data = $2, u = $3 where coll = 'projects' and id = $1`, [id, JSON.stringify(n), n.u], db);
      await audit(ctx, { module: 'projects', entity: 'project', record: id, action: 'status', before: { status: p.status }, after: { status: to }, branch: p.branchId }, db);
      return { project: n };
    });
  }
  async function taskAdd(ctx, id, b) {
    const user = ctx.user; need(user, MANAGE, 'add project tasks'); const title = text(b.title, 160), pri = text(b.priority, 10) || 'normal';
    if (!title) throw E('PRJ_TITLE', 'Describe the task', 422); if (!PRI.includes(pri)) throw E('PRJ_BAD_PRIORITY', 'Priority must be low, normal, high or urgent', 422);
    if (!isDay(b.start) || !isDay(b.due) || b.due < b.start) throw E('PRJ_BAD_DATE', 'The due date must not be before the start', 422);
    return tx(async (db) => {
      const p = await getP(db, user, id, true); if (!OPEN.includes(p.status)) throw E('PRJ_CLOSED', `Tasks cannot be added to a ${p.status} project`, 409);
      const ow = await activeUser(db, user, text(b.owner, 60) || p.owner); if (!ow) throw E('PRJ_BAD_OWNER', 'Assign the task to an active user', 422);
      const stamp = Date.now(), tid = rid('TK'), no = await numberFor(db, user, p.branchId, 'TSK');
      const t = { id: tid, no, branchId: p.branchId, kind: 'manual', title, desc: `Project ${p.no}: ${p.name}`, priority: pri, owner: String(ow.id), ownerRole: '', due: b.due, start: b.start, status: 'open', createdBy: user.name || user.id, created: day(), comments: [], project: id, t: stamp, u: stamp, src: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('tasks',$1,$2,$3,$4,$5)`, [tid, JSON.stringify(t), stamp, p.branchId, user.company], db);
      await audit(ctx, { module: 'projects', entity: 'task', record: tid, action: 'create', after: { project: p.no, title }, branch: p.branchId }, db);
      return { task: t };
    });
  }
  async function taskSet(ctx, id, b) {
    const user = ctx.user; need(user, VIEW, 'update tasks'); const to = text(b.status, 12);
    if (!['open', 'doing', 'done', 'cancelled'].includes(to)) throw E('PRJ_BAD_STATUS', 'Unknown task status', 422);
    return tx(async (db) => {
      const r = (await q(`select data from records where coll = 'tasks' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0]; if (!r || !r.data.project) throw E('PRJ_NO_TASK', 'No such project task', 404);
      const t = r.data; if (!seeBranch(user, t.branchId)) throw E('ERP_FORBIDDEN', 'Another branch', 403);
      if (!MANAGE.includes(user.role) && t.owner !== user.id) throw E('ERP_FORBIDDEN', 'Only the person it is assigned to, or a manager, can update a task', 403);
      if (['done', 'cancelled'].includes(t.status)) throw E('PRJ_TASK_CLOSED', `This task is already ${t.status}`, 409); if (to === t.status) throw E('PRJ_SAME', 'The task is already at that status', 409);
      if (to === 'cancelled' && !MANAGE.includes(user.role)) throw E('ERP_FORBIDDEN', 'Only a manager can cancel a task', 403);
      const p = await getP(db, user, t.project); if (!OPEN.includes(p.status) && p.status !== 'on_hold') throw E('PRJ_CLOSED', `The project is ${p.status}`, 409);
      const n = { ...t, status: to, u: Date.now(), ...(to === 'done' ? { doneOn: day(), doneBy: user.name || user.id } : {}) }; if (text(b.note, 300)) n.comments = [...(t.comments || []), { at: Date.now(), by: user.name || user.id, txt: text(b.note, 300) }];
      await q(`update records set data = $2, u = $3 where coll = 'tasks' and id = $1`, [id, JSON.stringify(n), n.u], db);
      await audit(ctx, { module: 'projects', entity: 'task', record: id, action: to, branch: t.branchId }, db);
      return { task: n };
    });
  }
  async function logTime(ctx, id, b) {
    const user = ctx.user; need(user, VIEW, 'log time'); const hours = num(b.hours), date = text(b.date, 10);
    if (!(hours > 0 && hours <= 24)) throw E('PRJ_BAD_HOURS', 'Hours must be above 0 and at most 24', 422); if (!isDay(date) || date > day()) throw E('PRJ_BAD_DATE', 'Choose a date that is not in the future', 422);
    return tx(async (db) => {
      const p = await getP(db, user, id, true); if (!OPEN.includes(p.status)) throw E('PRJ_CLOSED', `Time cannot be logged on a ${p.status} project`, 409);
      let rate = p.rate; if (b.rate !== undefined && b.rate !== '' && Number(b.rate) !== p.rate) { if (!MANAGE.includes(user.role)) throw E('ERP_FORBIDDEN', 'Only a manager can use a different hourly cost than the project rate', 403); rate = num(b.rate); if (!(rate >= 0)) throw E('PRJ_BAD_AMOUNT', 'Rate cannot be negative', 422); }
      const clash = Number((await q(`select coalesce(sum((data->>'hours')::numeric),0) as h from records where coll = 'ptime' and data->>'user' = $1 and data->>'date' = $2`, [user.id, date], db)).rows[0].h);
      if (clash + hours > 24) throw E('PRJ_DAY_FULL', `You already logged ${clash} hours on ${date}; a day has 24`, 409);
      const stamp = Date.now(), tid = rid('PT'), d = { id: tid, project: id, user: user.id, userName: user.name || '', date, hours: r2(hours), rate: r2(rate), note: text(b.note, 200), branchId: p.branchId, t: stamp, u: stamp, src: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('ptime',$1,$2,$3,$4,$5)`, [tid, JSON.stringify(d), stamp, p.branchId, user.company], db);
      const s = await stats(db, p); await audit(ctx, { module: 'projects', entity: 'time', record: tid, action: 'log', after: { project: p.no, hours }, branch: p.branchId }, db);
      return { time: d, health: s.health, overBudget: p.budget > 0 && s.actual > p.budget };
    });
  }
  async function addCost(ctx, id, b) {
    const user = ctx.user; need(user, MANAGE, 'add project costs'); const amount = num(b.amount), desc = text(b.desc, 200), date = text(b.date, 10) || day();
    if (!(amount > 0)) throw E('PRJ_BAD_AMOUNT', 'Enter an amount above zero', 422); if (!desc) throw E('PRJ_DESC', 'Say what it was for', 422); if (!isDay(date)) throw E('PRJ_BAD_DATE', 'Choose a date', 422);
    return tx(async (db) => {
      const p = await getP(db, user, id, true); if (!OPEN.includes(p.status)) throw E('PRJ_CLOSED', `Costs cannot be added to a ${p.status} project`, 409);
      const stamp = Date.now(), cid = rid('PC'), d = { id: cid, project: id, date, amount: r2(amount), desc, by: user.name || user.id, branchId: p.branchId, t: stamp, u: stamp, src: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('pcosts',$1,$2,$3,$4,$5)`, [cid, JSON.stringify(d), stamp, p.branchId, user.company], db);
      const s = await stats(db, p); await audit(ctx, { module: 'projects', entity: 'cost', record: cid, action: 'add', after: { project: p.no, amount }, branch: p.branchId }, db);
      return { cost: d, health: s.health, overBudget: p.budget > 0 && s.actual > p.budget };
    });
  }
  async function list(user, P) {
    need(user, VIEW, 'see projects'); const w = [`coll = 'projects'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } else if (P.branch) { a.push(P.branch); w.push(`branch_id = $${a.length}`); }
    if (P.status) { a.push(P.status); w.push(`data->>'status' = $${a.length}`); }
    const rows = (await q(`select data from records where ${w.join(' and ')} order by u desc limit 500`, a)).rows.map((r) => r.data), out = [];
    for (const p of rows) out.push({ ...p, ...(await stats(pool, p)) }); return { rows: out };
  }
  async function get(user, id) {
    need(user, VIEW, 'see projects'); const p = await getP(pool, user, id), g = async (c) => (await q(`select data from records where coll = $1 and data->>'project' = $2 order by u desc`, [c, id])).rows.map((r) => r.data);
    return { project: p, stats: await stats(pool, p), tasks: await g('tasks'), time: await g('ptime'), costs: await g('pcosts') };
  }
  async function tasks(user, P) {
    need(user, VIEW, 'see tasks'); const w = [`coll = 'tasks'`, 'company_id = $1', `data->>'project' is not null`], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); }
    if (P.project) { a.push(P.project); w.push(`data->>'project' = $${a.length}`); } if (P.mine) { a.push(user.id); w.push(`data->>'owner' = $${a.length}`); } if (P.open) w.push(`data->>'status' in ('open','doing')`);
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by data->>'due' limit 1000`, a)).rows.map((r) => r.data) };
  }
  // timeline for the Gantt view: every task with a start and due date, positioned in days from the first start
  async function gantt(user, id) {
    need(user, VIEW, 'see projects'); const p = await getP(pool, user, id), rows = (await q(`select data from records where coll = 'tasks' and company_id = $1 and data->>'project' = $2 order by data->>'start', data->>'due'`, [user.company, id])).rows.map((r) => r.data).filter((t) => isDay(t.start) && isDay(t.due));
    const names = Object.fromEntries((await q(`select id::text as id, name from profiles where company_id = $1`, [user.company])).rows.map((r) => [r.id, r.name]));
    const today = day(), D = (d) => Math.round(Date.parse(d) / 864e5);
    if (!rows.length) return { project: { id: p.id, no: p.no, name: p.name }, today, from: '', to: '', days: 0, todayOffset: null, rows: [] };
    const from = rows.reduce((a, t) => (t.start < a ? t.start : a), rows[0].start), to = rows.reduce((a, t) => (t.due > a ? t.due : a), rows[0].due), base = D(from);
    return { project: { id: p.id, no: p.no, name: p.name }, today, from, to, days: D(to) - base + 1, todayOffset: today >= from && today <= to ? D(today) - base : null,
      rows: rows.map((t) => ({ id: t.id, no: t.no, title: t.title, owner: names[t.owner] || '', status: t.status, start: t.start, due: t.due, offset: D(t.start) - base, span: D(t.due) - D(t.start) + 1, late: !['done', 'cancelled'].includes(t.status) && t.due < today })) };
  }
  const w = (f) => async (...a) => { try { return await f(...a); } catch (e) { throw e instanceof WmsError ? e : fromDb(e); } };
  return { gantt: w(gantt), create: w(create), update: w(update), status: w(status), taskAdd: w(taskAdd), taskSet: w(taskSet), logTime: w(logTime), addCost: w(addCost), list: w(list), get: w(get), tasks: w(tasks) };
}
