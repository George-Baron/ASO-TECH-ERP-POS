// Product master extras. The same product record (records coll 'products') gets the fields a full product master needs:
// description, brand, manufacturer, classification, units and conversions, price tiers, inventory settings, suppliers,
// controls and variants. Everything is checked on the server. Also here: barcode generation and checking, a context-aware scan
// lookup, duplicate, variants, and printable labels.
import crypto from 'node:crypto';
import { WmsError } from '../wms/errors.js';
import { gs1Check, validEan } from '../wms/barcode.js';
import { code128, svg } from '../wms/code128.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const PTYPES = ['stockable', 'consumable', 'service', 'raw', 'finished', 'semi', 'packaging', 'spare', 'asset'];
const STATUS = ['active', 'inactive', 'archived'];
const VALUATION = ['avg', 'fifo', 'std'];
const NEG = ['block', 'warn', 'allow'];
const ISO = /^[A-Z]{3}$/;
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
const EDIT = ['admin', 'manager', 'purchasing'], VIEW = ['admin', 'manager', 'purchasing', 'warehouse', 'sales', 'accounts'];

// ---- validation of the extra fields, called from the product service's sanitize ----
export async function applyMaster(q, db, user, input, d) {
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
  const bad = (m) => { throw E('ERP_BAD_INPUT', m, 422); };
  for (const [k, n] of [['description', 1000], ['brand', 80], ['manufacturer', 80], ['subcategory', 80], ['taxCategory', 60], ['purchaseUnit', 40], ['salesUnit', 40], ['storageUnit', 40], ['defaultWh', 60], ['defaultLoc', 60], ['restrictedNote', 200], ['image', 400]]) if (has(k)) d[k] = text(input[k], n);
  if (has('currency')) { const c = text(input.currency, 10).toUpperCase(); if (c && !ISO.test(c)) bad('Currency must be a 3-letter code such as NGN'); d.currency = c; }
  if (has('ptype')) { if (!PTYPES.includes(input.ptype)) bad('Choose a valid product type'); d.ptype = input.ptype; }
  if (has('status')) { if (!STATUS.includes(input.status)) bad('Status must be active, inactive or archived'); d.status = input.status; }
  if (has('valuation')) { if (input.valuation && !VALUATION.includes(input.valuation)) bad('Valuation must be avg, fifo or std'); d.valuation = input.valuation || ''; }
  if (has('fefo')) { if (input.fefo && !['fifo', 'fefo'].includes(input.fefo)) bad('Pick order must be fifo or fefo'); d.fefo = input.fefo || ''; }
  if (has('negPolicy')) { if (input.negPolicy && !NEG.includes(input.negPolicy)) bad('Negative stock policy must be block, warn or allow'); d.negPolicy = input.negPolicy || ''; }
  for (const k of ['allowAdjust', 'allowTransfer', 'needBatch', 'needExpiry', 'needInspection', 'restricted']) if (has(k)) d[k] = input[k] === true || input[k] === 'true';
  if (has('tags')) { if (!Array.isArray(input.tags) || input.tags.length > 20) bad('Tags must be a list of at most 20'); d.tags = [...new Set(input.tags.map((t) => text(t, 40)).filter(Boolean))]; }
  for (const k of ['wholesale', 'retailPrice', 'minSell', 'stdCost', 'landed', 'moq', 'minStock', 'maxStock', 'safety', 'reorderQty', 'leadDays']) if (has(k)) { if (input[k] === '' || input[k] == null) d[k] = ''; else { const n = num(input[k]); if (!(n >= 0 && n <= 1e12)) bad(`${k} must be a number, 0 or more`); d[k] = n; } }
  if (has('orderMultiple')) { if (input.orderMultiple === '' || input.orderMultiple == null) d.orderMultiple = ''; else { const n = num(input.orderMultiple); if (!(n > 0 && n <= 1e9)) bad('Order multiple must be more than 0'); d.orderMultiple = n; } }
  if (d.minStock !== '' && d.maxStock !== '' && d.minStock != null && d.maxStock != null && Number(d.maxStock) < Number(d.minStock)) bad('Maximum stock cannot be below minimum stock');
  if (d.minSell !== '' && d.minSell != null && Number(d.price) > 0 && Number(d.minSell) > Number(d.price)) bad('The lowest selling price is above the selling price');
  // units: each unit is worth `factor` base units (1 Carton = 48 base units, however it was chained)
  if (has('units')) {
    if (!Array.isArray(input.units) || input.units.length > 12) bad('Units must be a list of at most 12');
    const seen = new Set([String(d.uom || 'pcs').toLowerCase()]);
    d.units = input.units.map((u) => { const name = text(u.name, 40), f = num(u.factor); if (!name) bad('Each unit needs a name'); if (!(f > 0 && f <= 1e9)) bad(`${name}: the number of base units must be more than 0`); if (seen.has(name.toLowerCase())) bad(`The unit ${name} is listed twice or is the base unit`); seen.add(name.toLowerCase()); return { name, factor: f }; });
  }
  const known = new Set([String(d.uom || 'pcs').toLowerCase(), ...(d.units || []).map((u) => u.name.toLowerCase())]);
  for (const k of ['purchaseUnit', 'salesUnit', 'storageUnit']) if (d[k] && !known.has(String(d[k]).toLowerCase())) bad(`${k.replace('Unit', ' unit')}: "${d[k]}" is not the base unit or one of the product's units`);
  if (has('attachments')) { if (!Array.isArray(input.attachments) || input.attachments.length > 20) bad('Attachments must be a list of at most 20 documents'); d.attachments = input.attachments.map((a) => text(a, 60)).filter(Boolean); }
  if (has('attrs')) { const a = input.attrs; if (a == null || typeof a !== 'object' || Array.isArray(a)) bad('Variant attributes must be a set of name and value pairs'); d.attrs = Object.fromEntries(Object.entries(a).slice(0, 10).map(([k, v]) => [text(k, 30), text(v, 60)]).filter(([k, v]) => k && v)); }
  if (has('variantOf')) d.variantOf = text(input.variantOf, 80);
  // suppliers: several per product, one may be preferred; the preferred one is also the product's default vendor
  if (has('suppliers')) {
    if (!Array.isArray(input.suppliers) || input.suppliers.length > 30) bad('Suppliers must be a list of at most 30');
    const seen = new Set(); let pref = 0;
    d.suppliers = [];
    for (const s of input.suppliers) {
      const vendor = text(s.vendor, 80); if (!vendor) bad('Each supplier line needs a supplier');
      if (seen.has(vendor)) bad('A supplier is listed twice'); seen.add(vendor);
      const v = (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2 and not coalesce((data->>'del')::boolean,false)`, [vendor, user.company], db)).rows[0]?.data;
      if (!v || v.type === 'customer') bad(`Supplier ${vendor} was not found`);
      const price = s.price === '' || s.price == null ? '' : num(s.price); if (price !== '' && !(price >= 0)) bad('Supplier price must be a number, 0 or more');
      const moq = s.moq === '' || s.moq == null ? '' : num(s.moq); if (moq !== '' && !(moq >= 0)) bad('Supplier minimum order must be a number, 0 or more');
      const lead = s.leadDays === '' || s.leadDays == null ? '' : num(s.leadDays); if (lead !== '' && !(lead >= 0)) bad('Supplier lead time must be a number of days');
      const cur = text(s.currency, 10).toUpperCase(); if (cur && !ISO.test(cur)) bad('Supplier currency must be a 3-letter code');
      const last = text(s.lastDate, 10); if (last && !isDay(last)) bad('Last purchase date is not a date');
      const unit = text(s.unit, 40); if (unit && !known.has(unit.toLowerCase())) bad(`Supplier unit "${unit}" is not the base unit or one of the product's units`);
      const preferred = s.preferred === true || s.preferred === 'true'; if (preferred) pref++;
      d.suppliers.push({ vendor, vendorName: v.name || vendor, code: text(s.code, 60), barcode: text(s.barcode, 60), price, currency: cur, moq, unit, leadDays: lead, lastDate: last, preferred, packaging: text(s.packaging, 80), quoteRef: text(s.quoteRef, 80) });
    }
    if (pref > 1) bad('Only one supplier can be preferred');
    const p = d.suppliers.find((s) => s.preferred); if (p) d.vendor = p.vendor;
  }
}

export function makeProducts2(pool, audit, products, availableFn, nextNumber) {
  const q = (s, p, db = pool) => db.query(s, p);
  const view = (user) => { if (!VIEW.includes(user.role)) throw E('ERP_FORBIDDEN', 'Your role cannot see products', 403); };
  const edit = (user) => { if (!EDIT.includes(user.role)) throw E('ERP_FORBIDDEN', 'Your role cannot change products', 403); };
  const shape = (r) => ({ ...r.data, id: r.id });

  // ---- barcodes ----
  function kindOf(code) {
    if (/^\d+$/.test(code)) { if (code.length === 13) return 'EAN-13'; if (code.length === 12) return 'UPC-A'; if (code.length === 8) return 'EAN-8 or UPC-E'; if (code.length === 14) return 'GTIN-14'; }
    if (/^[\x20-\x7e]{1,48}$/.test(code)) return 'Code 128';
    return 'unsupported';
  }
  async function owner(code, skipId, user) {
    const c = code.toLowerCase();
    const r = (await q(`select id, data->>'name' as name, data->>'sku' as sku from records where coll = 'products' and company_id = $2 and not coalesce((data->>'del')::boolean,false) and ($3::text is null or id <> $3)
      and (lower(data->>'barcode') = $1 or exists (select 1 from jsonb_array_elements(coalesce(data->'barcodes','[]'::jsonb)) b where lower(b->>'code') = $1) or exists (select 1 from jsonb_array_elements(coalesce(data->'packs','[]'::jsonb)) k where lower(k->>'barcode') = $1)) limit 1`, [c, user.company, skipId || null])).rows[0];
    return r || null;
  }
  async function barcodeCheck(user, P) {
    view(user); const code = text(P.code, 60); if (!code) throw E('ERP_BAD_INPUT', 'Enter a code', 422);
    const kind = kindOf(code), gtin = /^\d+$/.test(code) && [8, 12, 13, 14].includes(code.length), o = await owner(code, text(P.except, 80), user);
    const checkOk = gtin ? validEan(code) : null;
    return { code, format: kind, printable: kind !== 'unsupported', checkDigitOk: checkOk, usedBy: o ? { id: o.id, name: o.name, sku: o.sku } : null, ok: kind !== 'unsupported' && checkOk !== false && !o,
      message: kind === 'unsupported' ? 'Only plain printable characters up to 48 long can be printed as a barcode.' : checkOk === false ? 'The last digit (check digit) is wrong. Re-read the code.' : o ? `Already used by ${o.name} (${o.sku}).` : 'Looks good and is not used by another product.' };
  }
  // in-store EAN-13: prefix 200 to 299 is reserved for internal use, so these never clash with a manufacturer's code
  async function barcodeGenerate(ctx, b) {
    const user = ctx.user; edit(user); const kind = text(b.kind, 10) || 'ean13';
    for (let tries = 0; tries < 20; tries++) {
      const n = Number(String((await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, 'ALL', 'BARCODE', '', 'BC', 1])).rows[0].n).split('-').pop());
      const code = kind === 'code128' ? 'ASO' + String(n).padStart(8, '0') : (() => { const body = '200' + String(n).padStart(9, '0').slice(-9); return body + gs1Check(body); })();
      if (!(await owner(code, null, user))) { await audit(ctx, { module: 'inventory', entity: 'barcode', record: code, action: 'generate' }); return { code, format: kind === 'code128' ? 'Code 128' : 'EAN-13 (in-store range)' }; }
    }
    throw E('BAR_GENERATE', 'Could not find a free code. Try again.', 409);
  }

  // ---- scan: one lookup for every screen. context says what the person is doing, so the right unit and price come back ----
  const CONTEXTS = ['inventory', 'requisition', 'rfq', 'quotation', 'purchase', 'receipt', 'transfer', 'count', 'pos', 'picking', 'return', 'sales'];
  async function scan(user, P) {
    view(user); const code = text(P.code, 60), ctxName = text(P.context, 20) || 'inventory'; if (!code) throw E('ERP_BAD_INPUT', 'code is required', 422);
    if (!CONTEXTS.includes(ctxName)) throw E('ERP_BAD_INPUT', 'Unknown scanning context', 422);
    const c = code.toLowerCase(), vendor = text(P.vendor, 80);
    const rows = (await q(`select id, data from records where coll = 'products' and company_id = $2 and not coalesce((data->>'del')::boolean,false) and coalesce(data->>'status','active') <> 'archived'
      and (lower(data->>'barcode') = $1 or lower(data->>'sku') = $1 or exists (select 1 from jsonb_array_elements(coalesce(data->'barcodes','[]'::jsonb)) b where lower(b->>'code') = $1)
       or exists (select 1 from jsonb_array_elements(coalesce(data->'packs','[]'::jsonb)) k where lower(k->>'barcode') = $1) or exists (select 1 from jsonb_array_elements(coalesce(data->'suppliers','[]'::jsonb)) s where lower(s->>'barcode') = $1 or lower(s->>'code') = $1)) limit 5`, [c, user.company])).rows;
    const canCreate = EDIT.includes(user.role);
    if (!rows.length) return { found: false, code, format: kindOf(code), context: ctxName, canCreate, canRegister: canCreate, message: canCreate ? 'No product has this code. You can create a product or add the code to an existing one.' : 'No product has this code. Ask someone who manages products to add it.' };
    if (rows.length > 1) return { found: true, ambiguous: true, code, context: ctxName, matches: rows.map((r) => ({ id: r.id, name: r.data.name, sku: r.data.sku })), message: 'More than one product matches. Choose the right one.' };
    const p = shape(rows[0]), purchaseSide = ['requisition', 'rfq', 'quotation', 'purchase', 'receipt'].includes(ctxName);
    let matchedBy = 'sku', units = 1, unitName = p.uom || 'pcs', sup = null;
    if (String(p.barcode || '').toLowerCase() === c) matchedBy = 'barcode';
    const pk = (p.packs || []).find((k) => String(k.barcode || '').toLowerCase() === c), ex = (p.barcodes || []).find((x) => String(x.code).toLowerCase() === c), sb = (p.suppliers || []).find((s) => String(s.barcode || '').toLowerCase() === c || String(s.code || '').toLowerCase() === c);
    if (pk) { matchedBy = 'pack barcode'; units = pk.n; unitName = pk.name || 'pack of ' + pk.n; } else if (ex) { matchedBy = 'extra barcode'; units = ex.n || 1; } else if (sb) { matchedBy = 'supplier code'; sup = sb; const u = (p.units || []).find((x) => x.name.toLowerCase() === String(sb.unit || '').toLowerCase()); if (u) { units = u.factor; unitName = u.name; } }
    if (!pk && !sup && purchaseSide && p.purchaseUnit) { const u = (p.units || []).find((x) => x.name.toLowerCase() === p.purchaseUnit.toLowerCase()); if (u && matchedBy === 'sku') { units = u.factor; unitName = u.name; } }
    if (!sup) sup = (vendor && (p.suppliers || []).find((s) => s.vendor === vendor)) || (p.suppliers || []).find((s) => s.preferred) || null;
    let stock = null; try { stock = await availableFn(user, p.id, text(P.branch, 60)); } catch { stock = null; }
    const costOf = Number(p.cost) || 0, base = { sku: p.sku, id: p.id, name: p.name, status: p.status || 'active', ptype: p.ptype || 'stockable', baseUnit: p.uom || 'pcs', purchaseUnit: p.purchaseUnit || p.uom || 'pcs', salesUnit: p.salesUnit || p.uom || 'pcs', units: p.units || [] };
    return { found: true, ambiguous: false, code, context: ctxName, matchedBy, product: base, unit: { name: unitName, baseUnits: units }, supplier: sup,
      stock, cost: { cost: costOf, standard: p.stdCost === '' ? null : p.stdCost ?? null, landed: p.landed === '' ? null : p.landed ?? null }, prices: { price: p.price, wholesale: p.wholesale ?? null, retail: p.retailPrice ?? null, minSell: p.minSell ?? null },
      controls: { batch: !!p.needBatch || p.track === 'lot', expiry: !!p.needExpiry, serial: p.track === 'serial', inspection: !!p.needInspection, restricted: !!p.restricted, restrictedNote: p.restrictedNote || '' },
      moq: sup && sup.moq !== '' && sup.moq != null ? sup.moq : p.moq === '' ? null : p.moq ?? null, orderMultiple: p.orderMultiple === '' ? null : p.orderMultiple ?? null, inactive: (p.status || 'active') !== 'active', canCreate, canRegister: canCreate };
  }
  // add a code to an existing product (from the "unknown barcode" prompt)
  async function registerCode(ctx, id, b) {
    const user = ctx.user; edit(user); const code = text(b.code, 60); if (!code) throw E('ERP_BAD_INPUT', 'Enter the code', 422);
    const chk = await barcodeCheck(user, { code, except: id }); if (chk.usedBy) throw E('ERP_DUPLICATE_BARCODE', chk.message, 409); if (chk.checkDigitOk === false) throw E('BAR_CHECK', chk.message, 422);
    const p = (await q(`select data from records where coll = 'products' and id = $1 and company_id = $2`, [id, user.company])).rows[0]?.data; if (!p || p.del) throw E('ERP_NOT_FOUND', 'Product not found', 404);
    const n = b.n == null || b.n === '' ? 1 : Number(b.n); if (!(Number.isInteger(n) && n >= 1)) throw E('ERP_BAD_INPUT', 'Units per scan must be a whole number', 422);
    return products.update(ctx, id, { barcodes: [...(p.barcodes || []), { code, n }], reason: 'Barcode added from a scan' });
  }

  // ---- duplicate, approve, variants ----
  async function duplicate(ctx, id, b) {
    const user = ctx.user; edit(user); const p = (await q(`select data from records where coll = 'products' and id = $1 and company_id = $2`, [id, user.company])).rows[0]?.data; if (!p || p.del) throw E('ERP_NOT_FOUND', 'Product not found', 404);
    const sku = text(b.sku, 60); if (!sku) throw E('ERP_BAD_INPUT', 'Give the copy a new SKU', 422);
    const { u, id: _i, barcode, barcodes, del, approvedBy, approvedAt, createdBy, created, modified, packs, ...rest } = p;
    const copy = { ...rest, sku, name: text(b.name, 200) || p.name + ' (copy)', barcode: text(b.barcode, 60), packs: (packs || []).map((k) => ({ n: k.n, mk: k.mk, price: k.price, name: k.name, barcode: '' })), status: 'active' };
    const r = await products.create(ctx, copy); await audit(ctx, { module: 'inventory', entity: 'product', record: r.product.id, action: 'duplicate', after: { from: id } }); return r;
  }
  async function approve(ctx, id) {
    const user = ctx.user; if (!['admin', 'manager'].includes(user.role)) throw E('ERP_FORBIDDEN', 'Only an administrator or manager can approve a product', 403);
    const cur = (await q(`select data from records where coll = 'products' and id = $1 and company_id = $2`, [id, user.company])).rows[0]?.data; if (!cur || cur.del) throw E('ERP_NOT_FOUND', 'Product not found', 404);
    if (cur.createdById && cur.createdById === user.id && user.role !== 'admin') throw E('PRD_SELF_APPROVE', 'Someone else must approve a product you created', 409);
    const n = { ...cur, approvedBy: user.name || user.id, approvedAt: new Date().toISOString(), u: Math.max(Date.now(), Number(cur.u || 0) + 1) };
    await q(`update records set data = $2, u = $3 where coll = 'products' and id = $1`, [id, JSON.stringify(n), n.u]); await audit(ctx, { module: 'inventory', entity: 'product', record: id, action: 'approve', after: { approvedBy: n.approvedBy } });
    return { product: { ...n, id } };
  }
  async function variants(ctx, id, b) {
    const user = ctx.user; edit(user); const p = (await q(`select data from records where coll = 'products' and id = $1 and company_id = $2`, [id, user.company])).rows[0]?.data; if (!p || p.del) throw E('ERP_NOT_FOUND', 'Product not found', 404);
    const axes = Array.isArray(b.attributes) ? b.attributes.map((a) => ({ name: text(a.name, 30), values: [...new Set((a.values || []).map((v) => text(v, 40)).filter(Boolean))] })).filter((a) => a.name && a.values.length) : [];
    if (!axes.length || axes.length > 4) throw E('ERP_BAD_INPUT', 'Give 1 to 4 attributes (for example Size and Colour), each with its values', 422);
    let combos = [{}]; for (const a of axes) combos = combos.flatMap((c) => a.values.map((v) => ({ ...c, [a.name]: v })));
    if (combos.length > 100) throw E('ERP_BAD_INPUT', `That makes ${combos.length} variants; 100 is the most at once`, 422);
    const barcodes = Array.isArray(b.barcodes) ? b.barcodes : []; const made = [], skipped = [];
    for (let i = 0; i < combos.length; i++) {
      const attrs = combos[i], tag = Object.values(attrs).map((v) => v.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 6)).join('-'), sku = `${p.sku}-${tag}`;
      if ((await q(`select 1 from records where coll = 'products' and company_id = $2 and lower(data->>'sku') = lower($1) and not coalesce((data->>'del')::boolean,false)`, [sku, user.company])).rowCount) { skipped.push({ sku, why: 'SKU already exists' }); continue; }
      const code = text(barcodes[i], 60) || (await barcodeGenerate(ctx, { kind: 'ean13' })).code;
      const { u, id: _i, barcode, barcodes: _b, del, packs, approvedBy, approvedAt, ...rest } = p;
      const r = await products.create(ctx, { ...rest, sku, name: `${p.name} - ${Object.values(attrs).join(' / ')}`, barcode: code, packs: [], attrs, variantOf: id, status: 'active' });
      made.push({ id: r.product.id, sku, barcode: code, attrs });
    }
    await audit(ctx, { module: 'inventory', entity: 'product', record: id, action: 'variants', after: { made: made.length, skipped: skipped.length } });
    return { made, skipped, note: 'Each variant is its own product with its own SKU, barcode and stock.' };
  }
  async function variantList(user, id) { view(user); return { rows: (await q(`select id, data from records where coll = 'products' and company_id = $2 and data->>'variantOf' = $1 and not coalesce((data->>'del')::boolean,false) order by data->>'sku'`, [id, user.company])).rows.map(shape) }; }

  // ---- labels: a print page with one Code 128 barcode per label (QR codes are not drawn by the server) ----
  async function labels(user, P) {
    view(user); const ids = text(P.ids, 2000).split(',').map((s) => s.trim()).filter(Boolean).slice(0, 100); if (!ids.length) throw E('ERP_BAD_INPUT', 'Choose at least one product', 422);
    const copies = Math.min(Math.max(parseInt(P.copies, 10) || 1, 1), 50), cells = [];
    for (const id of ids) {
      const p = (await q(`select data from records where coll = 'products' and id = $1 and company_id = $2`, [id, user.company])).rows[0]?.data; if (!p || p.del) continue;
      const code = p.barcode || (p.barcodes || [])[0]?.code || p.sku; let bars; try { bars = svg(code128(String(code)), { module: 2, height: 46, text: String(code), title: p.name }); } catch { continue; }
      for (let i = 0; i < copies; i++) cells.push(`<div class="l"><div class="n">${esc(p.name).slice(0, 40)}</div>${bars}<div class="s">${esc(p.sku)} · ${esc(p.price)}</div></div>`);
    }
    if (!cells.length) throw E('ERP_NOT_FOUND', 'None of those products could be labelled (they need a barcode or SKU)', 404);
    return { count: cells.length, html: `<!doctype html><meta charset="utf-8"><title>Labels</title><style>body{font:11px system-ui,sans-serif;margin:8mm}.g{display:flex;flex-wrap:wrap;gap:3mm}.l{width:56mm;border:1px dotted #aaa;padding:2mm;text-align:center;page-break-inside:avoid}.l svg{width:100%;height:auto}.n{font-weight:700}@media print{button{display:none}.l{border-color:#fff}}</style><button onclick="print()">Print labels</button><div class="g">${cells.join('')}</div>` };
  }
  return { barcodeCheck, barcodeGenerate, scan, registerCode, duplicate, approve, variants, variantList, labels };
}
