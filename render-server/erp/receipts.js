// Receiving sheets: the person at the door fills in what arrived (quantity, cost, markup for the piece and each pack), presses Received,
// a manager reviews and validates, and only then does stock go in and the new selling prices reach the product.
// Posting uses the same warehouse receive function as every other receipt, so the ledger, GRN, lots and journal are unchanged.
import { WmsError, fromDb } from '../wms/errors.js';
import { mkPrice } from './products.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const FILL = ['admin', 'manager', 'purchasing', 'warehouse'], REVIEW = ['admin', 'manager'], VIEW = ['admin', 'manager', 'purchasing', 'warehouse', 'accounts'];

export function makeReceipts(pool, audit) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw fromDb(e); } };
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const seeBranch = (user, b) => !user.branch || user.branch === 'ALL' || user.branch === b;
  const hist = (o, user, what) => { (o.history = o.history || []).push({ at: Date.now(), by: user.name || user.id, what }); o.history = o.history.slice(-50); };
  const put = (db, id, data) => { data.u = Date.now(); return q(`update records set data = $2, u = $3 where coll = 'rcts' and id = $1`, [id, JSON.stringify(data), data.u], db); };
  const load = async (db, user, id, lock) => {
    const r = (await q(`select data from records where coll = 'rcts' and id = $1 and company_id = $2 ${lock ? 'for update' : ''}`, [id, user.company], db)).rows[0];
    if (!r || !seeBranch(user, r.data.branchId)) throw E('ERP_NOT_FOUND', 'Receiving sheet not found', 404); return r.data;
  };
  const loadPo = async (db, user, id, lock) => {
    const r = (await q(`select data, u from records where coll = 'po' and id = $1 and company_id = $2 ${lock ? 'for update' : ''}`, [id, user.company], db)).rows[0];
    if (!r || !seeBranch(user, r.data.branchId)) throw E('ERP_NOT_FOUND', 'Purchase order not found', 404); return r;
  };
  const net = (l) => Number(l.c) * (1 - (Number(l.d) || 0) / 100);

  async function start(ctx, b) {
    const user = ctx.user; need(user, FILL, 'receive goods');
    return wrap(() => tx(async (db) => {
      const po = (await loadPo(db, user, text(b.poId, 120), true)).data;
      if (!['confirmed', 'partial'].includes(po.status)) throw E('PRO_PO_STATE', `Order ${po.no} is ${po.status}; only a confirmed or partly received order can be received`, 409);
      const open = (await q(`select data from records where coll = 'rcts' and company_id = $1 and data->>'poId' = $2 and data->>'status' in ('draft','review')`, [user.company, po.id], db)).rows[0];
      if (open) throw E('RCT_OPEN', `Receiving sheet ${open.data.no} is still open for this order. Finish or cancel it first.`, 409);
      const lines = [];
      for (let i = 0; i < po.lines.length; i++) { const l = po.lines[i], left = r3(l.q - (l.rec || 0)); if (left <= 0) continue;
        const p = (await q(`select data from records where coll = 'products' and id = $1`, [l.p], db)).rows[0]?.data || {};
        lines.push({ i, p: l.p, sku: p.sku || '', barcode: p.barcode || '', name: p.name || l.p, track: p.track || '', ordered: l.q, received: l.rec || 0, open: left, accept: left, reject: 0, why: '', lot: '', expiry: '',
          poCost: r2(net(l)), cost: r2(net(l)), costWhy: '', oldCost: Number(p.cost) || 0, oldPrice: Number(p.price) || 0, mk: p.mk === '' || p.mk == null ? '' : Number(p.mk), price: Number(p.price) || 0,
          packs: (p.packs || []).map((k) => ({ n: k.n, name: k.name || '', barcode: k.barcode || '', mk: k.mk === '' || k.mk == null ? '' : Number(k.mk), price: Number(k.price) || 0 })) }); }
      if (!lines.length) throw E('PRO_NOTHING_OPEN', 'Everything on this order has already been received', 409);
      const code = text((await q(`select data from records where coll = 'branches' and id = $1`, [po.branchId], db)).rows[0]?.data.code, 10) || po.branchId;
      const no = (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, po.branchId, 'RCT', '', `RCT-${code}-S`, 4], db)).rows[0].n;
      const id = 'RC' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), t = Date.now();
      const data = { id, no, poId: po.id, poNo: po.no, vendorId: po.vendorId, branchId: po.branchId, destKind: po.destKind || '', destName: po.destName || '', date: new Date().toISOString().slice(0, 10), t, by: user.id, byName: user.name || '', dn: '', note: '', lines, status: 'draft', u: t, history: [] };
      hist(data, user, 'Started'); await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('rcts',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), t, po.branchId, user.company], db);
      await audit(ctx, { module: 'procurement', entity: 'receipt', record: id, action: 'create', after: { no, po: po.no }, branch: po.branchId }, db);
      return { sheet: data };
    }));
  }

  async function fill(ctx, id, b) {
    const user = ctx.user; need(user, FILL, 'fill in receiving sheets');
    return wrap(() => tx(async (db) => {
      const o = await load(db, user, id, true); if (o.status !== 'draft') throw E('RCT_STATE', `Sheet ${o.no} is ${o.status} and cannot be changed`, 409);
      const po = (await loadPo(db, user, o.poId, false)).data; const shop = o.destKind === 'shop';
      for (const x of Array.isArray(b.lines) ? b.lines : []) {
        const l = o.lines.find((y) => y.i === Number(x.i)); if (!l) throw E('ERP_BAD_INPUT', `The sheet has no line ${x.i}`, 422);
        if (x.accept !== undefined) { const n = num(x.accept); if (!(n >= 0 && n <= 1e9)) throw E('ERP_BAD_INPUT', `${l.name}: quantity received is not valid`, 422); l.accept = r3(n); }
        if (x.reject !== undefined) { const n = num(x.reject); if (!(n >= 0)) throw E('ERP_BAD_INPUT', `${l.name}: rejected quantity is not valid`, 422); l.reject = r3(n); }
        if (x.why !== undefined) l.why = text(x.why, 200); if (x.lot !== undefined) l.lot = text(x.lot, 60); if (x.expiry !== undefined) l.expiry = /^\d{4}-\d{2}-\d{2}$/.test(x.expiry) ? x.expiry : '';
        if (x.cost !== undefined) { const n = num(x.cost); if (!(n >= 0 && n <= 1e12)) throw E('ERP_BAD_INPUT', `${l.name}: cost is not valid`, 422); l.cost = r2(n); }
        if (x.costWhy !== undefined) l.costWhy = text(x.costWhy, 200);
        if (shop) {
          if (x.mk !== undefined) { if (x.mk === '' || x.mk == null) l.mk = ''; else { const m = num(x.mk); if (!(m > -100 && m < 100000)) throw E('ERP_BAD_INPUT', `${l.name}: markup is not valid`, 422); l.mk = m; } }
          if (Array.isArray(x.packs)) for (const k of x.packs) { const pk = l.packs.find((y) => y.n === Number(k.n)); if (!pk) throw E('ERP_BAD_INPUT', `${l.name}: there is no pack of ${k.n}`, 422); if (k.mk === '' || k.mk == null) pk.mk = ''; else { const m = num(k.mk); if (!(m > -100 && m < 100000)) throw E('ERP_BAD_INPUT', `${l.name}: pack markup is not valid`, 422); pk.mk = m; } }
          if (l.cost > 0) { if (l.mk !== '') l.price = mkPrice(l.cost, 1, l.mk); for (const pk of l.packs) if (pk.mk !== '') pk.price = mkPrice(l.cost, pk.n, pk.mk); }
        }
      }
      if (b.dn !== undefined) o.dn = text(b.dn, 80); if (b.note !== undefined) o.note = text(b.note, 300);
      await put(db, id, o); return { sheet: o };
    }));
  }

  // "Received": checks everything a manager will rely on, then locks the sheet for review
  async function submit(ctx, id) {
    const user = ctx.user; need(user, FILL, 'submit receiving sheets');
    return wrap(() => tx(async (db) => {
      const o = await load(db, user, id, true); if (o.status !== 'draft') throw E('RCT_STATE', `Sheet ${o.no} is ${o.status}`, 409);
      const po = (await loadPo(db, user, o.poId, false)).data; let any = 0;
      for (const l of o.lines) {
        const pl = po.lines[l.i]; if (!pl) throw E('RCT_STALE', 'The order changed. Start a new sheet.', 409);
        if (l.reject > 0 && !l.why) throw E('RCT_REASON', `${l.name}: give a reason for the rejected quantity`, 422);
        if (Math.abs(l.cost - l.poCost) > 0.005 && !l.costWhy) throw E('RCT_COST_REASON', `${l.name}: cost differs from the order (${l.poCost}). Give the reason.`, 422);
        if (l.track === 'lot' && l.accept > 0 && !l.lot) throw E('RCT_LOT', `${l.name}: enter the lot number`, 422);
        if (l.accept > 0 || l.reject > 0) any++;
        if (o.destKind === 'shop' && l.accept > 0 && l.price > 0 && l.price < l.cost) l.belowCost = true; else l.belowCost = false;
      }
      if (!any) throw E('RCT_EMPTY', 'Enter at least one received quantity', 422);
      o.status = 'review'; o.submittedBy = user.id; o.submittedByName = user.name || ''; o.submittedAt = Date.now(); hist(o, user, 'Received, sent for review'); await put(db, id, o);
      await audit(ctx, { module: 'procurement', entity: 'receipt', record: id, action: 'submit', after: { lines: o.lines.length }, branch: o.branchId }, db);
      return { sheet: o };
    }));
  }

  async function sendBack(ctx, id, b) {
    const user = ctx.user; need(user, REVIEW, 'review receiving sheets'); const why = text(b.reason, 300); if (why.length < 3) throw E('ERP_BAD_INPUT', 'Give a reason', 422);
    return wrap(() => tx(async (db) => { const o = await load(db, user, id, true); if (o.status !== 'review') throw E('RCT_STATE', `Sheet ${o.no} is ${o.status}`, 409);
      o.status = 'draft'; o.sentBack = why; hist(o, user, 'Sent back: ' + why); await put(db, id, o); await audit(ctx, { module: 'procurement', entity: 'receipt', record: id, action: 'send_back', reason: why, branch: o.branchId }, db); return { sheet: o }; }));
  }
  async function cancel(ctx, id, b) {
    const user = ctx.user; need(user, FILL, 'cancel receiving sheets'); const why = text(b.reason, 300); if (why.length < 3) throw E('ERP_BAD_INPUT', 'Give a reason', 422);
    return wrap(() => tx(async (db) => { const o = await load(db, user, id, true); if (!['draft', 'review'].includes(o.status)) throw E('RCT_STATE', `Sheet ${o.no} is ${o.status}`, 409);
      o.status = 'cancelled'; o.reason = why; hist(o, user, 'Cancelled: ' + why); await put(db, id, o); await audit(ctx, { module: 'procurement', entity: 'receipt', record: id, action: 'cancel', reason: why, branch: o.branchId }, db); return { sheet: o }; }));
  }

  // manager validates: stock goes in, PO and GRN update through the warehouse receive function, then the new prices are pushed to the products
  async function validate(ctx, id) {
    const user = ctx.user; need(user, REVIEW, 'validate receipts');
    return wrap(() => tx(async (db) => {
      const o = await load(db, user, id, true); if (o.status !== 'review') throw E('RCT_STATE', `Sheet ${o.no} is ${o.status}; it must be submitted first`, 409);
      if (o.submittedBy === user.id && user.role !== 'admin') throw E('RCT_SELF', 'Someone else must validate a sheet you submitted', 403);
      const prow = await loadPo(db, user, o.poId, true), po = prow.data;
      if (!['confirmed', 'partial'].includes(po.status)) throw E('PRO_PO_STATE', `Order ${po.no} is ${po.status} and cannot be received`, 409);
      // an agreed cost change is written onto the order line so stock is valued at what was really paid
      for (const l of o.lines) { const pl = po.lines[l.i]; if (!pl) throw E('RCT_STALE', 'The order changed. Send the sheet back and start again.', 409);
        if ((l.accept > 0 || l.reject > 0) && Math.abs(l.cost - l.poCost) > 0.005) { pl.costWas = pl.costWas == null ? pl.c : pl.costWas; pl.c = r2(l.cost / (1 - (Number(pl.d) || 0) / 100 || 1)); } }
      po.u = Math.max(Date.now(), Number(prow.u) + 1); await q(`update records set data = $2, u = $3 where coll = 'po' and id = $1`, [po.id, JSON.stringify(po), po.u], db);
      const lines = o.lines.filter((l) => l.accept > 0 || l.reject > 0).map((l) => ({ line: l.i, accept: l.accept, reject: l.reject, why: l.why, lot: l.lot, expiry: l.expiry }));
      const key = `rct:${o.id}`; const r = (await q('select public.wms_receive($1,$2,$3,$4,$5,$6,$7,$8,$9) as r', [key, user.id, user.role, o.branchId, o.poId, null, o.dn || '', JSON.stringify({ sheet: o.no }), JSON.stringify(lines)], db)).rows[0].r;
      const changes = [];
      if (o.destKind === 'shop') for (const l of o.lines) { if (!(l.accept > 0)) continue;
        const pr = (await q(`select data from records where coll = 'products' and id = $1 for update`, [l.p], db)).rows[0]; if (!pr) continue; const d = pr.data, before = { cost: d.cost, price: d.price };
        d.cost = l.cost; if (l.mk !== '') d.mk = l.mk; const mkUse = d.mk === '' || d.mk == null ? null : Number(d.mk);
        if (l.mk !== '') d.price = mkPrice(l.cost, 1, l.mk); else if (mkUse != null && l.cost > 0) d.price = mkPrice(l.cost, 1, mkUse);
        if (Array.isArray(d.packs)) d.packs = d.packs.map((k) => { const nk = l.packs.find((y) => y.n === k.n); const m = nk && nk.mk !== '' ? nk.mk : (k.mk === '' || k.mk == null ? null : Number(k.mk)); return m != null && l.cost > 0 ? { ...k, mk: m, price: mkPrice(l.cost, k.n, m) } : k; });
        d.modified = Date.now(); await q(`update records set data = $2, u = $3 where coll = 'products' and id = $1`, [l.p, JSON.stringify(d), Date.now()], db);
        if (before.cost !== d.cost || before.price !== d.price) { changes.push({ p: l.p, name: l.name, cost: [before.cost, d.cost], price: [before.price, d.price] });
          await audit(ctx, { module: 'products', entity: 'price', record: l.p, action: 'update', before, after: { cost: d.cost, price: d.price }, reason: 'Receipt ' + o.no, branch: o.branchId }, db); } }
      o.status = 'validated'; o.validatedBy = user.id; o.validatedByName = user.name || ''; o.validatedAt = Date.now(); o.grn = r && (r.grn || r.no) || ''; o.priceChanges = changes; hist(o, user, 'Validated: stock and prices updated'); await put(db, id, o);
      await audit(ctx, { module: 'procurement', entity: 'receipt', record: id, action: 'validate', after: { po: o.poNo, priceChanges: changes.length }, branch: o.branchId }, db);
      return { sheet: o, receipt: r, priceChanges: changes };
    }));
  }
  async function list(user, p) {
    need(user, VIEW, 'see receiving sheets'); const w = [`coll = 'rcts'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`data->>'branchId' = $${a.length}`); }
    if (p.status) { a.push(text(p.status, 20)); w.push(`data->>'status' = $${a.length}`); } if (p.po) { a.push(text(p.po, 120)); w.push(`data->>'poId' = $${a.length}`); }
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by u desc limit 200`, a)).rows.map((r) => r.data) };
  }
  async function get(user, id) { need(user, VIEW, 'see receiving sheets'); return { sheet: await load(pool, user, id) }; }
  return { rctStart: start, rctFill: fill, rctSubmit: submit, rctSendBack: sendBack, rctCancel: cancel, rctValidate: validate, rctList: list, rctGet: get };
}
