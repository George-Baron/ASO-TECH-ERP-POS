// HR extras: leave balances (checked when leave is approved), payslips (print page and email through the message queue),
// and recruitment (jobs, applicants, stages, hiring into the employee list). Only administrators and managers.
// Entitlements come from company settings: leaveAnnual, leaveSick (days per year, 0 or empty = not limited), leaveCarry (most days carried over).
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const HR = ['admin', 'manager'];
const STAGES = ['new', 'screening', 'interview', 'offer', 'hired', 'rejected'];
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const eachDay = (a, b) => { const o = []; for (let d = a; d <= b; d = addDays(d, 1)) o.push(d); return o; };
const daysIn = (l, year) => eachDay(l.from, l.to).filter((d) => d.slice(0, 4) === String(year)).length;

export function makeHr2(pool, audit, hr, getNotify) {
  const q = (s, p, db = pool) => db.query(s, p);
  const wrap = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw fromDb(e); } };
  const need = (user) => { if (!HR.includes(user.role)) throw E('ERP_FORBIDDEN', 'Only administrators and managers can use HR and payroll', 403); };
  const seeBranch = (user, b) => !(user.branch && user.branch !== 'ALL' && b !== user.branch);
  const rid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const settings = async (user) => (await q(`select data from records where coll = '_settings' and company_id = $1 limit 1`, [user.company])).rows[0]?.data || {};
  const lim = (st) => ({ annual: Number(st.leaveAnnual) || 0, sick: Number(st.leaveSick) || 0, carry: Number(st.leaveCarry) || 0 });

  // entitlement for one year: full year, or prorated by whole months from the start date in the year of joining
  const entitled = (e, year, days) => {
    if (!days) return 0; const sy = Number((e.start || '').slice(0, 4)), sm = Number((e.start || '').slice(5, 7));
    if (sy > year) return 0; if (sy < year) return days; return r2(days * (13 - sm) / 12);
  };
  const leavesOf = async (user, emp) => (await q(`select data from records where coll = 'leaves' and company_id = $1 and data->>'emp' = $2`, [user.company, emp])).rows.map((r) => r.data);
  function figures(e, leaves, year, L) {
    const out = {};
    for (const type of ['annual', 'sick']) {
      const days = L[type], base = entitled(e, year, days);
      const usedIn = (y, st) => leaves.filter((l) => l.type === type && l.status === st).reduce((a, l) => a + daysIn(l, y), 0);
      let carried = 0;
      if (type === 'annual' && L.carry > 0 && days) carried = Math.min(L.carry, Math.max(0, r2(entitled(e, year - 1, days) - usedIn(year - 1, 'approved'))));
      const used = usedIn(year, 'approved'), pending = usedIn(year, 'pending');
      out[type] = { limited: !!days, entitlement: r2(base), carried: r2(carried), used, pending, left: days ? r2(base + carried - used) : null };
    }
    const other = (t) => leaves.filter((l) => l.type === t && l.status === 'approved').reduce((a, l) => a + daysIn(l, year), 0);
    out.unpaid = { used: other('unpaid') }; out.other = { used: other('other') };
    return out;
  }
  async function balances(user, P) {
    need(user); const year = Number(P.year) || new Date().getUTCFullYear(), L = lim(await settings(user));
    const w = [`coll = 'employees'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } else if (P.branch) { a.push(P.branch); w.push(`branch_id = $${a.length}`); }
    const emps = (await q(`select data from records where ${w.join(' and ')} order by id limit 1000`, a)).rows.map((r) => r.data).filter((e) => !e.end || e.end.slice(0, 4) >= String(year));
    const rows = []; for (const e of emps) rows.push({ emp: e.id, name: e.name, branchId: e.branchId, ...figures(e, await leavesOf(user, e.id), year, L) });
    return { year, limits: L, rows };
  }
  // approve with a balance check. An administrator may approve over the balance by saying so (override), which is recorded.
  async function decide(ctx, id, b) {
    const user = ctx.user; need(user);
    if (b.decision === 'approve') {
      const l = (await q(`select data from records where coll = 'leaves' and id = $1 and company_id = $2`, [id, user.company])).rows[0]?.data;
      if (l && l.status === 'pending' && seeBranch(user, l.branchId) && ['annual', 'sick'].includes(l.type)) {
        const L = lim(await settings(user)), e = (await q(`select data from records where coll = 'employees' and id = $1 and company_id = $2`, [l.emp, user.company])).rows[0]?.data;
        if (e && L[l.type]) {
          const years = [...new Set([l.from.slice(0, 4), l.to.slice(0, 4)])].map(Number), all = await leavesOf(user, l.emp);
          for (const y of years) {
            const f = figures(e, all, y, L)[l.type], ask = daysIn(l, y);
            if (ask > f.left) {
              if (b.override === true && user.role === 'admin') await audit(ctx, { module: 'hr', entity: 'leave', record: id, action: 'override', after: { type: l.type, year: y, asked: ask, left: f.left }, branch: l.branchId });
              else throw E('HR_NO_BALANCE', `${e.name} has ${f.left} ${l.type} day(s) left for ${y} and this asks for ${ask}.${user.role === 'admin' ? ' An administrator can approve it anyway.' : ''}`, 409);
            }
          }
        }
      }
    }
    return hr.leaveDecide(ctx, id, b);
  }

  // ---- payslips ----
  const company = async (user) => { const s = await settings(user); return text(s.company || s.name || s.biz, 80) || 'ASO-TECH SERVICES'; };
  async function slipData(user, payId, empId) {
    need(user); const p = (await q(`select data from records where coll = 'payruns' and id = $1 and company_id = $2`, [payId, user.company])).rows[0]?.data;
    if (!p || !seeBranch(user, p.branchId)) throw E('HR_NO_PAYROLL', 'No such payroll', 404);
    if (!['posted', 'paid'].includes(p.status)) throw E('HR_BAD_STATE', 'Payslips are available once the payroll is posted', 409);
    const line = (p.lines || []).find((x) => x.emp === empId); if (!line) throw E('HR_NO_EMPLOYEE', 'That employee is not in this payroll', 404);
    const e = (await q(`select data from records where coll = 'employees' and id = $1 and company_id = $2`, [empId, user.company])).rows[0]?.data || {};
    return { p, line, e, co: await company(user) };
  }
  async function slipPrint(user, payId, empId) {
    const { p, line, e, co } = await slipData(user, payId, empId), row = (a, b, c) => `<tr><td>${a}</td><td class="n">${b}</td><td class="n">${c || ''}</td></tr>`;
    const html = `<!doctype html><meta charset="utf-8"><title>Payslip ${esc(p.no)} ${esc(line.name)}</title><style>body{font:14px/1.45 system-ui,sans-serif;margin:32px;color:#111;max-width:640px}h1{margin:0 0 4px}table{border-collapse:collapse;width:100%;margin-top:16px}th,td{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left}.n{text-align:right}.t td{font-weight:700;border-top:2px solid #111}@media print{button{display:none}}</style><button onclick="print()">Print or save as PDF</button><h1>${esc(co)}</h1><div>Payslip for ${esc(p.month)} (payroll ${esc(p.no)})</div><div>${esc(line.name)}${e.title ? ' · ' + esc(e.title) : ''}</div><table><tr><th>Item</th><th class="n">Amount</th><th></th></tr>${row('Monthly salary', money(line.salary))}${line.offDays ? row(`Unpaid or absent days (${line.offDays})`, '-' + money(line.deduct)) : ''}${row('Gross pay', money(line.gross))}${line.pension ? row('Pension', '-' + money(line.pension)) : ''}${line.tax ? row('Income tax', '-' + money(line.tax)) : ''}<tr class="t"><td>Net pay</td><td class="n">${money(line.net)}</td><td></td></tr></table>`;
    return { html };
  }
  async function slipEmail(ctx, payId, b = {}) {
    const user = ctx.user; need(user); const notify = getNotify(); const only = b.emp ? text(b.emp, 60) : '';
    const p = (await q(`select data from records where coll = 'payruns' and id = $1 and company_id = $2`, [payId, user.company])).rows[0]?.data;
    if (!p || !seeBranch(user, p.branchId)) throw E('HR_NO_PAYROLL', 'No such payroll', 404);
    if (!['posted', 'paid'].includes(p.status)) throw E('HR_BAD_STATE', 'Payslips can be emailed once the payroll is posted', 409);
    const co = await company(user), sent = [], skipped = [];
    for (const line of p.lines || []) {
      if (only && line.emp !== only) continue;
      const e = (await q(`select data from records where coll = 'employees' and id = $1 and company_id = $2`, [line.emp, user.company])).rows[0]?.data || {};
      if (!e.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e.email)) { skipped.push({ emp: line.emp, name: line.name, why: 'no email address' }); continue; }
      const body = `Dear ${line.name},\n\nYour payslip for ${p.month} from ${co}:\n\nMonthly salary: ${money(line.salary)}\n${line.offDays ? `Unpaid or absent days (${line.offDays}): -${money(line.deduct)}\n` : ''}Gross pay: ${money(line.gross)}\n${line.pension ? `Pension: -${money(line.pension)}\n` : ''}${line.tax ? `Income tax: -${money(line.tax)}\n` : ''}Net pay: ${money(line.net)}\n\nIf anything looks wrong, please speak to HR.\n${co}`;
      const mid = await notify.enqueue(user.company, 'email', e.email, `Payslip ${p.month} from ${co}`, body, `payslip:${p.no}:${line.emp}`);
      if (mid) sent.push({ emp: line.emp, name: line.name, to: e.email }); else skipped.push({ emp: line.emp, name: line.name, why: 'address not accepted' });
    }
    if (only && !sent.length && !skipped.length) throw E('HR_NO_EMPLOYEE', 'That employee is not in this payroll', 404);
    await audit(ctx, { module: 'hr', entity: 'payslips', record: payId, action: 'email', after: { sent: sent.length, skipped: skipped.length }, branch: p.branchId });
    return { queued: sent.length, sent, skipped, channels: notify.channels() };
  }

  // ---- recruitment ----
  const jobOf = async (user, id, db = pool, lock) => { const r = (await q(`select data from records where coll = 'jobs' and id = $1 and company_id = $2${lock ? ' for update' : ''}`, [id, user.company], db)).rows[0]; if (!r || r.data.del) throw E('HR_NO_JOB', 'No such job', 404); if (!seeBranch(user, r.data.branchId)) throw E('ERP_FORBIDDEN', 'Another branch', 403); return r.data; };
  const put = (coll, o, user, db = pool) => q(`insert into records(coll,id,data,u,branch_id,company_id) values ($1,$2,$3,$4,$5,$6) on conflict (coll,id) do update set data = excluded.data, u = excluded.u`, [coll, o.id, JSON.stringify(o), o.u, o.branchId, user.company], db);
  function branchOf(user, b) { const want = text(b, 60); if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; } if (!want) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); return want; }
  async function jobSave(ctx, b) {
    const user = ctx.user; need(user); const title = text(b.title, 100); if (!title) throw E('ERP_BAD_INPUT', 'Give the job a title', 422);
    const open = Math.round(Number(b.open == null || b.open === '' ? 1 : b.open)); if (!(open >= 1 && open <= 500)) throw E('ERP_BAD_INPUT', 'Number of openings must be 1 or more', 422);
    const status = text(b.status, 10) || 'open'; if (!['open', 'closed'].includes(status)) throw E('ERP_BAD_INPUT', 'Status must be open or closed', 422);
    const old = b.id ? await jobOf(user, text(b.id, 60)) : null, stamp = Date.now();
    const j = { ...(old || { id: rid('JB'), t: stamp, hist: [], by: user.id, src: 'server' }), title, dept: text(b.dept, 60), open, status, descr: text(b.descr, 1000), branchId: old ? old.branchId : branchOf(user, b.branch), u: stamp };
    await put('jobs', j, user); await audit(ctx, { module: 'hr', entity: 'job', record: j.id, action: old ? 'update' : 'create', after: { title, open, status }, branch: j.branchId });
    return { job: j };
  }
  async function jobList(user, P) {
    need(user); const rows = (await q(`select data from records where coll = 'jobs' and company_id = $1 order by u desc limit 500`, [user.company])).rows.map((r) => r.data).filter((j) => !j.del && seeBranch(user, j.branchId) && (!P.status || j.status === P.status));
    const ap = (await q(`select data from records where coll = 'applicants' and company_id = $1`, [user.company])).rows.map((r) => r.data).filter((a) => !a.del);
    return { rows: rows.map((j) => ({ ...j, applicants: ap.filter((a) => a.job === j.id && a.status !== 'rejected').length, hired: ap.filter((a) => a.job === j.id && a.status === 'hired').length })) };
  }
  async function appAdd(ctx, b) {
    const user = ctx.user; need(user); const name = text(b.name, 100), phone = text(b.phone, 40), email = text(b.email, 120).toLowerCase();
    if (!name) throw E('ERP_BAD_INPUT', 'Enter the applicant\'s name', 422); if (!phone && !email) throw E('ERP_BAD_INPUT', 'Enter a phone number or an email address', 422);
    if (email && !/^\S+@\S+\.\S+$/.test(email)) throw E('HR_BAD_EMAIL', 'That email address does not look right', 422);
    const j = await jobOf(user, text(b.job, 60)); if (j.status !== 'open') throw E('HR_JOB_CLOSED', 'This job is closed', 409);
    const dup = (await q(`select 1 from records where coll = 'applicants' and company_id = $1 and data->>'job' = $2 and coalesce(data->>'status','') <> 'rejected' and coalesce((data->>'del')::boolean,false) = false and ((($3 <> '') and data->>'phone' = $3) or (($4 <> '') and lower(coalesce(data->>'email','')) = $4)) limit 1`, [user.company, j.id, phone, email])).rows[0];
    if (dup) throw E('HR_APPLIED', 'This person has already applied for this job', 409);
    const stamp = Date.now(), a = { id: rid('AP'), job: j.id, name, phone, email, source: text(b.source, 40), note: text(b.note, 500), status: 'new', hist: [{ t: stamp, by: user.name || user.id, txt: 'Applied' }], t: stamp, u: stamp, branchId: j.branchId, src: 'server' };
    await put('applicants', a, user); await audit(ctx, { module: 'hr', entity: 'applicant', record: a.id, action: 'create', after: { job: j.id, name }, branch: j.branchId });
    return { applicant: a };
  }
  async function appList(user, P) {
    need(user); const jobs = Object.fromEntries((await q(`select id, data->>'title' as t from records where coll = 'jobs' and company_id = $1`, [user.company])).rows.map((r) => [r.id, r.t]));
    const rows = (await q(`select data from records where coll = 'applicants' and company_id = $1 order by u desc limit 1000`, [user.company])).rows.map((r) => r.data)
      .filter((a) => !a.del && seeBranch(user, a.branchId) && (!P.job || a.job === P.job) && (!P.status || a.status === P.status));
    return { rows: rows.map((a) => ({ ...a, jobTitle: jobs[a.job] || a.job })) };
  }
  async function appStage(ctx, id, b) {
    const user = ctx.user; need(user); const to = text(b.stage, 20); if (!STAGES.includes(to) || to === 'hired') throw E('ERP_BAD_INPUT', 'Choose new, screening, interview, offer or rejected. Use Hire to hire.', 422);
    const c = await pool.connect();
    try {
      await c.query('begin'); const r = (await q(`select data from records where coll = 'applicants' and id = $1 and company_id = $2 for update`, [id, user.company], c)).rows[0];
      if (!r) throw E('HR_NO_APPLICANT', 'No such applicant', 404); const a = r.data; if (!seeBranch(user, a.branchId)) throw E('ERP_FORBIDDEN', 'Another branch', 403);
      if (a.status === 'hired') throw E('HR_APPLICANT_DONE', 'This person is already hired', 409);
      const n = { ...a, status: to, u: Date.now(), hist: [...(a.hist || []), { t: Date.now(), by: user.name || user.id, txt: `Moved to ${to}${b.note ? ': ' + text(b.note, 200) : ''}` }] };
      await put('applicants', n, user, c); await audit(ctx, { module: 'hr', entity: 'applicant', record: id, action: 'stage', after: { stage: to }, branch: a.branchId }, c); await c.query('commit'); return { applicant: n };
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  }
  // hiring creates the employee through the normal HR service, then marks the applicant hired and closes the job when it is filled
  async function appHire(ctx, id, b) {
    const user = ctx.user; need(user); const a = (await q(`select data from records where coll = 'applicants' and id = $1 and company_id = $2`, [id, user.company])).rows[0]?.data;
    if (!a) throw E('HR_NO_APPLICANT', 'No such applicant', 404); if (!seeBranch(user, a.branchId)) throw E('ERP_FORBIDDEN', 'Another branch', 403);
    if (a.status === 'hired') throw E('HR_APPLICANT_DONE', 'This person is already hired', 409); if (a.status === 'rejected') throw E('HR_APPLICANT_DONE', 'This applicant was rejected. Move them back to a stage first.', 409);
    const j = await jobOf(user, a.job);
    const created = await hr.empCreate(ctx, { name: a.name, title: text(b.title, 80) || j.title, phone: a.phone, email: a.email, salary: b.salary, start: b.start, branch: a.branchId });
    const emp = created.employee || created, c = await pool.connect();
    try {
      await c.query('begin'); const n = { ...a, status: 'hired', emp: emp.id, u: Date.now(), hist: [...(a.hist || []), { t: Date.now(), by: user.name || user.id, txt: 'Hired' }] };
      await put('applicants', n, user, c);
      const filled = (await q(`select count(*)::int as n from records where coll = 'applicants' and company_id = $1 and data->>'job' = $2 and data->>'status' = 'hired'`, [user.company, j.id], c)).rows[0].n;
      if (filled >= j.open && j.status === 'open') await put('jobs', { ...j, status: 'closed', u: Date.now() }, user, c);
      await audit(ctx, { module: 'hr', entity: 'applicant', record: id, action: 'hire', after: { emp: emp.id, job: j.id }, branch: a.branchId }, c); await c.query('commit'); return { applicant: n, employee: emp };
    } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  }
  return { leaveBalances: wrap(balances), leaveDecideChecked: wrap(decide), slipPrint: wrap(slipPrint), slipEmail: wrap(slipEmail), jobSave: wrap(jobSave), jobList: wrap(jobList), appAdd: wrap(appAdd), appList: wrap(appList), appStage: wrap(appStage), appHire: wrap(appHire) };
}
