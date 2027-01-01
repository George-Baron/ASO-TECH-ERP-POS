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
      if (pd.archived || pd.hidden || ['inactive', 'archived'].includes(pd.status)) throw E('SAL_ARCHIVED', `${pd.name} is archived and cannot be sold`, 422);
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
      if (Number(pd.minSell) > 0 && price * (1 - (d || 0) / 100) < Number(pd.minSell) - 0.0001 && user.role !== 'admin') throw E('SAL_BELOW_MIN', `${pd.name}: this is below the lowest allowed selling price (${pd.minSell}). Only an administrator can sell below it.`, 403);
      const tr = pd.tax != null ? Number(pd.tax) : Number(st.taxRate) || 0;
      out.push({ p: pid, q: r3(qty), price, d, tr, ...(rule ? { rule } : {}), ...(opts.cost ? { cost: Number(pd.cost) || 0 } : {}) });
    }
    return out;
  }
  const totals = (lines, fee = 0) => {
    let net = 0, tax = 0;
    for (const l of lines) { const n = Math.max(0, l.q * l.price * (1 - (l.d || 0) / 100) - (l.cp || 0)); net += n; tax += n * (l.tr || 0) / 100; }
    net = r2(net); tax = r2(tax); fee = r2(fee || 0); return { net, tax, fee, total: r2(net + tax + fee) };
  };
  const vFind = async (db, user, code, kind) => { const c = text(code, 30).toUpperCase(); if (!c) return null; const v = (await q(`select data from records where coll = 'vouchers' and company_id = $1 and data->>'code' = $2 and not coalesce((data->>'del')::boolean,false)`, [user.company, c], db)).rows[0]; return v && (!kind || v.data.kind === kind) ? v.data : null; };
  const vUses = async (db, user, code, skipDo) => {
    const a = (await q(`select count(*) c from records where coll = 'sales' and company_id = $1 and data->>'coupon' = $2 and not coalesce((data->>'couponVoid')::boolean,false) and not coalesce((data->>'del')::boolean,false)`, [user.company, code], db)).rows[0].c;
    const b = (await q(`select count(*) c from records where coll = 'invoices' and company_id = $1 and data->>'coupon' = $2 and not coalesce((data->>'couponVoid')::boolean,false)`, [user.company, code], db)).rows[0].c;
    const c = (await q(`select count(*) c from records where coll = 'dos' and company_id = $1 and data->>'coupon' = $2 and data->>'status' in ('draft','picked','loaded') and id <> $3`, [user.company, code, skipDo || ''])).rows[0].c;
    return Number(a) + Number(b) + Number(c);
  };
  const gUsed = async (db, user, code) => {
    const a = (await q(`select coalesce(sum((g->>'amt')::numeric),0) s from records, jsonb_array_elements(coalesce(data->'gifts','[]'::jsonb)) g where coll in ('sales','invoices') and company_id = $1 and g->>'code' = $2 and not coalesce((data->>'del')::boolean,false)`, [user.company, code], db)).rows[0].s;
    return Number(a);
  };
  const couponWhy = async (db, user, code, base, date, skipDo) => {
    const v = await vFind(db, user, code, 'coupon'); if (!v) return 'No such coupon.'; if (!v.on) return 'This coupon is switched off.';
    if ((v.from && date < v.from) || (v.to && date > v.to)) return 'This coupon is not valid today.';
    if (v.minSpend > 0 && base < v.minSpend) return `Spend at least ${v.minSpend} to use this coupon.`;
    if (v.max > 0 && (await vUses(db, user, v.code, skipDo)) >= v.max) return 'This coupon has been used up.'; return '';
  };
  const couponValue = (v, base) => (v.mode === 'pct' ? r2(base * Math.min(100, v.val) / 100) : Math.min(r2(v.val), r2(base)));
  // spread a coupon over the lines in proportion to their net value, so tax follows the reduced price
  const spreadCoupon = async (db, user, lines, code, date, skipDo) => {
    for (const l of lines) delete l.cp; if (!code) return '';
    const c = text(code, 30).toUpperCase(), base = r2(lines.reduce((a, l) => a + l.q * l.price * (1 - (l.d || 0) / 100), 0));
    const why = await couponWhy(db, user, c, base, date, skipDo); if (why) throw E('SAL_COUPON', why, 422);
    const v = await vFind(db, user, c, 'coupon'), tot = couponValue(v, base); let left = tot;
    lines.forEach((l, i) => { const n = l.q * l.price * (1 - (l.d || 0) / 100), share = i === lines.length - 1 ? left : r2(tot * n / base); l.cp = Math.min(share, r2(n)); left = r2(left - l.cp); });
    return c;
  };
  const dueOf = async (db, user, inv) => {
    const paid = (await q(`select coalesce(sum((data->>'amt')::numeric),0) s from records where coll = 'payments' and company_id = $1 and data->>'kind' = 'inv' and data->>'doc' = $2`, [user.company, inv.id], db)).rows[0].s;
    const cred = (await q(`select coalesce(sum((data->>'credit')::numeric),0) s from records where coll = 'returns' and company_id = $1 and data->>'docKind' = 'inv' and data->>'docId' = $2`, [user.company, inv.id], db)).rows[0].s;
    return r2((Number(inv.total) || 0) - Number(paid) - Number(cred));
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
      const lines = await cleanLines(db, user, cust, b.lines, date); const coupon = await spreadCoupon(db, user, lines, b.coupon, date, '');
      const id = rid('DO'), stamp = stampNow(), no = await numberFor(db, user, branch, 'DO'), fee = Math.max(0, r2(num(b.fee) || 0));
      const data = { id, no, branchId: branch, date, t: stamp, custId: cust, x: {}, lines, picks: [], status: 'draft', u: stamp, by: user.id, byName: user.name || '', extRef: text(b.extRef, 80), note: text(b.note, 500), ...(coupon ? { coupon } : {}), ...(fee ? { webFee: fee } : {}) };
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
      if (b.lines || b.coupon !== undefined) { const c = await spreadCoupon(db, user, o.lines, b.coupon !== undefined ? b.coupon : o.coupon, o.date, id); if (c) o.coupon = c; else delete o.coupon; }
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
  async function orderDeliver(ctx, id, b = {}) {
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
      if (o.coupon) { const w = await couponWhy(db, user, o.coupon, r2(o.lines.reduce((a, l) => a + l.q * l.price * (1 - (l.d || 0) / 100), 0)), day(), id); if (w) throw E('SAL_COUPON', `Coupon ${o.coupon}: ${w}`, 409); }
      const lines = o.lines.map((l) => ({ ...l, cost: Number(prods[l.p].cost) || 0 }));
      for (const l of lines) { const got = picks.filter((x) => x.p === l.p).reduce((a, x) => a + Number(x.q), 0); if (Math.abs(got - l.q) > 1e-6) throw E('SAL_PICK_MISMATCH', `${prods[l.p].name || l.p}: ${got} picked but ${l.q} ordered`, 409); }
      const t = totals(lines, o.webFee), cogs = r2(lines.reduce((a, l) => a + l.q * l.cost, 0));
      const cp = await customerOk(db, user, o.custId);
      if (Number(cp.limit) > 0) { const owed = await owedBy(db, user, o.custId); if (r2(owed + t.total) > Number(cp.limit) + 0.001) throw E('SAL_CREDIT_LIMIT', `${cp.name} would owe ${r2(owed + t.total)}, above the credit limit of ${cp.limit}`, 409); }
      const iid = rid('IN'), stamp = stampNow(), ino = await numberFor(db, user, o.branchId, 'INV'); let n = 0;
      for (const x of picks) await q('select public.wms_post_move($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [`dl:${id}:${n++}`, user.id, user.role, o.branchId, x.p, dis.id, -r3(x.q), 'delivery', o.no, Number(prods[x.p].cost) || 0, x.lot || '', false], db);
      const jr = await ledger.post(ctx, db, { branch: o.branchId, date: day(), ref: ino, memo: 'Delivery ' + o.no, lines: [{ acc: '1100', dr: t.total }, { acc: '4000', cr: t.net }, { acc: '4030', cr: t.fee }, { acc: '2200', cr: t.tax }, { acc: '5000', dr: cogs }, { acc: '1200', cr: cogs }] });
      const gifts = []; let gsum = 0;
      for (const g of Array.isArray(b.gifts) ? b.gifts : []) {
        const code = text(g.code, 30).toUpperCase(), amt = r2(num(g.amt)); if (!(amt > 0)) throw E('ERP_BAD_INPUT', 'Gift card amount must be above zero', 422);
        const v = await vFind(db, user, code, 'gift'); if (!v) throw E('SAL_GIFT', `${code}: no such gift card`, 422); if (!v.on) throw E('SAL_GIFT', `${code}: this gift card is switched off`, 422); if (v.to && day() > v.to) throw E('SAL_GIFT', `${code}: expired on ${v.to}`, 422);
        const used = await gUsed(db, user, code) + gifts.filter((x) => x.code === code).reduce((a, x) => a + x.amt, 0); if (amt > r2((v.amt || 0) - used) + 0.001) throw E('SAL_GIFT', `${code} has only ${r2((v.amt || 0) - used)} left`, 409);
        gifts.push({ code, amt }); gsum = r2(gsum + amt);
      }
      if (gsum > t.total + 0.001) throw E('SAL_GIFT', 'Gift cards cover more than the invoice', 422);
      const inv = { id: iid, no: ino, branchId: o.branchId, doId: id, custId: o.custId, date: day(), t: stamp, net: t.net, tax: t.tax, total: t.total, fee: t.fee, lines: lines.map((l) => ({ p: l.p, q: l.q, price: l.price, d: l.d || 0, tr: l.tr, ...(l.cp ? { cp: l.cp } : {}) })), ...(o.coupon ? { coupon: o.coupon } : {}), ...(gifts.length ? { gifts } : {}), journal: jr && jr.no, u: stamp, by: user.id, source: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('invoices',$1,$2,$3,$4,$5)`, [iid, JSON.stringify(inv), stamp, o.branchId, user.company], db);
      if (gifts.length) {
        await ledger.post(ctx, db, { branch: o.branchId, date: day(), ref: ino, memo: 'Gift card payment ' + o.no, lines: [{ acc: '2300', dr: gsum }, { acc: '1100', cr: gsum }] });
        for (const g of gifts) await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('payments',$1,$2,$3,$4,$5)`, [rid('PY'), JSON.stringify({ kind: 'inv', doc: iid, amt: g.amt, acc: '2300', code: g.code, date: day(), t: stamp, branchId: o.branchId, by: user.id, ref: 'Gift card ' + g.code }), stamp, o.branchId, user.company], db);
      }
      if (o.webPaid) {
        const pa = Math.min(r2(t.total - gsum), o.webAmt > 0 ? r2(o.webAmt) : t.total);
        if (pa > 0) { await ledger.post(ctx, db, { branch: o.branchId, date: day(), ref: ino, memo: 'Card payment (online) ' + (o.webNo || o.no), lines: [{ acc: '1010', dr: pa }, { acc: '1100', cr: pa }] });
          await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('payments',$1,$2,$3,$4,$5)`, [rid('PY'), JSON.stringify({ kind: 'inv', doc: iid, amt: pa, acc: '1010', date: day(), t: stamp, branchId: o.branchId, by: user.id, ref: String(o.webPaid), web: true }), stamp, o.branchId, user.company], db); }
      }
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

  /* ---------- customer returns and credit notes (against an invoice) ---------- */
  const returnedQty = async (db, user, invId) => {
    const m = {};
    for (const r of (await q(`select data from records where coll = 'returns' and company_id = $1 and data->>'docKind' = 'inv' and data->>'docId' = $2 and data->>'kind' = 'cust'`, [user.company, invId], db)).rows) for (const l of r.data.lines || []) m[l.p] = r3((m[l.p] || 0) + Number(l.q));
    try { for (const r of (await q(`select product, sum(qty)::float8 q from wms_credit_note where invoice_id = $1 and status = 'draft' group by product`, [invId], db)).rows) m[r.product] = r3((m[r.product] || 0) + Number(r.q)); } catch { /* warehouse tables not installed */ }
    return m;
  };
  async function returnable(user, invId) {
    need(user, VIEW, 'see returns');
    const row = (await q(`select id, data from records where coll = 'invoices' and id = $1 and company_id = $2`, [text(invId, 120), user.company])).rows[0];
    if (!row || !seeBranch(user, row.data.branchId)) throw E('ERP_NOT_FOUND', 'Invoice not found', 404);
    const done = await returnedQty(pool, user, row.id);
    return { invoice: { id: row.id, no: row.data.no, total: row.data.total }, lines: (row.data.lines || []).map((l) => ({ p: l.p, sold: l.q, returned: done[l.p] || 0, left: r3(l.q - (done[l.p] || 0)) })) };
  }
  async function returnCreate(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'process customer returns');
    return wrap(() => tx(async (db) => {
      const inv = (await q(`select id, data from records where coll = 'invoices' and id = $1 and company_id = $2 for update`, [text(b.invoice, 120), user.company], db)).rows[0];
      if (!inv || inv.data.del || !seeBranch(user, inv.data.branchId)) throw E('ERP_NOT_FOUND', 'Invoice not found', 404);
      const iv = { ...inv.data, id: inv.id };
      const restock = text(b.restock, 10) || 'resale'; if (!['resale', 'inspect', 'damaged'].includes(restock)) throw E('ERP_BAD_INPUT', 'Goods condition must be resale, inspect or damaged', 422);
      const method = text(b.method, 10) || 'credit'; if (!['credit', '1000', '1010'].includes(method)) throw E('ERP_BAD_INPUT', 'Settlement must be credit, 1000 or 1010', 422);
      const reason = text(b.reason, 200); if (!reason) throw E('ERP_BAD_INPUT', 'Give a reason for the return', 422);
      if (!Array.isArray(b.lines) || !b.lines.length) throw E('ERP_BAD_INPUT', 'Choose what is returned', 422);
      const st = await settings(db, user), done = await returnedQty(db, user, iv.id), items = []; const seen = new Set();
      const dorow = iv.doId ? (await q(`select data from records where coll = 'dos' and id = $1`, [iv.doId], db)).rows[0] : null;
      for (const x of b.lines) {
        const pid = text(x.p, 120), il = (iv.lines || []).find((l) => l.p === pid); if (!il) throw E('SAL_NOT_ON_INVOICE', `Product ${pid} is not on invoice ${iv.no}`, 422);
        if (seen.has(pid)) throw E('SAL_DUP_LINE', 'A product is listed twice', 422); seen.add(pid);
        const qty = num(x.q), left = r3(il.q - (done[pid] || 0)); if (!(qty > 0)) throw E('SAL_BAD_QTY', 'Quantity must be more than zero', 422);
        if (qty > left + 1e-9) throw E('SAL_OVER_RETURN', `Only ${left} of ${pid} can still be returned on ${iv.no}`, 409);
        const f = qty / il.q, g = r2(il.q * il.price), net = r2(Math.max(0, g * (1 - (il.d || 0) / 100) - (il.cp || 0)) * f), tax = r2(net * (il.tr || 0) / 100);
        const dl = dorow && (dorow.data.lines || []).find((l) => l.p === pid), pr = (await q(`select data from records where coll = 'products' and id = $1`, [pid], db)).rows[0];
        const unit = dl && dl.cost != null ? Number(dl.cost) : Number(pr && pr.data.cost) || 0;
        items.push({ p: pid, q: r3(qty), net, tax, g: r2(g * f), cost: r2(unit * qty), lot: text(x.lot, 60) });
      }
      const net = r2(items.reduce((a, x) => a + x.net, 0)), tax = r2(items.reduce((a, x) => a + x.tax, 0)), total = r2(net + tax), cost = r2(items.reduce((a, x) => a + x.cost, 0));
      const priorCredit = Number((await q(`select coalesce(sum((data->>'credit')::numeric),0) s from records where coll = 'returns' and company_id = $1 and data->>'docKind' = 'inv' and data->>'docId' = $2`, [user.company, iv.id], db)).rows[0].s);
      if (priorCredit + total > Number(iv.total) + 0.005) throw E('SAL_OVER_CREDIT', `Invoice ${iv.no} is for ${iv.total} and ${r2(priorCredit)} is already credited`, 409);
      if (Number(st.refundAbove) > 0 && total > Number(st.refundAbove) && !BOSS.includes(user.role)) throw E('SAL_REFUND_APPROVAL', `Returns above ${st.refundAbove} need a manager`, 403);
      let rma = null;
      if (st.rmaRequired) { rma = (await q(`select id, data from records where coll = 'rmas' and company_id = $1 and data->>'srcId' = $2 and data->>'status' = 'approved' and (coalesce(data->>'exp','') = '' or data->>'exp' >= $3) limit 1 for update`, [user.company, iv.id, day()], db)).rows[0]; if (!rma) throw E('SAL_RMA', 'This return needs an approved return authorisation (RMA) first', 409); }
      let refund = 0;
      if (method !== 'credit') { const paid = Number((await q(`select coalesce(sum((data->>'amt')::numeric),0) s from records where coll = 'payments' and company_id = $1 and data->>'kind' = 'inv' and data->>'doc' = $2`, [user.company, iv.id], db)).rows[0].s); refund = r2(Math.min(total, Math.max(0, paid - (Number(iv.total) - priorCredit - total)))); if (refund <= 0) throw E('SAL_NO_REFUND', 'Nothing has been paid on this invoice above what is still owed, so there is nothing to refund; use a credit note', 409); }
      const stamp = stampNow(), id = rid('R'), no = await numberFor(db, user, iv.branchId, 'RTN');
      if (restock !== 'damaged') {
        const kind = restock === 'inspect' ? 'quarantine' : 'receiving';
        const loc = (await q(`select id from records where coll = 'locations' and company_id = $1 and data->>'branchId' = $2 and data->>'type' = $3 and not coalesce((data->>'del')::boolean,false) limit 1`, [user.company, iv.branchId, kind], db)).rows[0];
        if (!loc) throw E('SAL_NO_LOCATION', `This branch has no ${kind} location to put the goods back`, 409);
        let n = 0; for (const x of items) await q('select public.wms_post_move($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [`rt:${id}:${n++}`, user.id, user.role, iv.branchId, x.p, loc.id, x.q, 'return', no, x.cost / x.q, x.lot || '', false], db);
      }
      const jl = [{ acc: '4020', dr: net }, { acc: '2200', dr: tax }, { acc: '1100', cr: total }]; if (restock !== 'damaged' && cost > 0) jl.push({ acc: '1200', dr: cost }, { acc: '5000', cr: cost });
      const jr = await ledger.post(ctx, db, { branch: iv.branchId, date: day(), ref: no, memo: 'Credit note ' + iv.no, lines: jl });
      const data = { id, no, kind: 'cust', branchId: iv.branchId, date: day(), t: stamp, srcType: 'inv', srcId: iv.id, srcNo: iv.no, partnerId: iv.custId, lines: items, net, tax, total, reason, restock, method, docKind: 'inv', docId: iv.id, credit: total, by: user.id, byName: user.name || '', apprBy: BOSS.includes(user.role) ? user.name || '' : '', ...(rma ? { rma: rma.data.no } : {}), journal: jr && jr.no, u: stamp, source: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('returns',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, iv.branchId, user.company], db);
      if (refund > 0) {
        await ledger.post(ctx, db, { branch: iv.branchId, date: day(), ref: no, memo: 'Refund for ' + no, lines: [{ acc: '1100', dr: refund }, { acc: method, cr: refund }] });
        await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('payments',$1,$2,$3,$4,$5)`, [rid('PY'), JSON.stringify({ kind: 'inv', doc: iv.id, amt: -refund, acc: method, date: day(), t: stamp, branchId: iv.branchId, by: user.id, ref: 'Refund ' + no, refund: true }), stamp, iv.branchId, user.company], db);
      }
      if (rma) { rma.data.status = 'used'; rma.data.ret = no; await q(`update records set data = $2, u = $3 where coll = 'rmas' and id = $1`, [rma.id, JSON.stringify(rma.data), stamp + 1], db); }
      await audit(ctx, { module: 'sales', entity: 'return', record: id, action: 'create', after: { no, invoice: iv.no, total, restock, method, refund }, branch: iv.branchId }, db);
      return { return: data, refund, due: await dueOf(db, user, iv) };
    }));
  }
  async function returnList(user, p = {}) {
    need(user, VIEW, 'see returns');
    const { rows } = await q(`select data from records where coll = 'returns' and company_id = $1 and data->>'kind' = 'cust' and ($2::text is null or data->>'branchId' = $2) order by (data->>'t')::bigint desc limit 300`, [user.company, user.branch && user.branch !== 'ALL' ? user.branch : (p.branch || null)]);
    return { rows: rows.map((r) => r.data) };
  }

  /* ---------- coupons and gift cards ---------- */
  async function voucherList(user) {
    need(user, VIEW, 'see coupons and gift cards');
    const rows = (await q(`select data from records where coll = 'vouchers' and company_id = $1 and not coalesce((data->>'del')::boolean,false) order by (data->>'t')::bigint desc limit 500`, [user.company])).rows.map((r) => r.data), out = [];
    for (const v of rows) out.push(v.kind === 'gift' ? { ...v, balance: r2((v.amt || 0) - await gUsed(pool, user, v.code)) } : { ...v, uses: await vUses(pool, user, v.code) });
    return { rows: out };
  }
  const newCode = async (db, user, pre) => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; for (let k = 0; k < 20; k++) { let c = pre; for (let i = 0; i < 8; i++) c += A[Math.floor(Math.random() * A.length)]; if (!(await vFind(db, user, c))) return c; } throw E('SAL_CODE', 'Could not make a unique code', 500); };
  async function couponCreate(ctx, b) {
    const user = ctx.user; need(user, BOSS, 'make coupons');
    return wrap(() => tx(async (db) => {
      const code = text(b.code, 20).toUpperCase(); if (!/^[A-Z0-9_-]{3,20}$/.test(code)) throw E('ERP_BAD_INPUT', 'Code: 3 to 20 letters, digits, - or _', 422);
      if (await vFind(db, user, code)) throw E('SAL_CODE_EXISTS', 'That code already exists', 409);
      const mode = text(b.mode, 4); if (!['pct', 'amt'].includes(mode)) throw E('ERP_BAD_INPUT', 'Type must be pct or amt', 422);
      const val = num(b.val); if (!(val > 0) || (mode === 'pct' && val > 100)) throw E('ERP_BAD_INPUT', 'Enter a value above 0 (percent up to 100)', 422);
      const from = text(b.from, 10), to = text(b.to, 10); if (from && to && to < from) throw E('ERP_BAD_INPUT', 'The end date is before the start date', 422);
      const id = rid('VC'), stamp = stampNow(), data = { id, kind: 'coupon', code, mode, val, minSpend: Math.max(0, num(b.minSpend) || 0), max: Math.max(0, Math.round(num(b.max) || 0)), from, to, note: text(b.note, 200), on: true, branchId: '', by: user.id, t: stamp, u: stamp };
      await q(`insert into records(coll,id,data,u,company_id) values ('vouchers',$1,$2,$3,$4)`, [id, JSON.stringify(data), stamp, user.company], db);
      await audit(ctx, { module: 'sales', entity: 'coupon', record: id, action: 'create', after: { code, mode, val } }, db);
      return { voucher: data };
    }));
  }
  // a gift card is prepaid: cash or bank in, liability 2300 until it is spent
  async function giftSell(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'sell gift cards');
    return wrap(() => tx(async (db) => {
      const branch = branchOf(user, b.branch), amt = r2(num(b.amt)); if (!(amt > 0 && amt <= 1e9)) throw E('ERP_BAD_INPUT', 'Enter an amount above 0', 422);
      const pay = text(b.pay, 6) || '1000'; if (!['1000', '1010'].includes(pay)) throw E('ERP_BAD_INPUT', 'Pay by cash (1000) or bank (1010)', 422);
      const to = text(b.to, 10); if (to && to < day()) throw E('ERP_BAD_INPUT', 'The expiry date is in the past', 422);
      const code = await newCode(db, user, 'GC-'), id = rid('VC'), stamp = stampNow(), data = { id, kind: 'gift', code, amt, to, note: text(b.note, 200), on: true, branchId: branch, by: user.id, byName: user.name || '', date: day(), t: stamp, u: stamp };
      await ledger.post(ctx, db, { branch, date: day(), ref: code, memo: 'Gift card sold', lines: [{ acc: pay, dr: amt }, { acc: '2300', cr: amt }] });
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('vouchers',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, branch, user.company], db);
      await audit(ctx, { module: 'sales', entity: 'gift_card', record: id, action: 'sell', after: { code, amt }, branch }, db);
      return { voucher: { ...data, balance: amt } };
    }));
  }
  async function voucherSwitch(ctx, id, b) {
    const user = ctx.user; need(user, BOSS, 'switch coupons and gift cards');
    return wrap(() => tx(async (db) => {
      const row = (await q(`select data, u from records where coll = 'vouchers' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0]; if (!row) throw E('ERP_NOT_FOUND', 'Not found', 404);
      row.data.on = !!(b && b.on); const stamp = Math.max(stampNow(), Number(row.u) + 1); row.data.u = stamp; await q(`update records set data = $2, u = $3 where coll = 'vouchers' and id = $1`, [id, JSON.stringify(row.data), stamp], db);
      await audit(ctx, { module: 'sales', entity: 'voucher', record: id, action: row.data.on ? 'on' : 'off', after: { code: row.data.code } }, db); return { voucher: row.data };
    }));
  }
  async function voucherCheck(user, p) {
    need(user, VIEW, 'check coupons and gift cards'); const code = text(p.code, 30).toUpperCase(), base = num(p.amount) > 0 ? num(p.amount) : 0;
    const v = await vFind(pool, user, code); if (!v) return { ok: false, why: 'No such code.' };
    if (v.kind === 'coupon') { const why = await couponWhy(pool, user, code, base, day(), ''); return why ? { ok: false, why } : { ok: true, kind: 'coupon', discount: couponValue(v, base) }; }
    if (!v.on) return { ok: false, why: 'This gift card is switched off.' }; if (v.to && day() > v.to) return { ok: false, why: 'This gift card expired on ' + v.to + '.' };
    const bal = r2((v.amt || 0) - await gUsed(pool, user, code)); return bal > 0 ? { ok: true, kind: 'gift', balance: bal } : { ok: false, why: 'This gift card has no balance.' };
  }

  /* ---------- recurring invoices for services (no stock) ---------- */
  const addMonths = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 10); };
  const nextDate = (d, every) => (every === 'week' ? new Date(new Date(d + 'T00:00:00Z').getTime() + 7 * 864e5).toISOString().slice(0, 10) : addMonths(d, every === 'year' ? 12 : every === 'quarter' ? 3 : 1));
  async function recurringSave(ctx, b) {
    const user = ctx.user; need(user, BOSS, 'set up recurring invoices');
    return wrap(() => tx(async (db) => {
      const branch = branchOf(user, b.branch), cust = text(b.custId || b.customer, 120); await customerOk(db, user, cust);
      const every = text(b.every, 8) || 'month'; if (!['week', 'month', 'quarter', 'year'].includes(every)) throw E('ERP_BAD_INPUT', 'Repeat must be week, month, quarter or year', 422);
      const next = /^\d{4}-\d{2}-\d{2}$/.test(b.next || '') ? b.next : day(), end = /^\d{4}-\d{2}-\d{2}$/.test(b.end || '') ? b.end : '';
      const st = await settings(db, user), lines = (Array.isArray(b.lines) ? b.lines : []).map((l) => ({ desc: text(l.desc, 120), q: num(l.q), price: r2(num(l.price)), tr: l.tr == null || l.tr === '' ? Number(st.taxRate) || 0 : num(l.tr) }));
      if (!lines.length || lines.length > 50 || lines.some((l) => !l.desc || !(l.q > 0) || !(l.price >= 0) || !(l.tr >= 0 && l.tr <= 100))) throw E('ERP_BAD_INPUT', 'Each line needs a description, a quantity above 0 and a price', 422);
      const id = text(b.id, 60) || rid('RC'), stamp = stampNow(), isNew = !b.id;
      const data = { id, no: isNew ? await numberFor(db, user, branch, 'RIV') : text(b.no, 40), branchId: branch, custId: cust, every, next, end, lines, on: b.on !== false, runs: 0, u: stamp, by: user.id };
      if (isNew) await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('recurring',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, branch, user.company], db);
      else { const old = (await q(`select data from records where coll = 'recurring' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0]; if (!old) throw E('ERP_NOT_FOUND', 'Not found', 404); data.no = old.data.no; data.runs = old.data.runs || 0; await q(`update records set data = $2, u = $3 where coll = 'recurring' and id = $1`, [id, JSON.stringify(data), stamp], db); }
      await audit(ctx, { module: 'sales', entity: 'recurring', record: id, action: isNew ? 'create' : 'update', after: { cust, every, next }, branch }, db);
      return { recurring: data };
    }));
  }
  async function recurringList(user) {
    need(user, VIEW, 'see recurring invoices');
    const { rows } = await q(`select data from records where coll = 'recurring' and company_id = $1 and ($2::text is null or data->>'branchId' = $2) order by data->>'next'`, [user.company, user.branch && user.branch !== 'ALL' ? user.branch : null]);
    return { rows: rows.map((r) => ({ ...r.data, ...totals(r.data.lines.map((l) => ({ q: l.q, price: l.price, d: 0, tr: l.tr }))) })) };
  }
  // issue every invoice that is due, once per period, in one transaction per template (a run twice on the same day issues nothing new)
  async function recurringRun(ctx, b = {}) {
    const user = ctx.user; need(user, BOSS, 'run recurring invoices'); const upTo = /^\d{4}-\d{2}-\d{2}$/.test(b.through || '') ? b.through : day(), made = [];
    const ids = (await q(`select id from records where coll = 'recurring' and company_id = $1 and data->>'next' <= $2 and coalesce((data->>'on')::boolean,true) and ($3::text is null or id = $3) order by data->>'next'`, [user.company, upTo, text(b.id, 60) || null])).rows;
    for (const { id } of ids) {
      const done = await wrap(() => tx(async (db) => {
        const row = (await q(`select data, u from records where coll = 'recurring' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0], r = row && row.data;
        if (!r || r.next > upTo || r.on === false || (r.end && r.next > r.end) || !seeBranch(user, r.branchId)) return null;
        const cp = await customerOk(db, user, r.custId), lines = r.lines.map((l) => ({ q: l.q, price: l.price, d: 0, tr: l.tr })), t = totals(lines);
        if (Number(cp.limit) > 0 && r2((await owedBy(db, user, r.custId)) + t.total) > Number(cp.limit) + 0.001) return { skipped: r.no, why: 'credit limit' };
        const iid = rid('IN'), stamp = stampNow(), ino = await numberFor(db, user, r.branchId, 'INV');
        const jr = await ledger.post(ctx, db, { branch: r.branchId, date: day(), ref: ino, memo: 'Recurring ' + r.no, lines: [{ acc: '1100', dr: t.total }, { acc: '4000', cr: t.net }, { acc: '2200', cr: t.tax }] });
        const inv = { id: iid, no: ino, branchId: r.branchId, custId: r.custId, date: day(), t: stamp, net: t.net, tax: t.tax, total: t.total, fee: 0, lines: r.lines.map((l) => ({ desc: l.desc, q: l.q, price: l.price, d: 0, tr: l.tr })), recurring: r.no, journal: jr && jr.no, u: stamp, by: user.id, source: 'server' };
        await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('invoices',$1,$2,$3,$4,$5)`, [iid, JSON.stringify(inv), stamp, r.branchId, user.company], db);
        r.next = nextDate(r.next, r.every); r.runs = (r.runs || 0) + 1; if (r.end && r.next > r.end) r.on = false; const s2 = Math.max(stamp + 1, Number(row.u) + 1); r.u = s2;
        await q(`update records set data = $2, u = $3 where coll = 'recurring' and id = $1`, [id, JSON.stringify(r), s2], db);
        await audit(ctx, { module: 'sales', entity: 'recurring', record: id, action: 'run', after: { invoice: ino, total: t.total, next: r.next }, branch: r.branchId }, db);
        return { invoice: inv };
      }));
      if (done) made.push(done);
    }
    return { made, count: made.filter((x) => x.invoice).length };
  }

  /* ---------- online-store orders become delivery orders ---------- */
  const webTable = async (fn) => { try { return await fn(); } catch (e) { if (e && e.code === '42P01') throw E('SAL_NO_WEB', 'The online store tables are not installed in this database', 409); throw e; } };
  async function webList(user, p = {}) {
    need(user, VIEW, 'see web orders');
    return webTable(async () => ({ rows: (await q(`select id, order_no, created_at, status, customer_name, phone, address, city, items, subtotal::float8 subtotal, delivery_fee::float8 delivery_fee, total::float8 total, pay_method, pay_status, pay_ref, erp_do from public.web_orders where ($1::text is null or status = $1) order by created_at desc limit 200`, [p.status || null])).rows }));
  }
  async function webConfirm(ctx, id) {
    const user = ctx.user; need(user, EDIT, 'confirm web orders');
    return wrap(() => webTable(() => tx(async (db) => {
      const o = (await q(`select * from public.web_orders where id::text = $1 for update`, [text(id, 60)], db)).rows[0]; if (!o) throw E('ERP_NOT_FOUND', 'Web order not found', 404);
      if (o.status !== 'new') throw E('SAL_WEB_STATE', `Order ${o.order_no} is ${o.status}; only a new order can be confirmed`, 409);
      const branch = branchOf(user, ''), items = o.items;
      for (const i of items) { const p = (await q(`select 1 from records where coll = 'products' and id = $1 and company_id = $2`, [i.p, user.company], db)).rows[0]; if (!p) throw E('SAL_NO_PRODUCT', `Product ${i.name || i.p} no longer exists in the ERP`, 422); }
      const ph = String(o.phone).replace(/\D/g, '').slice(-9); let cust = ph.length >= 7 ? (await q(`select id from records where coll = 'partners' and company_id = $1 and coalesce(data->>'type','') <> 'vendor' and right(regexp_replace(coalesce(data->>'phone',''), '\\D', '', 'g'), 9) = $2 limit 1`, [user.company, ph], db).catch(() => ({ rows: [] }))).rows[0] : null;
      if (!cust) { const cid = rid('P'), stamp0 = stampNow(); await q(`insert into records(coll,id,data,u,company_id) values ('partners',$1,$2,$3,$4)`, [cid, JSON.stringify({ id: cid, name: o.customer_name, type: 'customer', phone: o.phone, email: o.email || '', address: o.address + (o.city ? ', ' + o.city : ''), u: stamp0, t: stamp0 }), stamp0, user.company], db); cust = { id: cid }; }
      const st = await settings(db, user), lines = items.map((i) => ({ p: i.p, q: r3(+i.q), price: r2(+i.price), d: 0, tr: Number(st.taxRate) || 0 }));
      for (const l of lines) { const p = (await q(`select data from records where coll = 'products' and id = $1`, [l.p], db)).rows[0]; if (p.data.tax != null) l.tr = Number(p.data.tax); }
      const did = rid('DO'), stamp = stampNow(), no = await numberFor(db, user, branch, 'DO');
      const d = { id: did, no, branchId: branch, date: day(), t: stamp, custId: cust.id, x: {}, lines, picks: [], status: 'draft', u: stamp, by: user.id, byName: user.name || '', webNo: o.order_no, webId: String(o.id), webPaid: o.pay_status === 'paid' ? o.pay_ref || 'paid' : '', webFee: Number(o.delivery_fee) || 0, webAddr: o.address + (o.city ? ', ' + o.city : ''), webAmt: Number(o.total) || 0 };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('dos',$1,$2,$3,$4,$5)`, [did, JSON.stringify(d), stamp, branch, user.company], db);
      await q(`update public.web_orders set status = 'confirmed', updated_at = now(), erp_do = $2, erp_cust = $3 where id = $1`, [o.id, no, cust.id], db);
      await audit(ctx, { module: 'sales', entity: 'web_order', record: String(o.id), action: 'confirm', after: { order: o.order_no, delivery_order: no }, branch }, db);
      return { order: { ...d, ...totals(lines, d.webFee) }, web: o.order_no };
    })));
  }
  async function webCancel(ctx, id) {
    const user = ctx.user; need(user, EDIT, 'cancel web orders');
    return wrap(() => webTable(() => tx(async (db) => {
      const o = (await q(`select * from public.web_orders where id::text = $1 for update`, [text(id, 60)], db)).rows[0]; if (!o) throw E('ERP_NOT_FOUND', 'Web order not found', 404);
      if (o.status !== 'new') throw E('SAL_WEB_STATE', `Order ${o.order_no} is ${o.status}; only a new order can be cancelled here`, 409);
      for (const l of o.items) await q(`update public.web_products set stock = stock + $2, updated_at = now() where id = $1`, [l.p, +l.q], db);
      await q(`update public.web_orders set status = 'cancelled', updated_at = now() where id = $1`, [o.id], db);
      await audit(ctx, { module: 'sales', entity: 'web_order', record: String(o.id), action: 'cancel', after: { order: o.order_no } }, db); return { cancelled: o.order_no };
    })));
  }
  return { returnable, returnCreate, returnList, voucherList, couponCreate, giftSell, voucherSwitch, voucherCheck, recurringSave, recurringList, recurringRun, webList, webConfirm, webCancel, quoteCreate, quoteUpdate, quoteSend, quoteSettle, quoteDecide, quoteConvert, quoteList, quoteGet, orderCreate, orderUpdate, orderCancel, orderDeliver, orderList, orderGet, invoiceList, statement, ruleList, ruleSave, pricePreview, salesReport: report };
}
