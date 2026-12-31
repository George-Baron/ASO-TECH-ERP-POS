// Accounting extras: foreign currency, analytic accounts, tax and withholding returns, old-journal import.
// Everything posts through ledger.js, so balance, chart, open-period and numbering rules are the same as every other entry.
import crypto from 'node:crypto';
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const ymd = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d + 'T12:00:00Z'));
const today = () => new Date().toISOString().slice(0, 10);
const POST = ['admin', 'accounts', 'manager'], CLOSE = ['admin', 'accounts'], VIEW = ['admin', 'accounts', 'manager'];
const MAX_IMPORT = 2000;

export function makeAccounting3(pool, audit, ledger) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw fromDb(e); } };
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const branchOf = (user, b) => { const want = text(b, 60); if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; } if (!want || want === 'ALL') throw E('ERP_BAD_INPUT', 'Choose a branch', 422); return want; };
  const readBranch = (user, b) => { const want = text(b, 60); if (user.branch && user.branch !== 'ALL') return user.branch; return want && want !== 'ALL' ? want : ''; };

  // ---- foreign currency ----
  async function currencies(user) {
    need(user, VIEW, 'see currencies');
    return { rows: (await q(`select data from records where coll = 'currencies' and company_id = $1 order by id`, [user.company])).rows.map((r) => r.data) };
  }
  async function currencySave(ctx, b) {
    const user = ctx.user; need(user, CLOSE, 'set exchange rates');
    const code = text(b.code, 3).toUpperCase(), rate = num(b.rate), date = ymd(b.date) ? b.date : today();
    if (!/^[A-Z]{3}$/.test(code)) throw E('ERP_BAD_INPUT', 'Currency code is three letters, like USD', 422);
    if (!(rate > 0 && rate < 1e9)) throw E('ERP_BAD_INPUT', 'The rate is how much of your own currency one unit costs, above zero', 422);
    return wrap(() => tx(async (db) => {
      const stamp = Date.now(), old = (await q(`select data from records where coll = 'currencies' and id = $1 and company_id = $2 for update`, [code, user.company], db)).rows[0];
      const data = { id: code, code, name: text(b.name, 60) || (old && old.data.name) || code, rate: date >= ((old && old.data.date) || '') ? rate : old.data.rate, date: date >= ((old && old.data.date) || '') ? date : old.data.date, active: b.active == null ? !old || old.data.active !== false : !!b.active, u: stamp };
      if (old) await q(`update records set data = $2, u = $3 where coll = 'currencies' and id = $1 and company_id = $4`, [code, JSON.stringify(data), stamp, user.company], db);
      else await q(`insert into records(coll,id,data,u,company_id) values ('currencies',$1,$2,$3,$4)`, [code, JSON.stringify(data), stamp, user.company], db);
      const hid = `FX:${code}:${date}`;
      await q(`insert into records(coll,id,data,u,company_id) values ('fxrates',$1,$2,$3,$4) on conflict (coll,id) do update set data = excluded.data, u = excluded.u`, [hid, JSON.stringify({ id: hid, code, rate, date, by: user.id, u: stamp }), stamp, user.company], db);
      await audit(ctx, { module: 'accounting', entity: 'currency', record: code, action: old ? 'update' : 'create', after: { code, rate, date } }, db);
      return { currency: data };
    }));
  }
  async function rates(user, P) {
    need(user, VIEW, 'see exchange rates'); const code = text(P.code, 3).toUpperCase();
    return { rows: (await q(`select data from records where coll = 'fxrates' and company_id = $1 and ($2 = '' or data->>'code' = $2) order by data->>'date' desc, id limit 200`, [user.company, code])).rows.map((r) => r.data) };
  }
  async function rateOn(db, user, code, date) {
    const r = (await q(`select data->>'rate' as rate from records where coll = 'fxrates' and company_id = $1 and data->>'code' = $2 and data->>'date' <= $3 order by data->>'date' desc limit 1`, [user.company, code, date], db)).rows[0];
    return r ? Number(r.rate) : 0;
  }
  // A manual entry written in a foreign currency: every line is converted at the rate on the entry date; a rounding difference of up to 0.05 goes on the largest line of the lighter side.
  async function fxJournal(ctx, b) {
    const user = ctx.user; need(user, POST, 'post journal entries');
    return wrap(() => tx(async (db) => {
      const branch = branchOf(user, b.branch), memo = text(b.memo, 300), date = ymd(b.date) ? b.date : today(), cur = text(b.currency, 3).toUpperCase();
      if (memo.length < 3) throw E('ERP_BAD_INPUT', 'Write a description for this entry', 422);
      const c = (await q(`select data from records where coll = 'currencies' and id = $1 and company_id = $2`, [cur, user.company], db)).rows[0];
      if (!c || c.data.active === false) throw E('ACC_NO_CURRENCY', `Currency ${cur || '?'} is not set up or is switched off`, 422);
      const rate = await rateOn(db, user, cur, date); if (!(rate > 0)) throw E('ACC_NO_RATE', `No ${cur} rate on or before ${date}`, 422);
      if (!Array.isArray(b.lines) || b.lines.length < 2 || b.lines.length > 200) throw E('ERP_BAD_INPUT', 'An entry needs 2 to 200 lines', 422);
      const fd = r2(b.lines.reduce((a, l) => a + (num(l.dr || 0) || 0), 0)), fc = r2(b.lines.reduce((a, l) => a + (num(l.cr || 0) || 0), 0));
      if (fd !== fc) throw E('ACC_UNBALANCED', `The ${cur} amounts do not balance (debits ${fd}, credits ${fc})`, 422);
      const lines = b.lines.map((l) => { const dr = num(l.dr || 0), cr = num(l.cr || 0); if (!(dr >= 0 && cr >= 0) || (dr && cr) || (!dr && !cr)) throw E('ACC_BAD_LINE', 'Each line is a debit or a credit above zero', 422); return { acc: String(l.acc), dr: r2(dr * rate), cr: r2(cr * rate), an: l.an, f: dr || cr }; });
      const d = r2(lines.reduce((a, l) => a + l.dr, 0)), cc = r2(lines.reduce((a, l) => a + l.cr, 0)), diff = r2(d - cc);
      if (diff) {
        if (Math.abs(diff) > 0.05) throw E('ACC_FX_ROUNDING', 'Rounding difference is too large; check the amounts', 422);
        const side = diff > 0 ? 'cr' : 'dr', pick = lines.filter((l) => l[side]).sort((x, y) => y[side] - x[side])[0]; pick[side] = r2(pick[side] + Math.abs(diff));
      }
      const j = await ledger.post(ctx, db, { branch, date, ref: text(b.ref, 120) || `FX ${cur}`, memo, lines: lines.map(({ f, ...l }) => l), extra: { manual: true, fx: { cur, rate, foreign: fd } } });
      return { journal: j, rate };
    }));
  }

  // ---- analytic accounts ----
  async function analytics(user) {
    need(user, VIEW, 'see analytic accounts');
    return { rows: (await q(`select data from records where coll = 'analytics' and company_id = $1 order by id`, [user.company])).rows.map((r) => r.data) };
  }
  async function analyticSave(ctx, b) {
    const user = ctx.user; need(user, CLOSE, 'manage analytic accounts');
    const code = text(b.code, 20).toUpperCase().replace(/[^A-Z0-9_-]/g, ''), name = text(b.name, 80);
    if (code.length < 2) throw E('ERP_BAD_INPUT', 'Give a code of at least two letters or digits', 422); if (name.length < 2) throw E('ERP_BAD_INPUT', 'Give a name', 422);
    return wrap(() => tx(async (db) => {
      const id = 'AN-' + code, old = (await q(`select data from records where coll = 'analytics' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0], stamp = Date.now();
      const data = { ...(old ? old.data : {}), id, code, name, active: b.active == null ? !old || old.data.active !== false : !!b.active, u: stamp };
      if (old) await q(`update records set data = $2, u = $3 where coll = 'analytics' and id = $1 and company_id = $4`, [id, JSON.stringify(data), stamp, user.company], db);
      else await q(`insert into records(coll,id,data,u,company_id) values ('analytics',$1,$2,$3,$4)`, [id, JSON.stringify(data), stamp, user.company], db);
      await audit(ctx, { module: 'accounting', entity: 'analytic', record: id, action: old ? 'update' : 'create', after: { code, name, active: data.active } }, db);
      return { analytic: data };
    }));
  }
  async function analyticReport(user, P) {
    need(user, VIEW, 'see analytic reports');
    const w = [`r.coll = 'journals'`, 'r.company_id = $1'], a = [user.company], br = readBranch(user, P.branch);
    if (br) { a.push(br); w.push(`r.data->>'branchId' = $${a.length}`); }
    if (ymd(P.from)) { a.push(P.from); w.push(`r.data->>'date' >= $${a.length}`); } if (ymd(P.to)) { a.push(P.to); w.push(`r.data->>'date' <= $${a.length}`); }
    const rows = (await q(`select l->>'an' as an, coalesce(max(n.data->>'name'),'') as name,
        coalesce(sum(case when ac.data->>'type' = 'income' then (l->>'cr')::numeric - (l->>'dr')::numeric else 0 end),0) as income,
        coalesce(sum(case when ac.data->>'type' = 'expense' then (l->>'dr')::numeric - (l->>'cr')::numeric else 0 end),0) as expense
      from records r cross join lateral jsonb_array_elements(r.data->'lines') l
      left join records ac on ac.coll = 'accounts' and ac.id = l->>'acc' and ac.company_id = r.company_id
      left join records n on n.coll = 'analytics' and n.id = 'AN-' || (l->>'an') and n.company_id = r.company_id
      where ${w.join(' and ')} and coalesce(l->>'an','') <> '' group by 1 order by 1`, a)).rows.map((x) => ({ an: x.an, name: x.name, income: r2(x.income), expense: r2(x.expense), result: r2(Number(x.income) - Number(x.expense)) }));
    return { rows, total: { income: r2(rows.reduce((s, x) => s + x.income, 0)), expense: r2(rows.reduce((s, x) => s + x.expense, 0)), result: r2(rows.reduce((s, x) => s + x.result, 0)) } };
  }

  // ---- tax and withholding returns ----
  const WHT = ['2310', '2320'];
  async function figures(db, user, branch, from, to) {
    const sums = async (accs, sign) => {
      const a = [user.company, from, to, [].concat(accs)]; let br = ''; if (branch) { a.push(branch); br = `and r.data->>'branchId' = $5`; }
      const r = (await q(`select coalesce(sum((l->>'dr')::numeric),0) as dr, coalesce(sum((l->>'cr')::numeric),0) as cr from records r cross join lateral jsonb_array_elements(r.data->'lines') l where r.coll = 'journals' and r.company_id = $1 and r.data->>'date' between $2 and $3 and l->>'acc' = any($4::text[]) ${br}`, a, db)).rows[0];
      return r2(sign > 0 ? Number(r.cr) - Number(r.dr) : Number(r.dr) - Number(r.cr));
    };
    const out = await sums('2200', 1), inp = await sums('1300', -1), wht = await sums(WHT, 1);
    return { outputTax: out, inputTax: inp, vatPayable: r2(out - inp), withheld: wht, withheldAccounts: WHT };
  }
  async function taxReport(user, P) {
    need(user, VIEW, 'see tax returns'); const from = ymd(P.from) ? P.from : today().slice(0, 8) + '01', to = ymd(P.to) ? P.to : today(), br = readBranch(user, P.branch);
    if (from > to) throw E('ERP_BAD_INPUT', 'The start date is after the end date', 422);
    return { from, to, branch: br || 'ALL', ...(await figures(pool, user, br, from, to)), note: 'Worked out from accounts 2200 (output tax), 1300 (input tax) and 2310/2320 (payroll tax and pension withheld). Check the figures with your accountant before filing.' };
  }
  async function taxReturns(user) {
    need(user, VIEW, 'see tax returns');
    return { rows: (await q(`select data from records where coll = 'taxreturns' and company_id = $1 order by data->>'to' desc, id`, [user.company])).rows.map((r) => r.data) };
  }
  // Filing keeps a frozen copy of the figures. With settle=true it also moves output and input tax into one payable account.
  async function taxFile(ctx, b) {
    const user = ctx.user; need(user, CLOSE, 'file tax returns');
    return wrap(() => tx(async (db) => {
      const branch = branchOf(user, b.branch), from = ymd(b.from) ? b.from : '', to = ymd(b.to) ? b.to : '';
      if (!from || !to || from > to) throw E('ERP_BAD_INPUT', 'Give a start and end date', 422);
      const id = `TR:${branch}:${from}:${to}`; await q('select pg_advisory_xact_lock(hashtextextended($1, 0))', [id], db);
      if ((await q(`select 1 from records where coll = 'taxreturns' and id = $1 and company_id = $2`, [id, user.company], db)).rows[0]) throw E('ACC_TAX_FILED', 'A return for this branch and period is already filed', 409);
      const clash = (await q(`select data->>'from' as f, data->>'to' as t from records where coll = 'taxreturns' and company_id = $1 and data->>'branchId' = $2 and data->>'from' <= $4 and data->>'to' >= $3 limit 1`, [user.company, branch, from, to], db)).rows[0];
      if (clash) throw E('ACC_TAX_OVERLAP', `This overlaps a return already filed (${clash.f} to ${clash.t})`, 409);
      const f = await figures(db, user, branch, from, to), stamp = Date.now();
      let settle = null;
      if (b.settle) {
        const pay = text(b.payAccount, 20); if (!pay) throw E('ERP_BAD_INPUT', 'Name the account that holds the tax you owe', 422);
        const L = []; if (f.outputTax > 0) L.push({ acc: '2200', dr: f.outputTax }); else if (f.outputTax < 0) L.push({ acc: '2200', cr: -f.outputTax });
        if (f.inputTax > 0) L.push({ acc: '1300', cr: f.inputTax }); else if (f.inputTax < 0) L.push({ acc: '1300', dr: -f.inputTax });
        if (f.vatPayable > 0) L.push({ acc: pay, cr: f.vatPayable }); else if (f.vatPayable < 0) L.push({ acc: pay, dr: -f.vatPayable });
        if (L.length) settle = await ledger.post(ctx, db, { branch, date: to, ref: id, memo: `Tax settlement ${from} to ${to}`, lines: L, extra: { taxSettlement: true } });
      }
      const data = { id, branchId: branch, from, to, ...f, status: 'filed', note: text(b.note, 300), settleNo: settle ? settle.no : '', filedBy: user.id, filedAt: stamp, u: stamp };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('taxreturns',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, branch, user.company], db);
      await audit(ctx, { module: 'accounting', entity: 'tax-return', record: id, action: 'file', after: { from, to, vatPayable: f.vatPayable, withheld: f.withheld, settled: !!settle }, branch }, db);
      return { return: data };
    }));
  }

  // ---- old-journal import ----
  async function journalImport(ctx, b) {
    const user = ctx.user; need(user, CLOSE, 'import journals');
    const source = text(b.source, 80); if (source.length < 3) throw E('ERP_BAD_INPUT', 'Say where these entries come from (for example "Old app 2025")', 422);
    const rows = Array.isArray(b.rows) ? b.rows : []; if (!rows.length) throw E('ERP_BAD_INPUT', 'Nothing to import', 422); if (rows.length > MAX_IMPORT) throw E('ERP_BAD_INPUT', `Import at most ${MAX_IMPORT} lines at a time`, 422);
    const commit = b.commit === true, branch = branchOf(user, b.branch), groups = new Map();
    rows.forEach((r, i) => { const date = text(r.date, 10), ref = text(r.ref, 120), key = text(r.group, 80) || `${date}|${ref}`; if (!groups.has(key)) groups.set(key, { key, date, ref, memo: text(r.memo, 300), lines: [], first: i + 1 }); groups.get(key).lines.push({ acc: text(r.acc, 20), dr: num(r.dr || 0), cr: num(r.cr || 0), an: text(r.an, 20) || undefined, row: i + 1 }); });
    const results = []; let bad = 0;
    const c = await pool.connect();
    try {
      await c.query('begin');
      for (const g of groups.values()) {
        const importKey = crypto.createHash('sha256').update(`${user.company}|${source}|${g.key}`).digest('hex').slice(0, 24);
        try {
          if (!ymd(g.date)) throw E('IMP_BAD_DATE', `Row ${g.first}: the date must be YYYY-MM-DD`, 422);
          if (g.memo.length < 3) g.memo = `Imported from ${source}`;
          for (const l of g.lines) if (!(l.dr >= 0 && l.cr >= 0) || (l.dr && l.cr) || (!l.dr && !l.cr) || !l.acc) throw E('IMP_BAD_LINE', `Row ${l.row}: a line needs an account and either a debit or a credit above zero`, 422);
          if ((await q(`select 1 from records where coll = 'journals' and company_id = $1 and data->>'importKey' = $2`, [user.company, importKey], c)).rows[0]) { results.push({ key: g.key, status: 'skipped', note: 'already imported' }); continue; }
          await q('savepoint ent', [], c);
          try {
            const j = await ledger.post(ctx, c, { branch, date: g.date, ref: g.ref || source, memo: g.memo, lines: g.lines, extra: { imported: true, importKey, importSource: source } });
            await q('release savepoint ent', [], c); results.push({ key: g.key, status: 'ok', no: j.no, debit: r2(g.lines.reduce((a, l) => a + l.dr, 0)) });
          } catch (e) { await q('rollback to savepoint ent', [], c); throw e; }
        } catch (e) { bad++; const w = e instanceof WmsError ? e : fromDb(e); results.push({ key: g.key, status: 'error', error: w.message }); }
      }
      const ok = results.filter((x) => x.status === 'ok').length;
      if (commit && !bad && ok) await audit(ctx, { module: 'accounting', entity: 'journal-import', record: source, action: 'import', after: { source, entries: ok, lines: rows.length }, branch }, c);
      if (commit && !bad) await c.query('commit'); else await c.query('rollback');
      return { committed: commit && !bad, dryRun: !commit, source, entries: groups.size, ok, skipped: results.filter((x) => x.status === 'skipped').length, errors: bad, results: results.slice(0, 500), note: bad ? 'Nothing was saved because some entries have errors. Fix them and try again.' : commit ? 'Saved.' : 'Checked only. Nothing was saved. Send again with commit set to save.' };
    } catch (e) { await c.query('rollback').catch(() => {}); throw fromDb(e); } finally { c.release(); }
  }
  return { currencies, currencySave, rates, fxJournal, analytics, analyticSave, analyticReport, taxReport, taxReturns, taxFile, journalImport };
}
