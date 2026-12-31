// Reports extras: one catalogue of reports with a common result shape (columns, rows, chart), CSV export, saved reports per person,
// and schedules (daily, weekly, monthly) that email the result through the message queue. A saved or scheduled report always runs
// with the permissions of the person who saved it, so a schedule can never show more than that person could see.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const day = () => new Date().toISOString().slice(0, 10);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const csvCell = (v) => { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const AGE = ['name', 'current', 'd31_60', 'd61_90', 'd90plus', 'total', 'documents', 'oldestDays'];
const SALES = ['name', 'qty', 'revenue', 'cost', 'margin', 'marginPct'];
const CAT = {
  receivables: { title: 'Who owes us (aged receivables)', cols: AGE, chart: 'total', dates: 'asof' },
  payables: { title: 'Who we owe (aged payables)', cols: AGE, chart: 'total', dates: 'asof' },
  cash: { title: 'Cash and bank balances', cols: ['account', 'name', 'balance'], chart: 'balance', dates: '' },
  'sales-product': { title: 'Sales by product', cols: SALES, chart: 'revenue', dates: 'range' },
  'sales-customer': { title: 'Sales by customer', cols: SALES, chart: 'revenue', dates: 'range' },
  'sales-branch': { title: 'Sales by branch', cols: SALES, chart: 'revenue', dates: 'range' },
  kpis: { title: 'Key figures today', cols: ['figure', 'value'], chart: '', dates: '' },
};
const EVERY = ['daily', 'weekly', 'monthly'];

