// Requisitions (server side), RFQs to several suppliers, supplier quotations, comparison and award into purchase orders.
// Requisitions stay in records(coll='preqs') so the old screens keep working. RFQs live in coll 'rfqs'. Awarding creates ordinary
// draft purchase orders through the procurement service, so receiving, bills and 3-way match are unchanged.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const EDIT = ['admin', 'manager', 'purchasing'], VIEW = ['admin', 'manager', 'purchasing', 'warehouse', 'accounts'];
const REQ = ['admin', 'manager', 'purchasing', 'warehouse', 'sales'];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const day = () => new Date().toISOString().slice(0, 10);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

export function makeRfq(pool, audit, procurement, inventory, getNotify) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw fromDb(e); } };
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const branchOf = (user, b) => { const want = text(b, 60); if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; } if (!want) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); return want; };
  const seeBranch = (user, b) => !user.branch || user.branch === 'ALL' || user.branch === b;
  const numberFor = async (db, user, branch, key, label) => {
    const b = (await q(`select data from records where coll = 'branches' and id = $1`, [branch], db)).rows[0]; const code = text(b && b.data && b.data.code, 10) || branch;
    return (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, key, '', `${label}-${code}-S`, 4], db)).rows[0].n;
  };
  const put = (db, coll, id, data, branch, user) => q(`insert into records(coll,id,data,u,branch_id,company_id) values ($1,$2,$3,$4,$5,$6)`, [coll, id, JSON.stringify(data), data.u, branch, user.company], db);
  const upd = (db, coll, id, data) => { data.u = Date.now(); return q(`update records set data = $2, u = $3 where coll = $4 and id = $1`, [id, JSON.stringify(data), data.u, coll], db); };
  const hist = (o, user, what) => { (o.history = o.history || []).push({ at: Date.now(), by: user.name || user.id, what }); o.history = o.history.slice(-50); };

  // find a product from an id, SKU, barcode or supplier's own code
  async function findProduct(db, user, ref) {
    const c = text(ref, 120); if (!c) return null;
    const r = (await q(`select id, data from records where coll = 'products' and company_id = $1 and not coalesce((data->>'del')::boolean,false)
      and (id = $2 or data->>'sku' = $2 or data->>'barcode' = $2 or exists (select 1 from jsonb_array_elements(coalesce(data->'suppliers','[]'::jsonb)) s where s->>'barcode' = $2 or s->>'code' = $2)) limit 1`, [user.company, c], db)).rows[0];
    return r ? { id: r.id, ...r.data } : null;
  }
  async function reqLines(db, user, input, wh) {
    if (!Array.isArray(input) || !input.length) throw E('ERP_BAD_INPUT', 'Add at least one line', 422);
    if (input.length > 500) throw E('ERP_BAD_INPUT', 'A requisition can have at most 500 lines', 422);
    const out = [], seen = new Set();
    for (const l of input) {
      const ref = l.p || l.product || l.barcode || l.sku; const p = await findProduct(db, user, ref);
      if (!p) throw E('PRO_NO_PRODUCT', `Product ${text(ref, 60) || '(none)'} does not exist. Register the code first.`, 422);
      if (['inactive', 'archived'].includes(p.status)) throw E('PRO_PRODUCT_INACTIVE', `${p.name} is ${p.status} and cannot be requested`, 422);
      if (p.ptype === 'service') { /* services may be requested, stock rules do not apply */ }
      const qty = num(l.q); if (!(qty > 0 && qty <= 1e9)) throw E('ERP_BAD_INPUT', `${p.name}: quantity must be more than zero`, 422);
      const units = Array.isArray(p.units) ? p.units : []; const unit = text(l.unit, 30) || p.purchaseUnit || p.unit || '';
      let factor = 1; if (unit && unit !== p.unit) { const u = units.find((x) => x.name === unit); if (!u) throw E('ERP_BAD_INPUT', `${p.name}: unit ${unit} is not set up for this product`, 422); factor = Number(u.factor) || 1; }
      const vendor = text(l.vendor, 120) || p.vendor || ''; if (vendor) { const v = (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [vendor, user.company], db)).rows[0]; if (!v || v.data.del || v.data.type === 'customer') throw E('PRO_NO_VENDOR', `${p.name}: preferred supplier is not a valid vendor`, 422); }
      const est = l.cost == null || l.cost === '' ? (Number(p.cost) || 0) : num(l.cost); if (!(est >= 0)) throw E('ERP_BAD_INPUT', `${p.name}: estimated cost is not valid`, 422);
      if (seen.has(p.id)) throw E('PRO_DUP_LINE', `${p.name} is on the requisition twice; combine the lines`, 422); seen.add(p.id);
      out.push({ p: p.id, sku: p.sku || '', barcode: p.barcode || '', name: p.name, desc: text(l.desc || p.description, 300), q: r3(qty), unit, baseQty: r3(qty * factor), vendor, est: r2(est), needBy: isDay(l.needBy) ? l.needBy : '', warehouse: text(l.warehouse, 80) || wh, reason: text(l.reason, 200) });
    }
    return out;
  }

  async function reqCreate(ctx, b) {
    const user = ctx.user; need(user, REQ, 'raise purchase requisitions');
    return wrap(() => tx(async (db) => {
      const branch = branchOf(user, b.branch); const wh = text(b.warehouse, 80);
      const lines = await reqLines(db, user, b.lines, wh);
      const id = 'PRQ' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), t = Date.now();
      const no = await numberFor(db, user, branch, 'PRQ', 'PRQ');
      const data = { id, no, branchId: branch, date: day(), t, by: user.id, byName: user.name || '', lines, note: text(b.note || b.reason, 500), needBy: isDay(b.needBy) ? b.needBy : '', warehouse: wh, status: 'pending', u: t, history: [] };
      hist(data, user, 'Raised'); await put(db, 'preqs', id, data, branch, user);
      await audit(ctx, { module: 'procurement', entity: 'request', record: id, action: 'create', after: { no, lines: lines.length }, branch }, db);
      return { request: data };
    }));
  }
  // products at or below reorder level, with a suggested quantity, ready to become requisition lines
  async function reqSuggest(user, p) {
    need(user, VIEW, 'see reorder suggestions'); const r = await inventory.reorder(user, p);
    const rows = [];
    for (const x of r.rows) { const pr = (await q(`select data from records where coll = 'products' and id = $1`, [x.product])).rows[0]; const d = (pr && pr.data) || {};
      if (['inactive', 'archived'].includes(d.status) || d.ptype === 'service') continue;
      const target = Number(d.maxStock) || Number(d.reorder) * 2 || 0; let sug = Math.max(Number(d.reorderQty) || 0, Math.ceil(target - x.available));
      const moq = Number(d.moq) || 0; if (moq && sug < moq) sug = moq; const mult = Number(d.orderMultiple) || 0; if (mult > 1) sug = Math.ceil(sug / mult) * mult;
      rows.push({ p: x.product, sku: x.sku, name: x.name, available: x.available, reorder_level: x.reorder_level, suggested: sug, vendor: d.vendor || '', est: Number(d.cost) || 0 }); }
    return { rows, branch: r.branch };
  }
  async function reqImport(ctx, b) {
    const user = ctx.user; need(user, REQ, 'import requisition lines');
    const rows = Array.isArray(b.rows) ? b.rows : []; if (!rows.length) throw E('ERP_BAD_INPUT', 'No rows to import', 422);
    const errors = [], lines = [];
    await wrap(async () => { const db = pool; for (let i = 0; i < rows.length; i++) { const r = rows[i]; const ref = r.barcode || r.sku || r.p; const p = await findProduct(db, user, ref); const qty = num(r.q != null ? r.q : r.qty);
      if (!p) errors.push({ row: i + 1, error: `Unknown product ${text(ref, 60) || '(blank)'}` }); else if (!(qty > 0)) errors.push({ row: i + 1, error: 'Quantity must be more than zero' }); else lines.push({ p: p.id, q: qty, unit: r.unit, vendor: r.vendor, cost: r.cost }); } });
    if (b.check || errors.length) return { ok: !errors.length, errors, valid: lines.length };
    return { ...(await reqCreate(ctx, { ...b, lines })), errors: [] };
  }

  // ---------- RFQ ----------
  async function loadRfq(db, user, id, lock) {
    const r = (await q(`select data from records where coll = 'rfqs' and id = $1 and company_id = $2 ${lock ? 'for update' : ''}`, [id, user.company], db)).rows[0];
    if (!r || !seeBranch(user, r.data.branchId)) throw E('ERP_NOT_FOUND', 'RFQ not found', 404); return r.data;
  }
  async function rfqCreate(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'create RFQs');
    return wrap(() => tx(async (db) => {
      let branch = b.branch, lines = b.lines, reqId = text(b.requestId, 80), reqNo = '';
      if (reqId) {
        const r = (await q(`select data from records where coll = 'preqs' and id = $1 and company_id = $2 for update`, [reqId, user.company], db)).rows[0];
        if (!r || !seeBranch(user, r.data.branchId)) throw E('ERP_NOT_FOUND', 'Requisition not found', 404);
        if (r.data.status !== 'approved') throw E('PRO_REQ_STATE', `Requisition ${r.data.no} is ${r.data.status}; only an approved requisition can go to RFQ`, 409);
        branch = r.data.branchId; lines = r.data.lines.map((l) => ({ p: l.p, q: l.q, unit: l.unit, vendor: l.vendor, cost: l.est })); reqNo = r.data.no;
      }
      branch = branchOf(user, branch); const cl = await reqLines(db, user, lines, text(b.warehouse, 80));
      const vids = [...new Set((Array.isArray(b.vendors) ? b.vendors : []).map((v) => text(v, 120)).filter(Boolean))];
      if (vids.length < 1 || vids.length > 20) throw E('ERP_BAD_INPUT', 'Invite between 1 and 20 suppliers', 422);
      const vendors = [];
      for (const v of vids) { const row = (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [v, user.company], db)).rows[0];
        if (!row || row.data.del) throw E('PRO_NO_VENDOR', `Supplier ${v} does not exist`, 422); if (row.data.type === 'customer') throw E('PRO_NOT_VENDOR', `${row.data.name} is a customer, not a supplier`, 422);
        vendors.push({ vendorId: v, name: row.data.name, email: row.data.email || '', sentAt: 0, quote: null }); }
      const id = 'RFQ' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), t = Date.now(), no = await numberFor(db, user, branch, 'RFQ', 'RFQ');
      const data = { id, no, branchId: branch, date: day(), t, by: user.id, byName: user.name || '', requestId: reqId, requestNo: reqNo, lines: cl.map((l) => ({ p: l.p, sku: l.sku, barcode: l.barcode, name: l.name, desc: l.desc, q: l.q, unit: l.unit, baseQty: l.baseQty, needBy: l.needBy })),
        vendors, closes: isDay(b.closes) ? b.closes : '', terms: text(b.terms, 800), note: text(b.note, 500), warehouse: text(b.warehouse, 80), status: 'open', u: t, history: [] };
      hist(data, user, `Created for ${vendors.length} supplier(s)`); await put(db, 'rfqs', id, data, branch, user);
      await audit(ctx, { module: 'procurement', entity: 'rfq', record: id, action: 'create', after: { no, vendors: vids, lines: cl.length, request: reqNo }, branch }, db);
      return { rfq: data };
    }));
  }
  const rfqBody = (o, v) => `Dear ${v.name || 'supplier'},\n\nPlease quote for the items below (RFQ ${o.no}${o.closes ? ', reply by ' + o.closes : ''}).\n\n` + o.lines.map((l) => `${l.sku || l.p}  ${l.name}  x ${l.q}${l.unit ? ' ' + l.unit : ''}`).join('\n') + `\n\nPlease state unit price, tax, discount, freight, lead time, payment terms and how long the price is valid.${o.terms ? '\n\nTerms: ' + o.terms : ''}\n\nThank you.`;
  async function rfqSend(ctx, id) {
    const user = ctx.user; need(user, EDIT, 'send RFQs');
    return wrap(() => tx(async (db) => {
      const o = await loadRfq(db, user, id, true); if (o.status !== 'open') throw E('PRO_RFQ_STATE', `RFQ ${o.no} is ${o.status}`, 409);
      const n = getNotify(); let queued = 0; const skipped = [];
      for (const v of o.vendors) { if (!v.email) { skipped.push(v.name); continue; } if (!n) { skipped.push(v.name); continue; }
        await n.enqueue(user.company, 'email', v.email, `Request for quotation ${o.no}`, rfqBody(o, v), `rfq:${o.no}`); v.sentAt = Date.now(); queued++; }
      hist(o, user, `Emailed ${queued} supplier(s)`); await upd(db, 'rfqs', id, o);
      await audit(ctx, { module: 'procurement', entity: 'rfq', record: id, action: 'send', after: { queued, skipped }, branch: o.branchId }, db);
      return { rfq: o, queued, skipped };
    }));
  }
  async function rfqPrint(user, id) {
    need(user, VIEW, 'print RFQs'); const o = await loadRfq(pool, user, id);
    const html = `<!doctype html><meta charset="utf-8"><title>${esc(o.no)}</title><style>body{font:14px sans-serif;margin:24px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #999;padding:6px;text-align:left}</style><h2>Request for quotation ${esc(o.no)}</h2><p>Date ${esc(o.date)}${o.closes ? ' · reply by ' + esc(o.closes) : ''}</p><table><tr><th>SKU</th><th>Item</th><th>Qty</th><th>Unit</th><th>Unit price</th></tr>${o.lines.map((l) => `<tr><td>${esc(l.sku)}</td><td>${esc(l.name)}</td><td>${l.q}</td><td>${esc(l.unit)}</td><td></td></tr>`).join('')}</table><p>Suppliers invited: ${o.vendors.map((v) => esc(v.name)).join(', ')}</p><p>${esc(o.terms)}</p>`;
    return { html, no: o.no };
  }
  async function rfqList(user, p) {
    need(user, VIEW, 'see RFQs'); const w = [`coll = 'rfqs'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`data->>'branchId' = $${a.length}`); }
    if (p.status) { a.push(text(p.status, 20)); w.push(`data->>'status' = $${a.length}`); }
    const rows = (await q(`select data from records where ${w.join(' and ')} order by u desc limit 200`, a)).rows.map((r) => ({ ...r.data, quoted: r.data.vendors.filter((v) => v.quote).length }));
    return { rows };
  }
  async function rfqGet(user, id) { need(user, VIEW, 'see RFQs'); return { rfq: await loadRfq(pool, user, id) }; }

  async function quoteSave(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'record supplier quotations');
    return wrap(() => tx(async (db) => {
      const o = await loadRfq(db, user, id, true); if (o.status !== 'open') throw E('PRO_RFQ_STATE', `RFQ ${o.no} is ${o.status}; quotations can no longer be changed`, 409);
      const v = o.vendors.find((x) => x.vendorId === text(b.vendorId, 120)); if (!v) throw E('PRO_RFQ_VENDOR', 'That supplier was not invited to this RFQ', 422);
      if (!Array.isArray(b.lines) || !b.lines.length) throw E('ERP_BAD_INPUT', 'Enter a price for at least one item', 422);
      const lines = [];
      for (const l of b.lines) { const rl = o.lines.find((x) => x.p === text(l.p, 120)); if (!rl) throw E('PRO_RFQ_LINE', `Product ${text(l.p, 60)} is not on this RFQ`, 422);
        const price = num(l.price); if (!(price >= 0 && price <= 1e12)) throw E('ERP_BAD_INPUT', `${rl.name}: price is not valid`, 422);
        const d = l.disc == null || l.disc === '' ? 0 : num(l.disc); if (!(d >= 0 && d <= 100)) throw E('ERP_BAD_INPUT', `${rl.name}: discount must be 0 to 100`, 422);
        const tax = l.tax == null || l.tax === '' ? 0 : num(l.tax); if (!(tax >= 0 && tax <= 100)) throw E('ERP_BAD_INPUT', `${rl.name}: tax must be 0 to 100`, 422);
        const qty = l.q == null || l.q === '' ? rl.q : num(l.q); if (!(qty > 0)) throw E('ERP_BAD_INPUT', `${rl.name}: quantity offered is not valid`, 422);
        lines.push({ p: rl.p, price: r2(price), disc: d, tax, qty: r3(qty), leadDays: Number(l.leadDays) >= 0 ? Math.round(Number(l.leadDays)) : null, moq: Number(l.moq) || 0 }); }
      const freight = b.freight == null || b.freight === '' ? 0 : num(b.freight); if (!(freight >= 0)) throw E('ERP_BAD_INPUT', 'Freight is not valid', 422);
      const docs = (Array.isArray(b.docs) ? b.docs : []).map((x) => text(x, 120)).filter(Boolean).slice(0, 10);
      v.quote = { lines, freight: r2(freight), leadDays: Number(b.leadDays) >= 0 ? Math.round(Number(b.leadDays)) : null, terms: text(b.terms, 200), validUntil: isDay(b.validUntil) ? b.validUntil : '', ref: text(b.ref, 80), docs, currency: text(b.currency, 3).toUpperCase(), at: Date.now(), by: user.name || user.id };
      hist(o, user, `Quotation recorded from ${v.name}`); await upd(db, 'rfqs', id, o);
      await audit(ctx, { module: 'procurement', entity: 'rfq', record: id, action: 'quote', after: { vendor: v.vendorId, lines: lines.length }, branch: o.branchId }, db);
      return { rfq: o };
    }));
  }
  // comparison: per line per supplier net unit price, tax, line total, freight share, landed cost, lead time; cheapest marked
  function compareOf(o) {
    const day0 = day(); const sup = o.vendors.filter((v) => v.quote).map((v) => {
      const qo = v.quote; const expired = qo.validUntil && qo.validUntil < day0; const gross = qo.lines.reduce((a, l) => a + l.qty * l.price * (1 - l.disc / 100), 0);
      const lines = {}; for (const l of qo.lines) { const net = r2(l.price * (1 - l.disc / 100)); const sub = r2(net * l.qty); const fr = gross > 0 ? qo.freight * sub / gross : 0; const taxAmt = r2(sub * l.tax / 100);
        lines[l.p] = { unit: l.price, disc: l.disc, net, qty: l.qty, sub, tax: taxAmt, freight: r2(fr), landedUnit: r2((sub + fr) / l.qty), total: r2(sub + taxAmt + fr), leadDays: l.leadDays != null ? l.leadDays : qo.leadDays, moq: l.moq }; }
      const tot = Object.values(lines).reduce((a, x) => ({ sub: a.sub + x.sub, tax: a.tax + x.tax, freight: a.freight + x.freight, total: a.total + x.total }), { sub: 0, tax: 0, freight: 0, total: 0 });
      return { vendorId: v.vendorId, name: v.name, ref: qo.ref, terms: qo.terms, validUntil: qo.validUntil, expired: !!expired, leadDays: qo.leadDays, freight: qo.freight, covers: Object.keys(lines).length, lines, totals: { sub: r2(tot.sub), tax: r2(tot.tax), freight: r2(tot.freight), total: r2(tot.total) }, docs: qo.docs };
    });
    const best = {}; for (const l of o.lines) { let b = null; for (const s of sup) { const x = s.lines[l.p]; if (!x || s.expired) continue; if (!b || x.landedUnit < b.landed) b = { vendorId: s.vendorId, landed: x.landedUnit }; } best[l.p] = b ? b.vendorId : null; }
    const whole = sup.filter((s) => !s.expired && s.covers === o.lines.length).sort((a, b) => a.totals.total - b.totals.total)[0];
    return { rfq: o.id, no: o.no, status: o.status, lines: o.lines, suppliers: sup, cheapestByLine: best, cheapestWhole: whole ? whole.vendorId : null, awarded: o.awards || null };
  }
  async function compare(user, id) { need(user, VIEW, 'compare quotations'); return compareOf(await loadRfq(pool, user, id)); }

  // award: {awards:[{p,vendorId}]} or {vendorId} for every line. Choosing a supplier that is not the cheapest needs a reason.
  async function award(ctx, id, b) {
    const user = ctx.user; need(user, ['admin', 'manager', 'purchasing'], 'award RFQs');
    return wrap(() => tx(async (db) => {
      const o = await loadRfq(db, user, id, true); if (o.status !== 'open') throw E('PRO_RFQ_STATE', `RFQ ${o.no} is ${o.status}`, 409);
      const cmp = compareOf(o); if (!cmp.suppliers.length) throw E('PRO_RFQ_NOQUOTE', 'No supplier quotation has been recorded yet', 409);
      const picks = Array.isArray(b.awards) && b.awards.length ? b.awards : (b.vendorId ? o.lines.map((l) => ({ p: l.p, vendorId: b.vendorId })) : []);
      if (!picks.length) throw E('ERP_BAD_INPUT', 'Choose a supplier', 422);
      const groups = {}; let offBest = 0; const seen = new Set();
      for (const a of picks) {
        const line = o.lines.find((l) => l.p === a.p); if (!line) throw E('PRO_RFQ_LINE', `Product ${text(a.p, 60)} is not on this RFQ`, 422);
        if (seen.has(a.p)) throw E('PRO_DUP_LINE', `${line.name} is awarded twice`, 422); seen.add(a.p);
        const s = cmp.suppliers.find((x) => x.vendorId === a.vendorId); const x = s && s.lines[a.p];
        if (!x) throw E('PRO_RFQ_NOQUOTE', `${line.name}: ${text(a.vendorId, 60)} did not quote this item`, 422);
        if (s.expired) throw E('PRO_RFQ_EXPIRED', `${s.name}'s quotation expired on ${s.validUntil}`, 422);
        if (cmp.cheapestByLine[a.p] && cmp.cheapestByLine[a.p] !== a.vendorId) offBest++;
        (groups[a.vendorId] = groups[a.vendorId] || []).push({ p: a.p, q: x.qty, c: x.unit, d: x.disc });
      }
      const reason = text(b.reason, 300); if (offBest && reason.length < 5) throw E('PRO_RFQ_REASON', 'You chose a supplier that is not the cheapest for some items. Give the reason.', 422);
      const orders = []; for (const v of Object.keys(groups)) { const r = await procurement.createIn(ctx, db, { branch: o.branchId, vendorId: v, lines: groups[v], note: `From ${o.no}${o.requestNo ? ' / ' + o.requestNo : ''}`, extRef: o.no }); orders.push({ no: r.order.no, id: r.order.id, vendorId: v }); }
      o.status = 'awarded'; o.awards = { at: Date.now(), by: user.name || user.id, reason, orders, picks }; hist(o, user, `Awarded to ${orders.length} purchase order(s)`); await upd(db, 'rfqs', id, o);
      if (o.requestId) { const r = (await q(`select data from records where coll = 'preqs' and id = $1 for update`, [o.requestId], db)).rows[0]; if (r) { r.data.status = 'ordered'; r.data.orders = orders.map((x) => x.no); hist(r.data, user, 'Ordered from ' + o.no); await upd(db, 'preqs', o.requestId, r.data); } }
      await audit(ctx, { module: 'procurement', entity: 'rfq', record: id, action: 'award', reason, after: { orders: orders.map((x) => x.no), offBest }, branch: o.branchId }, db);
      return { rfq: o, orders };
    }));
  }
  async function rfqCancel(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'cancel RFQs'); const reason = text(b.reason, 300); if (reason.length < 3) throw E('ERP_BAD_INPUT', 'Give a reason', 422);
    return wrap(() => tx(async (db) => { const o = await loadRfq(db, user, id, true); if (o.status !== 'open') throw E('PRO_RFQ_STATE', `RFQ ${o.no} is ${o.status}`, 409);
      o.status = 'cancelled'; o.reason = reason; hist(o, user, 'Cancelled: ' + reason); await upd(db, 'rfqs', id, o); await audit(ctx, { module: 'procurement', entity: 'rfq', record: id, action: 'cancel', reason, branch: o.branchId }, db); return { rfq: o }; }));
  }
  return { reqCreate, reqSuggest, reqImport, rfqCreate, rfqSend, rfqPrint, rfqList, rfqGet, quoteSave, rfqCompare: compare, rfqAward: award, rfqCancel };
}
