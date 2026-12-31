// The one accounting ledger writer for server services: records(coll='journals'), same shape the app reads.
// Rules enforced here: lines balance, every account exists, the accounting period is open, number comes from the server.
// The Accounting module will extend this file (reversals, FX, analytic accounts); other services call it and never write journals themselves.
import { WmsError } from '../wms/errors.js';
const E = (c, m, s = 400) => new WmsError(c, m, s);
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export function makeLedger(pool, audit) {
  const q = (s, p, db = pool) => db.query(s, p);
  async function post(ctx, db, j) {
    const user = ctx.user;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(j.date || '') ? j.date : new Date().toISOString().slice(0, 10);
    const lines = (j.lines || []).map((l) => ({ acc: String(l.acc), dr: r2(l.dr || 0), cr: r2(l.cr || 0), ...(l.an ? { an: String(l.an) } : {}) })).filter((l) => l.dr || l.cr);
    if (!lines.length) return null;
    if (lines.some((l) => l.dr < 0 || l.cr < 0 || (l.dr && l.cr))) throw E('ACC_BAD_LINE', 'A journal line is either a debit or a credit, never negative', 422);
    const d = r2(lines.reduce((a, l) => a + l.dr, 0)), c = r2(lines.reduce((a, l) => a + l.cr, 0));
    if (d !== c) throw E('ACC_UNBALANCED', `Unbalanced journal entry (debits ${d}, credits ${c})`, 422);
    for (const acc of new Set(lines.map((l) => l.acc))) {
      const a = (await q(`select 1 from records where coll = 'accounts' and id = $1 and company_id = $2`, [acc, user.company], db)).rows[0];
      if (!a) throw E('ACC_NO_ACCOUNT', `Account ${acc} does not exist in the chart of accounts`, 422);
    }
    for (const an of new Set(lines.filter((l) => l.an).map((l) => l.an))) {
      const a = (await q(`select data->>'active' as active from records where coll = 'analytics' and id = $1 and company_id = $2`, ['AN-' + an, user.company], db)).rows[0];
      if (!a) throw E('ACC_NO_ANALYTIC', `Analytic account ${an} does not exist`, 422); if (a.active === 'false') throw E('ACC_ANALYTIC_OFF', `Analytic account ${an} is switched off`, 422);
    }
    const per = (await q(`select data->>'name' as name from records where coll = 'periods' and company_id = $1 and data->>'status' = 'closed' and $2 between data->>'start' and data->>'end' limit 1`, [user.company, date], db)).rows[0];
    if (per) throw E('ACC_PERIOD_CLOSED', `Period "${per.name}" is closed. Post in an open period or reopen it.`, 409);
    const b = (await q(`select data from records where coll = 'branches' and id = $1`, [j.branch], db)).rows[0];
    const code = String((b && b.data && b.data.code) || j.branch).slice(0, 10);
    const no = (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, j.branch, 'JE', '', `JE-${code}-S`, 4], db)).rows[0].n;
    const id = 'J' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), stamp = Date.now();
    const data = { id, no, date, t: stamp, branchId: j.branch, ref: String(j.ref || '').slice(0, 120), memo: String(j.memo || '').slice(0, 300), lines, by: user.id, u: stamp, ...(j.extra || {}) };
    await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('journals',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, j.branch, user.company], db);
    await audit(ctx, { module: 'accounting', entity: 'journal', record: id, action: 'post', after: { no, ref: data.ref, debit: d }, branch: j.branch }, db);
    return data;
  }
  return { post };
}