export function makeReports2(pool, audit, rep, getNotify) {
  const q = (s, p, db = pool) => db.query(s, p);
  const wrap = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { throw e instanceof WmsError ? e : fromDb(e); } };
  const rid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  // dates that move with the calendar, so a saved or scheduled report stays current
  function dates(period, p = {}) {
    const t = day(); if (period === 'month') return { from: t.slice(0, 8) + '01', to: t, asof: t };
    if (period === 'last30') return { from: addDays(t, -29), to: t, asof: t }; if (period === 'ytd') return { from: t.slice(0, 4) + '-01-01', to: t, asof: t };
    return { from: isDay(p.from) ? p.from : undefined, to: isDay(p.to) ? p.to : undefined, asof: isDay(p.asof) ? p.asof : undefined };
  }
  async function run(user, key, p = {}) {
    const c = CAT[key]; if (!c) throw E('RP_UNKNOWN', 'Unknown report. Choose one from the list.', 422);
    const P = { ...dates(text(p.period, 10), p), branch: text(p.branch, 60) || undefined }; let r, rows, total = null;
    if (key === 'receivables' || key === 'payables') { r = await rep.aged(user, P, key); rows = r.rows; total = r.total; }
    else if (key === 'cash') { r = await rep.cash(user, P); rows = r.rows; }
    else if (key.startsWith('sales-')) { r = await rep.salesBy(user, P, key.slice(6)); rows = r.rows; total = r.total; }
    else { r = await rep.kpis(user, P); rows = Object.entries(r).filter(([, v]) => v == null || ['number', 'string'].includes(typeof v)).map(([k, v]) => ({ figure: k, value: v })); }
    const top = c.chart ? rows.filter((x) => Number(x[c.chart]) > 0).sort((a, b) => b[c.chart] - a[c.chart]).slice(0, 12) : [];
    const label = (x) => x.name || x.account || x.figure || '';
    return { report: key, title: c.title, columns: c.cols, rows, total, period: text(p.period, 10), from: r.from, to: r.to, asof: r.asof, branch: r.branch || 'ALL',
      chart: top.length ? { column: c.chart, labels: top.map(label), values: top.map((x) => r2(x[c.chart])) } : null };
  }
  const catalogue = async (user) => ({ reports: Object.entries(CAT).map(([id, c]) => ({ id, title: c.title, dates: c.dates })), periods: ['month', 'last30', 'ytd'], schedules: EVERY });
  const toCsv = (res) => [res.columns.join(',')].concat(res.rows.map((r) => res.columns.map((c) => csvCell(r[c])).join(','))).join('\n');
  async function exportCsv(user, P) { const res = await run(user, text(P.report, 30), P); return { filename: `${res.report}-${day()}.csv`, csv: toCsv(res) }; }

  // ---- saved reports ----
  const mine = (user, d) => d.owner === user.id || ['admin'].includes(user.role);
  async function save(ctx, b) {
    const user = ctx.user, name = text(b.name, 80), key = text(b.report, 30); if (!name) throw E('ERP_BAD_INPUT', 'Give the report a name', 422); if (!CAT[key]) throw E('RP_UNKNOWN', 'Unknown report. Choose one from the list.', 422);
    const params = { period: ['month', 'last30', 'ytd'].includes(b.period) ? b.period : '', from: isDay(b.from) ? b.from : '', to: isDay(b.to) ? b.to : '', asof: isDay(b.asof) ? b.asof : '', branch: text(b.branch, 60) };
    await run(user, key, params);                      // refuse a report this person is not allowed to see, before saving it
    let schedule = null;
    if (b.every) {
      if (!EVERY.includes(b.every)) throw E('ERP_BAD_INPUT', 'Schedule must be daily, weekly or monthly', 422); const to = text(b.to_email || b.email, 160);
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw E('ERP_BAD_INPUT', 'Enter the email address the report should be sent to', 422); schedule = { every: b.every, to, last: '' };
    }
    const stamp = Date.now(), d = { id: rid('SR'), name, report: key, params, schedule, owner: user.id, ownerName: user.name || '', t: stamp, u: stamp, src: 'server' };
    await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('savedreports',$1,$2,$3,$4,$5)`, [d.id, JSON.stringify(d), stamp, user.branch && user.branch !== 'ALL' ? user.branch : null, user.company]);
    await audit(ctx, { module: 'reports', entity: 'saved', record: d.id, action: 'create', after: { name, report: key, every: schedule && schedule.every } });
    return { saved: d };
  }
  async function list(user) {
    const rows = (await q(`select data from records where coll = 'savedreports' and company_id = $1 order by u desc limit 500`, [user.company])).rows.map((r) => r.data).filter((d) => !d.del && mine(user, d));
    return { rows: rows.map((d) => ({ ...d, title: CAT[d.report] ? CAT[d.report].title : d.report, every: d.schedule ? d.schedule.every : '', sendTo: d.schedule ? d.schedule.to : '' })) };
  }
  async function getSaved(user, id) { const d = (await q(`select data from records where coll = 'savedreports' and id = $1 and company_id = $2`, [id, user.company])).rows[0]?.data; if (!d || d.del || !mine(user, d)) throw E('ERP_NOT_FOUND', 'No such saved report', 404); return d; }
  const runSaved = async (user, id) => { const d = await getSaved(user, id); return { saved: { id: d.id, name: d.name }, ...(await run(user, d.report, d.params)) }; };
  async function remove(ctx, id) {
    const user = ctx.user, d = await getSaved(user, id);
    await q(`update records set data = $2, u = $3 where coll = 'savedreports' and id = $1`, [id, JSON.stringify({ ...d, del: true, u: Date.now() }), Date.now()]); await audit(ctx, { module: 'reports', entity: 'saved', record: id, action: 'delete' }); return { deleted: true };
  }
  // is this schedule due now? daily: once per day; weekly: every 7 days; monthly: on a new month
  const due = (s, t = day()) => !s.last || (s.every === 'daily' ? s.last < t : s.every === 'weekly' ? s.last <= addDays(t, -7) : s.last.slice(0, 7) < t.slice(0, 7));
  async function runDue() {
    const notify = getNotify(), all = (await q(`select company_id, data from records where coll = 'savedreports'`)).rows.filter((r) => !r.data.del && r.data.schedule && due(r.data.schedule)), out = { sent: 0, failed: 0 };
    for (const { company_id: company, data: d } of all) {
      try {
        const o = (await q(`select id::text as id, name, role, branch_id, company_id from profiles where id::text = $1 and active`, [d.owner])).rows[0]; if (!o) throw new Error('the owner is no longer an active user');
        const user = { id: o.id, name: o.name, role: o.role, branch: o.branch_id, company: o.company_id }, res = await run(user, d.report, d.params);
        const lines = res.rows.slice(0, 40).map((r) => res.columns.map((c) => r[c]).join(' | ')), body = `${res.title}\n${res.from ? `From ${res.from} to ${res.to}\n` : res.asof ? `As of ${res.asof}\n` : ''}\n${res.columns.join(' | ')}\n${lines.join('\n')}${res.rows.length > 40 ? `\n... and ${res.rows.length - 40} more rows. Open Reports in the app to see all of them.` : ''}`.slice(0, 1990);
        const mid = await notify.enqueue(company, 'email', d.schedule.to, `${d.name} (${day()})`, body, `report:${d.id}:${day()}`); if (!mid) throw new Error('address not accepted');
        const n = { ...d, schedule: { ...d.schedule, last: day() }, u: Date.now() }; await q(`update records set data = $2, u = $3 where coll = 'savedreports' and id = $1`, [d.id, JSON.stringify(n), n.u]); out.sent++;
      } catch (e) { out.failed++; await q(`update records set data = $2 where coll = 'savedreports' and id = $1`, [d.id, JSON.stringify({ ...d, schedule: { ...d.schedule, lastError: String(e.message).slice(0, 120), last: day() } })]); }
    }
    return out;
  }
  return { reportCatalogue: wrap(catalogue), reportRun: wrap((user, P) => run(user, text(P.report, 30), P)), reportExport: wrap(exportCsv), reportSave: wrap(save), reportList: wrap(list), reportRunSaved: wrap(runSaved), reportDelete: wrap(remove), reportRunDue: wrap(runDue) };
}
