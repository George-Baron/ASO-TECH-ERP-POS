// Accounting service (module 4, slice 1): chart of accounts, manual journals and reversals, fiscal periods, payments, trial balance, account ledger.
// Journals are written only through ledger.js and are never edited or deleted: a mistake is corrected by a reversal that points back at the original.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const TYPES = ['asset', 'liability', 'equity', 'income', 'expense'];
const POST = ['admin', 'accounts', 'manager'], CLOSE = ['admin', 'accounts'], VIEW = ['admin', 'accounts', 'manager'], PAY = ['admin', 'accounts', 'manager'];
const ymd = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d + 'T12:00:00Z'));
const today = () => new Date().toISOString().slice(0, 10);

export function makeAccounting(pool, audit, ledger) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw fromDb(e); } };
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const branchOf = (user, b) => { const want = text(b, 60); if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; } if (!want) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); return want; };
  const scope = (user, w, a, key = 'branchId', want) => { if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`r.data->>'${key}' = $${a.length}`); } else if (want) { a.push(text(want, 60)); w.push(`r.data->>'${key}' = $${a.length}`); } };

  // chart of accounts
  async function accounts(user) { need(user, VIEW, 'see the chart of accounts'); return { rows: (await q(`select data from records where coll = 'accounts' and company_id = $1 order by id`, [user.company])).rows.map((r) => r.data) }; }
  async function accountSave(ctx, b) {
    const user = ctx.user; need(user, POST, 'change the chart of accounts');
    return wrap(() => tx(async (db) => {
      const id = text(b.id, 20), name = text(b.name, 120), type = text(b.type, 20);
      if (!/^[A-Za-z0-9._-]{1,20}$/.test(id)) throw E('ERP_BAD_INPUT', 'Account code: 1 to 20 letters, digits or . _ -', 422);
      if (!name) throw E('ERP_BAD_INPUT', 'Enter an account name', 422);
      const old = (await q(`select data, u from records where coll = 'accounts' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0], stamp = Date.now();
      if (old) {
        const used = (await q(`select 1 from records r, jsonb_array_elements(r.data->'lines') l where r.coll = 'journals' and r.company_id = $1 and l->>'acc' = $2 limit 1`, [user.company, id], db)).rows[0];
        if (type && type !== old.data.type && used) throw E('ACC_TYPE_LOCKED', 'This account already has postings, so its type cannot change', 409);
        if (b.expected_u != null && Number(b.expected_u) !== Number(old.u)) throw E('ERP_CONFLICT', 'Someone changed this account. Reload and try again.', 409);
        const data = { ...old.data, name, type: type && !used ? type : old.data.type, ...(b.bank != null ? { bank: !!b.bank } : {}), active: b.active == null ? old.data.active !== false : b.active !== false, u: Math.max(stamp, Number(old.u) + 1) };
        await q(`update records set data = $2, u = $3 where coll = 'accounts' and id = $1`, [id, JSON.stringify(data), data.u], db);
        await audit(ctx, { module: 'accounting', entity: 'account', record: id, action: 'update', before: { name: old.data.name, active: old.data.active }, after: { name, active: data.active } }, db); return { account: data };
      }
      if (!TYPES.includes(type)) throw E('ERP_BAD_INPUT', 'Type must be asset, liability, equity, income or expense', 422);
      const data = { id, name, type, active: true, ...(b.bank ? { bank: true } : {}), u: stamp };
      await q(`insert into records(coll,id,data,u,company_id) values ('accounts',$1,$2,$3,$4)`, [id, JSON.stringify(data), stamp, user.company], db);
      await audit(ctx, { module: 'accounting', entity: 'account', record: id, action: 'create', after: { name, type } }, db); return { account: data };
    }));
  }

  // manual journals and reversals
  async function journalPost(ctx, b) {
    const user = ctx.user; need(user, POST, 'post journal entries');
    return wrap(() => tx(async (db) => {
      const branch = branchOf(user, b.branch), memo = text(b.memo, 300), date = ymd(b.date) ? b.date : today();
      if (memo.length < 3) throw E('ERP_BAD_INPUT', 'Write a description for this entry', 422);
      if (!Array.isArray(b.lines) || b.lines.length < 2 || b.lines.length > 200) throw E('ERP_BAD_INPUT', 'An entry needs 2 to 200 lines', 422);
      for (const l of b.lines) { const dr = num(l.dr || 0), cr = num(l.cr || 0); if (!(dr >= 0 && cr >= 0) || (dr && cr) || (!dr && !cr)) throw E('ACC_BAD_LINE', 'Each line is a debit or a credit above zero', 422);
        const a = (await q(`select data from records where coll = 'accounts' and id = $1 and company_id = $2`, [String(l.acc), user.company], db)).rows[0]; if (a && a.data.active === false) throw E('ACC_INACTIVE', `Account ${l.acc} is switched off`, 422); }
      const j = await ledger.post(ctx, db, { branch, date, ref: text(b.ref, 120) || 'Manual entry', memo, lines: b.lines, extra: { manual: true } });
      return { journal: j };
    }));
  }
  async function journalReverse(ctx, id, b) {
    const user = ctx.user; need(user, POST, 'reverse journal entries');
    return wrap(() => tx(async (db) => {
      const j = (await q(`select data from records where coll = 'journals' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0];
      if (!j || (user.branch && user.branch !== 'ALL' && j.data.branchId !== user.branch)) throw E('ERP_NOT_FOUND', 'Journal entry not found', 404);
      const why = text(b.reason, 300); if (why.length < 3) throw E('ERP_BAD_INPUT', 'Give a reason for the reversal', 422);
      if (j.data.reverses) throw E('ACC_IS_REVERSAL', 'This entry is itself a reversal', 409);
      if (j.data.closing && user.role !== 'admin') throw E('ERP_FORBIDDEN', 'Only an administrator can reverse a year-end closing entry', 403);
      const done = (await q(`select data->>'no' as no from records where coll = 'journals' and company_id = $1 and data->>'reverses' = $2 limit 1`, [user.company, id], db)).rows[0];
      if (done) throw E('ACC_ALREADY_REVERSED', `Already reversed by ${done.no}`, 409);
      const date = ymd(b.date) ? b.date : today();
      const r = await ledger.post(ctx, db, { branch: j.data.branchId, date, ref: 'REV ' + j.data.no, memo: `Reversal of ${j.data.no}: ${why}`, lines: j.data.lines.map((l) => ({ acc: l.acc, dr: l.cr, cr: l.dr, an: l.an })), extra: { reverses: id, reason: why } });
      return { journal: r, reversed: j.data.no };
    }));
  }
  async function journalList(user, p) {
    need(user, VIEW, 'see journal entries'); const w = [`r.coll = 'journals'`, 'r.company_id = $1'], a = [user.company]; scope(user, w, a, 'branchId', p.branch);
    if (ymd(p.from)) { a.push(p.from); w.push(`r.data->>'date' >= $${a.length}`); } if (ymd(p.to)) { a.push(p.to); w.push(`r.data->>'date' <= $${a.length}`); }
    if (p.acc) { a.push(text(p.acc, 20)); w.push(`exists (select 1 from jsonb_array_elements(r.data->'lines') l where l->>'acc' = $${a.length})`); }
    if (p.q) { a.push('%' + text(p.q, 60).toLowerCase() + '%'); w.push(`(lower(r.data->>'no') like $${a.length} or lower(coalesce(r.data->>'ref','')) like $${a.length} or lower(coalesce(r.data->>'memo','')) like $${a.length})`); }
    const lim = Math.min(Math.max(parseInt(p.limit, 10) || 50, 1), 200), off = Math.max(parseInt(p.offset, 10) || 0, 0); a.push(lim, off);
    return { rows: (await q(`select r.data from records r where ${w.join(' and ')} order by r.data->>'date' desc, (r.data->>'t')::bigint desc limit $${a.length - 1} offset $${a.length}`, a)).rows.map((x) => x.data), limit: lim, offset: off };
  }

  // fiscal periods
  async function periods(user) { need(user, VIEW, 'see periods'); return { rows: (await q(`select data from records where coll = 'periods' and company_id = $1 order by data->>'start'`, [user.company])).rows.map((r) => r.data) }; }
  async function periodGenerate(ctx, b) {
    const user = ctx.user; need(user, CLOSE, 'manage periods');
    return wrap(() => tx(async (db) => {
      const fy = Math.floor(num(b.fy)); if (!(fy >= 2000 && fy <= 2100)) throw E('ERP_BAD_INPUT', 'Enter a year', 422);
      const m0 = Math.min(12, Math.max(1, Math.floor(num(b.fyStart) || 1))) - 1; let made = 0;
      for (let i = 0; i < 12; i++) {
        const d = new Date(Date.UTC(fy, m0 + i, 1)), s = d.toISOString().slice(0, 10), id = 'PD_' + s, e = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
        const ex = (await q(`select 1 from records where coll = 'periods' and id = $1 and company_id = $2`, [id, user.company], db)).rows[0]; if (ex) continue;
        const data = { id, name: d.toLocaleString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' }), start: s, end: e, fy, status: 'open', u: Date.now() };
        await q(`insert into records(coll,id,data,u,company_id) values ('periods',$1,$2,$3,$4)`, [id, JSON.stringify(data), data.u, user.company], db); made++;
      }
      await audit(ctx, { module: 'accounting', entity: 'period', record: 'FY' + fy, action: 'generate', after: { made } }, db); return { made };
    }));
  }
  async function periodSet(ctx, id, b) {
    const user = ctx.user; need(user, CLOSE, 'close or reopen periods');
    return wrap(() => tx(async (db) => {
      const row = (await q(`select data from records where coll = 'periods' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0]; if (!row) throw E('ERP_NOT_FOUND', 'Period not found', 404);
      const p = row.data, st = b.status === 'closed' ? 'closed' : b.status === 'open' ? 'open' : null; if (!st) throw E('ERP_BAD_INPUT', 'status must be open or closed', 422);
      if (p.status === st) throw E('ACC_PERIOD_STATE', `Period ${p.name} is already ${st}`, 409);
      const why = text(b.reason, 300);
      if (st === 'closed') {
        if (p.end >= today()) throw E('ACC_PERIOD_NOT_ENDED', 'Only periods that have ended can be closed', 409);
        const prev = (await q(`select data->>'name' as name from records where coll = 'periods' and company_id = $1 and data->>'end' < $2 and data->>'status' = 'open' order by data->>'start'`, [user.company, p.start], db)).rows;
        if (prev.length && !b.force) throw E('ACC_EARLIER_OPEN', `Earlier periods are still open (${prev.map((x) => x.name).join(', ')}). Close them first, or send force: true.`, 409);
      } else if (why.length < 3 || user.role !== 'admin') throw E(user.role !== 'admin' ? 'ERP_FORBIDDEN' : 'ERP_BAD_INPUT', user.role !== 'admin' ? 'Only an administrator can reopen a closed period' : 'Give a reason for reopening', user.role !== 'admin' ? 403 : 422);
      const stamp = Date.now(); p.status = st; p.by = user.name || user.id; p.u = stamp;
      await q(`update records set data = $2, u = $3 where coll = 'periods' and id = $1`, [id, JSON.stringify(p), stamp], db);
      await audit(ctx, { module: 'accounting', entity: 'period', record: id, action: st === 'closed' ? 'close' : 'reopen', reason: why || null }, db); return { period: p };
    }));
  }

  // payments against vendor bills (kind bill) and customer invoices (kind inv)
  async function pay(ctx, b) {
    const user = ctx.user; need(user, PAY, 'record payments');
    return wrap(() => tx(async (db) => {
      const kind = b.kind === 'bill' ? 'bill' : b.kind === 'inv' ? 'inv' : null; if (!kind) throw E('ERP_BAD_INPUT', 'kind must be bill or inv', 422);
      const doc = (await q(`select data from records where coll = $1 and id = $2 and company_id = $3 for update`, [kind === 'bill' ? 'bills' : 'invoices', text(b.doc, 120), user.company], db)).rows[0];
      if (!doc || (user.branch && user.branch !== 'ALL' && doc.data.branchId !== user.branch)) throw E('ERP_NOT_FOUND', 'Document not found', 404);
      const d = doc.data, amt = num(b.amt), acc = text(b.acc, 20); if (!(amt > 0)) throw E('ERP_BAD_INPUT', 'Enter an amount above zero', 422);
      const ac = (await q(`select data from records where coll = 'accounts' and id = $1 and company_id = $2`, [acc, user.company], db)).rows[0];
      if (!ac || ac.data.type !== 'asset' || !(['1000', '1010'].includes(acc) || ac.data.bank)) throw E('ACC_BAD_PAY_ACCOUNT', 'Pay from a cash or bank account', 422);
      const cr = Number((await q(`select coalesce(sum((data->>'credit')::numeric),0) as s from records where coll = 'returns' and company_id = $1 and data->>'docKind' = $2 and data->>'docId' = $3`, [user.company, kind, d.id], db)).rows[0].s);
      const pd = Number((await q(`select coalesce(sum((data->>'amt')::numeric),0) as s from records where coll = 'payments' and company_id = $1 and data->>'kind' = $2 and data->>'doc' = $3`, [user.company, kind, d.id], db)).rows[0].s);
      const due = r2(d.total - cr - pd); if (amt > due + 0.004) throw E('ACC_OVERPAY', `Only ${due} is due on ${d.no}`, 422);
      const date = ymd(b.date) ? b.date : today();
      const j = await ledger.post(ctx, db, { branch: d.branchId, date, ref: (kind === 'bill' ? 'Pay bill ' : 'Receipt ') + d.no, memo: 'Payment', lines: kind === 'bill' ? [{ acc: '2100', dr: amt }, { acc, cr: amt }] : [{ acc, dr: amt }, { acc: '1100', cr: amt }] });
      const id = 'PY' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), stamp = Date.now();
      const p = { id, kind, doc: d.id, amt: r2(amt), acc, date, t: stamp, branchId: d.branchId, by: user.id, ref: text(b.ref, 80), journal: j.no, u: stamp };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('payments',$1,$2,$3,$4,$5)`, [id, JSON.stringify(p), stamp, d.branchId, user.company], db);
      await audit(ctx, { module: 'accounting', entity: 'payment', record: id, action: 'create', after: { kind, doc: d.no, amt: p.amt, acc, due_after: r2(due - amt) }, branch: d.branchId }, db);
      return { payment: p, due_after: r2(due - amt) };
    }));
  }

  // reports straight from the journals
  async function trialBalance(user, p) {
    need(user, VIEW, 'see the trial balance'); const w = [`r.coll = 'journals'`, 'r.company_id = $1'], a = [user.company]; scope(user, w, a, 'branchId', p.branch);
    if (ymd(p.from)) { a.push(p.from); w.push(`r.data->>'date' >= $${a.length}`); } const to = ymd(p.to) ? p.to : today(); a.push(to); w.push(`r.data->>'date' <= $${a.length}`);
    const { rows } = await q(`select l->>'acc' as acc, sum((l->>'dr')::numeric) as dr, sum((l->>'cr')::numeric) as cr from records r, jsonb_array_elements(r.data->'lines') l where ${w.join(' and ')} group by 1 order by 1`, a);
    const names = Object.fromEntries((await q(`select id, data->>'name' as n, data->>'type' as t from records where coll = 'accounts' and company_id = $1`, [user.company])).rows.map((x) => [x.id, x]));
    const out = rows.map((x) => ({ acc: x.acc, name: (names[x.acc] || {}).n || '(unknown account)', type: (names[x.acc] || {}).t || '', dr: r2(x.dr), cr: r2(x.cr), balance: r2(x.dr - x.cr) }));
    const dr = r2(out.reduce((s, x) => s + x.dr, 0)), cr = r2(out.reduce((s, x) => s + x.cr, 0));
    return { rows: out, total_dr: dr, total_cr: cr, balanced: dr === cr, to };
  }
  async function accountLedger(user, acc, p) {
    need(user, VIEW, 'see account statements'); const w = [`r.coll = 'journals'`, 'r.company_id = $1'], a = [user.company]; scope(user, w, a, 'branchId', p.branch);
    a.push(text(acc, 20)); w.push(`l->>'acc' = $${a.length}`); const from = ymd(p.from) ? p.from : '0000-01-01', to = ymd(p.to) ? p.to : '9999-12-31';
    const open = (await q(`select coalesce(sum((l->>'dr')::numeric - (l->>'cr')::numeric),0) as b from records r, jsonb_array_elements(r.data->'lines') l where ${w.join(' and ')} and r.data->>'date' < '${from}'`, a)).rows[0].b;
    const { rows } = await q(`select r.data->>'date' as date, r.data->>'no' as no, r.data->>'ref' as ref, r.data->>'memo' as memo, (l->>'dr')::numeric as dr, (l->>'cr')::numeric as cr from records r, jsonb_array_elements(r.data->'lines') l where ${w.join(' and ')} and r.data->>'date' between '${from}' and '${to}' order by r.data->>'date', (r.data->>'t')::bigint limit 2000`, a);
    let run = r2(open); const out = rows.map((x) => { run = r2(run + Number(x.dr) - Number(x.cr)); return { ...x, dr: Number(x.dr), cr: Number(x.cr), balance: run }; });
    return { account: text(acc, 20), opening: r2(open), rows: out, closing: run };
  }
  return { accounts, accountSave, journalPost, journalReverse, journalList, periods, periodGenerate, periodSet, pay, trialBalance, accountLedger };
}
