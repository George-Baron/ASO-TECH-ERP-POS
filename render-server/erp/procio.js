// Procurement import and export: vendor price lists in (checked first, all or nothing) and price lists and orders out as CSV.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const EDIT = ['admin', 'manager', 'purchasing'], VIEW = ['admin', 'manager', 'purchasing', 'accounts'];
const MAX = 2000;
const csvCell = (v) => { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
const day = () => new Date().toISOString().slice(0, 10);

export function makeProcIO(pool, audit) {
  const q = (s, p, db = pool) => db.query(s, p);
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  async function priceImport(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'import vendor prices');
    const rows = Array.isArray(b.rows) ? b.rows : []; if (!rows.length) throw E('ERP_BAD_INPUT', 'Nothing to import', 422); if (rows.length > MAX) throw E('ERP_BAD_INPUT', `Import at most ${MAX} rows at a time`, 422);
    const commit = b.commit === true, c = await pool.connect(), out = []; let bad = 0, added = 0, changed = 0;
    try {
      await c.query('begin');
      const vend = new Map(), prod = new Map();
      for (const p of (await q(`select id, data->>'name' as n from records where coll = 'partners' and company_id = $1 and data->>'type' = any(array['vendor','both','supplier'])`, [user.company], c)).rows) { vend.set(p.id.toLowerCase(), p.id); if (p.n) vend.set(p.n.toLowerCase(), p.id); }
      for (const p of (await q(`select id, data->>'sku' as sku, data->>'barcode' as bc from records where coll = 'products' and company_id = $1 and not coalesce((data->>'del')::boolean,false)`, [user.company], c)).rows) { prod.set(p.id.toLowerCase(), p.id); if (p.sku) prod.set(p.sku.toLowerCase(), p.id); if (p.bc) prod.set(p.bc.toLowerCase(), p.id); }
      const seen = new Set(); const stamp = Date.now();
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i], n = i + 1, fail = (m) => { bad++; out.push({ row: n, status: 'error', error: m }); };
        const vendor = vend.get(text(r.vendor, 120).toLowerCase()), product = prod.get(text(r.product, 120).toLowerCase()), price = num(r.price), minq = r.minq == null || r.minq === '' ? 1 : num(r.minq);
        const from = text(r.from, 10), to = text(r.to, 10), okd = (d) => !d || /^\d{4}-\d{2}-\d{2}$/.test(d);
        if (!vendor) { fail(`Supplier "${text(r.vendor, 40)}" not found`); continue; } if (!product) { fail(`Product "${text(r.product, 40)}" not found (use the product id, SKU or barcode)`); continue; }
        if (!(price > 0)) { fail('Price must be above zero'); continue; } if (!(minq >= 0)) { fail('Minimum quantity cannot be negative'); continue; }
        if (!okd(from) || !okd(to) || (from && to && to < from)) { fail('Dates must be YYYY-MM-DD and "until" cannot be before "from"'); continue; }
        const key = `${vendor}|${product}|${minq}`; if (seen.has(key)) { fail('This supplier, product and minimum quantity appear twice in the file'); continue; } seen.add(key);
        const old = (await q(`select id, data from records where coll = 'vprices' and company_id = $1 and data->>'vendorId' = $2 and data->>'p' = $3 and (data->>'minq')::numeric = $4 limit 1 for update`, [user.company, vendor, product, minq], c)).rows[0];
        const id = old ? old.id : 'VP' + (stamp + i).toString(36) + Math.random().toString(36).slice(2, 6), data = { id, vendorId: vendor, p: product, price: r2(price), minq, from, to, active: true, u: stamp + i };
        if (commit) { if (old) await q(`update records set data = $2, u = $3 where coll = 'vprices' and id = $1`, [id, JSON.stringify(data), data.u], c); else await q(`insert into records(coll,id,data,u,company_id) values ('vprices',$1,$2,$3,$4)`, [id, JSON.stringify(data), data.u, user.company], c); }
        old ? changed++ : added++; out.push({ row: n, status: old ? 'update' : 'new', before: old ? old.data.price : null, price: data.price });
      }
      if (commit && !bad) { await audit(ctx, { module: 'procurement', entity: 'vendor_price', record: 'import', action: 'import', after: { added, changed, rows: rows.length } }, c); await c.query('commit'); } else await c.query('rollback');
      return { committed: commit && !bad, dryRun: !commit, added, changed, errors: bad, results: out.slice(0, 500), note: bad ? 'Nothing was saved because some rows have errors. Fix them and try again.' : commit ? 'Saved.' : 'Checked only. Nothing was saved.' };
    } catch (e) { await c.query('rollback').catch(() => {}); throw fromDb(e); } finally { c.release(); }
  }
  async function priceExport(user, P) {
    need(user, VIEW, 'export vendor prices');
    const rows = (await q(`select v.data, coalesce(p.data->>'name','') as pn, coalesce(p.data->>'sku','') as sku, coalesce(s.data->>'name','') as vn from records v left join records p on p.coll = 'products' and p.id = v.data->>'p' and p.company_id = v.company_id left join records s on s.coll = 'partners' and s.id = v.data->>'vendorId' and s.company_id = v.company_id where v.coll = 'vprices' and v.company_id = $1 and ($2 = '' or v.data->>'vendorId' = $2) order by vn, sku`, [user.company, text(P.vendor, 120)])).rows;
    return { filename: `vendor-prices-${day()}.csv`, csv: ['vendor,product,product name,price,minq,from,to'].concat(rows.map((r) => [r.data.vendorId, r.sku || r.data.p, r.pn, r.data.price, r.data.minq, r.data.from || '', r.data.to || ''].map(csvCell).join(','))).join('\n') };
  }
  async function orderExport(user, P) {
    need(user, VIEW, 'export purchase orders');
    const w = [`coll = 'po'`, 'company_id = $1', `not coalesce((data->>'del')::boolean,false)`], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`data->>'branchId' = $${a.length}`); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(P.from || '')) { a.push(P.from); w.push(`data->>'date' >= $${a.length}`); } if (/^\d{4}-\d{2}-\d{2}$/.test(P.to || '')) { a.push(P.to); w.push(`data->>'date' <= $${a.length}`); }
    const rows = (await q(`select data from records where ${w.join(' and ')} order by data->>'date', data->>'no' limit 20000`, a)).rows.map((r) => r.data), out = [];
    for (const o of rows) for (const l of o.lines || []) out.push([o.no, o.date, o.vendorId, o.branchId, o.status, l.p, l.q, l.c, l.d || 0, l.rec || 0, l.billed || 0, r2(l.q * l.c * (1 - (l.d || 0) / 100))].map(csvCell).join(','));
    return { filename: `purchase-orders-${day()}.csv`, csv: ['order,date,supplier,branch,status,product,qty,cost,discount %,received,billed,line total'].concat(out).join('\n') };
  }
  return { priceImport, priceExport, orderExport };
}
