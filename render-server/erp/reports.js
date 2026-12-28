// Reporting service (module 16): live reports computed from the authoritative ledgers (journals, stock moves, invoices, bills, till and delivery sales).
// Read-only. Every report is a fixed query with validated parameters; branch users are limited to their own branch.
// (The older /report/v1 engine for very large histories stays; these reports are exact and need no summary tables.)
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const FIN = ['admin', 'manager', 'accounts'];
const SALES = [...FIN, 'sales'];
const day = () => new Date().toISOString().slice(0, 10);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const BUCKETS = [['current', 0, 30], ['d31_60', 31, 60], ['d61_90', 61, 90], ['d90plus', 91, 1e9]];

export function makeReports(pool) {
  const q = (s, p) => pool.query(s, p);
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const branchOf = (user, b) => (user.branch && user.branch !== 'ALL' ? user.branch : b && b !== 'ALL' ? String(b).slice(0, 60) : null);
  const range = (p) => {
    const from = isDay(p.from) ? p.from : day().slice(0, 8) + '01', to = isDay(p.to) ? p.to : day();
    if (from > to) throw E('RP_DATES', 'The start date is after the end date', 422); if ((Date.parse(to) - Date.parse(from)) / 864e5 > 3660) throw E('RP_RANGE', 'The period is longer than 10 years', 422); return { from, to };
  };
  const sum = (rows, keys) => Object.fromEntries(keys.map((k) => [k, r2(rows.reduce((a, r) => a + (Number(r[k]) || 0), 0))]));

  // ---- aged receivables and payables, as of a date ----
  async function aged(user, p, kind) {
    need(user, FIN, `see aged ${kind}`); const asof = isDay(p.asof) ? p.asof : day(), br = branchOf(user, p.branch);
    const inv = kind === 'receivables';
    const sql = inv
      ? `select i.id, i.data->>'custId' as party, i.data->>'no' as no, i.data->>'date' as date, (i.data->>'total')::numeric as total,
           coalesce((select sum((x.data->>'amt')::numeric) from records x where x.coll = 'payments' and x.company_id = i.company_id and x.data->>'kind' = 'inv' and x.data->>'doc' = i.id and coalesce(x.data->>'date', $2) <= $2), 0) as paid,
           coalesce((select sum((x.data->>'credit')::numeric) from records x where x.coll = 'returns' and x.company_id = i.company_id and x.data->>'docKind' = 'inv' and x.data->>'docId' = i.id and x.data->>'date' <= $2), 0) as cred
         from records i where i.coll = 'invoices' and i.company_id = $1 and i.data->>'date' <= $2 and ($3::text is null or i.data->>'branchId' = $3) and not coalesce((i.data->>'del')::boolean, false)`
      : `select i.id, i.data->>'vendorId' as party, i.data->>'no' as no, i.data->>'date' as date, (i.data->>'total')::numeric as total,
           coalesce((select sum((x.data->>'amt')::numeric) from records x where x.coll = 'payments' and x.company_id = i.company_id and x.data->>'kind' = 'bill' and x.data->>'doc' = i.id and coalesce(x.data->>'date', $2) <= $2), 0) as paid,
           coalesce((select sum((x.data->>'credit')::numeric) from records x where x.coll = 'returns' and x.company_id = i.company_id and x.data->>'docKind' = 'bill' and x.data->>'docId' = i.id and x.data->>'date' <= $2), 0) as cred
         from records i where i.coll = 'bills' and i.company_id = $1 and i.data->>'date' <= $2 and ($3::text is null or i.data->>'branchId' = $3)`;
    const rows = (await q(sql, [user.company, asof, br])).rows;
    const names = Object.fromEntries((await q(`select id, data->>'name' as n from records where coll = 'partners' and company_id = $1`, [user.company])).rows.map((r) => [r.id, r.n]));
    const by = {};
    for (const r of rows) {
      const due = r2(Number(r.total) - Number(r.paid) - Number(r.cred)); if (due <= 0.004) continue;
      const age = Math.max(0, Math.round((Date.parse(asof) - Date.parse(r.date)) / 864e5)), b = BUCKETS.find(([, lo, hi]) => age >= lo && age <= hi)[0];
      const x = by[r.party] || (by[r.party] = { party: r.party, name: names[r.party] || r.party || '(unknown)', current: 0, d31_60: 0, d61_90: 0, d90plus: 0, total: 0, documents: 0, oldestDays: 0 });
      x[b] = r2(x[b] + due); x.total = r2(x.total + due); x.documents++; x.oldestDays = Math.max(x.oldestDays, age);
    }
    const out = Object.values(by).sort((a, b) => b.total - a.total);
    return { asof, branch: br || 'ALL', kind, rows: out, total: sum(out, ['current', 'd31_60', 'd61_90', 'd90plus', 'total']) };
  }

  // ---- sales by product / customer / branch (till sales and delivered orders) ----
  async function salesBy(user, p, by) {
    need(user, SALES, 'see sales reports'); const { from, to } = range(p), br = branchOf(user, p.branch);
    const lines = `with l as (
        select s.data->>'branchId' as b, s.data->>'custId' as c, l->>'p' as p, (l->>'q')::numeric as q,
               coalesce(nullif(l->>'net','')::numeric, (l->>'q')::numeric*(l->>'price')::numeric*(1-coalesce(nullif(l->>'d','')::numeric,0)/100)) as net, nullif(l->>'cost','')::numeric as lc
        from records s, jsonb_array_elements(s.data->'lines') l where s.coll = 'sales' and s.company_id = $1 and s.data->>'date' between $2 and $3 and ($4::text is null or s.data->>'branchId' = $4)
        union all
        select o.data->>'branchId', o.data->>'custId', l->>'p', (l->>'q')::numeric,
               (l->>'q')::numeric*(l->>'price')::numeric*(1-coalesce(nullif(l->>'d','')::numeric,0)/100)-coalesce(nullif(l->>'cp','')::numeric,0), null
        from records o join records iv on iv.coll = 'invoices' and iv.id = o.data->>'invoiceId', jsonb_array_elements(o.data->'lines') l
        where o.coll = 'dos' and o.company_id = $1 and o.data->>'status' = 'delivered' and iv.data->>'date' between $2 and $3 and ($4::text is null or o.data->>'branchId' = $4))
      select l.b, l.c, l.p, l.q, l.net, coalesce(l.lc, nullif(pr.data->>'cost','')::numeric, 0) as cost, pr.data->>'name' as pname from l left join records pr on pr.coll = 'products' and pr.id = l.p`;
    const rows = (await q(lines, [user.company, from, to, br])).rows;
    const names = Object.fromEntries((await q(`select id, data->>'name' as n from records where coll = 'partners' and company_id = $1`, [user.company])).rows.map((r) => [r.id, r.n]));
    const key = by === 'product' ? (r) => r.p : by === 'customer' ? (r) => r.c || '' : (r) => r.b;
    const nm = by === 'product' ? (r) => r.pname || r.p : by === 'customer' ? (r) => (r.c ? names[r.c] || r.c : 'Walk-in customers') : (r) => r.b;
    const g = {};
    for (const r of rows) { const k = key(r) || ''; const x = g[k] || (g[k] = { key: k, name: nm(r), qty: 0, revenue: 0, cost: 0 }); x.qty = r2(x.qty + Number(r.q)); x.revenue = r2(x.revenue + Number(r.net)); x.cost = r2(x.cost + Number(r.q) * Number(r.cost)); }
    const out = Object.values(g).map((x) => ({ ...x, margin: r2(x.revenue - x.cost), marginPct: x.revenue > 0 ? r2(((x.revenue - x.cost) / x.revenue) * 100) : null })).sort((a, b) => b.revenue - a.revenue);
    const lim = Math.min(Math.max(parseInt(p.limit, 10) || 200, 1), 1000);
    return { from, to, branch: br || 'ALL', by, rows: out.slice(0, lim), total: sum(out, ['qty', 'revenue', 'cost', 'margin']), note: 'Revenue is before tax. Cost is the cost recorded on the sale line, or the product cost when none was recorded.' };
  }

  // ---- cash and bank position from the journals ----
  async function cash(user, p) {
    need(user, FIN, 'see the cash position'); const asof = isDay(p.asof) ? p.asof : day(), br = branchOf(user, p.branch);
    const rows = (await q(`select a.id, a.data->>'name' as name, coalesce(sum(coalesce(nullif(l->>'dr','')::numeric,0) - coalesce(nullif(l->>'cr','')::numeric,0)),0) as bal
      from records a left join records j on j.coll = 'journals' and j.company_id = a.company_id and j.data->>'date' <= $2 and ($3::text is null or j.data->>'branchId' = $3)
      left join lateral jsonb_array_elements(j.data->'lines') l on l->>'acc' = a.id
      where a.coll = 'accounts' and a.company_id = $1 and (a.id in ('1000','1010') or coalesce((a.data->>'bank')::boolean, false) or a.data->>'bank' = 'true') group by 1, 2 order by 1`, [user.company, asof, br])).rows.map((r) => ({ account: r.id, name: r.name, balance: r2(r.bal) }));
    return { asof, branch: br || 'ALL', rows, total: r2(rows.reduce((a, r) => a + r.balance, 0)) };
  }

  // ---- one-page key figures ----
  async function kpis(user, p) {
    need(user, FIN, 'see the key figures'); const br = branchOf(user, p.branch), today = day(), m1 = today.slice(0, 8) + '01';
    const ledger = async (types, from, to) => Number((await q(`select coalesce(sum(coalesce(nullif(l->>'cr','')::numeric,0) - coalesce(nullif(l->>'dr','')::numeric,0)),0) as v
        from records j cross join lateral jsonb_array_elements(j.data->'lines') l join records a on a.coll = 'accounts' and a.company_id = j.company_id and a.id = l->>'acc'
        where j.coll = 'journals' and j.company_id = $1 and j.data->>'date' between $2 and $3 and ($4::text is null or j.data->>'branchId' = $4) and a.data->>'type' = any($5)`, [user.company, from, to, br, types])).rows[0].v);
    const income = r2(await ledger(['income'], m1, today)), expense = r2(-(await ledger(['expense'], m1, today)));
    const bal = async (acc) => Number((await q(`select coalesce(sum(coalesce(nullif(l->>'dr','')::numeric,0) - coalesce(nullif(l->>'cr','')::numeric,0)),0) as v from records j, jsonb_array_elements(j.data->'lines') l where j.coll = 'journals' and j.company_id = $1 and l->>'acc' = $2 and j.data->>'date' <= $3 and ($4::text is null or j.data->>'branchId' = $4)`, [user.company, acc, today, br])).rows[0].v);
    const [ar, ap, cs] = [await aged(user, p, 'receivables'), await aged(user, p, 'payables'), await cash(user, p)];
    const sales = async (from) => (await salesBy(user, { from, to: today, branch: br }, 'branch')).total.revenue;
    const dayS = await sales(today), monS = await sales(m1);
    const open = (coll, where) => q(`select count(*)::int c from records where coll = $1 and company_id = $2 and ${where} and ($3::text is null or branch_id = $3)`, [coll, user.company, br]);
    const late = Number((await open('tickets', `data->>'status' not in ('solved','closed') and (data->>'due')::bigint < ${Date.now()}`)).rows[0].c);
    const leads = (await q(`select count(*)::int c, coalesce(sum((data->>'value')::numeric),0) v from records where coll = 'leads' and company_id = $1 and data->>'stage' not in ('won','lost') and ($2::text is null or branch_id = $2)`, [user.company, br])).rows[0];
    return { asof: today, branch: br || 'ALL', salesToday: dayS, salesThisMonth: monS, incomeThisMonth: income, expensesThisMonth: expense, profitThisMonth: r2(income - expense), receivables: ar.total.total, receivablesOver90: ar.total.d90plus, payables: ap.total.total, cash: cs.total, inventoryValue: r2(await bal('1200')), overdueTickets: late, openLeads: leads.c, openLeadValue: r2(leads.v) };
  }
  const w = (f) => async (...a) => { try { return await f(...a); } catch (e) { throw e instanceof WmsError ? e : fromDb(e); } };
  return { aged: w(aged), salesBy: w(salesBy), cash: w(cash), kpis: w(kpis) };
}
