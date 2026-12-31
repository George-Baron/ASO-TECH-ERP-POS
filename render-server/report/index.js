// Server-side report engine: read-only, parameterised, answered from the summary and the typed monthly tables (migration 013).
// Nothing here accepts SQL from the browser. Every report is a fixed query with validated parameters.
import { makeAuth, mfaGate } from '../wms/auth.js';
import { makeRepo } from '../wms/repository.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ALL = ['admin', 'manager', 'accounts'];
export const CATALOG = [
  { id: 'sales', title: 'Sales', roles: [...ALL, 'sales'], group: ['day', 'month', 'branch'], detail: false, text: 'Number of sales and total sold, by day, month or branch.' },
  { id: 'moves', title: 'Stock movements', roles: [...ALL, 'warehouse', 'purchasing'], group: ['day', 'month', 'branch', 'type'], detail: false, text: 'Quantity and value moved, by day, month, branch or movement type. Optional filter: type.' },
  { id: 'trial', title: 'Trial balance', roles: ALL, group: ['account', 'branch'], detail: false, text: 'Debits, credits and balance for every account in the period.' },
  { id: 'top_products', title: 'Top products sold', roles: [...ALL, 'sales'], group: [], detail: true, text: 'Products ranked by quantity sold (up to 93 days). Optional: limit.' },
  { id: 'product_history', title: 'Product history', roles: [...ALL, 'warehouse', 'purchasing'], group: [], detail: true, text: 'Every movement of one product (up to 366 days, 1,000 rows). Needs: product.' },
];
const month = (d) => String(d).slice(0, 7);
const iso = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5) + 1;
class RErr extends Error { constructor(code, msg, status = 400) { super(msg); this.code = code; this.status = status; } }
const csvCell = (v) => { if (v == null) return ''; let s = String(v); if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

export function makeReportEngine(pool) {
  const q = (s, p) => pool.query(s, p);
  async function ready() { return (await q("select to_regclass('public.gr_daily') is not null as ok, to_regclass('public.gr_dirty') is not null as d")).rows[0].ok; }
  async function status() {
    if (!(await ready())) return { ready: false, message: 'Run supabase_wms_013_growth.sql first.' };
    const { rows: [s] } = await q('select enabled, summary_upto from gr_settings where id = 1');
    const { rows: [d] } = await q('select count(*)::int n from gr_dirty');
    const { rows: [m] } = await q('select max(day) last_day from gr_daily');
    return { ready: true, feed_on: s.enabled, summary_upto: s.summary_upto && iso(s.summary_upto), dirty_days: d.n, summary_last_day: m.last_day && iso(m.last_day), summary_ready: !!s.summary_upto };
  }
  function check(user, body) {
    const def = CATALOG.find((c) => c.id === body.report);
    if (!def) throw new RErr('RP_UNKNOWN', 'Unknown report. Available: ' + CATALOG.map((c) => c.id).join(', '));
    if (!def.roles.includes(user.role)) throw new RErr('RP_FORBIDDEN', 'Your role cannot run this report', 403);
    const from = String(body.from || ''), to = String(body.to || '');
    if (!DAY.test(from) || !DAY.test(to) || isNaN(Date.parse(from)) || isNaN(Date.parse(to))) throw new RErr('RP_DATES', 'Give from and to as YYYY-MM-DD');
    if (from > to) throw new RErr('RP_DATES', 'The start date is after the end date');
    const span = days(from, to);
    if (span > 3660) throw new RErr('RP_RANGE', 'The period is longer than 10 years');
    if (def.id === 'top_products' && span > 93) throw new RErr('RP_RANGE', 'This report covers at most 93 days. Use the Sales or Stock movements report for longer periods.');
    if (def.id === 'product_history' && span > 366) throw new RErr('RP_RANGE', 'This report covers at most 366 days');
    const group = body.group || def.group[0];
    if (def.group.length && !def.group.includes(group)) throw new RErr('RP_GROUP', 'Group by one of: ' + def.group.join(', '));
    let branch = null;   // the user's own branch is forced; only head office may choose
    if (user.branch && user.branch !== 'ALL') branch = user.branch;
    else if (body.branch && body.branch !== 'ALL') branch = String(body.branch).slice(0, 60);
    const limit = Math.min(Math.max(parseInt(body.limit, 10) || (def.id === 'product_history' ? 1000 : 50), 1), def.id === 'product_history' ? 1000 : 500);
    const type = body.type ? String(body.type).slice(0, 40) : null;
    const product = body.product ? String(body.product).slice(0, 80) : null;
    if (def.id === 'product_history' && !product) throw new RErr('RP_PARAM', 'Give the product');
    return { def, from, to, group, branch, limit, type, product };
  }
  async function archivedMonths(from, to) {
    const { rows } = await q("select tablename from pg_tables where schemaname = 'gr_archive' and tablename like 'gr\\_moves\\_____\\___'");
    const out = []; for (const r of rows) { const m = r.tablename.slice(-7).replace('_', '-'); if (m >= month(from) && m <= month(to)) out.push(m); } return out.sort();
  }
  async function run(user, body) {
    if (!(await ready())) throw new RErr('RP_NOT_READY', 'The growth tables are not installed yet. Run supabase_wms_013_growth.sql, backfill, then gr_enable() and gr_refresh_all().', 503);
    const p = check(user, body), st = await status(), warnings = [];
    if (!st.feed_on) warnings.push('The live feed is off, so the newest records may be missing.');
    if (!st.summary_ready) warnings.push('The summary has not been built yet (run gr_refresh_all()). Reports are slower until then.');
    const c = await pool.connect();
    try {
      await c.query('set statement_timeout = 20000');
      const base = [p.from, p.to, p.branch];
      let cols, rows;
      const grp = (expr) => expr;
      if (p.def.id === 'sales') {
        const k = { day: 'day::text', month: "to_char(day,'YYYY-MM')", branch: 'branch_id' }[p.group];
        rows = (await c.query(`select ${k} as k, sum(cnt)::bigint as n, round(sum(a),2) as total from gr_report_daily($1,$2,$3) where kind = 'sales' group by 1 order by 1`, base)).rows;
        cols = [['k', p.group, 'text'], ['n', 'Sales', 'int'], ['total', 'Total sold', 'money']];
      } else if (p.def.id === 'moves') {
        const k = { day: 'day::text', month: "to_char(day,'YYYY-MM')", branch: 'branch_id', type: 'key' }[p.group];
        rows = (await c.query(`select ${k} as k, sum(cnt)::bigint as n, round(sum(a),2) as qty, round(sum(b),2) as value from gr_report_daily($1,$2,$3) where kind = 'moves' and ($4::text is null or key = $4) group by 1 order by 1`, [...base, p.type])).rows;
        cols = [['k', p.group, 'text'], ['n', 'Movements', 'int'], ['qty', 'Net quantity', 'num'], ['value', 'Net value', 'money']];
      } else if (p.def.id === 'trial') {
        const k = p.group === 'branch' ? "branch_id || ' / ' || key" : 'key';
        rows = (await c.query(`select ${k} as k, sum(cnt)::bigint as n, round(sum(a),2) as dr, round(sum(b),2) as cr, round(sum(a)-sum(b),2) as bal from gr_report_daily($1,$2,$3) where kind = 'gl' group by 1 order by 1`, base)).rows;
        cols = [['k', 'Account', 'text'], ['n', 'Lines', 'int'], ['dr', 'Debit', 'money'], ['cr', 'Credit', 'money'], ['bal', 'Balance', 'money']];
      } else if (p.def.id === 'top_products') {
        rows = (await c.query(`select product as k, count(*)::bigint as n, round(-sum(qty),2) as qty, round(-sum(qty*cost),2) as value from gr_moves where day between $1 and $2 and ($3::text is null or branch_id = $3) and type = 'sale' group by 1 order by sum(qty) asc, 1 limit $4`, [p.from, p.to, p.branch, p.limit])).rows;
        cols = [['k', 'Product', 'text'], ['n', 'Sales lines', 'int'], ['qty', 'Quantity sold', 'num'], ['value', 'Cost value', 'money']];
        const am = await archivedMonths(p.from, p.to); if (am.length) warnings.push('These months are archived and not included in this detail report: ' + am.join(', ') + '. Restore them with gr_restore_month(), or use the Sales report.');
      } else {
        rows = (await c.query(`select day::text as k, type, round(qty,2) as qty, cost, loc, lot, ref, branch_id from gr_moves where product = $4 and day between $1 and $2 and ($3::text is null or branch_id = $3) order by day, at_ms nulls last, id limit $5`, [p.from, p.to, p.branch, p.product, p.limit])).rows;
        cols = [['k', 'Date', 'text'], ['type', 'Type', 'text'], ['qty', 'Quantity', 'num'], ['cost', 'Cost', 'money'], ['loc', 'Location', 'text'], ['lot', 'Lot', 'text'], ['ref', 'Reference', 'text'], ['branch_id', 'Branch', 'text']];
        if (rows.length >= p.limit) warnings.push('Showing the first ' + p.limit + ' movements. Narrow the dates to see the rest.');
        const am = await archivedMonths(p.from, p.to); if (am.length) warnings.push('These months are archived and not included: ' + am.join(', ') + '.');
      }
      for (const r of rows) for (const [key, , type] of cols) if (type !== 'text' && r[key] != null) r[key] = Number(r[key]);
      const total = {}; for (const [key, , type] of cols) if (['int', 'money', 'num'].includes(type) && !['cost'].includes(key) && p.def.id !== 'product_history' && !(p.def.id === 'trial' && false)) total[key] = Math.round(rows.reduce((s, r) => s + (r[key] || 0), 0) * 100) / 100;
      return { report: p.def.id, title: p.def.title, from: p.from, to: p.to, branch: p.branch || 'ALL', group: p.group, columns: cols.map(([key, label, type]) => ({ key, label, type })), rows, total: p.def.id === 'product_history' ? null : total,
        meta: { summary_upto: st.summary_upto, dirty_days: st.dirty_days, generated_at: new Date().toISOString(), rows: rows.length }, warnings };
    } finally { try { await c.query('reset statement_timeout'); } catch { /* connection will be recycled */ } c.release(); }
  }
  const toCsv = (r) => [r.columns.map((c) => csvCell(c.label)).join(','), ...r.rows.map((row) => r.columns.map((c) => csvCell(row[c.key])).join(',')), ...(r.total ? [r.columns.map((c, i) => csvCell(i === 0 ? 'Total' : (r.total[c.key] ?? ''))).join(',')] : [])].join('\n');
  async function nightly() { if (!(await ready())) return { skipped: 'migration 013 not installed' }; const { rows: [s] } = await q('select enabled from gr_settings where id = 1'); if (!s.enabled) return { skipped: 'feed is off' }; return (await q('select gr_nightly() as r')).rows[0].r; }
  return { run, status, toCsv, nightly, RErr };
}

export function mountReport({ pool, env, readBody, verify, fetchImpl }) {
  const engine = makeReportEngine(pool);
  const authenticate = makeAuth({ supabaseUrl: env.SUPABASE_URL, anonKey: env.SUPABASE_ANON_KEY, repo: makeRepo(pool), verify, fetchImpl, mfa: mfaGate(pool, env.REQUIRE_MFA === '1') });
  const handler = async (req, res, parts, origin) => {
    const J = (code, o, extra = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra }); res.end(JSON.stringify(o)); };
    res.setHeader('access-control-allow-origin', origin || '*'); res.setHeader('access-control-allow-headers', 'authorization, content-type, x-branch'); res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    try {
      if (parts[1] !== 'v1') throw new RErr('RP_NOT_FOUND', 'Use /report/v1', 404);
      const user = await authenticate(req).catch((e) => { throw new RErr(e.code || 'RP_AUTH', e.message, e.status || 401); });
      if (parts[2] === 'catalog' && req.method === 'GET') return J(200, { reports: CATALOG.filter((c) => c.roles.includes(user.role)).map(({ roles, ...c }) => c), branch: user.branch, status: await engine.status() });
      if (parts[2] === 'status' && req.method === 'GET') return J(200, await engine.status());
      if (parts[2] === 'run' && req.method === 'POST') {
        let body; try { body = JSON.parse((await readBody(req)) || '{}'); } catch { throw new RErr('RP_BAD_REQUEST', 'Body must be JSON', 400); }
        const out = await engine.run(user, body);
        if (body.format === 'csv') { res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${out.report}-${out.from}-${out.to}.csv"`, 'cache-control': 'no-store' }); return res.end(engine.toCsv(out)); }
        return J(200, out);
      }
      throw new RErr('RP_NOT_FOUND', 'Not found', 404);
    } catch (e) {
      if (e.status) return J(e.status, { error: e.message, code: e.code });
      if (/statement timeout/i.test(e.message || '')) return J(504, { error: 'The report took too long. Try a shorter period or a single branch.', code: 'RP_TIMEOUT' });
      console.error('report error', e.message); return J(500, { error: 'Server error', code: 'RP_SERVER' });
    }
  };
  handler.engine = engine;
  return handler;
}
