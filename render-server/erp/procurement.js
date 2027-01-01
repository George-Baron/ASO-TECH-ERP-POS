// Procurement service (module 3, slice 1): purchase orders, vendor prices, purchase requests.
// Orders stay in records(coll='po') in the shape the app and the WMS receiving function already use, so receiving, old screens and reports keep working.
// What moves to the server: numbering, totals, vendor and product checks, price lookup, approval before confirming, cancel and close rules.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const EDIT = ['admin', 'manager', 'purchasing'];
const VIEW = ['admin', 'manager', 'purchasing', 'warehouse', 'accounts'];
const lineCost = (l) => l.c * (1 - (l.d || 0) / 100);
const poTotal = (lines) => r2(lines.reduce((a, l) => a + l.q * lineCost(l), 0));

export function makeProcurement(pool, audit, approvals, ledger) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw fromDb(e); } };
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const branchOf = (user, b) => {
    const want = text(b, 60);
    if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; }
    if (!want) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); return want;
  };
  const seeBranch = (user, row) => !(user.branch && user.branch !== 'ALL' && row.branch_id !== user.branch);
  const shape = (row) => ({ ...row.data, id: row.id });

  async function vendorOk(db, user, id) {
    const v = (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [id, user.company], db)).rows[0];
    if (!v || v.data.del) throw E('PRO_NO_VENDOR', 'That vendor does not exist', 422);
    if (v.data.type === 'customer') throw E('PRO_NOT_VENDOR', `${v.data.name} is a customer, not a vendor`, 422);
    return v.data;
  }
  // best valid vendor price for this quantity today (same rule as the Vendor prices screen)
  async function bestPrice(db, user, vendor, product, qty, date) {
    const { rows } = await q(`select data from records where coll = 'vprices' and company_id = $1 and data->>'vendorId' = $2 and data->>'p' = $3 and coalesce((data->>'active')::boolean, true)`, [user.company, vendor, product], db);
    let best = null; const day = date || new Date().toISOString().slice(0, 10);
    for (const { data: r } of rows) { if ((Number(r.minq) || 0) > qty) continue; if (r.from && r.from > day) continue; if (r.to && r.to < day) continue; if (best === null || r.price < best) best = Number(r.price); }
    return best;
  }
  async function cleanLines(db, user, vendor, input, date) {
    if (!Array.isArray(input) || !input.length) throw E('ERP_BAD_INPUT', 'Add at least one line', 422);
    if (input.length > 500) throw E('ERP_BAD_INPUT', 'An order can have at most 500 lines', 422);
    const out = []; const seen = new Set();
    for (const l of input) {
      const p = text(l.p || l.product, 120); const prod = (await q(`select data from records where coll = 'products' and id = $1 and company_id = $2`, [p, user.company], db)).rows[0];
      if (!prod || prod.data.del) throw E('PRO_NO_PRODUCT', `Product ${p || '(none)'} does not exist`, 422);
      const qty = num(l.q); if (!(qty > 0 && qty <= 1e9)) throw E('ERP_BAD_INPUT', `${prod.data.name}: quantity must be more than zero`, 422);
      const d = l.d == null || l.d === '' ? 0 : num(l.d); if (!(d >= 0 && d <= 100)) throw E('ERP_BAD_INPUT', `${prod.data.name}: discount must be between 0 and 100`, 422);
      let c = l.c == null || l.c === '' ? NaN : num(l.c);
      if (!Number.isFinite(c)) { const vp = await bestPrice(db, user, vendor, p, qty, date); c = vp != null ? vp : Number(prod.data.cost) || 0; }
      if (!(c >= 0 && c <= 1e12)) throw E('ERP_BAD_INPUT', `${prod.data.name}: unit cost is not valid`, 422);
      if (seen.has(p)) throw E('PRO_DUP_LINE', `${prod.data.name} is on the order twice; combine the lines`, 422); seen.add(p);
      out.push({ p, q: r3(qty), c: r2(c), d, rec: 0, billed: 0 });
    }
    return out;
  }
  async function numberFor(user, branch) {
    const b = (await q(`select data from records where coll = 'branches' and id = $1`, [branch])).rows[0];
    const code = text(b && b.data && b.data.code, 10) || branch;
    return (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, 'PO', '', `PO-${code}-S`, 4])).rows[0].n;
  }
  async function load(db, user, id, lock) {
    const row = (await q(`select id, data, u, branch_id from records where coll = 'po' and id = $1 and company_id = $2 ${lock ? 'for update' : ''}`, [id, user.company], db)).rows[0];
    if (!row || row.data.del || !seeBranch(user, { branch_id: row.data.branchId })) throw E('ERP_NOT_FOUND', 'Purchase order not found', 404);
    return row;
  }
  const save = (db, id, data, stamp) => q(`update records set data = $2, u = $3 where coll = 'po' and id = $1`, [id, JSON.stringify(data), stamp], db);
  const stampNow = () => Date.now();

  // where the goods will land: a warehouse branch receives into its receiving bay, a shop branch straight onto its shop floor
  async function destOf(db, user, branch, want) {
    const br = (await q(`select data from records where coll = 'branches' and id = $1 and company_id = $2`, [branch, user.company], db)).rows[0];
    const kind = br && br.data.kind === 'warehouse' ? 'warehouse' : 'shop';
    if (want && want !== kind) throw E('PRO_DEST_KIND', `${(br && br.data.name) || branch} is a ${kind === 'shop' ? 'shop' : 'warehouse'}, not a ${want === 'shop' ? 'shop floor' : 'warehouse'}. Choose the right destination.`, 422);
    const loc = (await q(`select id, data->>'name' as name from records where coll = 'locations' and company_id = $1 and data->>'branchId' = $2 and data->>'type' = $3 and not coalesce((data->>'del')::boolean,false) order by id limit 1`, [user.company, branch, kind === 'shop' ? 'shop' : 'receiving'], db)).rows[0];
    if (!loc) throw E('PRO_DEST_NONE', kind === 'shop' ? 'This shop has no shop-floor location yet. Create one first.' : 'This warehouse has no receiving bay yet. Create one first.', 422);
    return { destKind: kind, destLoc: loc.id, destName: loc.name };
  }
  async function createIn(ctx, db, b) {
    const user = ctx.user;
    const branch = branchOf(user, b.branch); const vendor = text(b.vendorId || b.vendor, 120); await vendorOk(db, user, vendor);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : new Date().toISOString().slice(0, 10);
    const lines = await cleanLines(db, user, vendor, b.lines, date);
    const id = 'PO' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), stamp = stampNow(), no = await numberFor(user, branch);
    const dest = await destOf(db, user, branch, text(b.destKind, 10));
    const data = { id, no, branchId: branch, ...dest, date, t: stamp, vendorId: vendor, x: {}, lines, status: 'draft', u: stamp, by: user.id, byName: user.name || '', extRef: text(b.extRef, 80), note: text(b.note, 500) };
    await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('po',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, branch, user.company], db);
    await audit(ctx, { module: 'procurement', entity: 'po', record: id, action: 'create', after: { no, vendor, total: poTotal(lines), lines: lines.length }, branch }, db);
    return { order: { ...data, total: poTotal(lines) } };
  }
  async function create(ctx, b) { need(ctx.user, EDIT, 'create purchase orders'); return wrap(() => tx((db) => createIn(ctx, db, b))); }
  async function update(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'change purchase orders');
    return wrap(() => tx(async (db) => {
      const row = await load(db, user, id, true), o = row.data;
      if (o.status !== 'draft') throw E('PRO_PO_STATE', `Order ${o.no} is ${o.status}; only a draft can be changed`, 409);
      if (b.expected_u != null && Number(b.expected_u) !== Number(row.u)) throw E('ERP_CONFLICT', 'Someone changed this order. Reload and try again.', 409);
      const before = { total: poTotal(o.lines), vendor: o.vendorId };
      if (b.vendorId != null) { const v = text(b.vendorId, 120); await vendorOk(db, user, v); o.vendorId = v; }
      if (b.lines != null) o.lines = await cleanLines(db, user, o.vendorId, b.lines, o.date);
      if (b.note != null) o.note = text(b.note, 500); if (b.extRef != null) o.extRef = text(b.extRef, 80);
      const stamp = Math.max(stampNow(), Number(row.u) + 1); o.u = stamp; await save(db, id, o, stamp);
      await audit(ctx, { module: 'procurement', entity: 'po', record: id, action: 'update', before, after: { total: poTotal(o.lines), vendor: o.vendorId }, branch: o.branchId }, db);
      return { order: { ...o, total: poTotal(o.lines) } };
    }));
  }
  // draft -> confirmed, or awaiting while an approval policy for module procurement / entity po asks for it
  async function submit(ctx, id) {
    const user = ctx.user; need(user, EDIT, 'confirm purchase orders');
    return wrap(() => tx(async (db) => {
      const row = await load(db, user, id, true), o = row.data;
      if (o.status !== 'draft') throw E('PRO_PO_STATE', `Order ${o.no} is ${o.status}; only a draft can be confirmed`, 409);
      const total = poTotal(o.lines);
      const ap = await approvals.submit(ctx, { module: 'procurement', entity: 'po', record: id, amount: total, branch: o.branchId, payload: { no: o.no, vendor: o.vendorId, total }, reason: `Purchase order ${o.no}` }, db);
      const stamp = Math.max(stampNow(), Number(row.u) + 1);
      if (ap.required) { o.status = 'awaiting'; o.x = { ...(o.x || {}), approval: ap.request.id }; } else { o.status = 'confirmed'; o.apprBy = user.name || ''; }
      o.u = stamp; await save(db, id, o, stamp);
      await audit(ctx, { module: 'procurement', entity: 'po', record: id, action: ap.required ? 'submit' : 'confirm', after: { status: o.status, total }, branch: o.branchId }, db);
      return { order: { ...o, total }, approval: ap.required ? { required: true, request: ap.request.id } : { required: false } };
    }));
  }
  // awaiting -> confirmed once the approval request is approved; back to draft if it was rejected
  async function settle(ctx, id) {
    const user = ctx.user; need(user, EDIT, 'confirm purchase orders');
    return wrap(() => tx(async (db) => {
      const row = await load(db, user, id, true), o = row.data;
      if (o.status !== 'awaiting') throw E('PRO_PO_STATE', `Order ${o.no} is ${o.status}, not waiting for approval`, 409);
      const r = (await q('select status from erp_approval_request where id = $1', [o.x && o.x.approval], db)).rows[0];
      if (!r) throw E('PRO_NO_APPROVAL', 'The approval request for this order is missing', 409);
      if (r.status === 'pending') throw E('PRO_NOT_APPROVED', 'Still waiting for approval', 409);
      const stamp = Math.max(stampNow(), Number(row.u) + 1);
      if (r.status === 'approved') { o.status = 'confirmed'; o.apprBy = 'approval ' + String(o.x.approval).slice(0, 8); }
      else { o.status = 'draft'; o.note = (o.note ? o.note + ' | ' : '') + `Approval ${r.status}`; }
      o.u = stamp; await save(db, id, o, stamp);
      await audit(ctx, { module: 'procurement', entity: 'po', record: id, action: 'settle', after: { status: o.status, approval: r.status }, branch: o.branchId }, db);
      return { order: { ...o, total: poTotal(o.lines) } };
    }));
  }
  async function cancel(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'cancel purchase orders');
    return wrap(() => tx(async (db) => {
      const row = await load(db, user, id, true), o = row.data; const why = text(b && b.reason, 300);
      if (['cancelled', 'received'].includes(o.status)) throw E('PRO_PO_STATE', `Order ${o.no} is already ${o.status}`, 409);
      if (o.lines.some((l) => l.rec > 0)) throw E('PRO_HAS_RECEIPTS', 'Goods were already received on this order. Close it or return the goods to the vendor instead.', 409);
      if (o.status !== 'draft' && why.length < 3) throw E('ERP_BAD_INPUT', 'Give a reason for cancelling a confirmed order', 422);
      if (o.status === 'awaiting' && o.x && o.x.approval) await q(`update erp_approval_request set status = 'cancelled', decided_at = now() where id = $1 and status = 'pending'`, [o.x.approval], db);
      const stamp = Math.max(stampNow(), Number(row.u) + 1); o.status = 'cancelled'; o.cancelReason = why; o.u = stamp; await save(db, id, o, stamp);
      await audit(ctx, { module: 'procurement', entity: 'po', record: id, action: 'cancel', reason: why, branch: o.branchId }, db);
      return { order: { ...o, total: poTotal(o.lines) } };
    }));
  }
  // short-close: stop waiting for the rest of a partly received order
  async function close(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'close purchase orders');
    return wrap(() => tx(async (db) => {
      const row = await load(db, user, id, true), o = row.data; const why = text(b && b.reason, 300);
      if (o.status !== 'partial') throw E('PRO_PO_STATE', `Only a partly received order can be closed (this one is ${o.status})`, 409);
      if (why.length < 3) throw E('ERP_BAD_INPUT', 'Give a reason for closing the order short', 422);
      const stamp = Math.max(stampNow(), Number(row.u) + 1); o.status = 'received'; o.shortClosed = true; o.closeReason = why; o.u = stamp; await save(db, id, o, stamp);
      await audit(ctx, { module: 'procurement', entity: 'po', record: id, action: 'close', reason: why, branch: o.branchId }, db);
      return { order: { ...o, total: poTotal(o.lines) } };
    }));
  }
  async function get(user, id) {
    need(user, VIEW, 'see purchase orders'); const row = await load(pool, user, id, false);
    const o = row.data; return { order: { ...o, id: row.id, total: poTotal(o.lines), received_value: r2(o.lines.reduce((a, l) => a + (l.rec || 0) * lineCost(l), 0)) }, u: row.u };
  }
  async function list(user, p) {
    need(user, VIEW, 'see purchase orders');
    const w = [`coll = 'po'`, 'company_id = $1', `not coalesce((data->>'del')::boolean,false)`], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`data->>'branchId' = $${a.length}`); } else if (p.branch) { a.push(text(p.branch, 60)); w.push(`data->>'branchId' = $${a.length}`); }
    for (const [k, f] of [['status', 'status'], ['vendor', 'vendorId']]) if (p[k]) { a.push(text(p[k], 120)); w.push(`data->>'${f}' = $${a.length}`); }
    if (p.q) { a.push('%' + text(p.q, 60).toLowerCase() + '%'); w.push(`(lower(data->>'no') like $${a.length} or lower(coalesce(data->>'extRef','')) like $${a.length})`); }
    const lim = Math.min(Math.max(parseInt(p.limit, 10) || 50, 1), 200), off = Math.max(parseInt(p.offset, 10) || 0, 0); a.push(lim, off);
    const { rows } = await q(`select id, data from records where ${w.join(' and ')} order by (data->>'t')::bigint desc limit $${a.length - 1} offset $${a.length}`, a);
    return { rows: rows.map((r) => ({ id: r.id, no: r.data.no, date: r.data.date, vendorId: r.data.vendorId, branchId: r.data.branchId, status: r.data.status, lines: r.data.lines.length, total: poTotal(r.data.lines) })), limit: lim, offset: off };
  }

  // vendor price list
  async function priceSave(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'change vendor prices');
    return wrap(() => tx(async (db) => {
      const vendor = text(b.vendorId, 120), product = text(b.p || b.product, 120); await vendorOk(db, user, vendor);
      const pr = (await q(`select 1 from records where coll = 'products' and id = $1 and company_id = $2`, [product, user.company], db)).rows[0]; if (!pr) throw E('PRO_NO_PRODUCT', 'That product does not exist', 422);
      const price = num(b.price); if (!(price > 0)) throw E('ERP_BAD_INPUT', 'Enter a price above zero', 422);
      const minq = b.minq == null || b.minq === '' ? 1 : num(b.minq); if (!(minq >= 0)) throw E('ERP_BAD_INPUT', 'Minimum quantity cannot be negative', 422);
      const from = text(b.from, 10), to = text(b.to, 10); if (from && to && to < from) throw E('ERP_BAD_INPUT', '"Valid until" is before "Valid from"', 422);
      const stamp = stampNow(); const id = text(b.id, 120) || 'VP' + stamp.toString(36) + Math.random().toString(36).slice(2, 6);
      const old = (await q(`select data from records where coll = 'vprices' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0];
      const data = { id, vendorId: vendor, p: product, price: r2(price), minq, from, to, active: b.active === false ? false : true, u: stamp };
      if (old) await q(`update records set data = $2, u = $3 where coll = 'vprices' and id = $1`, [id, JSON.stringify(data), stamp], db);
      else await q(`insert into records(coll,id,data,u,company_id) values ('vprices',$1,$2,$3,$4)`, [id, JSON.stringify(data), stamp, user.company], db);
      await audit(ctx, { module: 'procurement', entity: 'vendor_price', record: id, action: old ? 'update' : 'create', before: old ? { price: old.data.price } : null, after: { vendor, product, price: data.price, minq } }, db);
      return { price: data };
    }));
  }
  async function priceList(user, p) {
    need(user, VIEW, 'see vendor prices'); const w = [`coll = 'vprices'`, 'company_id = $1'], a = [user.company];
    for (const [k, f] of [['vendor', 'vendorId'], ['product', 'p']]) if (p[k]) { a.push(text(p[k], 120)); w.push(`data->>'${f}' = $${a.length}`); }
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by data->>'p', (data->>'price')::numeric limit 500`, a)).rows.map((r) => r.data) };
  }
  async function priceBest(user, p) {
    need(user, VIEW, 'see vendor prices'); const product = text(p.product, 120), qty = num(p.qty) || 1;
    const vendors = (await q(`select distinct data->>'vendorId' as v from records where coll = 'vprices' and company_id = $1 and data->>'p' = $2`, [user.company, product])).rows;
    const out = []; for (const { v } of vendors) { const pr = await bestPrice(pool, user, v, product, qty, p.date); if (pr != null) out.push({ vendorId: v, price: pr }); }
    out.sort((x, y) => x.price - y.price); return { product, qty, rows: out };
  }

  // purchase requests -> orders grouped by vendor
  async function requestDecide(ctx, id, b) {
    const user = ctx.user; need(user, ['admin', 'manager'], 'decide purchase requests');
    return wrap(() => tx(async (db) => {
      const row = (await q(`select data from records where coll = 'preqs' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0];
      if (!row || (user.branch && user.branch !== 'ALL' && row.data.branchId !== user.branch)) throw E('ERP_NOT_FOUND', 'Purchase request not found', 404);
      const r = row.data; if (r.status !== 'pending') throw E('PRO_REQ_STATE', `Request ${r.no} is already ${r.status}`, 409);
      const dec = b.decision === 'reject' ? 'rejected' : b.decision === 'approve' ? 'approved' : null; if (!dec) throw E('ERP_BAD_INPUT', 'decision must be approve or reject', 422);
      if (dec === 'rejected' && text(b.comment, 300).length < 3) throw E('ERP_BAD_INPUT', 'Give a reason to reject', 422);
      const stamp = stampNow(); r.status = dec; r.decidedBy = user.name || ''; r.decision = text(b.comment, 300); r.u = stamp;
      await q(`update records set data = $2, u = $3 where coll = 'preqs' and id = $1`, [id, JSON.stringify(r), stamp], db);
      await audit(ctx, { module: 'procurement', entity: 'request', record: id, action: dec, reason: r.decision, branch: r.branchId }, db);
      return { request: r };
    }));
  }
  async function requestToOrders(ctx, id) {
    const user = ctx.user; need(user, EDIT, 'turn requests into orders');
    return wrap(() => tx(async (db) => {
      const row = (await q(`select data from records where coll = 'preqs' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0];
      if (!row || (user.branch && user.branch !== 'ALL' && row.data.branchId !== user.branch)) throw E('ERP_NOT_FOUND', 'Purchase request not found', 404);
      const r = row.data; if (r.status !== 'approved') throw E('PRO_REQ_STATE', `Request ${r.no} is ${r.status}; only an approved request becomes orders`, 409);
      const groups = {}; const unassigned = [];
      for (const l of r.lines) {
        const prod = (await q(`select data from records where coll = 'products' and id = $1 and company_id = $2`, [l.p, user.company], db)).rows[0];
        const cands = await priceBest({ ...user }, { product: l.p, qty: l.q }); let v = cands.rows[0] && cands.rows[0].vendorId; if (!v && prod && prod.data.vendor) v = prod.data.vendor;
        if (!v) { unassigned.push(l.p); continue; } (groups[v] = groups[v] || []).push({ p: l.p, q: l.q });
      }
      if (unassigned.length) throw E('PRO_NO_VENDOR_FOR_LINE', `No vendor price or default vendor for ${unassigned.length} product(s): ${unassigned.slice(0, 5).join(', ')}. Add a vendor price first.`, 422);
      const made = []; for (const v of Object.keys(groups)) { const o = await createIn(ctx, db, { branch: r.branchId, vendorId: v, lines: groups[v], note: `From request ${r.no}` }); made.push(o.order.no); }
      const stamp = stampNow(); r.status = 'ordered'; r.orders = made; r.u = stamp;
      await q(`update records set data = $2, u = $3 where coll = 'preqs' and id = $1`, [id, JSON.stringify(r), stamp], db);
      await audit(ctx, { module: 'procurement', entity: 'request', record: id, action: 'ordered', after: { orders: made }, branch: r.branchId }, db);
      return { request: r, orders: made };
    }));
  }

  // vendor bills with 3-way match (order price, goods received, vendor invoice). Posts the journal in the same transaction.
  const BILL = ['admin', 'manager', 'purchasing', 'accounts'], OVERRIDE = ['admin', 'manager', 'accounts'];
  async function billCreate(ctx, b) {
    const user = ctx.user; need(user, BILL, 'enter vendor bills');
    return wrap(() => tx(async (db) => {
      const row = await load(db, user, text(b.poId, 120), true), o = row.data;
      const vref = text(b.vref, 80); if (!vref) throw E('ERP_BAD_INPUT', "Enter the vendor's invoice number", 422);
      if (!['confirmed', 'partial', 'received'].includes(o.status)) throw E('PRO_PO_STATE', `Order ${o.no} is ${o.status}; nothing can be billed yet`, 409);
      const dupe = (await q(`select data->>'no' as no from records where coll = 'bills' and company_id = $1 and data->>'vendorId' = $2 and lower(coalesce(data->>'vref','')) = lower($3) limit 1`, [user.company, o.vendorId, vref], db)).rows[0];
      if (dupe) throw E('PRO_DUP_INVOICE', `This vendor invoice number was already entered (${dupe.no})`, 409);
      const set = (await q(`select data from records where coll = '_settings' and id = 'main'`, [], db)).rows[0];
      const tol = Math.max(0, num(set && set.data.matchTol) || (set && set.data.matchTol === 0 ? 0 : 2)), taxRate = Number(set && set.data.taxRate) || 0;
      if (!Array.isArray(b.lines) || !b.lines.length) throw E('ERP_BAD_INPUT', 'Enter a quantity to bill', 422);
      const rows = [], flag = []; let net = 0, grni = 0, vat = 0; const seen = new Set();
      for (const x of b.lines) {
        const i = Number(x.i); const l = o.lines[i]; if (!Number.isInteger(i) || !l) throw E('ERP_BAD_INPUT', `The order has no line ${x.i}`, 422);
        if (seen.has(i)) throw E('ERP_BAD_INPUT', `Line ${i} appears twice`, 422); seen.add(i);
        const qty = num(x.q), price = num(x.price); const prod = (await q(`select data from records where coll = 'products' and id = $1`, [l.p], db)).rows[0]; const name = prod ? prod.data.name : l.p;
        if (!(qty >= 0)) throw E('ERP_BAD_INPUT', `${name}: quantity cannot be negative`, 422); if (qty === 0) continue;
        const open = r3((l.rec || 0) - (l.billed || 0));
        if (qty > open + 1e-9) throw E('PRO_OVER_BILL', `${name}: you can only bill what was received (${open} left to bill)`, 422);
        if (!(price >= 0)) throw E('ERP_BAD_INPUT', `Enter a price for ${name}`, 422);
        const po = lineCost(l), pct = po > 0 ? Math.abs(price - po) / po * 100 : (price > 0 ? 100 : 0);
        if (pct > tol + 1e-9) flag.push(`${name}: billed ${r2(price)}, ordered ${r2(po)}`);
        const tr = prod && prod.data.tax != null ? Number(prod.data.tax) : taxRate;
        rows.push({ i, p: l.p, q: r3(qty), price: r2(price), poPrice: r2(po), tr }); net += qty * price; grni += qty * po; vat += qty * price * tr / 100;
      }
      if (!rows.length) throw E('ERP_BAD_INPUT', 'Enter a quantity to bill', 422);
      let apprBy = '';
      if (flag.length) {
        if (!OVERRIDE.includes(user.role)) throw E('PRO_PRICE_VARIANCE', `Price differs from the purchase order by more than ${tol}%. A manager or accountant must enter or approve this bill.\n${flag.join('\n')}`, 409);
        if (text(b.override_reason, 300).length < 3) throw E('PRO_OVERRIDE_REASON', `Price differs from the order by more than ${tol}%: give a reason to approve it.\n${flag.join('\n')}`, 409);
        apprBy = user.name || user.id;
      }
      net = r2(net); grni = r2(grni); const variance = r2(net - grni), tax = r2(vat), total = r2(net + tax);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : new Date().toISOString().slice(0, 10);
      const jr = await ledger.post(ctx, db, { branch: o.branchId, date, ref: 'Bill for ' + o.no, memo: 'Vendor bill ' + vref, lines: [{ acc: '2110', dr: grni }, { acc: '5200', dr: Math.max(variance, 0), cr: Math.max(-variance, 0) }, { acc: '1300', dr: tax }, { acc: '2100', cr: total }] });
      const bn = (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, o.branchId, 'BILL', '', 'BILL-' + (text((await q(`select data from records where coll = 'branches' and id = $1`, [o.branchId], db)).rows[0]?.data.code, 10) || o.branchId) + '-S', 4], db)).rows[0].n;
      const id = 'BL' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), stamp = Date.now();
      const bill = { id, no: bn, branchId: o.branchId, poId: o.id, vendorId: o.vendorId, date, t: stamp, net, tax, total, vref, lines: rows, rows, variance, match: flag.length ? 'override' : 'matched', apprBy, overrideReason: flag.length ? text(b.override_reason, 300) : '', journal: jr ? jr.no : '', u: stamp };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('bills',$1,$2,$3,$4,$5)`, [id, JSON.stringify(bill), stamp, o.branchId, user.company], db);
      for (const r of rows) o.lines[r.i].billed = r3((o.lines[r.i].billed || 0) + r.q);
      const st = Math.max(stampNow(), Number(row.u) + 1); o.u = st; await save(db, o.id, o, st);
      await audit(ctx, { module: 'procurement', entity: 'bill', record: id, action: 'create', after: { no: bn, po: o.no, vref, net, tax, total, variance, match: bill.match }, reason: bill.overrideReason || null, branch: o.branchId }, db);
      return { bill, journal: jr };
    }));
  }
  async function billList(user, p) {
    need(user, VIEW, 'see vendor bills'); const w = [`coll = 'bills'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`data->>'branchId' = $${a.length}`); }
    for (const [k, f] of [['po', 'poId'], ['vendor', 'vendorId']]) if (p[k]) { a.push(text(p[k], 120)); w.push(`data->>'${f}' = $${a.length}`); }
    const lim = Math.min(Math.max(parseInt(p.limit, 10) || 50, 1), 200); a.push(lim);
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by (data->>'t')::bigint desc limit $${a.length}`, a)).rows.map((r) => r.data) };
  }

  // return to vendor: stock out through the one ledger, GRNI / payable / VAT reversed, optional cash refund. All in one transaction.
  const RET = ['admin', 'manager', 'purchasing', 'accounts'], METHODS = ['credit', '1000', '1010'];
  async function vendorReturn(ctx, b) {
    const user = ctx.user; need(user, RET, 'return goods to vendors');
    return wrap(() => tx(async (db) => {
      const row = await load(db, user, text(b.poId, 120), true), o = row.data; const loc = text(b.loc, 120), reason = text(b.reason, 200), method = text(b.method, 20) || 'credit';
      if (!METHODS.includes(method)) throw E('ERP_BAD_INPUT', 'Settlement must be credit, 1000 (cash) or 1010 (bank)', 422);
      if (!reason) throw E('ERP_BAD_INPUT', 'Choose a reason', 422);
      const lc_ = (await q(`select data from records where coll = 'locations' and id = $1 and company_id = $2`, [loc, user.company], db)).rows[0];
      if (!lc_ || lc_.data.branchId !== o.branchId) throw E('PRO_BAD_LOCATION', 'Take the stock from a location in the branch that received it', 422);
      if (!Array.isArray(b.lines) || !b.lines.length) throw E('ERP_BAD_INPUT', 'Enter a quantity to return', 422);
      const bills = (await q(`select data from records where coll = 'bills' and company_id = $1 and data->>'poId' = $2 order by (data->>'t')::bigint desc`, [user.company, o.id], db)).rows.map((r) => r.data), bill = bills[0];
      const prodTax = async (p) => { const r = (await q(`select data from records where coll = 'products' and id = $1`, [p], db)).rows[0]; return r && r.data.tax != null ? Number(r.data.tax) : 0; };
      const items = [], seen = new Set(); let unb = 0, bv = 0, vat = 0;
      for (const x of b.lines) {
        const i = Number(x.i), k = num(x.k), l = o.lines[i]; if (!Number.isInteger(i) || !l) throw E('ERP_BAD_INPUT', `The order has no line ${x.i}`, 422);
        if (seen.has(i)) throw E('ERP_BAD_INPUT', `Line ${i} appears twice`, 422); seen.add(i); if (!(k > 0)) continue;
        if (k > (l.rec || 0) + 1e-9) throw E('PRO_OVER_RETURN', 'Cannot return more than was received', 422);
        const c = r2(lineCost(l)), bq = Math.max(0, r3(k - ((l.rec || 0) - (l.billed || 0))));
        let rate = null; for (const bl of bills) { const rw = (bl.rows || []).find((r) => r.i === i); if (rw) { rate = rw.tr / 100; break; } }
        if (rate == null) rate = bill && bill.net ? bill.tax / bill.net : (await prodTax(l.p)) / 100;
        unb += (k - bq) * c; bv += bq * c; vat += bq * c * rate; items.push({ i, p: l.p, q: r3(k), c, bq, lot: text(x.lot, 80) });
      }
      if (!items.length) throw E('ERP_BAD_INPUT', 'Enter a quantity to return', 422);
      unb = r2(unb); bv = r2(bv); const tax = r2(vat), V = r2(unb + bv), total = r2(V + tax);
      const id = 'R' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), stamp = Date.now();
      const code = text((await q(`select data from records where coll = 'branches' and id = $1`, [o.branchId], db)).rows[0]?.data.code, 10) || o.branchId;
      const no = (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, o.branchId, 'RTV', '', `RTV-${code}-S`, 4], db)).rows[0].n;
      let n = 0;
      for (const it of items) {
        const l = o.lines[it.i]; let left = it.q; const parts = [];
        if (it.lot) parts.push({ lot: it.lot, q: left }); else { const a = [...(l.recLots || [])].reverse(); for (const g of a) { if (left <= 0) break; const t = Math.min(g.q, left); if (t > 0) { parts.push({ lot: g.lot || '', q: t }); left = r3(left - t); } } if (left > 0) parts.push({ lot: '', q: left }); }
        for (const pt of parts) await q('select public.wms_post_move($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [`vr:${id}:${n++}`, user.id, user.role, o.branchId, it.p, loc, -r3(pt.q), 'vreturn', no, it.c, pt.lot, false], db);
        let t = it.q; const a = l.recLots || []; for (let g = a.length - 1; g >= 0 && t > 0; g--) { const z = Math.min(a[g].q, t); a[g].q = r3(a[g].q - z); t = r3(t - z); } l.recLots = a.filter((g) => g.q > 0);
        l.rec = r3((l.rec || 0) - it.q); l.billed = r3((l.billed || 0) - it.bq); l.ret = r3((l.ret || 0) + it.q);
      }
      o.status = o.lines.every((l) => l.rec >= l.q) ? 'received' : o.lines.some((l) => l.rec > 0) ? 'partial' : 'confirmed';
      const date = new Date().toISOString().slice(0, 10);
      await ledger.post(ctx, db, { branch: o.branchId, date, ref: no, memo: 'Return to vendor ' + o.no, lines: [{ acc: '1200', cr: V }, { acc: '2110', dr: unb }, { acc: '2100', dr: r2(bv + tax) }, { acc: '1300', cr: tax }] });
      const ret = { id, no, kind: 'vend', branchId: o.branchId, date, t: stamp, srcType: 'po', srcId: o.id, srcNo: o.no, partnerId: o.vendorId, lines: items.map(({ i, p, q: qq, c, bq }) => ({ i, p, q: qq, c, bq })), net: V, tax, total, reason, method, by: user.id, byName: user.name || '', apprBy: '', docKind: bv > 0 && bill ? 'bill' : '', docId: bv > 0 && bill ? bill.id : '', credit: bv > 0 && bill ? r2(bv + tax) : 0, u: stamp };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('returns',$1,$2,$3,$4,$5)`, [id, JSON.stringify(ret), stamp, o.branchId, user.company], db);
      let refund = 0;
      if (method !== 'credit' && bill) {
        const cr = Number((await q(`select coalesce(sum((data->>'credit')::numeric),0) as s from records where coll = 'returns' and company_id = $1 and data->>'docKind' = 'bill' and data->>'docId' = $2`, [user.company, bill.id], db)).rows[0].s);
        const pd = Number((await q(`select coalesce(sum((data->>'amt')::numeric),0) as s from records where coll = 'payments' and company_id = $1 and data->>'kind' = 'bill' and data->>'doc' = $2`, [user.company, bill.id], db)).rows[0].s);
        const due = r2(bill.total - cr - pd);
        if (due < 0) {
          refund = -due; const py = 'PY' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
          await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('payments',$1,$2,$3,$4,$5)`, [py, JSON.stringify({ id: py, kind: 'bill', doc: bill.id, amt: -refund, acc: method, date, t: stamp, branchId: o.branchId, by: user.id, u: stamp }), stamp, o.branchId, user.company], db);
          await ledger.post(ctx, db, { branch: o.branchId, date, ref: 'Vendor refund ' + bill.no, memo: 'Refund received', lines: [{ acc: method, dr: refund }, { acc: '2100', cr: refund }] });
        }
      }
      const st = Math.max(stampNow(), Number(row.u) + 1); o.u = st; await save(db, o.id, o, st);
      await audit(ctx, { module: 'procurement', entity: 'vendor_return', record: id, action: 'create', after: { no, po: o.no, total, method, refund }, reason, branch: o.branchId }, db);
      return { return: ret, refund };
    }));
  }
  async function returnList(user, p) {
    need(user, VIEW, 'see vendor returns'); const w = [`coll = 'returns'`, 'company_id = $1', `data->>'kind' = 'vend'`], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`data->>'branchId' = $${a.length}`); }
    if (p.po) { a.push(text(p.po, 120)); w.push(`data->>'srcId' = $${a.length}`); }
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by (data->>'t')::bigint desc limit 200`, a)).rows.map((r) => r.data) };
  }
  async function requestList(user, p) {
    need(user, VIEW, 'see purchase requests'); const w = [`coll = 'preqs'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`data->>'branchId' = $${a.length}`); }
    if (p.status) { a.push(text(p.status, 30)); w.push(`data->>'status' = $${a.length}`); }
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by (data->>'t')::bigint desc limit 200`, a)).rows.map((r) => r.data) };
  }
  return { createIn, vendorReturn, returnList, requestList, billCreate, billList, create, update, submit, settle, cancel, close, get, list, priceSave, priceList, priceBest, requestDecide, requestToOrders };
}
