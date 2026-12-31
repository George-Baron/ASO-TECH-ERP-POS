// Subcontracting: we send components to a supplier who makes a finished product for a fee, and we receive the finished goods back.
// Stock: components leave through the one stock ledger when sent; finished goods enter when received at a unit cost of
// (component cost + fee) / quantity; whatever was not used is put back when the order is closed. The books move only by the fee
// (dr 1200 inventory, cr 2100 payables): component value stays inside 1200 while it is at the supplier and becomes part of the finished goods.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const day = () => new Date().toISOString().slice(0, 10);
const EDIT = ['admin', 'manager', 'purchasing'], FLOOR = ['admin', 'manager', 'purchasing', 'warehouse'], VIEW = ['admin', 'manager', 'purchasing', 'warehouse', 'accounts'];

export function makeSubcon(pool, audit, ledger) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw fromDb(e); } };
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const seeBranch = (user, b) => !user.branch || user.branch === 'ALL' || user.branch === b;
  const load = async (db, user, id, lock) => { const r = (await q(`select data from records where coll = 'subcon' and id = $1 and company_id = $2 ${lock ? 'for update' : ''}`, [id, user.company], db)).rows[0]; if (!r || !seeBranch(user, r.data.branchId)) throw E('ERP_NOT_FOUND', 'Subcontract order not found', 404); return r.data; };
  const save = (db, o) => { o.u = Math.max(Date.now(), (o.u || 0) + 1); return q(`update records set data = $2, u = $3 where coll = 'subcon' and id = $1`, [o.id, JSON.stringify(o), o.u], db); };
  const product = async (db, user, id) => { const r = (await q(`select id, data from records where coll = 'products' and id = $1 and company_id = $2 and not coalesce((data->>'del')::boolean,false)`, [id, user.company], db)).rows[0]; return r && { ...r.data, id: r.id }; };
  const goodLoc = async (db, user, loc, branch) => { const l = (await q(`select data from records where coll = 'locations' and id = $1 and company_id = $2`, [loc, user.company], db)).rows[0]; if (!l || l.data.branchId !== branch || l.data.del) throw E('SUB_BAD_LOCATION', 'Choose a location in this branch', 422); return l.data; };
  const mv = (db, user, key, branch, p, loc, qty, type, ref, cost, lot) => q('select public.wms_post_move($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [key, user.id, user.role, branch, p, loc, qty, type, ref, cost, lot || '', false], db);

  async function create(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'raise subcontract orders');
    return wrap(() => tx(async (db) => {
      const branch = !user.branch || user.branch === 'ALL' ? text(b.branch, 60) : user.branch; if (!branch) throw E('ERP_BAD_INPUT', 'Choose a branch', 422);
      const v = (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [text(b.vendorId, 80), user.company], db)).rows[0]?.data; if (!v) throw E('ERP_NOT_FOUND', 'Supplier not found', 404);
      const fp = await product(db, user, text(b.product, 120)); if (!fp) throw E('ERP_NOT_FOUND', 'Finished product not found', 404);
      const qty = num(b.qty), fee = num(b.fee == null || b.fee === '' ? 0 : b.fee); if (!(qty > 0)) throw E('ERP_BAD_INPUT', 'Quantity must be above zero', 422); if (!(fee >= 0)) throw E('ERP_BAD_INPUT', 'The fee per unit cannot be negative', 422);
      if (!Array.isArray(b.components) || !b.components.length || b.components.length > 50) throw E('ERP_BAD_INPUT', 'List 1 to 50 components to send', 422);
      const comps = [], seen = new Set();
      for (const x of b.components) { const p = await product(db, user, text(x.p, 120)); if (!p) throw E('ERP_NOT_FOUND', `Component ${text(x.p, 40)} not found`, 404); if (seen.has(p.id)) throw E('ERP_BAD_INPUT', 'A component is listed twice', 422); seen.add(p.id); const k = num(x.q); if (!(k > 0)) throw E('ERP_BAD_INPUT', 'Component quantities must be above zero', 422); comps.push({ p: p.id, q: r3(k), cost: r2(Number(p.cost) || 0) }); }
      const stamp = Date.now(), id = 'SC' + stamp.toString(36) + Math.random().toString(36).slice(2, 6), br = (await q(`select data from records where coll = 'branches' and id = $1`, [branch], db)).rows[0]?.data || {};
      const no = (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, 'SUB', '', `SUB-${text(br.code, 10) || branch}-S`, 4], db)).rows[0].n;
      const data = { id, no, branchId: branch, vendorId: v.id, product: fp.id, qty: r3(qty), fee: r2(fee), components: comps, due: /^\d{4}-\d{2}-\d{2}$/.test(b.due || '') ? b.due : '', note: text(b.note, 300), status: 'draft', received: 0, consumedShare: 0, date: day(), t: stamp, by: user.id, u: stamp };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('subcon',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, branch, user.company], db);
      await audit(ctx, { module: 'procurement', entity: 'subcontract', record: id, action: 'create', after: { no, product: fp.id, qty, fee }, branch }, db);
      return { order: data };
    }));
  }
  async function list(user, P) {
    need(user, VIEW, 'see subcontract orders');
    const w = [`coll = 'subcon'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } if (P.status) { a.push(text(P.status, 12)); w.push(`data->>'status' = $${a.length}`); }
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by data->>'date' desc, id desc limit 300`, a)).rows.map((r) => r.data) };
  }
  async function get(user, id) { need(user, VIEW, 'see subcontract orders'); return { order: await load(pool, user, id) }; }
  async function send(ctx, id, b) {
    const user = ctx.user; need(user, FLOOR, 'send components out');
    return wrap(() => tx(async (db) => {
      const o = await load(db, user, id, true); if (o.status !== 'draft') throw E('SUB_STATE', `${o.no} is ${o.status}; only a draft can be sent`, 409);
      const loc = text(b.loc, 120); await goodLoc(db, user, loc, o.branchId);
      for (const c of o.components) { try { await mv(db, user, `subo:${o.id}:${c.p}`, o.branchId, c.p, loc, -c.q, 'pick', o.no, c.cost, ''); } catch (e) { throw fromDb(e); } }
      o.status = 'sent'; o.fromLoc = loc; o.sentAt = Date.now(); await save(db, o);
      await audit(ctx, { module: 'procurement', entity: 'subcontract', record: id, action: 'send', after: { no: o.no, loc }, branch: o.branchId }, db); return { order: o };
    }));
  }
  async function receive(ctx, id, b) {
    const user = ctx.user; need(user, FLOOR, 'receive finished goods');
    return wrap(() => tx(async (db) => {
      const o = await load(db, user, id, true); if (!['sent', 'partial'].includes(o.status)) throw E('SUB_STATE', `${o.no} is ${o.status}; send the components first`, 409);
      const k = r3(num(b.qty)), left = r3(o.qty - o.received); if (!(k > 0)) throw E('ERP_BAD_INPUT', 'Quantity must be above zero', 422); if (k > left + 1e-9) throw E('SUB_OVER', `Only ${left} is still expected`, 409);
      const loc = text(b.loc, 120) || o.fromLoc; await goodLoc(db, user, loc, o.branchId);
      const share = k / o.qty, comp = r2(o.components.reduce((a, c) => a + c.q * c.cost * share, 0)), fee = r2(o.fee * k), unit = r2((comp + fee) / k);
      await mv(db, user, `subr:${o.id}:${o.received}`, o.branchId, o.product, loc, k, 'receipt', o.no, unit, text(b.lot, 60));
      if (fee > 0) await ledger.post(ctx, db, { branch: o.branchId, date: day(), ref: o.no, memo: `Subcontract fee ${o.no} (${k} received)`, lines: [{ acc: '1200', dr: fee }, { acc: '2100', cr: fee }], extra: { subcontract: o.id } });
      o.received = r3(o.received + k); o.consumedShare = Math.min(1, r3(o.received / o.qty)); o.status = o.received >= o.qty - 1e-9 ? 'received' : 'partial'; o.feeTotal = r2((o.feeTotal || 0) + fee); (o.receipts = o.receipts || []).push({ qty: k, unit, fee, loc, date: day(), by: user.id });
      await save(db, o); await audit(ctx, { module: 'procurement', entity: 'subcontract', record: id, action: 'receive', after: { no: o.no, qty: k, unit, fee }, branch: o.branchId }, db);
      return { order: o, unitCost: unit };
    }));
  }
  // Close: components that were sent but not used (in proportion to what came back) are put back in stock.
  async function close(ctx, id) {
    const user = ctx.user; need(user, FLOOR, 'close subcontract orders');
    return wrap(() => tx(async (db) => {
      const o = await load(db, user, id, true); if (!['partial', 'received', 'sent'].includes(o.status)) throw E('SUB_STATE', `${o.no} is ${o.status}`, 409);
      const share = Math.min(1, o.received / o.qty); let back = 0;
      for (const c of o.components) { const rest = r3(c.q * (1 - share)); if (rest > 0) { await mv(db, user, `subc:${o.id}:${c.p}`, o.branchId, c.p, o.fromLoc, rest, 'return', o.no, c.cost, ''); back++; } }
      o.status = 'closed'; o.closedAt = Date.now(); o.returnedLines = back; await save(db, o);
      await audit(ctx, { module: 'procurement', entity: 'subcontract', record: id, action: 'close', after: { no: o.no, returnedLines: back }, branch: o.branchId }, db); return { order: o };
    }));
  }
  async function cancel(ctx, id) {
    const user = ctx.user; need(user, EDIT, 'cancel subcontract orders');
    return wrap(() => tx(async (db) => { const o = await load(db, user, id, true); if (o.status !== 'draft') throw E('SUB_STATE', 'Only a draft can be cancelled. For a sent order, close it to put the components back.', 409); o.status = 'cancelled'; await save(db, o); await audit(ctx, { module: 'procurement', entity: 'subcontract', record: id, action: 'cancel', after: { no: o.no }, branch: o.branchId }, db); return { order: o }; }));
  }
  return { subCreate: create, subList: list, subGet: get, subSend: send, subReceive: receive, subClose: close, subCancel: cancel };
}
