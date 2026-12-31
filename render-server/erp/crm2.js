// CRM extras: follow-up tasks (collection crmtasks), lead import (checked first, saved only when asked) and CSV export of leads and customers.
// Tasks can be about a lead or a customer. The owner of a task or a manager can change it; a sales person sees only their own tasks.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const EDIT = ['admin', 'manager', 'sales'], VIEW = ['admin', 'manager', 'sales', 'accounts'], BOSS = ['admin', 'manager'];
const MAX = 1000;
const day = () => new Date().toISOString().slice(0, 10);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
const csvCell = (v) => { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };

export function makeCrm2(pool, audit, crm) {
  const q = (s, p, db = pool) => db.query(s, p);
  const wrap = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw fromDb(e); } };
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const seeBranch = (user, b) => !(user.branch && user.branch !== 'ALL' && b !== user.branch);
  const rid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const put = (t, user, db = pool) => q(`insert into records(coll,id,data,u,branch_id,company_id) values ('crmtasks',$1,$2,$3,$4,$5) on conflict (coll,id) do update set data = excluded.data, u = excluded.u`, [t.id, JSON.stringify(t), t.u, t.branchId, user.company], db);

  async function taskCreate(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'add follow-up tasks'); const title = text(b.title, 160), due = text(b.due, 10);
    if (!title) throw E('ERP_BAD_INPUT', 'Say what needs to be done', 422); if (!isDay(due)) throw E('ERP_BAD_INPUT', 'Choose the due date', 422);
    const lead = text(b.lead, 60), partner = text(b.partner, 60); if (!lead && !partner) throw E('ERP_BAD_INPUT', 'Choose the lead or customer this is about', 422);
    let branch, who = '';
    if (lead) { const l = (await q(`select data from records where coll = 'leads' and id = $1 and company_id = $2`, [lead, user.company])).rows[0]?.data; if (!l) throw E('ERP_NOT_FOUND', 'No such lead', 404); if (!seeBranch(user, l.branchId)) throw E('ERP_FORBIDDEN', 'Another branch', 403); branch = l.branchId; who = l.name; }
    else { const p = (await q(`select data, branch_id from records where coll = 'partners' and id = $1 and company_id = $2`, [partner, user.company])).rows[0]; if (!p || p.data.type === 'vendor') throw E('ERP_NOT_FOUND', 'No such customer', 404); branch = user.branch && user.branch !== 'ALL' ? user.branch : text(b.branch, 60) || p.branch_id || ''; if (!branch) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); if (!seeBranch(user, branch)) throw E('ERP_FORBIDDEN', 'Another branch', 403); who = p.data.name; }
    let owner = user.id, ownerName = user.name || '';
    if (b.owner && b.owner !== user.id) {
      if (!BOSS.includes(user.role)) throw E('ERP_FORBIDDEN', 'Only a manager can give a task to someone else', 403);
      const o = (await q(`select id, name from profiles where id::text = $1 and company_id = $2 and active`, [text(b.owner, 60), user.company])).rows[0]; if (!o) throw E('ERP_NOT_FOUND', 'No such active user', 404); owner = String(o.id); ownerName = o.name || '';
    }
    const stamp = Date.now(), t = { id: rid('CT'), title, due, lead, partner, who, branchId: branch, owner, ownerName, status: 'open', note: text(b.note, 300), by: user.id, created: day(), t: stamp, u: stamp, src: 'server' };
    await put(t, user); await audit(ctx, { module: 'crm', entity: 'task', record: t.id, action: 'create', after: { title, due, owner }, branch });
    return { task: t };
  }
  async function taskList(user, P) {
    need(user, VIEW, 'see follow-up tasks'); const today = day();
    let rows = (await q(`select data from records where coll = 'crmtasks' and company_id = $1 order by data->>'due' limit 2000`, [user.company])).rows.map((r) => r.data).filter((t) => seeBranch(user, t.branchId));
    if (!BOSS.includes(user.role) || P.mine === '1') rows = rows.filter((t) => t.owner === user.id);
    if (P.status) rows = rows.filter((t) => t.status === P.status); if (P.lead) rows = rows.filter((t) => t.lead === P.lead); if (P.partner) rows = rows.filter((t) => t.partner === P.partner);
    if (P.overdue === '1') rows = rows.filter((t) => t.status === 'open' && t.due < today);
    return { today, rows: rows.map((t) => ({ ...t, overdue: t.status === 'open' && t.due < today })), overdue: rows.filter((t) => t.status === 'open' && t.due < today).length };
  }
  async function taskStep(ctx, id, step, b = {}) {
    const user = ctx.user; need(user, EDIT, 'change follow-up tasks'); const c = await pool.connect();
    try {
      await c.query('begin'); const r = (await q(`select data from records where coll = 'crmtasks' and id = $1 and company_id = $2 for update`, [id, user.company], c)).rows[0];
      if (!r) throw E('ERP_NOT_FOUND', 'No such task', 404); const t = r.data; if (!seeBranch(user, t.branchId)) throw E('ERP_FORBIDDEN', 'Another branch', 403);
      if (!BOSS.includes(user.role) && t.owner !== user.id) throw E('ERP_FORBIDDEN', 'Only the owner of a task or a manager can change it', 403);
      const n = { ...t, u: Date.now() };
      if (step === 'done') { if (t.status !== 'open') throw E('CRM_TASK_STATE', `This task is already ${t.status}`, 409); n.status = 'done'; n.doneOn = day(); n.result = text(b.result, 300); }
      else if (step === 'cancel') { if (t.status !== 'open') throw E('CRM_TASK_STATE', `This task is already ${t.status}`, 409); n.status = 'cancelled'; }
      else if (step === 'reopen') { if (t.status === 'open') throw E('CRM_TASK_STATE', 'This task is already open', 409); n.status = 'open'; delete n.doneOn; }
      else if (step === 'move') { if (!isDay(b.due)) throw E('ERP_BAD_INPUT', 'Choose the new due date', 422); if (t.status !== 'open') throw E('CRM_TASK_STATE', 'Only open tasks can be moved', 409); n.due = b.due; }
      else throw E('ERP_NOT_FOUND', 'Unknown step', 404);
      await put(n, user, c); await audit(ctx, { module: 'crm', entity: 'task', record: id, action: step, after: { status: n.status, due: n.due }, branch: t.branchId }, c); await c.query('commit'); return { task: n };
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  }

  // ---- lead import (check first) and exports
  async function leadImport(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'import leads'); const rows = Array.isArray(b.rows) ? b.rows : [];
    if (!rows.length) throw E('ERP_BAD_INPUT', 'Nothing to import', 422); if (rows.length > MAX) throw E('ERP_BAD_INPUT', `Import at most ${MAX} rows at a time`, 422);
    const branch = user.branch && user.branch !== 'ALL' ? user.branch : text(b.branch, 60); if (!branch) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400);
    const commit = b.commit === true, open = (await q(`select data from records where coll = 'leads' and company_id = $1 and data->>'stage' not in ('won','lost')`, [user.company])).rows.map((r) => r.data);
    const emails = new Set(open.map((l) => (l.email || '').toLowerCase()).filter(Boolean)), phones = new Set(open.map((l) => l.phone).filter(Boolean)), out = []; let errors = 0, skipped = 0, added = 0;
    for (let i = 0; i < rows.length; i++) {
      const x = rows[i] || {}, name = text(x.name, 120), email = text(x.email, 120).toLowerCase(), phone = text(x.phone, 40), v = x.value === '' || x.value == null ? 0 : Number(x.value);
      let err = ''; if (!name) err = 'Name is required'; else if (email && !/^\S+@\S+\.\S+$/.test(email)) err = 'Email address does not look right'; else if (!(v >= 0) || !Number.isFinite(v)) err = 'Value must be a number, 0 or more';
      else if (x.next && !isDay(x.next)) err = 'Next follow-up must be a date';
      if (err) { errors++; out.push({ row: i + 1, status: 'error', error: err }); continue; }
      if ((email && emails.has(email)) || (phone && phones.has(phone))) { skipped++; out.push({ row: i + 1, status: 'skipped', error: 'An open lead already has this email or phone' }); continue; }
      if (email) emails.add(email); if (phone) phones.add(phone); added++; out.push({ row: i + 1, status: 'new', name, _x: { name, company: text(x.company, 120), phone, email, source: text(x.source, 60) || 'import', value: v, next: x.next || '' } });
    }
    if (errors) return { committed: false, added: 0, skipped, errors, results: out.map(({ _x, ...r }) => r), note: 'Nothing was saved because some rows have errors. Fix them and try again.' };
    if (commit) { for (const r of out) if (r.status === 'new') await crm.leadCreate(ctx, { ...r._x, branch, allowDuplicate: true }); await audit(ctx, { module: 'crm', entity: 'lead', record: 'import', action: 'import', after: { added, skipped }, branch }); }
    return { committed: commit, added, skipped, errors: 0, results: out.map(({ _x, ...r }) => r), note: commit ? `${added} lead(s) saved, ${skipped} skipped.` : `Checked only. ${added} would be saved, ${skipped} skipped. Nothing was saved.` };
  }
  async function leadExport(user, P) {
    need(user, VIEW, 'export leads'); const data = (await crm.leadList(user, P)).rows || [];
    return { filename: `leads-${day()}.csv`, csv: ['no,name,company,phone,email,source,stage,value,owner,next follow-up'].concat(data.map((l) => [l.no, l.name, l.company, l.phone, l.email, l.source, l.stage, l.value, l.ownerName, l.next || ''].map(csvCell).join(','))).join('\n') };
  }
  async function custExport(user, P) {
    need(user, VIEW, 'export customers'); const data = (await crm.customers(user, P)).rows || [];
    return { filename: `customers-${day()}.csv`, csv: ['name,phone,email,orders,total,last purchase,contacts'].concat(data.map((c) => [c.name, c.phone, c.email, c.orders, c.total, c.last, c.contacts].map(csvCell).join(','))).join('\n') };
  }
  return { taskCreate: wrap(taskCreate), taskList: wrap(taskList), taskStep: wrap(taskStep), leadImport: wrap(leadImport), leadExport: wrap(leadExport), custExport: wrap(custExport) };
}
