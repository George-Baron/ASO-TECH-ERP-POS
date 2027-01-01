// Product master service (inventory slice 2). Products remain in records(coll='products') (one product store, same shape the app uses);
// this service is the validated, audited, conflict-safe writer, and keeps a permanent price history.
import crypto from 'node:crypto';
import { WmsError } from '../wms/errors.js';
import { applyMaster } from './products2.js';
const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
export const mkPrice = (cost, n, mk) => r2(cost * n * (1 + mk / 100));        // same rule as the Pricing screen
const EDIT_ROLES = ['admin', 'manager', 'purchasing'];
const VIEW_ROLES = ['admin', 'manager', 'purchasing', 'warehouse', 'sales', 'accounts'];
const TRACK = ['', 'lot', 'serial'];

function gtinOk(c) {
  if (!/^\d+$/.test(c)) return true; const n = c.length;
  const chk = (s) => { const d = s.split('').map(Number), k = d.pop(); let t = 0; d.reverse().forEach((x, i) => { t += x * (i % 2 ? 1 : 3); }); return (10 - t % 10) % 10 === k; };
  if (n === 12 || n === 13 || n === 14) return chk(c);
  if (n === 8) return chk(c);        // EAN-8 (UPC-E expansion is left to the app's scanner screen)
  return true;
}
const codesOf = (p) => { const o = []; if (p.barcode) o.push(String(p.barcode)); for (const b of p.barcodes || []) o.push(String(b.code)); for (const k of p.packs || []) if (k.barcode) o.push(String(k.barcode)); return o; };

