// Sales service (module 5, slice 1): quotations, delivery orders, delivery with invoice and journals, price rules, customer statements, sales report.
// Records stay in the shapes the app and the WMS already use: quotes, dos (delivery orders, picked and loaded by the WMS), invoices, payments, prules.
// What moves to the server: numbering, prices (never taken from the browser), discount limits, tax, credit limit, approval for large quotes,
// and the delivery step (stock out of the dispatch bin, invoice, journals) in one transaction.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const EDIT = ['admin', 'manager', 'sales'];
const VIEW = ['admin', 'manager', 'sales', 'accounts', 'warehouse'];
const BOSS = ['admin', 'manager'];
const MAX_DISC = { admin: 100, manager: 100, sales: 10 };
const day = () => new Date().toISOString().slice(0, 10);

export function makeSales(pool, audit, approvals, ledger) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw fromDb(e); } };
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const branchOf = (user, b) => {
    const want = text(b, 60);
    if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; }
    if (!want) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); return want;
  };
  const seeBranch = (user, b) => !(user.branch && user.branch !== 'ALL' && b !== user.branch);
  const stampNow = () => Date.now();
  const rid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const codeOf = async (db, user, branch) => text((await q(`select data from records where coll = 'branches' and id = $1`, [branch], db)).rows[0]?.data.code, 10) || branch;
  const numberFor = async (db, user, branch, key) => (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, key, '', `${key}-${await codeOf(db, user, branch)}-S`, 4], db)).rows[0].n;
  const settings = async (db, user) => (await q(`select data from records where coll = '_settings' and company_id = $1 limit 1`, [user.company], db)).rows[0]?.data || {};

  async function customerOk(db, user, id) {
    const c = (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [id, user.company], db)).rows[0];
    if (!c || c.data.del) throw E('SAL_NO_CUSTOMER', 'That customer does not exist', 422);
    if (c.data.type === 'vendor') throw E('SAL_NOT_CUSTOMER', `${c.data.name} is a vendor, not a customer`, 422);
    return c.data;
  }
  const ruleLive = (r, d) => r.on !== false && !(r.from && r.from > d) && !(r.to && r.to < d);
  const ruleHit = (r, p, units, cu, d) => ruleLive(r, d) && units >= (Number(r.minQ) || 0) && !(r.cust && r.cust !== cu) && (r.scope === 'prod' ? r.key === p.id : r.scope === 'cat' ? (r.key || '') === (p.category || '') : true);
  const ruleUnit = (r, base) => { const v = Number(r.val) || 0; return Math.max(0, r.kind === 'fixed' ? v : r2(base * (1 - v / 100))); };
  // the price list the server uses: product price, lowest live price rule for this customer and quantity
  async function priceOf(db, user, cust, p, qty, date) {
    const rules = (await q(`select data from records where coll = 'prules' and company_id = $1`, [user.company], db)).rows.map((r) => r.data);
    let best = Number(p.price) || 0, hit = null;
    for (const r of rules) { if (!ruleHit(r, p, qty, cust || '', date)) continue; const u = ruleUnit(r, Number(p.price) || 0); if (u < best) { best = u; hit = r.id || null; } }
    return { price: r2(best), rule: hit };
  }
  async function cleanLines(db, user, cust, input, date, opts = {}) {
    if (!Array.isArray(input) || !input.length) throw E('ERP_BAD_INPUT', 'Add at least one line', 422);
    if (input.length > 500) throw E('ERP_BAD_INPUT', 'A document can have at most 500 lines', 422);
    const st = await settings(db, user), limit = MAX_DISC[user.role] ?? 0, out = [], seen = new Set();
    for (const l of input) {
      const pid = text(l.p || l.product, 120); const prod = (await q(`select data from records where coll = 'products' and id = $1 and company_id = $2`, [pid, user.company], db)).rows[0];
      if (!prod || prod.data.del) throw E('SAL_NO_PRODUCT', `Product ${pid || '(none)'} does not exist`, 422);
      const pd = { ...prod.data, id: pid };
      if (pd.archived || pd.hidden) throw E('SAL_ARCHIVED', `${pd.name} is archived and cannot be sold`, 422);
      const qty = num(l.q); if (!(qty > 0 && qty <= 1e9)) throw E('SAL_BAD_QTY', `${pd.name}: quantity must be more than zero`, 422);
      if (seen.has(pid)) throw E('SAL_DUP_LINE', `${pd.name} is on the document twice; combine the lines`, 422); seen.add(pid);
      const d = l.d == null || l.d === '' ? 0 : num(l.d); if (!(d >= 0 && d <= 100)) throw E('ERP_BAD_INPUT', `${pd.name}: discount must be between 0 and 100`, 422);
      if (d > limit) throw E('SAL_DISCOUNT_LIMIT', `${pd.name}: your role may give at most ${limit}% discount; ask a manager`, 403);
      let { price, rule } = await priceOf(db, user, cust, pd, qty, date);
      if (l.price != null && l.price !== '' && Math.abs(num(l.price) - price) > 0.0001) {
        if (!BOSS.includes(user.role)) throw E('SAL_PRICE_LOCKED', `${pd.name}: the price comes from the price list; only a manager can change it`, 403);
        const np = num(l.price); if (!(np >= 0 && np <= 1e12)) throw E('ERP_BAD_INPUT', `${pd.name}: price is not valid`, 422);
        if (!text(l.priceReason, 200)) throw E('SAL_PRICE_REASON', `${pd.name}: give a reason for the changed price`, 422);
        price = r2(np); rule = 'manual';
      }
      const tr = pd.tax != null ? Number(pd.tax) : Number(st.taxRate) || 0;
      out.push({ p: pid, q: r3(qty), price, d, tr, ...(rule ? { rule } : {}), ...(opts.cost ? { cost: Number(pd.cost) || 0 } : {}) });
    }
    return out;
  }
  const totals = (lines, fee = 0) => {
    let net = 0, tax = 0;
    for (const l of lines) { const n = l.q * l.price * (1 - (l.d || 0) / 100); net += n; tax += n * (l.tr || 0) / 100; }
    net = r2(net); tax = r2(tax); fee = r2(fee || 0); return { net, tax, fee, total: r2(net + tax + fee) };
  };
  const dueOf = async (db, user, inv) => {
    const paid = (await q(`select coalesce(sum((data->>'amt')::numeric),0) s from records where coll = 'payments' and company_id = $1 and data->>'kind' = 'inv' and data->>'doc' = $2`, [user.company, inv.id], db)).rows[0].s;
    return r2((Number(inv.total) || 0) - Number(paid));
  };
  const owedBy = async (db, user, cust) => {
    const invs = (await q(`select id, data from records where coll = 'invoices' and company_id = $1 and data->>'custId' = $2`, [user.company, cust], db)).rows; let t = 0;
    for (const i of invs) t += Math.max(0, await dueOf(db, user, { ...i.data, id: i.id }));
    return r2(t);
  };

  /* ---------- quotations ---------- */
  const qLoad = async (db, user, id, lock) => {
    const row = (await q(`select id, data, u from records where coll = 'quotes' and id = $1 and company_id = $2 ${lock ? 'for update' : ''}`, [id, user.company], db)).rows[0];
    if (!row || row.data.del || !seeBranch(user, row.data.branchId)) throw E('ERP_NOT_FOUND', 'Quotation not found', 404); return row;
  };
  const qSave = (db, id, data, stamp) => q(`update records set data = $2, u = $3 where coll = 'quotes' and id = $1`, [id, JSON.stringify(data), stamp], db);
  async function quoteCreate(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'make quotations');
    return wrap(() => tx(async (db) => {
      const branch = branchOf(user, b.branch), cust = text(b.custId || b.customer, 120); await customerOk(db, user, cust);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : day();
      const lines = await cleanLines(db, user, cust, b.lines, date);
      const valid = /^\d{4}-\d{2}-\d{2}$/.test(b.valid || '') ? b.valid : new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
      const id = rid('Q'), stamp = stampNow(), no = await numberFor(db, user, branch, 'QUO');
      const data = { id, no, branchId: branch, date, t: stamp, custId: cust, valid, note: text(b.note, 500), lines, status: 'draft', u: stamp, by: user.id, byName: user.name || '' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('quotes',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, branch, user.company], db);
      await audit(ctx, { module: 'sales', entity: 'quote', record: id, action: 'create', after: { no, cust, total: totals(lines).total }, branch }, db);
      return { quote: { ...data, ...totals(lines) } };
    }));
  }
  async function quoteUpdate(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'change quotations');
    return wrap(() => tx(async (db) => {
      const row = await qLoad(db, user, id, true), o = row.data;
      if (o.status !== 'draft') throw E('SAL_QUOTE_STATE', `Quotation ${o.no} is ${o.status}; only a draft can be changed`, 409);
      const cust = b.custId ? text(b.custId, 120) : o.custId; if (cust !== o.custId) await customerOk(db, user, cust);
      const date = o.date;
      if (b.lines) o.lines = await cleanLines(db, user, cust, b.lines, date); o.custId = cust;
      if (/^\d{4}-\d{2}-\d{2}$/.test(b.valid || '')) o.valid = b.valid; if (b.note != null) o.note = text(b.note, 500);
      const stamp = Math.max(stampNow(), Number(row.u) + 1); o.u = stamp; await qSave(db, id, o, stamp);
      await audit(ctx, { module: 'sales', entity: 'quote', record: id, action: 'update', after: { total: totals(o.lines).total }, branch: o.branchId }, db);
      return { quote: { ...o, ...totals(o.lines) } };
    }));
  }
  // draft -> sent, or awaiting while an approval policy for module sales / entity quote asks for it
  async function quoteSend(ctx, id) {
    const user = ctx.user; need(user, EDIT, 'send quotations');
    return wrap(() => tx(async (db) => {
      const row = await qLoad(db, user, id, true), o = row.data;
      if (o.status !== 'draft') throw E('SAL_QUOTE_STATE', `Quotation ${o.no} is ${o.status}; only a draft can be sent`, 409);
      const t = totals(o.lines), ap = await approvals.submit(ctx, { module: 'sales', entity: 'quote', record: id, amount: t.total, branch: o.branchId, payload: { no: o.no, customer: o.custId, total: t.total }, reason: `Quotation ${o.no}` }, db);
      const stamp = Math.max(stampNow(), Number(row.u) + 1);
      if (ap.required) { o.status = 'awaiting'; o.x = { ...(o.x || {}), approval: ap.request.id }; } else o.status = 'sent';
      o.u = stamp; await qSave(db, id, o, stamp);
      await audit(ctx, { module: 'sales', entity: 'quote', record: id, action: ap.required ? 'submit' : 'send', after: { status: o.status, total: t.total }, branch: o.branchId }, db);
      return { quote: { ...o, ...t }, approval: ap.required ? { required: true, request: ap.request.id } : { required: false } };
    }));
  }
  async function quoteSettle(ctx, id) {
    const user = ctx.user; need(user, EDIT, 'send quotations');
    return wrap(() => tx(async (db) => {
      const row = await qLoad(db, user, id, true), o = row.data;
      if (o.status !== 'awaiting') throw E('SAL_QUOTE_STATE', `Quotation ${o.no} is ${o.status}, not waiting for approval`, 409);
      const r = (await q('select status from erp_approval_request where id = $1', [o.x && o.x.approval], db)).rows[0];
      if (!r) throw E('SAL_NO_APPROVAL', 'The approval request is missing', 409); if (r.status === 'pending') throw E('SAL_NOT_APPROVED', 'Still waiting for approval', 409);
      o.status = r.status === 'approved' ? 'sent' : 'draft'; const stamp = Math.max(stampNow(), Number(row.u) + 1); o.u = stamp; await qSave(db, id, o, stamp);
      await audit(ctx, { module: 'sales', entity: 'quote', record: id, action: 'settle', after: { status: o.status, approval: r.status }, branch: o.branchId }, db);
      return { quote: { ...o, ...totals(o.lines) } };
    }));
  }
  async function quoteDecide(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'record the customer answer');
    return wrap(() => tx(async (db) => {
      const row = await qLoad(db, user, id, true), o = row.data, d = text(b && b.decision, 12);
      if (!['accept', 'reject'].includes(d)) throw E('ERP_BAD_INPUT', 'Decision must be accept or reject', 422);
      if (o.status !== 'sent') throw E('SAL_QUOTE_STATE', `Quotation ${o.no} is ${o.status}; only a sent quotation can be answered`, 409);
      if (d === 'accept' && o.valid < day()) throw E('SAL_QUOTE_EXPIRED', `Quotation ${o.no} expired on ${o.valid}`, 409);
      o.status = d === 'accept' ? 'accepted' : 'rejected'; if (b.reason) o.note = (o.note ? o.note + ' | ' : '') + text(b.reason, 200);
      const stamp = Math.max(stampNow(), Number(row.u) + 1); o.u = stamp; await qSave(db, id, o, stamp);
      await audit(ctx, { module: 'sales', entity: 'quote', record: id, action: d, after: { status: o.status }, branch: o.branchId }, db);
      return { quote: { ...o, ...totals(o.lines) } };
    }));
  }
  // accepted (or sent) quotation -> draft delivery order, prices re-read from the server price list on the day of conversion
  async function quoteConvert(ctx, id) {
    const user = ctx.user; need(user, EDIT, 'convert quotations');
    return wrap(() => tx(async (db) => {
      const row = await qLoad(db, user, id, true), o = row.data;
      if (!['accepted', 'sent'].includes(o.status)) throw E('SAL_QUOTE_STATE', `Quotation ${o.no} is ${o.status}; send and accept it first`, 409);
      if (o.valid < day()) throw E('SAL_QUOTE_EXPIRED', `Quotation ${o.no} expired on ${o.valid}`, 409);
      const stamp = stampNow(), did = rid('DO'), no = await numberFor(db, user, o.branchId, 'DO');
      const lines = o.lines.map((l) => ({ p: l.p, q: l.q, price: l.price, d: l.d || 0, tr: l.tr, ...(l.rule ? { rule: l.rule } : {}) }));
      const d = { id: did, no, branchId: o.branchId, date: day(), t: stamp, custId: o.custId, x: {}, lines, picks: [], status: 'draft', u: stamp, by: user.id, byName: user.name || '', quoteId: id, quoteNo: o.no };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('dos',$1,$2,$3,$4,$5)`, [did, JSON.stringify(d), stamp, o.branchId, user.company], db);
      o.status = 'converted'; o.doId = did; o.doNo = no; const s2 = Math.max(stamp + 1, Number(row.u) + 1); o.u = s2; await qSave(db, id, o, s2);
      await audit(ctx, { module: 'sales', entity: 'quote', record: id, action: 'convert', after: { order: no }, branch: o.branchId }, db);
      return { quote: { ...o, ...totals(o.lines) }, order: { ...d, ...totals(lines) } };
    }));
  }
  async function quoteList(user, p = {}) {
    need(user, VIEW, 'see quotations');
    const { rows } = await q(`select data from records where coll = 'quotes' and company_id = $1 and not coalesce((data->>'del')::boolean,false) and ($2::text is null or data->>'status' = $2) and ($3::text is null or data->>'branchId' = $3) order by (data->>'t')::bigint desc limit 300`, [user.company, p.status || null, user.branch && user.branch !== 'ALL' ? user.branch : (p.branch || null)]);
    return { rows: rows.map((r) => ({ ...r.data, ...totals(r.data.lines || []) })) };
  }
  async function quoteGet(user, id) { need(user, VIEW, 'see quotations'); const r = await qLoad(pool, user, id); return { quote: { ...r.data, ...totals(r.data.lines) } }; }

  /* ---------- delivery orders ---------- */
  const dLoad = async (db, user, id, lock) => {
    const row = (await q(`select id, data, u from records where coll = 'dos' and id = $1 and company_id = $2 ${lock ? 'for update' : ''}`, [id, user.company], db)).rows[0];
    if (!row || row.data.del || !seeBranch(user, row.data.branchId)) throw E('ERP_NOT_FOUND', 'Delivery order not found', 404); return row;
  };
  const dSave = (db, id, data, stamp) => q(`update records set data = $2, u = $3 where coll = 'dos' and id = $1`, [id, JSON.stringify(data), stamp], db);
  async function orderCreate(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'make delivery orders');
    return wrap(() => tx(async (db) => {
      const branch = branchOf(user, b.branch), cust = text(b.custId || b.customer, 120); await customerOk(db, user, cust);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : day();
      const lines = await cleanLines(db, user, cust, b.lines, date);
      const id = rid('DO'), stamp = stampNow(), no = await numberFor(db, user, branch, 'DO'), fee = Math.max(0, r2(num(b.fee) || 0));
      const data = { id, no, branchId: branch, date, t: stamp, custId: cust, x: {}, lines, picks: [], status: 'draft', u: stamp, by: user.id, byName: user.name || '', extRef: text(b.extRef, 80), note: text(b.note, 500), ...(fee ? { webFee: fee } : {}) };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('dos',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, branch, user.company], db);
      await audit(ctx, { module: 'sales', entity: 'do', record: id, action: 'create', after: { no, cust, total: totals(lines, fee).total }, branch }, db);
      return { order: { ...data, ...totals(lines, fee) } };
    }));
  }
  async function orderUpdate(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'change delivery orders');
    return wrap(() => tx(async (db) => {
      const row = await dLoad(db, user, id, true), o = row.data;
      if (o.status !== 'draft') throw E('SAL_DO_STATE', `Order ${o.no} is ${o.status}; only a draft can be changed`, 409);
      if ((o.picks || []).length) throw E('SAL_DO_PICKED', `Order ${o.no} already has stock reserved; release it in the warehouse first`, 409);
      const cust = b.custId ? text(b.custId, 120) : o.custId; if (cust !== o.custId) await customerOk(db, user, cust);
      if (b.lines) o.lines = await cleanLines(db, user, cust, b.lines, o.date); o.custId = cust;
      if (b.note != null) o.note = text(b.note, 500); if (b.fee != null) { const f = Math.max(0, r2(num(b.fee) || 0)); if (f) o.webFee = f; else delete o.webFee; }
      const stamp = Math.max(stampNow(), Number(row.u) + 1); o.u = stamp; await dSave(db, id, o, stamp);
      await audit(ctx, { module: 'sales', entity: 'do', record: id, action: 'update', after: { total: totals(o.lines, o.webFee).total }, branch: o.branchId }, db);
      return { order: { ...o, ...totals(o.lines, o.webFee) } };
    }));
  }
  async function orderCancel(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'cancel delivery orders');
    return wrap(() => tx(async (db) => {
      const row = await dLoad(db, user, id, true), o = row.data;
      if (!['draft', 'picked'].includes(o.status)) throw E('SAL_DO_STATE', `Order ${o.no} is ${o.status} and cannot be cancelled here`, 409);
      if ((o.picks || []).length) throw E('SAL_DO_PICKED', `Order ${o.no} has stock reserved; release it in the warehouse first`, 409);
      o.status = 'cancelled'; o.cancelNote = text(b && b.reason, 300); const stamp = Math.max(stampNow(), Number(row.u) + 1); o.u = stamp; await dSave(db, id, o, stamp);
      await audit(ctx, { module: 'sales', entity: 'do', record: id, action: 'cancel', after: { reason: o.cancelNote }, branch: o.branchId }, db);
      return { order: { ...o, ...totals(o.lines, o.webFee) } };
    }));
  }
  // loaded -> delivered: stock leaves the dispatch bin, the invoice is numbered, journals are posted, all in one transaction
  async function orderDeliver(ctx, id) {
    const user = ctx.user; need(user, EDIT, 'deliver orders');
    return wrap(() => tx(async (db) => {
      const row = await dLoad(db, user, id, true), o = row.data;
      if (o.status === 'delivered') throw E('SAL_DO_STATE', `Order ${o.no} is already delivered (invoice ${o.invoiceNo || ''})`, 409);
      if (o.status !== 'loaded') throw E('SAL_DO_STATE', `Order ${o.no} is ${o.status}; pick and load it in the warehouse first`, 409);
      const picks = o.picks || []; if (!picks.length) throw E('SAL_NO_PICKS', `Order ${o.no} has nothing picked`, 409);
      const dis = (await q(`select id from records where coll = 'locations' and company_id = $1 and data->>'branchId' = $2 and data->>'type' = 'dispatch' and not coalesce((data->>'del')::boolean,false) limit 1`, [user.company, o.branchId], db)).rows[0];
      if (!dis) throw E('SAL_NO_DISPATCH', 'This branch has no dispatch location', 409);
      await customerOk(db, user, o.custId);
      const prods = {}; for (const l of o.lines) { const p = (await q(`select data from records where coll = 'products' and id = $1`, [l.p], db)).rows[0]; prods[l.p] = p ? p.data : {}; }
      const lines = o.lines.map((l) => ({ ...l, cost: Number(prods[l.p].cost) || 0 }));
      for (const l of lines) { const got = picks.filter((x) => x.p === l.p).reduce((a, x) => a + Number(x.q), 0); if (Math.abs(got - l.q) > 1e-6) throw E('SAL_PICK_MISMATCH', `${prods[l.p].name || l.p}: ${got} picked but ${l.q} ordered`, 409); }
      const t = totals(lines, o.webFee), cogs = r2(lines.reduce((a, l) => a + l.q * l.cost, 0));
      const cp = await customerOk(db, user, o.custId);
      if (Number(cp.limit) > 0) { const owed = await owedBy(db, user, o.custId); if (r2(owed + t.total) > Number(cp.limit) + 0.001) throw E('SAL_CREDIT_LIMIT', `${cp.name} would owe ${r2(owed + t.total)}, above the credit limit of ${cp.limit}`, 409); }
      const iid = rid('IN'), stamp = stampNow(), ino = await numberFor(db, user, o.branchId, 'INV'); let n = 0;
      for (const x of picks) await q('select public.wms_post_move($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [`dl:${id}:${n++}`, user.id, user.role, o.branchId, x.p, dis.id, -r3(x.q), 'delivery', o.no, Number(prods[x.p].cost) || 0, x.lot || '', false], db);
      const jr = await ledger.post(ctx, db, { branch: o.branchId, date: day(), ref: ino, memo: 'Delivery ' + o.no, lines: [{ acc: '1100', dr: t.total }, { acc: '4000', cr: t.net }, { acc: '4030', cr: t.fee }, { acc: '2200', cr: t.tax }, { acc: '5000', dr: cogs }, { acc: '1200', cr: cogs }] });
      const inv = { id: iid, no: ino, branchId: o.branchId, doId: id, custId: o.custId, date: day(), t: stamp, net: t.net, tax: t.tax, total: t.total, fee: t.fee, lines: lines.map((l) => ({ p: l.p, q: l.q, price: l.price, d: l.d || 0, tr: l.tr })), journal: jr && jr.no, u: stamp, by: user.id, source: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('invoices',$1,$2,$3,$4,$5)`, [iid, JSON.stringify(inv), stamp, o.branchId, user.company], db);
      o.lines = lines; o.status = 'delivered'; o.invoiceId = iid; o.invoiceNo = ino; const s2 = Math.max(stamp + 1, Number(row.u) + 1); o.u = s2; await dSave(db, id, o, s2);
      await audit(ctx, { module: 'sales', entity: 'do', record: id, action: 'deliver', after: { invoice: ino, total: t.total, cogs }, branch: o.branchId }, db);
      return { order: { ...o, ...t }, invoice: inv };
    }));
  }
  async function orderList(user, p = {}) {
    need(user, VIEW, 'see delivery orders');
    const { rows } = await q(`select data from records where coll = 'dos' and company_id = $1 and not coalesce((data->>'del')::boolean,false) and ($2::text is null or data->>'status' = $2) and ($3::text is null or data->>'branchId' = $3) order by (data->>'t')::bigint desc limit 300`, [user.company, p.status || null, user.branch && user.branch !== 'ALL' ? user.branch : (p.branch || null)]);
    return { rows: rows.map((r) => ({ ...r.data, ...totals(r.data.lines || [], r.data.webFee) })) };
  }
  async function orderGet(user, id) { need(user, VIEW, 'see delivery orders'); const r = await dLoad(pool, user, id); return { order: { ...r.data, ...totals(r.data.lines, r.data.webFee) } }; }

  /* ---------- invoices, statements, price rules, report ---------- */
  async function invoiceList(user, p = {}) {
    need(user, VIEW, 'see invoices');
    const { rows } = await q(`select id, data from records where coll = 'invoices' and company_id = $1 and not coalesce((data->>'del')::boolean,false) and ($2::text is null or data->>'custId' = $2) and ($3::text is null or data->>'branchId' = $3) order by (data->>'t')::bigint desc limit 300`, [user.company, p.customer || null, user.branch && user.branch !== 'ALL' ? user.branch : (p.branch || null)]);
    const out = []; for (const r of rows) { const inv = { ...r.data, id: r.id }; const due = await dueOf(pool, user, inv); out.push({ ...inv, due, status: due <= 0.004 ? 'paid' : due < inv.total - 0.004 ? 'part paid' : 'unpaid' }); }
    return { rows: p.open ? out.filter((i) => i.due > 0.004) : out };
  }
  async function statement(user, cust) {
    need(user, VIEW, 'see statements'); const c = await customerOk(pool, user, text(cust, 120));
    const inv = (await invoiceList(user, { customer: cust })).rows, pays = (await q(`select data from records where coll = 'payments' and company_id = $1 and data->>'kind' = 'inv'`, [user.company])).rows.map((r) => r.data).filter((p) => inv.some((i) => i.id === p.doc));
    const owed = r2(inv.reduce((a, i) => a + Math.max(0, i.due), 0));
    return { customer: { id: cust, name: c.name, limit: Number(c.limit) || 0 }, invoices: inv, payments: pays, owed, available: Number(c.limit) > 0 ? r2(Number(c.limit) - owed) : null };
  }
  async function ruleList(user) { need(user, VIEW, 'see price rules'); return { rows: (await q(`select data, id from records where coll = 'prules' and company_id = $1 order by id`, [user.company])).rows.map((r) => ({ ...r.data, id: r.id })) }; }
  async function ruleSave(ctx, b) {
    const user = ctx.user; need(user, BOSS, 'change price rules');
    return wrap(() => tx(async (db) => {
      const scope = text(b.scope, 8); if (!['all', 'cat', 'prod'].includes(scope)) throw E('ERP_BAD_INPUT', 'Scope must be all, cat or prod', 422);
      const kind = text(b.kind, 8); if (!['pct', 'fixed'].includes(kind)) throw E('ERP_BAD_INPUT', 'Kind must be pct or fixed', 422);
      const val = num(b.val); if (!(val >= 0) || (kind === 'pct' && val > 100)) throw E('ERP_BAD_INPUT', 'Value is not valid', 422);
      if (scope === 'prod') { const p = (await q(`select 1 from records where coll = 'products' and id = $1 and company_id = $2`, [text(b.key, 120), user.company], db)).rows[0]; if (!p) throw E('SAL_NO_PRODUCT', 'That product does not exist', 422); }
      const id = text(b.id, 60) || rid('PR'), stamp = stampNow();
      const data = { id, name: text(b.name, 80), scope, key: text(b.key, 120), minQ: Math.max(1, num(b.minQ) || 1), kind, val, cust: text(b.cust, 120), from: text(b.from, 10), to: text(b.to, 10), on: b.on !== false, u: stamp };
      if (b.id) { const r = await q(`update records set data = $2, u = $3 where coll = 'prules' and id = $1 and company_id = $4`, [id, JSON.stringify(data), stamp, user.company], db); if (!r.rowCount) throw E('ERP_NOT_FOUND', 'Price rule not found', 404); }
      else await q(`insert into records(coll,id,data,u,company_id) values ('prules',$1,$2,$3,$4)`, [id, JSON.stringify(data), stamp, user.company], db);
      await audit(ctx, { module: 'sales', entity: 'price_rule', record: id, action: b.id ? 'update' : 'create', after: data }, db);
      return { rule: data };
    }));
  }
  async function pricePreview(user, p) {
    need(user, VIEW, 'see prices'); const pid = text(p.product, 120), prod = (await q(`select data from records where coll = 'products' and id = $1 and company_id = $2`, [pid, user.company])).rows[0];
    if (!prod) throw E('SAL_NO_PRODUCT', 'That product does not exist', 422);
    const qty = num(p.qty) > 0 ? num(p.qty) : 1, r = await priceOf(pool, user, text(p.customer, 120), { ...prod.data, id: pid }, qty, day());
    return { product: pid, qty, ...r, base: Number(prod.data.price) || 0 };
  }
  async function report(user, p = {}) {
    need(user, ['admin', 'manager', 'accounts', 'sales'], 'see the sales report');
    const from = /^\d{4}-\d{2}-\d{2}$/.test(p.from || '') ? p.from : day().slice(0, 8) + '01', to = /^\d{4}-\d{2}-\d{2}$/.test(p.to || '') ? p.to : day();
    const br = user.branch && user.branch !== 'ALL' ? user.branch : (p.branch || null);
    const inv = (await q(`select data from records where coll = 'invoices' and company_id = $1 and data->>'date' between $2 and $3 and ($4::text is null or data->>'branchId' = $4)`, [user.company, from, to, br])).rows.map((r) => r.data);
    const pos = (await q(`select data from records where coll = 'sales' and company_id = $1 and data->>'date' between $2 and $3 and ($4::text is null or data->>'branchId' = $4)`, [user.company, from, to, br])).rows.map((r) => r.data);
    const by = (list, key, val) => { const m = new Map(); for (const x of list) { const k = key(x); m.set(k, r2((m.get(k) || 0) + val(x))); } return [...m].map(([k, v]) => ({ key: k, amount: v })).sort((a, b) => b.amount - a.amount).slice(0, 10); };
    const prodAmt = new Map(); for (const i of inv) for (const l of i.lines || []) prodAmt.set(l.p, r2((prodAmt.get(l.p) || 0) + l.q * l.price * (1 - (l.d || 0) / 100)));
    return { from, to, invoices: { count: inv.length, net: r2(inv.reduce((a, i) => a + (i.net || 0), 0)), tax: r2(inv.reduce((a, i) => a + (i.tax || 0), 0)), total: r2(inv.reduce((a, i) => a + (i.total || 0), 0)) },
      pos: { count: pos.length, total: r2(pos.reduce((a, s) => a + (s.total || 0), 0)) }, topCustomers: by(inv, (i) => i.custId, (i) => i.total || 0), topProducts: [...prodAmt].map(([k, v]) => ({ key: k, amount: v })).sort((a, b) => b.amount - a.amount).slice(0, 10) };
  }
  return { quoteCreate, quoteUpdate, quoteSend, quoteSettle, quoteDecide, quoteConvert, quoteList, quoteGet, orderCreate, orderUpdate, orderCancel, orderDeliver, orderList, orderGet, invoiceList, statement, ruleList, ruleSave, pricePreview, salesReport: report };
}
