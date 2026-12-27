// Accounting slice 2: profit and loss, balance sheet, year-end closing, budgets, fixed assets with depreciation and disposal, bank reconciliation.
// Same rules as accounting.js: every posting goes through ledger.js, nothing is edited after posting, closed periods stay closed.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const ymd = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d + 'T12:00:00Z'));
const today = () => new Date().toISOString().slice(0, 10);
const VIEW = ['admin', 'accounts', 'manager'], WRITE = ['admin', 'accounts'];
const monthEnd = (y, m) => new Date(Date.UTC(y, m + 1, 0)).toISOString().slice(0, 10);

// straight-line or declining-balance plan for one asset (months from the in-service month); posted months keep their posted amount
export function depPlan(a, maxM = 720) {
  const out = [];
  if (a.status === 'disposed') { let acc = 0; (a.dep || []).slice().sort((x, y) => (x.ym < y.ym ? -1 : 1)).forEach((d) => { acc = r2(acc + d.amt); out.push({ ym: d.ym, amt: d.amt, acc, nbv: r2(a.cost - acc), posted: true }); }); return out; }
  let acc = 0, y = +a.date.slice(0, 4), m = +a.date.slice(5, 7) - 1, k = 0; const base = r2(a.cost - a.salvage);
  while (k < maxM) {
    const ym = y + '-' + String(m + 1).padStart(2, '0'); let amt;
    if (a.method === 'db') { const nbv = a.cost - acc; amt = Math.min(r2(nbv * a.rate / 1200), r2(nbv - a.salvage)); } else amt = k >= a.life ? 0 : k === a.life - 1 ? r2(base - acc) : Math.min(r2(base / a.life), r2(base - acc));
    const done = (a.dep || []).find((x) => x.ym === ym); if (amt <= 0.004 && !done) break; if (done) amt = done.amt;
    acc = r2(acc + amt); out.push({ ym, amt, acc, nbv: r2(a.cost - acc), posted: !!done }); m++; if (m > 11) { m = 0; y++; } k++;
  }
  return out;
}
const accumOf = (a) => r2((a.dep || []).reduce((s, d) => s + d.amt, 0));

