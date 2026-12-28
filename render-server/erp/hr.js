// HR and payroll service (module 8): employees, attendance, leave, monthly payroll with maker-checker and accounting.
// Records stay in the shapes the app uses: employees, attend, leaves, payruns. Only administrators and managers may see or change HR data.
// Payroll accounts: 6020 salaries expense, 2320 salaries payable (net pay), 2310 deductions payable (pension and tax). Gift cards keep 2300.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const HR = ['admin', 'manager'];
const STATUS = ['present', 'late', 'absent', 'leave', 'off'];
const LTYPE = ['annual', 'sick', 'unpaid', 'other'];
const day = () => new Date().toISOString().slice(0, 10);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(m || '');
const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };
const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const eachDay = (a, b) => { const o = []; for (let d = a; d <= b; d = addDays(d, 1)) o.push(d); return o; };
const ACCOUNTS = [['6020', 'Salaries Expense', 'expense'], ['2310', 'Payroll Deductions Payable', 'liability'], ['2320', 'Salaries Payable', 'liability']];

export function makeHr(pool, audit, ledger) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const rid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const need = (user) => { if (!HR.includes(user.role)) throw E('ERP_FORBIDDEN', 'Only administrators and managers can use HR and payroll', 403); };
  const branchOf = (user, b) => {
    const want = text(b, 60);
    if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; }
    if (!want) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); return want;
  };
  const seeBranch = (user, b) => !(user.branch && user.branch !== 'ALL' && b !== user.branch);
  const numberFor = async (db, user, branch, key) => { const code = text((await q(`select data from records where coll = 'branches' and id = $1`, [branch], db)).rows[0]?.data.code, 10) || branch; return (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, key, '', `${key}-${code}-S`, 4], db)).rows[0].n; };
  const settings = async (db, user) => (await q(`select data from records where coll = '_settings' and company_id = $1 limit 1`, [user.company], db)).rows[0]?.data || {};
  const active = (e, d) => e.start <= d && (!e.end || e.end >= d);
  const getEmp = async (db, user, id, lock) => {
    const r = (await q(`select data from records where coll = 'employees' and id = $1 and company_id = $2${lock ? ' for update' : ''}`, [id, user.company], db)).rows[0];
    if (!r) throw E('HR_NO_EMPLOYEE', 'No such employee', 404); if (!seeBranch(user, r.data.branchId)) throw E('ERP_FORBIDDEN', 'That employee belongs to another branch', 403); return r.data;
  };
  // a month with a posted or paid payroll run for the branch is locked for attendance and leave changes
  const locked = async (db, user, branch, from, to) => {
    for (const m of new Set([from.slice(0, 7), to.slice(0, 7)])) {
      const r = (await q(`select data->>'no' as no from records where coll = 'payruns' and company_id = $1 and data->>'branchId' = $2 and data->>'month' = $3 and data->>'status' in ('posted','paid') limit 1`, [user.company, branch, m], db)).rows[0];
      if (r) throw E('HR_PAY_LOCKED', `Payroll ${r.no} for ${m} is already posted, so this cannot change`, 409);
    }
  };

  // ---- employees ----
  function cleanEmp(b, partial) {
    const o = {};
    for (const [k, n] of [['name', 120], ['title', 80], ['phone', 40], ['email', 120]]) if (!partial || b[k] !== undefined) o[k] = text(b[k], n);
    if (!partial || b.salary !== undefined) { const s = num(b.salary === '' || b.salary == null ? 0 : b.salary); if (!(s >= 0)) throw E('HR_BAD_SALARY', 'Salary cannot be negative', 422); o.salary = r2(s); }
    if (!partial || b.start !== undefined) { if (!isDay(b.start)) throw E('HR_BAD_DATE', 'Start date is required', 422); o.start = b.start; }
    if (b.end !== undefined) { if (b.end && !isDay(b.end)) throw E('HR_BAD_DATE', 'Last day must be a date', 422); o.end = b.end || ''; }
    if (o.email && !/^\S+@\S+\.\S+$/.test(o.email)) throw E('HR_BAD_EMAIL', 'That email address does not look right', 422);
    return o;
  }
  async function empCreate(ctx, b) {
    const user = ctx.user; need(user); const branch = branchOf(user, b.branchId || b.branch), o = cleanEmp(b, false);
    if (!o.name) throw E('HR_NAME', 'Name is required', 422); if (o.end && o.end < o.start) throw E('HR_BAD_DATE', 'Last day is before the start date', 422);
    return tx(async (db) => {
      const stamp = Date.now(), id = rid('EM'), no = await numberFor(db, user, branch, 'EMP');
      const e = { id, no, ...o, branchId: branch, salaryHistory: [{ from: o.start, salary: o.salary, by: user.name || user.id }], t: stamp, u: stamp, src: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('employees',$1,$2,$3,$4,$5)`, [id, JSON.stringify(e), stamp, branch, user.company], db);
      await audit(ctx, { module: 'hr', entity: 'employee', record: id, action: 'create', after: { no, name: o.name }, branch }, db);
      return { employee: e };
    });
  }
  async function empUpdate(ctx, id, b) {
    const user = ctx.user; need(user); const o = cleanEmp(b, true);
    return tx(async (db) => {
      const e = await getEmp(db, user, id, true); if (o.name === '') throw E('HR_NAME', 'Name is required', 422);
      const n = { ...e, ...o, u: Date.now() }; if (n.end && n.end < n.start) throw E('HR_BAD_DATE', 'Last day is before the start date', 422);
      if (o.salary !== undefined && o.salary !== e.salary) n.salaryHistory = [...(e.salaryHistory || []), { from: day(), salary: o.salary, by: user.name || user.id }];
      await q(`update records set data = $2, u = $3 where coll = 'employees' and id = $1 and company_id = $4`, [id, JSON.stringify(n), n.u, user.company], db);
      await audit(ctx, { module: 'hr', entity: 'employee', record: id, action: 'update', before: { salary: e.salary, end: e.end || '' }, after: { salary: n.salary, end: n.end || '' }, branch: e.branchId }, db);
      return { employee: n };
    });
  }
  async function empList(user, P) {
    need(user); const w = [`coll = 'employees'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } else if (P.branch) { a.push(P.branch); w.push(`branch_id = $${a.length}`); }
    const rows = (await q(`select data from records where ${w.join(' and ')} order by data->>'no' limit 2000`, a)).rows.map((r) => r.data);
    return { rows: P.current ? rows.filter((e) => active(e, day())) : rows };
  }

  // ---- attendance ----
  async function attList(user, P) {
    need(user); const branch = branchOf(user, P.branch), date = isDay(P.date) ? P.date : day();
    const emps = (await q(`select data from records where coll = 'employees' and company_id = $1 and branch_id = $2`, [user.company, branch])).rows.map((r) => r.data).filter((e) => active(e, date));
    const at = Object.fromEntries((await q(`select data from records where coll = 'attend' and company_id = $1 and data->>'date' = $2 and branch_id = $3`, [user.company, date, branch])).rows.map((r) => [r.data.emp, r.data.status]));
    return { date, rows: emps.map((e) => ({ id: e.id, emp: e.id, name: e.name, no: e.no, status: at[e.id] || '' })) };
  }
  async function attMark(ctx, b) {
    const user = ctx.user; need(user); const emp = text(b.emp, 60), date = text(b.date, 10), status = text(b.status, 20);
    if (!isDay(date)) throw E('HR_BAD_DATE', 'Choose a date', 422); if (date > day()) throw E('HR_FUTURE', 'Attendance cannot be marked for a future day', 422); if (status && !STATUS.includes(status)) throw E('HR_BAD_STATUS', 'Choose present, late, absent, leave or off', 422);
    return tx(async (db) => {
      const e = await getEmp(db, user, emp); if (!active(e, date)) throw E('HR_NOT_EMPLOYED', `${e.name} was not employed on ${date}`, 422);
      await locked(db, user, e.branchId, date, date);
      const id = `AT_${emp}_${date}`, stamp = Date.now();
      if (!status) { await q(`delete from records where coll = 'attend' and id = $1 and company_id = $2`, [id, user.company], db); return { cleared: true }; }
      const d = { id, emp, date, branchId: e.branchId, status, by: user.id, t: stamp, u: stamp };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('attend',$1,$2,$3,$4,$5) on conflict (coll,id) do update set data = excluded.data, u = excluded.u`, [id, JSON.stringify(d), stamp, e.branchId, user.company], db);
      return { attendance: d };
    });
  }

  // ---- leave ----
  async function leaveRequest(ctx, b) {
    const user = ctx.user; need(user); const type = text(b.type, 20) || 'annual', from = text(b.from, 10), to = text(b.to, 10);
    if (!LTYPE.includes(type)) throw E('HR_BAD_LEAVE', 'Choose annual, sick, unpaid or other', 422); if (!isDay(from) || !isDay(to) || to < from) throw E('HR_BAD_DATE', 'Choose valid dates', 422);
    return tx(async (db) => {
      const e = await getEmp(db, user, text(b.emp, 60)); if (e.end && e.end < to) throw E('HR_NOT_EMPLOYED', `${e.name} leaves on ${e.end}`, 422);
      await q('select pg_advisory_xact_lock(hashtextextended($1, 0))', ['leave:' + e.id], db);
      const clash = (await q(`select 1 from records where coll = 'leaves' and company_id = $1 and data->>'emp' = $2 and data->>'status' <> 'rejected' and data->>'from' <= $4 and data->>'to' >= $3 limit 1`, [user.company, e.id, from, to], db)).rows[0];
      if (clash) throw E('HR_LEAVE_OVERLAP', 'This employee already has leave overlapping these dates', 409);
      await locked(db, user, e.branchId, from, to);
      const stamp = Date.now(), id = rid('LV'), no = await numberFor(db, user, e.branchId, 'LV');
      const l = { id, no, emp: e.id, branchId: e.branchId, from, to, type, days: eachDay(from, to).length, reason: text(b.reason, 300), status: 'pending', by: user.name || user.id, byId: user.id, t: stamp, u: stamp, src: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('leaves',$1,$2,$3,$4,$5)`, [id, JSON.stringify(l), stamp, e.branchId, user.company], db);
      await audit(ctx, { module: 'hr', entity: 'leave', record: id, action: 'request', after: { no, emp: e.id, from, to, type }, branch: e.branchId }, db);
      return { leave: l };
    });
  }
  async function leaveDecide(ctx, id, b) {
    const user = ctx.user; need(user); const ok = b.decision === 'approve'; if (!ok && b.decision !== 'reject') throw E('ERP_BAD_INPUT', 'Decision must be approve or reject', 422);
    return tx(async (db) => {
      const r = (await q(`select data from records where coll = 'leaves' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0]; if (!r) throw E('HR_NO_LEAVE', 'No such leave request', 404);
      const l = r.data; if (!seeBranch(user, l.branchId)) throw E('ERP_FORBIDDEN', 'Another branch', 403); if (l.status !== 'pending') throw E('HR_LEAVE_DONE', `This request is already ${l.status}`, 409);
      if (ok) {
        const clash = (await q(`select 1 from records where coll = 'leaves' and company_id = $1 and id <> $2 and data->>'emp' = $3 and data->>'status' = 'approved' and data->>'from' <= $5 and data->>'to' >= $4 limit 1`, [user.company, id, l.emp, l.from, l.to], db)).rows[0];
        if (clash) throw E('HR_LEAVE_OVERLAP', 'Overlaps leave that is already approved', 409);
      }
      await locked(db, user, l.branchId, l.from, l.to);
      const n = { ...l, status: ok ? 'approved' : 'rejected', decidedBy: user.name || user.id, decidedById: user.id, decidedOn: day(), u: Date.now() };
      await q(`update records set data = $2, u = $3 where coll = 'leaves' and id = $1`, [id, JSON.stringify(n), n.u], db);
      await audit(ctx, { module: 'hr', entity: 'leave', record: id, action: n.status, branch: l.branchId }, db);
      return { leave: n };
    });
  }
  async function leaveList(user, P) {
    need(user); const w = [`coll = 'leaves'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } else if (P.branch) { a.push(P.branch); w.push(`branch_id = $${a.length}`); }
    if (P.status) { a.push(P.status); w.push(`data->>'status' = $${a.length}`); }
    const rows = (await q(`select data from records where ${w.join(' and ')} order by u desc limit 1000`, a)).rows.map((r) => r.data);
    const names = Object.fromEntries((await q(`select id, data->>'name' as n from records where coll = 'employees' and company_id = $1`, [user.company])).rows.map((r) => [r.id, r.n]));
    return { rows: rows.map((l) => ({ ...l, employee: names[l.emp] || l.emp })) };
  }

  // ---- payroll ----
  async function calc(db, user, e, month, st, atts, leaves) {
    const first = `${month}-01`, end = monthEnd(month), days = Number(st.payDays) || 30, off = new Set();
    for (const d of eachDay(first, end)) if (!active(e, d)) off.add(d);
    for (const a of atts) if (a.emp === e.id && a.date >= first && a.date <= end && a.status === 'absent') off.add(a.date);
    for (const l of leaves) if (l.emp === e.id && l.status === 'approved' && l.type === 'unpaid') for (const d of eachDay(l.from, l.to)) if (d >= first && d <= end) off.add(d);
    const n = Math.min(off.size, days), daily = e.salary / days, ded = Math.min(e.salary, r2(daily * n)), earned = r2(e.salary - ded);
    const pen = r2(earned * (Number(st.payPension) || 0) / 100), tax = r2((earned - pen) * (Number(st.payTax) || 0) / 100);
    return { emp: e.id, name: e.name, salary: e.salary, offDays: n, deduct: ded, gross: earned, pension: pen, tax, net: r2(earned - pen - tax) };
  }
  async function payPrepare(ctx, b) {
    const user = ctx.user; need(user); const branch = branchOf(user, b.branch), month = text(b.month, 7);
    if (!isMonth(month)) throw E('HR_BAD_MONTH', 'Choose the month', 422); if (month > day().slice(0, 7)) throw E('HR_FUTURE', 'Payroll cannot be prepared for a future month', 422);
    return tx(async (db) => {
      await q('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`pay:${branch}:${month}`], db);
      const dup = (await q(`select data->>'no' as no from records where coll = 'payruns' and company_id = $1 and data->>'branchId' = $2 and data->>'month' = $3 and data->>'status' <> 'cancelled' limit 1`, [user.company, branch, month], db)).rows[0];
      if (dup) throw E('HR_PAY_EXISTS', `Payroll ${dup.no} already exists for this branch and month`, 409);
      const first = `${month}-01`, end = monthEnd(month);
      const emps = (await q(`select data from records where coll = 'employees' and company_id = $1 and branch_id = $2`, [user.company, branch], db)).rows.map((r) => r.data).filter((e) => e.start <= end && (!e.end || e.end >= first));
      if (!emps.length) throw E('HR_NO_STAFF', 'No employees were employed at this branch in that month', 422);
      const st = await settings(db, user);
      const atts = (await q(`select data from records where coll = 'attend' and company_id = $1 and branch_id = $2 and data->>'date' between $3 and $4`, [user.company, branch, first, end], db)).rows.map((r) => r.data);
      const lvs = (await q(`select data from records where coll = 'leaves' and company_id = $1 and branch_id = $2 and data->>'from' <= $4 and data->>'to' >= $3`, [user.company, branch, first, end], db)).rows.map((r) => r.data);
      const lines = []; for (const e of emps) lines.push(await calc(db, user, e, month, st, atts, lvs));
      const T = (k) => r2(lines.reduce((a, l) => a + l[k], 0)), stamp = Date.now(), id = rid('PY'), no = await numberFor(db, user, branch, 'PAY');
      const p = { id, no, month, branchId: branch, status: 'draft', lines, totals: { gross: T('gross'), pension: T('pension'), tax: T('tax'), net: T('net') }, rates: { days: Number(st.payDays) || 30, pension: Number(st.payPension) || 0, tax: Number(st.payTax) || 0 }, preparedBy: user.id, preparedName: user.name || '', created: day(), t: stamp, u: stamp, src: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('payruns',$1,$2,$3,$4,$5)`, [id, JSON.stringify(p), stamp, branch, user.company], db);
      await audit(ctx, { module: 'hr', entity: 'payroll', record: id, action: 'prepare', after: { no, month, net: p.totals.net }, branch }, db);
      return { payroll: p };
    });
  }
  async function payStep(ctx, id, step, b) {
    const user = ctx.user; need(user);
    return tx(async (db) => {
      const r = (await q(`select data from records where coll = 'payruns' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0]; if (!r) throw E('HR_NO_PAYROLL', 'No such payroll run', 404);
      const p = r.data; if (!seeBranch(user, p.branchId)) throw E('ERP_FORBIDDEN', 'Another branch', 403);
      const n = { ...p, u: Date.now() };
      if (step === 'verify') {
        if (p.status !== 'draft') throw E('HR_BAD_STATE', 'Only a draft can be verified', 409);
        if (p.preparedBy === user.id) {
          const others = Number((await q(`select count(*) as c from profiles where company_id = $1 and active and role in ('admin','manager') and id::text <> $2`, [user.company, user.id], db)).rows[0].c);
          if (others > 0) throw E('HR_SAME_PERSON', 'The person who prepared the payroll cannot verify it. Ask another HR manager.', 403);
          n.selfVerified = true;
        }
        n.status = 'verified'; n.verifiedBy = user.id; n.verifiedName = user.name || '';
      } else if (step === 'post') {
        if (p.status !== 'verified') throw E('HR_BAD_STATE', 'Verify the payroll before posting it', 409);
        for (const [acc, name, type] of ACCOUNTS) await q(`insert into records(coll,id,data,u,company_id) values ('accounts',$1,$2,1,$3) on conflict do nothing`, [acc, JSON.stringify({ name, type, src: 'payroll' }), user.company], db);
        const end = monthEnd(p.month), date = end < day() ? end : day();
        const j = await ledger.post(ctx, db, { branch: p.branchId, date, ref: 'Payroll ' + p.no, memo: 'Salaries for ' + p.month, lines: [{ acc: '6020', dr: p.totals.gross }, { acc: '2320', cr: p.totals.net }, { acc: '2310', cr: r2(p.totals.pension + p.totals.tax) }] });
        n.status = 'posted'; n.postedOn = day(); n.postedBy = user.name || user.id; n.journal = j && j.no;
      } else if (step === 'pay') {
        if (p.status !== 'posted') throw E('HR_BAD_STATE', 'Post the payroll before paying it', 409);
        const acc = text(b.account, 10) || '1010'; if (!['1010', '1000'].includes(acc)) throw E('HR_BAD_ACCOUNT', 'Pay from bank (1010) or cash (1000)', 422);
        const j = await ledger.post(ctx, db, { branch: p.branchId, date: day(), ref: 'Payroll paid ' + p.no, memo: 'Salaries paid ' + p.month, lines: [{ acc: '2320', dr: p.totals.net }, { acc, cr: p.totals.net }] });
        n.status = 'paid'; n.paidOn = day(); n.paidFrom = acc; n.paidJournal = j && j.no;
      } else if (step === 'cancel') {
        if (['posted', 'paid', 'cancelled'].includes(p.status)) throw E('HR_BAD_STATE', 'A posted payroll cannot be cancelled. Post a correcting journal instead.', 409);
        n.status = 'cancelled'; n.cancelledBy = user.name || user.id; n.cancelReason = text(b.reason, 200);
      } else throw E('ERP_NOT_FOUND', 'Unknown step', 404);
      await q(`update records set data = $2, u = $3 where coll = 'payruns' and id = $1`, [id, JSON.stringify(n), n.u], db);
      await audit(ctx, { module: 'hr', entity: 'payroll', record: id, action: step, after: { status: n.status }, branch: p.branchId }, db);
      return { payroll: n };
    });
  }
  async function payList(user, P) {
    need(user); const w = [`coll = 'payruns'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } else if (P.branch) { a.push(P.branch); w.push(`branch_id = $${a.length}`); }
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by data->>'month' desc, u desc limit 500`, a)).rows.map((r) => ({ ...r.data, staff: (r.data.lines || []).length })) };
  }
  async function payGet(user, id) {
    need(user); const r = (await q(`select data from records where coll = 'payruns' and id = $1 and company_id = $2`, [id, user.company])).rows[0]; if (!r) throw E('HR_NO_PAYROLL', 'No such payroll run', 404);
    if (!seeBranch(user, r.data.branchId)) throw E('ERP_FORBIDDEN', 'Another branch', 403); return { payroll: r.data };
  }
  async function summary(user, P) {
    need(user); const { rows } = await empList(user, { ...P, current: 1 }), runs = (await payList(user, P)).rows.filter((x) => x.status !== 'cancelled');
    const last = runs[0];
    return { headcount: rows.length, monthlySalaryBill: r2(rows.reduce((a, e) => a + (e.salary || 0), 0)), pendingLeave: (await leaveList(user, { ...P, status: 'pending' })).rows.length, openPayroll: runs.filter((x) => ['draft', 'verified', 'posted'].includes(x.status)).length, lastPayroll: last ? { no: last.no, month: last.month, status: last.status, net: last.totals.net } : null };
  }
  const w = (f) => async (...a) => { try { return await f(...a); } catch (e) { throw e instanceof WmsError ? e : fromDb(e); } };
  return { empCreate: w(empCreate), empUpdate: w(empUpdate), empList: w(empList), attList: w(attList), attMark: w(attMark), leaveRequest: w(leaveRequest), leaveDecide: w(leaveDecide), leaveList: w(leaveList), payPrepare: w(payPrepare), payStep: w(payStep), payList: w(payList), payGet: w(payGet), summary: w(summary) };
}
