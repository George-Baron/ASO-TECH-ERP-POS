// Vendor claims: goods that arrived damaged or short, a wrong price, or something else the supplier owes us for.
// A claim is raised against a received purchase order, optionally sent to the supplier by email, and then settled as a credit
// (lowers what we owe, account 2100) or a cash/bank refund. Money moves only through the ledger, only by accounts staff.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const EDIT = ['admin', 'manager', 'purchasing'], VIEW = ['admin', 'manager', 'purchasing', 'accounts'], MONEY = ['admin', 'accounts'];
const KINDS = ['damaged', 'short', 'price', 'other'];
const day = () => new Date().toISOString().slice(0, 10);

export function makeClaims(pool, audit, ledger, getNotify) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw fromDb(e); } };
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const seeBranch = (user, b) => !user.branch || user.branch === 'ALL' || user.branch === b;
  const load = async (db, user, id, lock) => { const r = (await q(`select data from records where coll = 'vclaims' and id = $1 and company_id = $2 ${lock ? 'for update' : ''}`, [id, user.company], db)).rows[0]; if (!r || !seeBranch(user, r.data.branchId)) throw E('ERP_NOT_FOUND', 'Claim not found', 404); return r.data; };
  const save = (db, c, stamp) => { c.u = stamp; return q(`update records set data = $2, u = $3 where coll = 'vclaims' and id = $1`, [c.id, JSON.stringify(c), stamp], db); };
  const numberFor = async (db, user, branch) => { const b = (await q(`select data from records where coll = 'branches' and id = $1`, [branch], db)).rows[0]; const code = text(b && b.data && b.data.code, 10) || branch; return (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, 'VCL', '', `VCL-${code}-S`, 4], db)).rows[0].n; };

  async function create(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'raise vendor claims');
    return wrap(() => tx(async (db) => {
      const po = (await q(`select data from records where coll = 'po' and id = $1 and company_id = $2`, [text(b.poId, 80), user.company], db)).rows[0];
      if (!po || po.data.del || !seeBranch(user, po.data.branchId)) throw E('ERP_NOT_FOUND', 'Purchase order not found', 404);
      const o = po.data, kind = text(b.kind, 10); if (!KINDS.includes(kind)) throw E('ERP_BAD_INPUT', 'Kind must be damaged, short, price or other', 422);
      const reason = text(b.reason, 300); if (reason.length < 3) throw E('ERP_BAD_INPUT', 'Say what is wrong', 422);
      const lines = []; let amount = 0;
      if (kind === 'damaged' || kind === 'short') {
        if (!Array.isArray(b.lines) || !b.lines.length) throw E('ERP_BAD_INPUT', 'Choose the lines and quantities that are affected', 422);
        const prior = (await q(`select data from records where coll = 'vclaims' and company_id = $1 and data->>'poId' = $2 and data->>'status' <> all(array['rejected','cancelled'])`, [user.company, o.id], db)).rows.map((r) => r.data);
        const seen = new Set();
        for (const x of b.lines) {
          const l = (o.lines || []).find((y) => y.p === text(x.p, 120)); if (!l) throw E('CLM_BAD_LINE', `Product ${text(x.p, 40)} is not on ${o.no}`, 422); if (seen.has(l.p)) throw E('CLM_BAD_LINE', 'A product is listed twice', 422); seen.add(l.p);
          const k = num(x.q); if (!(k > 0)) throw E('ERP_BAD_INPUT', 'Quantity must be above zero', 422);
          const used = prior.filter((c) => c.kind === kind).reduce((a, c) => a + (c.lines || []).filter((y) => y.p === l.p).reduce((s, y) => s + y.q, 0), 0);
          const cap = kind === 'damaged' ? Number(l.rec) || 0 : Math.max(0, Number(l.q) - (Number(l.rec) || 0));   // damaged: only what arrived; short: only what is still missing
          if (!(cap > 0)) throw E(kind === 'damaged' ? 'CLM_NOT_RECEIVED' : 'CLM_NOT_SHORT', kind === 'damaged' ? `Nothing of ${l.p} has been received on ${o.no}` : `Nothing of ${l.p} is missing on ${o.no}`, 409);
          if (r3(used + k) > r3(cap) + 1e-9) throw E('CLM_OVER', `Claims for ${l.p} would be ${r3(used + k)} but only ${r3(cap)} can be claimed`, 409);
          const amt = r2(k * Number(l.c) * (1 - (Number(l.d) || 0) / 100)); lines.push({ p: l.p, q: r3(k), amount: amt }); amount += amt;
        }
        amount = r2(amount);
      } else { amount = r2(num(b.amount)); if (!(amount > 0)) throw E('ERP_BAD_INPUT', 'Give the amount claimed', 422); }
      const id = 'VC' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), stamp = Date.now(), no = await numberFor(db, user, o.branchId);
      const data = { id, no, branchId: o.branchId, poId: o.id, poNo: o.no, vendorId: o.vendorId, kind, reason, lines, amount, status: 'open', date: day(), t: stamp, by: user.id, u: stamp };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('vclaims',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, o.branchId, user.company], db);
      await audit(ctx, { module: 'procurement', entity: 'vendor-claim', record: id, action: 'create', after: { no, po: o.no, kind, amount }, branch: o.branchId }, db);
      return { claim: data };
    }));
  }
  async function list(user, P) {
    need(user, VIEW, 'see vendor claims');
    const w = [`coll = 'vclaims'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); }
    if (P.status) { a.push(text(P.status, 12)); w.push(`data->>'status' = $${a.length}`); } if (P.po) { a.push(text(P.po, 80)); w.push(`data->>'poId' = $${a.length}`); }
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by data->>'date' desc, id desc limit 300`, a)).rows.map((r) => r.data) };
  }
  async function get(user, id) { need(user, VIEW, 'see vendor claims'); return { claim: await load(pool, user, id) }; }
  async function send(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'send vendor claims');
    return wrap(() => tx(async (db) => {
      const c = await load(db, user, id, true); if (c.status !== 'open') throw E('CLM_STATE', `Claim ${c.no} is ${c.status}; only an open claim can be sent`, 409);
      const v = (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [c.vendorId, user.company], db)).rows[0]?.data || {};
      const to = text(b.to, 160) || text(v.email, 160); let mid = null;
      if (to) { const lines = c.lines.map((l) => `${l.p} x ${l.q}  =  ${l.amount.toFixed(2)}`).join('\n'); mid = await getNotify().enqueue(user.company, 'email', to, `Claim ${c.no} on order ${c.poNo}`, `Dear ${v.name || 'supplier'},\n\nWe are claiming ${c.amount.toFixed(2)} on purchase order ${c.poNo} (${c.kind}).\n\n${c.reason}\n${lines ? '\n' + lines + '\n' : ''}\nPlease confirm how you will credit or refund us.\nThank you.`, 'claim:' + c.no, db); }
      c.status = 'sent'; c.sentAt = Date.now(); c.emailed = mid ? to : ''; await save(db, c, Math.max(Date.now(), c.u + 1));
      await audit(ctx, { module: 'procurement', entity: 'vendor-claim', record: id, action: 'send', after: { no: c.no, emailed: !!mid }, branch: c.branchId }, db);
      return { claim: c, emailed: !!mid, note: mid ? 'Marked as sent and the email is queued.' : 'Marked as sent. No email was queued because the supplier has no email address on file.' };
    }));
  }
  async function reject(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'close vendor claims');
    return wrap(() => tx(async (db) => {
      const c = await load(db, user, id, true); if (!['open', 'sent'].includes(c.status)) throw E('CLM_STATE', `Claim ${c.no} is ${c.status}`, 409);
      const why = text(b.reason, 200); if (why.length < 3) throw E('ERP_BAD_INPUT', 'Say why it is closed', 422);
      c.status = b.cancel ? 'cancelled' : 'rejected'; c.closeReason = why; await save(db, c, Math.max(Date.now(), c.u + 1));
      await audit(ctx, { module: 'procurement', entity: 'vendor-claim', record: id, action: c.status, after: { no: c.no, reason: why }, branch: c.branchId }, db); return { claim: c };
    }));
  }
  // Credit: dr 2100 (we owe less). Refund: dr cash/bank. The other side is 5200 for a price claim, 5100 (inventory adjustments) for damaged, short and other.
  async function settle(ctx, id, b) {
    const user = ctx.user; need(user, MONEY, 'settle vendor claims');
    return wrap(() => tx(async (db) => {
      const c = await load(db, user, id, true); if (!['open', 'sent'].includes(c.status)) throw E('CLM_STATE', `Claim ${c.no} is ${c.status}`, 409);
      const amt = r2(num(b.amount == null || b.amount === '' ? c.amount : b.amount)); if (!(amt > 0) || amt > c.amount + 1e-9) throw E('ERP_BAD_INPUT', `Amount must be above zero and at most ${c.amount}`, 422);
      const how = text(b.how, 10) || 'credit'; if (!['credit', 'refund'].includes(how)) throw E('ERP_BAD_INPUT', 'Settle as a credit or a refund', 422);
      const refundAcc = text(b.account, 10) || '1010'; if (how === 'refund' && !['1000', '1010'].includes(refundAcc)) throw E('ERP_BAD_INPUT', 'A refund goes into cash (1000) or bank (1010)', 422);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : day(), cr = c.kind === 'price' ? '5200' : '5100';
      const jr = await ledger.post(ctx, db, { branch: c.branchId, date, ref: c.no, memo: `Vendor claim ${c.no} on ${c.poNo} (${how})`, lines: [{ acc: how === 'credit' ? '2100' : refundAcc, dr: amt }, { acc: cr, cr: amt }], extra: { vendorClaim: c.id } });
      c.status = 'settled'; c.settledAmount = amt; c.how = how; c.settledOn = date; c.journal = jr && jr.no; c.written_off = r2(c.amount - amt); await save(db, c, Math.max(Date.now(), c.u + 1));
      await audit(ctx, { module: 'procurement', entity: 'vendor-claim', record: id, action: 'settle', after: { no: c.no, amount: amt, how }, branch: c.branchId }, db); return { claim: c };
    }));
  }
  async function exportCsv(user, P) {
    need(user, VIEW, 'export'); const r = (await list(user, P)).rows; const esc = (v) => { v = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    return { filename: `vendor-claims-${day()}.csv`, csv: ['Claim,Date,Order,Supplier,Kind,Status,Amount,Settled,How,Reason'].concat(r.map((c) => [c.no, c.date, c.poNo, c.vendorId, c.kind, c.status, c.amount, c.settledAmount || '', c.how || '', c.reason].map(esc).join(','))).join('\n') };
  }
  return { claimCreate: create, claimList: list, claimGet: get, claimSend: send, claimReject: reject, claimSettle: settle, claimExport: exportCsv };
}