export function makeAccounting2(pool, audit, ledger) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw fromDb(e); } };
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const branchOf = (user, b) => { const want = text(b, 60); if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; } if (!want) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); return want; };
  const scopeW = (user, w, a, want) => { if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`r.data->>'branchId' = $${a.length}`); } else if (want) { a.push(text(want, 60)); w.push(`r.data->>'branchId' = $${a.length}`); } };
  const balances = async (db, user, { from, to, branch, noClosing }) => {
    const w = [`r.coll = 'journals'`, 'r.company_id = $1'], a = [user.company]; scopeW(user, w, a, branch);
    if (from) { a.push(from); w.push(`r.data->>'date' >= $${a.length}`); } if (to) { a.push(to); w.push(`r.data->>'date' <= $${a.length}`); } if (noClosing) w.push(`coalesce((r.data->>'closing')::boolean,false) = false`);
    const rows = (await q(`select l->>'acc' as acc, sum((l->>'dr')::numeric - (l->>'cr')::numeric) as bal from records r, jsonb_array_elements(r.data->'lines') l where ${w.join(' and ')} group by 1`, a, db)).rows;
    const acc = Object.fromEntries((await q(`select id, data->>'name' as n, data->>'type' as t from records where coll = 'accounts' and company_id = $1`, [user.company], db)).rows.map((x) => [x.id, x]));
    return rows.map((x) => ({ acc: x.acc, name: (acc[x.acc] || {}).n || '(unknown)', type: (acc[x.acc] || {}).t || '', bal: r2(x.bal) }));
  };

  async function profitLoss(user, p) {
    need(user, VIEW, 'see profit and loss'); const from = ymd(p.from) ? p.from : '0000-01-01', to = ymd(p.to) ? p.to : today();
    const b = await balances(pool, user, { from, to, branch: p.branch, noClosing: true });
    const inc = b.filter((x) => x.type === 'income' && x.bal).map((x) => ({ ...x, amount: r2(-x.bal) })), exp = b.filter((x) => x.type === 'expense' && x.bal).map((x) => ({ ...x, amount: x.bal }));
    const ti = r2(inc.reduce((s, x) => s + x.amount, 0)), te = r2(exp.reduce((s, x) => s + x.amount, 0));
    return { from, to, income: inc, expenses: exp, total_income: ti, total_expenses: te, net_profit: r2(ti - te) };
  }
  async function balanceSheet(user, p) {
    need(user, VIEW, 'see the balance sheet'); const to = ymd(p.asof) ? p.asof : today(); const b = await balances(pool, user, { to, branch: p.branch });
    const sec = (t, sign) => b.filter((x) => x.type === t && x.bal).map((x) => ({ ...x, amount: r2(sign * x.bal) }));
    const assets = sec('asset', 1), liab = sec('liability', -1), eq = sec('equity', -1);
    const earn = r2(-b.filter((x) => ['income', 'expense'].includes(x.type)).reduce((s, x) => s + x.bal, 0));
    const ta = r2(assets.reduce((s, x) => s + x.amount, 0)), tl = r2(liab.reduce((s, x) => s + x.amount, 0)), te = r2(eq.reduce((s, x) => s + x.amount, 0));
    return { asof: to, assets, liabilities: liab, equity: eq, current_earnings: earn, total_assets: ta, total_liabilities: tl, total_equity: r2(te + earn), balanced: r2(ta - tl - te - earn) === 0 };
  }
  // post the closing entry for one financial year and one branch: income and expense accounts go to retained earnings (3100)
  async function yearEnd(ctx, b) {
    const user = ctx.user; need(user, WRITE, 'post the year-end entry');
    return wrap(() => tx(async (db) => {
      const branch = branchOf(user, b.branch), fy = Math.floor(num(b.fy));
      const ps = (await q(`select id, data from records where coll = 'periods' and company_id = $1 and (data->>'fy')::int = $2 order by data->>'start' for update`, [user.company, fy], db)).rows;
      if (!ps.length) throw E('ACC_NO_PERIODS', 'Generate the periods for this year first', 409);
      const start = ps[0].data.start, end = ps[ps.length - 1].data.end;
      if (end >= today()) throw E('ACC_YEAR_NOT_ENDED', 'The year has not ended yet', 409);
      if (ps.every((p) => (p.data.ye || []).includes(branch))) throw E('ACC_YE_DONE', 'Year-end already posted for this branch', 409);
      const bal = (await balances(db, user, { from: start, to: end, branch, noClosing: true })).filter((x) => ['income', 'expense'].includes(x.type) && x.bal);
      if (!bal.length) throw E('ACC_NOTHING_TO_CLOSE', 'No income or expenses to close in this year for this branch', 409);
      const lines = bal.map((x) => ({ acc: x.acc, dr: x.bal < 0 ? -x.bal : 0, cr: x.bal > 0 ? x.bal : 0 })); const net = r2(bal.reduce((s, x) => s + x.bal, 0));
      lines.push({ acc: '3100', dr: net > 0 ? net : 0, cr: net < 0 ? -net : 0 });
      const j = await ledger.post(ctx, db, { branch, date: end, ref: 'YE-' + fy, memo: 'Year-end closing FY ' + fy, lines, extra: { closing: true } });
      for (const p of ps) { p.data.ye = [...(p.data.ye || []), branch]; p.data.u = Date.now(); await q(`update records set data = $2, u = $3 where coll = 'periods' and id = $1`, [p.id, JSON.stringify(p.data), p.data.u], db); }
      await audit(ctx, { module: 'accounting', entity: 'year_end', record: j.id, action: 'post', after: { fy, branch, net_profit: -net }, branch }, db);
      return { journal: j, net_profit: r2(-net) };
    }));
  }

  // budgets: one record per account and year, twelve months
  async function budgetSave(ctx, b) {
    const user = ctx.user; need(user, WRITE, 'set budgets');
    return wrap(() => tx(async (db) => {
      const fy = Math.floor(num(b.fy)); if (!(fy >= 2000 && fy <= 2100)) throw E('ERP_BAD_INPUT', 'Enter a year', 422);
      if (!Array.isArray(b.rows) || !b.rows.length || b.rows.length > 500) throw E('ERP_BAD_INPUT', 'Send 1 to 500 budget rows', 422); let n = 0;
      for (const r of b.rows) {
        const acc = text(r.acc, 20), a = (await q(`select data from records where coll = 'accounts' and id = $1 and company_id = $2`, [acc, user.company], db)).rows[0];
        if (!a || !['income', 'expense'].includes(a.data.type)) throw E('ACC_BAD_BUDGET_ACCOUNT', `${acc}: budgets are for income and expense accounts`, 422);
        if (!Array.isArray(r.m) || r.m.length !== 12 || r.m.some((v) => !(num(v) >= 0))) throw E('ERP_BAD_INPUT', `${acc}: give 12 monthly amounts, zero or more`, 422);
        const id = `BG_${fy}_${acc}`, data = { id, fy, acc, m: r.m.map((v) => r2(num(v))), u: Date.now() };
        await q(`insert into records(coll,id,data,u,company_id) values ('budgets',$1,$2,$3,$4) on conflict (coll,id) do update set data = excluded.data, u = excluded.u`, [id, JSON.stringify(data), data.u, user.company], db); n++;
      }
      await audit(ctx, { module: 'accounting', entity: 'budget', record: 'FY' + fy, action: 'save', after: { rows: n } }, db); return { saved: n };
    }));
  }
  async function budgetReport(user, p) {
    need(user, VIEW, 'see budgets'); const fy = Math.floor(num(p.fy)) || new Date().getUTCFullYear(), from = `${fy}-01-01`, to = `${fy}-12-31`;
    const bud = (await q(`select data from records where coll = 'budgets' and company_id = $1 and (data->>'fy')::int = $2`, [user.company, fy])).rows.map((r) => r.data);
    const act = await balances(pool, user, { from, to, branch: p.branch, noClosing: true }); const by = Object.fromEntries(act.map((x) => [x.acc, x]));
    const accs = new Set([...bud.map((x) => x.acc), ...act.filter((x) => ['income', 'expense'].includes(x.type)).map((x) => x.acc)]);
    const names = Object.fromEntries((await q(`select id, data->>'name' as n, data->>'type' as t from records where coll = 'accounts' and company_id = $1`, [user.company])).rows.map((x) => [x.id, x]));
    const rows = [...accs].sort().map((acc) => { const bg = bud.find((x) => x.acc === acc), type = (names[acc] || {}).t, b = bg ? r2(bg.m.reduce((s, v) => s + v, 0)) : 0, raw = by[acc] ? by[acc].bal : 0, a = type === 'income' ? r2(-raw) : r2(raw); return { acc, name: (names[acc] || {}).n || acc, type, budget: b, actual: a, variance: r2(a - b), months: bg ? bg.m : Array(12).fill(0) }; });
    return { fy, rows };
  }

  // fixed assets
  async function faCreate(ctx, b) {
    const user = ctx.user; need(user, WRITE, 'add fixed assets');
    return wrap(() => tx(async (db) => {
      const branch = branchOf(user, b.branch), name = text(b.name, 120), cost = num(b.cost), salvage = num(b.salvage || 0), date = b.date, method = b.method === 'db' ? 'db' : 'sl', life = Math.round(num(b.life || 0)), rate = num(b.rate || 0), src = text(b.src, 20);
      if (!name) throw E('ERP_BAD_INPUT', 'Name required', 422); if (!(cost > 0)) throw E('ERP_BAD_INPUT', 'Cost must be above 0', 422);
      if (!(salvage >= 0 && salvage < cost)) throw E('ERP_BAD_INPUT', 'Residual must be 0 or more and below cost', 422); if (!ymd(date)) throw E('ERP_BAD_INPUT', 'Date required', 422);
      if (method === 'sl' && !(life >= 1)) throw E('ERP_BAD_INPUT', 'Useful life must be at least 1 month', 422); if (method === 'db' && !(rate > 0 && rate <= 100)) throw E('ERP_BAD_INPUT', 'Rate must be between 0 and 100', 422);
      if (src && !['1010', '1000', '2100', '3000'].includes(src)) throw E('ERP_BAD_INPUT', 'Pay from bank, cash, payables or owner capital', 422);
      if (src) await ledger.post(ctx, db, { branch, date, ref: 'ASSET', memo: 'Purchase of ' + name, lines: [{ acc: '1500', dr: cost }, { acc: src, cr: cost }] });
      const no = (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, 'FA', '', 'FA-S-', 4], db)).rows[0].n, id = 'FA' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), stamp = Date.now();
      const a = { id, no, branchId: branch, name, cat: text(b.cat, 60), cost: r2(cost), salvage: r2(salvage), date, method, life, rate, dep: [], status: 'active', u: stamp };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('fassets',$1,$2,$3,$4,$5)`, [id, JSON.stringify(a), stamp, branch, user.company], db);
      await audit(ctx, { module: 'accounting', entity: 'fixed_asset', record: id, action: 'create', after: { no, name, cost: a.cost, src: src || null }, branch }, db); return { asset: a };
    }));
  }
  async function faList(user, p) {
    need(user, VIEW, 'see fixed assets'); const w = [`r.coll = 'fassets'`, 'r.company_id = $1'], a = [user.company]; scopeW(user, w, a, p.branch);
    const rows = (await q(`select r.data from records r where ${w.join(' and ')} order by r.data->>'date'`, a)).rows.map((r) => r.data);
    return { rows: rows.map((x) => ({ ...x, accumulated: accumOf(x), nbv: r2(x.cost - accumOf(x)) })) };
  }
  async function faSchedule(user, id) {
    need(user, VIEW, 'see fixed assets'); const r = (await q(`select data from records where coll = 'fassets' and id = $1 and company_id = $2`, [id, user.company])).rows[0];
    if (!r || (user.branch && user.branch !== 'ALL' && r.data.branchId !== user.branch)) throw E('ERP_NOT_FOUND', 'Asset not found', 404); return { asset: r.data, plan: depPlan(r.data, 720) };
  }
  // all months up to `through` in one transaction: either every month posts or none does
  async function depRun(ctx, b) {
    const user = ctx.user; need(user, WRITE, 'run depreciation');
    return wrap(() => tx(async (db) => {
      const branch = branchOf(user, b.branch), through = text(b.through, 7) || today().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(through) || through > today().slice(0, 7)) throw E('ERP_BAD_INPUT', 'Choose the current month or earlier', 422);
      const rows = (await q(`select id, data from records where coll = 'fassets' and company_id = $1 and data->>'branchId' = $2 and data->>'status' = 'active' for update`, [user.company, branch], db)).rows, byM = {};
      for (const r of rows) for (const pl of depPlan(r.data, 720)) if (!pl.posted && pl.ym <= through) (byM[pl.ym] = byM[pl.ym] || []).push({ r, amt: pl.amt });
      let n = 0, tot = 0;
      for (const ym of Object.keys(byM).sort()) {
        const tl = r2(byM[ym].reduce((s, x) => s + x.amt, 0)), y = +ym.slice(0, 4), m = +ym.slice(5) - 1;
        const j = await ledger.post(ctx, db, { branch, date: monthEnd(y, m), ref: 'DEP-' + ym, memo: 'Depreciation ' + ym, lines: [{ acc: '6100', dr: tl }, { acc: '1510', cr: tl }] });
        for (const x of byM[ym]) (x.r.data.dep = x.r.data.dep || []).push({ ym, amt: x.amt, jid: j.id }); n++; tot = r2(tot + tl);
      }
      for (const r of rows) if (Object.values(byM).some((l) => l.some((x) => x.r === r))) { r.data.u = Date.now(); await q(`update records set data = $2, u = $3 where coll = 'fassets' and id = $1`, [r.id, JSON.stringify(r.data), r.data.u], db); }
      await audit(ctx, { module: 'accounting', entity: 'depreciation', record: through, action: 'run', after: { months: n, total: tot }, branch }, db); return { months: n, total: tot };
    }));
  }
  async function faDispose(ctx, id, b) {
    const user = ctx.user; need(user, WRITE, 'dispose of fixed assets');
    return wrap(() => tx(async (db) => {
      const row = (await q(`select data from records where coll = 'fassets' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0];
      if (!row || (user.branch && user.branch !== 'ALL' && row.data.branchId !== user.branch)) throw E('ERP_NOT_FOUND', 'Asset not found', 404);
      const a = row.data; if (a.status !== 'active') throw E('ACC_ASSET_STATE', 'This asset is already disposed of', 409);
      const date = b.date, proceeds = num(b.proceeds || 0), acc = text(b.acc, 20) || '1010';
      if (!ymd(date) || date < a.date || date > today()) throw E('ERP_BAD_INPUT', 'Disposal date must be between the in-service date and today', 422);
      if (!(proceeds >= 0)) throw E('ERP_BAD_INPUT', 'Proceeds cannot be negative', 422); if (!['1000', '1010'].includes(acc)) throw E('ERP_BAD_INPUT', 'Proceeds go to cash or bank', 422);
      if ((a.dep || []).some((d) => d.ym > date.slice(0, 7))) throw E('ACC_DEP_AFTER', 'Depreciation is already posted after that date', 409);
      let n = 0; for (const pl of depPlan(a, 720)) if (!pl.posted && pl.ym <= date.slice(0, 7)) { const j = await ledger.post(ctx, db, { branch: a.branchId, date: monthEnd(+pl.ym.slice(0, 4), +pl.ym.slice(5) - 1), ref: 'DEP-' + pl.ym, memo: 'Depreciation ' + pl.ym + ' ' + a.no, lines: [{ acc: '6100', dr: pl.amt }, { acc: '1510', cr: pl.amt }] }); (a.dep = a.dep || []).push({ ym: pl.ym, amt: pl.amt, jid: j.id }); n++; }
      const ac = accumOf(a), nbv = r2(a.cost - ac), gl = r2(proceeds - nbv), d = r2(nbv - proceeds);
      const j = await ledger.post(ctx, db, { branch: a.branchId, date, ref: 'DISP-' + a.no, memo: 'Disposal of ' + a.name, lines: [{ acc, dr: proceeds }, { acc: '1510', dr: ac }, { acc: '1500', cr: a.cost }, { acc: '6200', dr: d > 0 ? d : 0, cr: d < 0 ? -d : 0 }] });
      a.status = 'disposed'; a.disp = { date, proceeds: r2(proceeds), gl, jid: j.id }; a.u = Date.now();
      await q(`update records set data = $2, u = $3 where coll = 'fassets' and id = $1`, [id, JSON.stringify(a), a.u], db);
      await audit(ctx, { module: 'accounting', entity: 'fixed_asset', record: id, action: 'dispose', after: { proceeds: r2(proceeds), gain_loss: gl }, branch: a.branchId }, db); return { asset: a, gain_loss: gl, dep_months_posted: n };
    }));
  }

  // bank reconciliation
  const glLines = async (db, user, acc, branch) => {
    const w = [`r.coll = 'journals'`, 'r.company_id = $1', `l->>'acc' = $2`], a = [user.company, acc]; if (branch) { a.push(branch); w.push(`r.data->>'branchId' = $${a.length}`); }
    return (await q(`select r.id || '#' || (o - 1) as key, r.data->>'date' as date, r.data->>'ref' as ref, r.data->>'memo' as memo, ((l->>'dr')::numeric - (l->>'cr')::numeric) as amt from records r, jsonb_array_elements(r.data->'lines') with ordinality as t(l, o) where ${w.join(' and ')} and abs((l->>'dr')::numeric - (l->>'cr')::numeric) >= 0.005`, a, db)).rows.map((x) => ({ ...x, amt: r2(x.amt) }));
  };
  const clearedKeys = async (db, user, acc) => { const s = new Set(); for (const r of (await q(`select data from records where coll = 'recs' and company_id = $1 and data->>'acc' = $2 and coalesce((data->>'void')::boolean,false) = false`, [user.company, acc], db)).rows) r.data.keys.forEach((k) => s.add(k)); return s; };
  const dayDiff = (a, b) => Math.round((Date.parse(a + 'T12:00:00Z') - Date.parse(b + 'T12:00:00Z')) / 864e5);
  async function bankStatus(user, p) {
    need(user, VIEW, 'see bank reconciliation'); const acc = text(p.acc, 20), branch = user.branch && user.branch !== 'ALL' ? user.branch : text(p.branch, 60) || null;
    const gl = await glLines(pool, user, acc, branch), cl = await clearedKeys(pool, user, acc);
    const sw = [`coll = 'bstmt'`, 'company_id = $1', `data->>'acc' = $2`, `coalesce((data->>'del')::boolean,false) = false`, `coalesce(data->>'rec','') = ''`];
    const st = (await q(`select data from records where ${sw.join(' and ')} order by data->>'date'`, [user.company, acc])).rows.map((r) => r.data);
    const book = r2(gl.reduce((s, x) => s + x.amt, 0)), cleared = r2(gl.filter((x) => cl.has(x.key)).reduce((s, x) => s + x.amt, 0));
    const recs = (await q(`select data from records where coll = 'recs' and company_id = $1 and data->>'acc' = $2 order by (data->>'t')::bigint desc limit 20`, [user.company, acc])).rows.map((r) => r.data);
    return { acc, book_balance: book, reconciled_balance: cleared, unreconciled: gl.filter((x) => !cl.has(x.key)).sort((x, y) => (x.date < y.date ? -1 : 1)), statement_lines: st, reconciliations: recs };
  }
  async function stmtAdd(ctx, b) {
    const user = ctx.user; need(user, WRITE, 'add bank statement lines');
    return wrap(() => tx(async (db) => {
      const acc = text(b.acc, 20), branch = branchOf(user, b.branch); const a = (await q(`select data from records where coll = 'accounts' and id = $1 and company_id = $2`, [acc, user.company], db)).rows[0];
      if (!a || a.data.type !== 'asset') throw E('ACC_BAD_BANK', 'Choose a bank (asset) account', 422); if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 2000) throw E('ERP_BAD_INPUT', 'Send 1 to 2000 statement lines', 422);
      let added = 0, skipped = 0;
      for (const l of b.lines) {
        const amt = num(l.amt), date = l.date, desc = text(l.desc, 200); if (!ymd(date) || !(Math.abs(amt) > 0)) throw E('ERP_BAD_INPUT', 'Each line needs a date and a non-zero amount', 422);
        const dup = (await q(`select 1 from records where coll = 'bstmt' and company_id = $1 and data->>'acc' = $2 and data->>'date' = $3 and (data->>'amt')::numeric = $4 and lower(coalesce(data->>'desc','')) = lower($5) and coalesce((data->>'del')::boolean,false) = false limit 1`, [user.company, acc, date, r2(amt), desc], db)).rows[0];
        if (dup && !b.allow_duplicates) { skipped++; continue; }
        const id = 'BS' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), stamp = Date.now();
        await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('bstmt',$1,$2,$3,$4,$5)`, [id, JSON.stringify({ id, acc, date, desc, amt: r2(amt), key: '', rec: '', branchId: branch, u: stamp }), stamp, branch, user.company], db); added++;
      }
      await audit(ctx, { module: 'accounting', entity: 'bank_statement', record: acc, action: 'import', after: { added, skipped }, branch }, db); return { added, skipped };
    }));
  }
  async function autoMatch(ctx, b) {
    const user = ctx.user; need(user, WRITE, 'match bank lines');
    return wrap(() => tx(async (db) => {
      const acc = text(b.acc, 20), sd = ymd(b.date) ? b.date : today(), cl = await clearedKeys(db, user, acc);
      const taken = new Set((await q(`select data->>'key' as k from records where coll = 'bstmt' and company_id = $1 and data->>'acc' = $2 and coalesce(data->>'key','') <> '' and coalesce((data->>'del')::boolean,false) = false`, [user.company, acc], db)).rows.map((r) => r.k));
      const pool_ = (await glLines(db, user, acc, user.branch && user.branch !== 'ALL' ? user.branch : null)).filter((x) => !cl.has(x.key) && !taken.has(x.key));
      const st = (await q(`select id, data from records where coll = 'bstmt' and company_id = $1 and data->>'acc' = $2 and coalesce(data->>'rec','') = '' and coalesce(data->>'key','') = '' and coalesce((data->>'del')::boolean,false) = false and data->>'date' <= $3 order by data->>'date' for update`, [user.company, acc, sd], db)).rows;
      let n = 0; const keys = [];
      for (const s of st) { const c = pool_.filter((g) => Math.abs(g.amt - s.data.amt) < 0.005 && Math.abs(dayDiff(g.date, s.data.date)) <= 7).sort((x, y) => Math.abs(dayDiff(x.date, s.data.date)) - Math.abs(dayDiff(y.date, s.data.date)))[0];
        if (c) { s.data.key = c.key; s.data.u = Date.now(); await q(`update records set data = $2, u = $3 where coll = 'bstmt' and id = $1`, [s.id, JSON.stringify(s.data), s.data.u], db); pool_.splice(pool_.indexOf(c), 1); keys.push(c.key); n++; } }
      return { matched: n, keys };
    }));
  }
  async function recFinish(ctx, b) {
    const user = ctx.user; need(user, WRITE, 'finish a reconciliation');
    return wrap(() => tx(async (db) => {
      const acc = text(b.acc, 20), keys = Array.isArray(b.keys) ? [...new Set(b.keys.map(String))] : [], endBal = num(b.end_balance), date = ymd(b.date) ? b.date : today();
      if (!keys.length) throw E('ERP_BAD_INPUT', 'Tick the items that appear on the statement', 422); if (!Number.isFinite(endBal)) throw E('ERP_BAD_INPUT', 'Enter the statement ending balance', 422);
      const branch = user.branch && user.branch !== 'ALL' ? user.branch : text(b.branch, 60) || null, gl = await glLines(db, user, acc, branch), cl = await clearedKeys(db, user, acc);
      const bad = keys.filter((k) => !gl.some((x) => x.key === k) || cl.has(k)); if (bad.length) throw E('ACC_BAD_KEYS', 'Some ticked items do not exist or were already reconciled', 409);
      const calc = r2(gl.filter((x) => cl.has(x.key)).reduce((s, x) => s + x.amt, 0) + gl.filter((x) => keys.includes(x.key)).reduce((s, x) => s + x.amt, 0)), diff = r2(endBal - calc);
      if (Math.abs(diff) >= 0.005) throw E('ACC_REC_DIFF', `The difference to the statement is ${diff}, not zero, so this cannot be finished`, 409);
      const no = (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch || 'ALL', 'REC', '', 'REC-S-', 4], db)).rows[0].n, id = 'RC' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), stamp = Date.now();
      const rec = { id, no, acc, date, endBal: r2(endBal), keys, branchId: branch || '', by: user.name || user.id, t: stamp, u: stamp };
      await q(`insert into records(coll,id,data,u,company_id) values ('recs',$1,$2,$3,$4)`, [id, JSON.stringify(rec), stamp, user.company], db);
      for (const s of (await q(`select id, data from records where coll = 'bstmt' and company_id = $1 and data->>'acc' = $2 and coalesce(data->>'rec','') = '' and data->>'key' = any($3) for update`, [user.company, acc, keys], db)).rows) { s.data.rec = id; s.data.u = Date.now(); await q(`update records set data = $2, u = $3 where coll = 'bstmt' and id = $1`, [s.id, JSON.stringify(s.data), s.data.u], db); }
      await audit(ctx, { module: 'accounting', entity: 'reconciliation', record: id, action: 'finish', after: { no, acc, items: keys.length, end_balance: rec.endBal } }, db); return { reconciliation: rec };
    }));
  }
  async function recUndo(ctx, id) {
    const user = ctx.user; need(user, WRITE, 'undo a reconciliation');
    return wrap(() => tx(async (db) => {
      const r = (await q(`select data from records where coll = 'recs' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0]; if (!r) throw E('ERP_NOT_FOUND', 'Reconciliation not found', 404); if (r.data.void) throw E('ACC_ALREADY_VOID', 'Already undone', 409);
      const later = (await q(`select 1 from records where coll = 'recs' and company_id = $1 and data->>'acc' = $2 and coalesce((data->>'void')::boolean,false) = false and (data->>'t')::bigint > $3 limit 1`, [user.company, r.data.acc, r.data.t], db)).rows[0]; if (later) throw E('ACC_UNDO_LATEST', 'Undo the most recent reconciliation first', 409);
      for (const s of (await q(`select id, data from records where coll = 'bstmt' and company_id = $1 and data->>'rec' = $2 for update`, [user.company, id], db)).rows) { s.data.rec = ''; s.data.u = Date.now(); await q(`update records set data = $2, u = $3 where coll = 'bstmt' and id = $1`, [s.id, JSON.stringify(s.data), s.data.u], db); }
      r.data.void = true; r.data.u = Date.now(); await q(`update records set data = $2, u = $3 where coll = 'recs' and id = $1`, [id, JSON.stringify(r.data), r.data.u], db);
      await audit(ctx, { module: 'accounting', entity: 'reconciliation', record: id, action: 'undo', after: { no: r.data.no } }, db); return { reconciliation: r.data };
    }));
  }
  return { profitLoss, balanceSheet, yearEnd, budgetSave, budgetReport, faCreate, faList, faSchedule, depRun, faDispose, bankStatus, stmtAdd, autoMatch, recFinish, recUndo };
}