export function makeProducts(pool, audit) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const editOnly = (user) => { if (!EDIT_ROLES.includes(user.role)) throw E('ERP_FORBIDDEN', 'Your role cannot change products', 403); };
  const shape = (row) => ({ ...row.data, id: row.id });

  async function sanitize(db, user, input, current) {
    const d = { ...(current || {}) }; const warn = [];
    const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
    if (has('sku')) d.sku = text(input.sku, 60); if (has('name')) d.name = text(input.name, 200);
    if (!d.sku) throw E('ERP_BAD_INPUT', 'A product needs a SKU', 422); if (!d.name) throw E('ERP_BAD_INPUT', 'A product needs a name', 422);
    for (const k of ['category', 'uom', 'vendor']) if (has(k)) d[k] = text(input[k], 80);
    d.uom = d.uom || 'pcs';
    for (const [k, lo, hi] of [['cost', 0, 1e12], ['price', 0, 1e12], ['tax', 0, 100], ['reorder', 0, 1e9]]) if (has(k)) { const n = num(input[k]); if (!(n >= lo && n <= hi)) throw E('ERP_BAD_INPUT', `${k} must be a number between ${lo} and ${hi}`, 422); d[k] = n; }
    for (const k of ['cost', 'price', 'tax', 'reorder']) if (d[k] == null) d[k] = 0;
    if (has('track')) { if (!TRACK.includes(input.track || '')) throw E('ERP_BAD_INPUT', 'track must be empty, lot or serial', 422); d.track = input.track || ''; }
    if (has('mk')) { if (input.mk === '' || input.mk == null) d.mk = ''; else { const m = num(input.mk); if (!(m > -100 && m < 100000)) throw E('ERP_BAD_INPUT', 'Markup is not valid', 422); d.mk = m; } }
    if (has('barcode')) d.barcode = text(input.barcode, 60);
    if (has('barcodes')) { if (!Array.isArray(input.barcodes)) throw E('ERP_BAD_INPUT', 'barcodes must be a list', 422); d.barcodes = input.barcodes.map((b) => { const n = b.n == null ? 1 : Number(b.n); if (!text(b.code, 60) || !(Number.isInteger(n) && n >= 1)) throw E('ERP_BAD_INPUT', 'Each extra barcode needs a code and whole units of 1 or more', 422); return { code: text(b.code, 60), n }; }); }
    if (has('packs')) {
      if (!Array.isArray(input.packs) || input.packs.length > 20) throw E('ERP_BAD_INPUT', 'packs must be a list of at most 20', 422);
      const seen = new Set(); d.packs = input.packs.map((k) => {
        const n = Number(k.n); if (!(Number.isInteger(n) && n >= 2)) throw E('ERP_BAD_INPUT', 'A pack needs a whole number of units, 2 or more', 422);
        if (seen.has(n)) throw E('ERP_BAD_INPUT', `Two packs have ${n} units`, 422); seen.add(n);
        const mk = k.mk === '' || k.mk == null ? '' : num(k.mk); if (mk !== '' && !Number.isFinite(mk)) throw E('ERP_BAD_INPUT', 'Pack markup is not valid', 422);
        const price = num(k.price); if (mk === '' && !(price >= 0)) throw E('ERP_BAD_INPUT', `Pack of ${n} needs a price or a markup`, 422);
        return { n, mk, price: mk !== '' && d.cost > 0 ? mkPrice(d.cost, n, mk) : r2(price), name: text(k.name, 80), barcode: text(k.barcode, 60) };
      });
    }
    // markup is authoritative when there is a cost: the server computes the selling price, the browser's number is not trusted
    if (d.mk !== undefined && d.mk !== '' && d.cost > 0) d.price = mkPrice(d.cost, 1, d.mk);
    if (d.packs) d.packs = d.packs.map((k) => (k.mk !== '' && d.cost > 0 ? { ...k, price: mkPrice(d.cost, k.n, k.mk) } : k));
    await applyMaster(q, db, user, input, d);
    // SKU unique among live products of this company
    const dup = (await q(`select id from records where coll = 'products' and lower(data->>'sku') = lower($1) and not coalesce((data->>'del')::boolean,false) and ($2::text is null or id <> $2) and company_id = $3 limit 1`, [d.sku, current ? current.id : null, user.company], db)).rows[0];
    if (dup) throw E('ERP_DUPLICATE_SKU', `The SKU ${d.sku} already belongs to another product`, 409);
    // barcodes unique across every product, pack and extra code
    const mine = codesOf(d), lw = (s) => s.toLowerCase(); const set = new Set();
    for (const c of mine) { if (set.has(lw(c))) throw E('ERP_DUPLICATE_BARCODE', `The code ${c} is entered twice on this product`, 409); set.add(lw(c)); }
    if (mine.length) {
      const { rows } = await q(`select id, data->>'name' as name, data->>'sku' as sku from records where coll = 'products' and company_id = $3 and ($2::text is null or id <> $2) and not coalesce((data->>'del')::boolean,false)
        and (lower(data->>'barcode') = any($1) or exists (select 1 from jsonb_array_elements(coalesce(data->'barcodes','[]'::jsonb)) b where lower(b->>'code') = any($1)) or exists (select 1 from jsonb_array_elements(coalesce(data->'packs','[]'::jsonb)) k where lower(k->>'barcode') = any($1))) limit 1`, [mine.map(lw), current ? current.id : null, user.company], db);
      if (rows[0]) throw E('ERP_DUPLICATE_BARCODE', `One of these barcodes already belongs to ${rows[0].name} (${rows[0].sku})`, 409);
    }
    for (const c of mine) if (!gtinOk(c)) warn.push(`${c} has a wrong check digit`);
    return { d, warn };
  }
  const history = async (db, ctx, id, before, after, reason) => {
    const user = ctx.user; const rows = [];
    for (const f of ['cost', 'price']) if (Number(before?.[f] ?? 0) !== Number(after[f] ?? 0) || (!before && Number(after[f] || 0) !== 0)) rows.push([f, before ? before[f] ?? 0 : null, after[f] ?? 0]);
    const old = new Map((before?.packs || []).map((k) => [k.n, k.price])); for (const k of after.packs || []) if (!old.has(k.n) || Number(old.get(k.n)) !== Number(k.price)) rows.push(['pack:' + k.n, old.has(k.n) ? old.get(k.n) : null, k.price]);
    for (const [f, o, n] of rows) await q('insert into erp_price_history(company_id,product,field,old_value,new_value,changed_by,changed_by_name,reason,request_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [user.company, id, f, o, n, user.id, user.name || null, reason || null, ctx.requestId || null], db);
    return rows.length;
  };

  async function create(ctx, b) {
    const user = ctx.user; editOnly(user);
    return tx(async (db) => {
      const { d, warn } = await sanitize(db, user, b, null);
      const id = text(b.id, 80) || ('PR_' + (user.branch && user.branch !== 'ALL' ? user.branch : 'S') + '_' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'));
      if ((await q('select 1 from records where coll = $1 and id = $2', ['products', id], db)).rowCount) throw E('ERP_DUPLICATE_ID', 'A product with this id exists', 409);
      const stamp = Date.now(); d.u = stamp; d.createdBy = user.name || ''; d.createdById = user.id; d.created = new Date(stamp).toISOString(); d.modified = d.created; if (!d.status) d.status = 'active'; if (!d.ptype) d.ptype = 'stockable';
      await q(`insert into records(coll,id,data,u,company_id) values ('products',$1,$2,$3,$4)`, [id, JSON.stringify(d), stamp, user.company], db);
      await history(db, ctx, id, null, d, 'Created');
      await audit(ctx, { module: 'inventory', entity: 'product', record: id, action: 'create', after: { sku: d.sku, name: d.name, cost: d.cost, price: d.price }, branch: user.branch }, db);
      return { product: { ...d, id }, warnings: warn };
    });
  }
  async function update(ctx, id, b) {
    const user = ctx.user; editOnly(user);
    return tx(async (db) => {
      const cur = (await q(`select id, data, u from records where coll = 'products' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0];
      if (!cur || cur.data.del) throw E('ERP_NOT_FOUND', 'Product not found', 404);
      if (b.expected_u != null && Number(b.expected_u) !== Number(cur.data.u || cur.u)) throw E('ERP_CONFLICT', 'Someone else changed this product. Reload it and try again.', 409);
      const before = { ...cur.data, id }; const { d, warn } = await sanitize(db, user, b, before);
      const stamp = Math.max(Date.now(), Number(cur.data.u || 0) + 1); d.u = stamp; d.modified = new Date(stamp).toISOString();
      await q(`update records set data = $2, u = $3 where coll = 'products' and id = $1`, [id, JSON.stringify(d), stamp], db);
      const changes = await history(db, ctx, id, before, d, text(b.reason, 300) || null);
      await audit(ctx, { module: 'inventory', entity: 'product', record: id, action: 'update', before: { sku: before.sku, name: before.name, cost: before.cost, price: before.price }, after: { sku: d.sku, name: d.name, cost: d.cost, price: d.price, price_changes: changes }, branch: user.branch, reason: text(b.reason, 300) || null }, db);
      return { product: { ...d, id }, warnings: warn, price_changes: changes };
    });
  }
  async function remove(ctx, id) {
    const user = ctx.user; if (!['admin', 'manager'].includes(user.role)) throw E('ERP_FORBIDDEN', 'Only an administrator or manager can delete a product', 403);
    return tx(async (db) => {
      const cur = (await q(`select data from records where coll = 'products' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0];
      if (!cur || cur.data.del) throw E('ERP_NOT_FOUND', 'Product not found', 404);
      const st = (await q(`select coalesce(sum((data->>'q')::numeric),0)::float8 as s from records where coll = 'moves' and data->>'p' = $1`, [id], db)).rows[0].s;
      if (Math.abs(st) > 1e-9) throw E('ERP_HAS_STOCK', `This product still has ${st} in stock. Move it out first.`, 409);
      const res = (await q(`select count(*)::int c from erp_stock_reservation where product = $1 and status = 'active'`, [id], db)).rows[0].c;
      if (res) throw E('ERP_HAS_RESERVATION', 'This product has active reservations', 409);
      const stamp = Math.max(Date.now(), Number(cur.data.u || 0) + 1); const d = { ...cur.data, del: true, u: stamp };
      await q(`update records set data = $2, u = $3 where coll = 'products' and id = $1`, [id, JSON.stringify(d), stamp], db);       // soft delete: the row and its history stay
      await audit(ctx, { module: 'inventory', entity: 'product', record: id, action: 'delete', before: { sku: cur.data.sku, name: cur.data.name }, branch: user.branch }, db);
      return { ok: true };
    });
  }
  async function list(user, p) {
    if (!VIEW_ROLES.includes(user.role)) throw E('ERP_FORBIDDEN', 'Your role cannot see products', 403);
    const lim = Math.min(Math.max(parseInt(p.limit, 10) || 50, 1), 200), off = Math.max(parseInt(p.offset, 10) || 0, 0);
    const w = [`coll = 'products'`, 'company_id = $1', `not coalesce((data->>'del')::boolean,false)`], a = [user.company];
    if (p.q) { a.push('%' + text(p.q, 80).toLowerCase() + '%'); w.push(`(lower(data->>'name') like $${a.length} or lower(data->>'sku') like $${a.length} or lower(coalesce(data->>'barcode','')) like $${a.length})`); }
    if (p.category) { a.push(text(p.category, 80)); w.push(`data->>'category' = $${a.length}`); }
    for (const k of ['brand', 'ptype', 'manufacturer']) if (p[k]) { a.push(text(p[k], 80)); w.push(`data->>'${k}' = $${a.length}`); }
    if (p.status) { a.push(text(p.status, 20)); w.push(`coalesce(data->>'status','active') = $${a.length}`); } else if (p.archived !== '1') w.push(`coalesce(data->>'status','active') <> 'archived'`);
    const total = (await q(`select count(*)::int c from records where ${w.join(' and ')}`, a)).rows[0].c;
    a.push(lim, off);
    const { rows } = await q(`select id, data from records where ${w.join(' and ')} order by lower(data->>'name'), id limit $${a.length - 1} offset $${a.length}`, a);
    return { rows: rows.map(shape), total, limit: lim, offset: off };
  }
  async function get(user, id) {
    if (!VIEW_ROLES.includes(user.role)) throw E('ERP_FORBIDDEN', 'Your role cannot see products', 403);
    const r = (await q(`select id, data from records where coll = 'products' and id = $1 and company_id = $2`, [id, user.company])).rows[0];
    if (!r || r.data.del) throw E('ERP_NOT_FOUND', 'Product not found', 404); return { product: shape(r) };
  }
  async function lookup(user, code) {
    if (!VIEW_ROLES.includes(user.role)) throw E('ERP_FORBIDDEN', 'Your role cannot see products', 403);
    const c = text(code, 60).toLowerCase(); if (!c) throw E('ERP_BAD_INPUT', 'code is required', 422);
    const { rows } = await q(`select id, data from records where coll = 'products' and company_id = $2 and not coalesce((data->>'del')::boolean,false)
      and (lower(data->>'barcode') = $1 or lower(data->>'sku') = $1 or exists (select 1 from jsonb_array_elements(coalesce(data->'barcodes','[]'::jsonb)) b where lower(b->>'code') = $1) or exists (select 1 from jsonb_array_elements(coalesce(data->'packs','[]'::jsonb)) k where lower(k->>'barcode') = $1)) limit 2`, [c, user.company]);
    if (!rows.length) throw E('ERP_NOT_FOUND', 'No product has this code', 404);
    const prod = shape(rows[0]); let units = 1; const pk = (prod.packs || []).find((k) => String(k.barcode || '').toLowerCase() === c); const ex = (prod.barcodes || []).find((b) => String(b.code).toLowerCase() === c);
    if (pk) units = pk.n; else if (ex) units = ex.n || 1;
    return { product: prod, units, ambiguous: rows.length > 1 };
  }
  async function priceHistory(user, id, p) {
    if (!VIEW_ROLES.includes(user.role) || user.role === 'sales') throw E('ERP_FORBIDDEN', 'Your role cannot see price history', 403);
    const lim = Math.min(Math.max(parseInt(p.limit, 10) || 100, 1), 500);
    return { rows: (await q('select at, field, old_value::float8, new_value::float8, changed_by_name, reason, source from erp_price_history where company_id = $1 and product = $2 order by id desc limit $3', [user.company, id, lim])).rows };
  }
  async function categories(user) {
    const { rows } = await q(`select data->>'category' as name, count(*)::int as products from records where coll = 'products' and company_id = $1 and not coalesce((data->>'del')::boolean,false) and coalesce(data->>'category','') <> '' group by 1 order by 1`, [user.company]);
    return { rows };
  }
  return { create, update, remove, list, get, lookup, priceHistory, categories };
}
