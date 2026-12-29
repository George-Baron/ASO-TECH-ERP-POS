// POS upload gateway (module 6): the till sells offline in the browser, then uploads finished sales here.
// The server never refuses money already taken for a business reason; it accepts the sale once and flags exceptions for a manager.
// It does refuse a sale that is structurally wrong (unknown product, bad quantity, wrong branch, totals that do not add up, closed period, no shop location).
// Stock moves go through wms_post_move and journals through the shared ledger writer, in one transaction per sale. A sale id is accepted once (idempotent).
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const r3 = (n) => Math.round((Number(n) + Number.EPSILON) * 1000) / 1000;
const SELL = ['admin', 'manager', 'sales'];
const SEE = ['admin', 'manager', 'sales', 'accounts'];
const BOSS = ['admin', 'manager'];
const METHODS = ['cash', 'card', 'transfer', 'credit', 'gift'];
const MAX_BATCH = 100;
const day = () => new Date().toISOString().slice(0, 10);

export function makePos(pool, audit, ledger) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const rid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const branchOf = (user, b) => {
    const want = text(b, 60);
    if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; }
    if (!want) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); return want;
  };
  const settings = async (db, user) => (await q(`select data from records where coll = '_settings' and company_id = $1 limit 1`, [user.company], db)).rows[0]?.data || {};

  // ---- catalogue for a till: server prices, tax, barcodes and what the shop floor holds ----
  async function catalogue(user, P) {
    need(user, SEE, 'download the till catalogue');
    const branch = branchOf(user, P.branch), st = await settings(pool, user);
    const prods = (await q(`select id, data from records where coll = 'products' and company_id = $1 and not coalesce((data->>'del')::boolean,false) and not coalesce((data->>'archived')::boolean,false) order by data->>'name'`, [user.company])).rows;
    const stock = (await q(`select m.data->>'p' as p, sum((m.data->>'q')::numeric)::float8 as q from records m join records l on l.coll = 'locations' and l.id = m.data->>'loc' where m.coll = 'moves' and m.data->>'branchId' = $1 and l.data->>'type' = 'shop' group by 1`, [branch])).rows;
    const on = Object.fromEntries(stock.map((x) => [x.p, r3(x.q)]));
    const rules = (await q(`select data from records where coll = 'prules' and company_id = $1`, [user.company])).rows.map((r) => r.data).filter((r) => r.on !== false && (!r.to || r.to >= day()));
    return { branch, taxRate: Number(st.taxRate) || 0, at: Date.now(), rules, products: prods.map((p) => ({ id: p.id, sku: p.data.sku || '', barcode: p.data.barcode || '', name: p.data.name, price: Number(p.data.price) || 0, tax: p.data.tax != null ? Number(p.data.tax) : null, packs: p.data.packs || [], onShop: on[p.id] || 0 })) };
  }

  async function shopLoc(db, user, branch) {
    const l = (await q(`select id from records where coll = 'locations' and company_id = $1 and data->>'branchId' = $2 and data->>'type' = 'shop' and not coalesce((data->>'del')::boolean,false) order by id limit 1`, [user.company, branch], db)).rows[0];
    return l && l.id;
  }
  async function giftUsed(db, user, code) {
    const rows = (await q(`select data from records where coll in ('sales','invoices') and company_id = $1 and data->'gifts' @> $2::jsonb`, [user.company, JSON.stringify([{ code }])], db)).rows;
    let s = 0; for (const r of rows) for (const g of r.data.gifts || []) if (g.code === code) s += Number(g.amt) || 0;
    return r2(s);
  }

  // one sale, in the caller's transaction
  async function acceptOne(ctx, db, branch, raw) {
    const user = ctx.user;
    const id = text(raw && raw.id, 60); if (!id) throw E('POS_BAD_SALE', 'The sale has no id', 422);
    await q('select pg_advisory_xact_lock(hashtextextended($1, 0))', ['pos:' + id], db);
    const have = (await q(`select data from records where coll = 'sales' and id = $1 and company_id = $2`, [id, user.company], db)).rows[0];
    if (have) return { id, status: 'duplicate', no: have.data.no, src: have.data.source === 'server' ? 'server' : 'legacy', exceptions: [] };
    if (text(raw.branchId, 60) !== branch) throw E('POS_BRANCH', 'This sale belongs to another branch', 403);
    const no = text(raw.no, 40); if (!no) throw E('POS_BAD_SALE', 'The sale has no receipt number', 422);
    const clash = (await q(`select 1 from records where coll = 'sales' and company_id = $1 and branch_id = $2 and data->>'no' = $3`, [user.company, branch, no], db)).rows[0];
    if (clash) throw E('POS_DUP_NO', `Receipt ${no} already exists with a different id`, 409);
    const lines = Array.isArray(raw.lines) ? raw.lines : []; if (!lines.length) throw E('POS_BAD_SALE', 'The sale has no lines', 422);
    const loc = await shopLoc(db, user, branch); if (!loc) throw E('POS_NO_SHOP', 'This branch has no shop-floor location. Create one in Warehouse, then upload again.', 409);
    const st = await settings(db, user), ex = [];
    const date = /^\d{4}-\d{2}-\d{2}$/.test(raw.date || '') ? raw.date : day();
    const outLines = [], moves = []; let cogs = 0, gross = 0;
    for (const l of lines) {
      const pr = (await q(`select data from records where coll = 'products' and id = $1 and company_id = $2`, [text(l.p, 60), user.company], db)).rows[0];
      if (!pr || pr.data.del) throw E('POS_NO_PRODUCT', `Unknown product ${text(l.p, 60)}`, 422);
      const qty = num(l.q), price = num(l.price); if (!(qty > 0)) throw E('POS_BAD_QTY', `${pr.data.name}: quantity must be above zero`, 422); if (!(price >= 0)) throw E('POS_BAD_PRICE', `${pr.data.name}: bad price`, 422);
      const cost = Number(pr.data.cost) || 0, list = Number(pr.data.price) || 0;
      const packOk = (pr.data.packs || []).some((k) => Number(k.n) > 0 && Math.abs(Number(k.price) / Number(k.n) - price) < 0.006);
      if (Math.abs(price - list) > 0.005 && !packOk) ex.push({ kind: 'price_differs', detail: `${pr.data.name}: sold at ${price}, list price ${list}` });
      const lots = Array.isArray(l.lots) && l.lots.length ? l.lots.map((x) => ({ q: num(x.q), lot: text(x.lot, 60) })) : [{ q: qty, lot: '' }];
      if (lots.some((x) => !(x.q > 0)) || Math.abs(lots.reduce((a, x) => a + x.q, 0) - qty) > 1e-6) throw E('POS_BAD_QTY', `${pr.data.name}: lot quantities do not add up to ${qty}`, 422);
      gross = r2(gross + qty * price); cogs = r2(cogs + qty * cost);
      for (const x of lots) {
        const oh = Number((await q(`select coalesce(sum((data->>'q')::numeric),0) as s from records where coll = 'moves' and data->>'p' = $1 and data->>'loc' = $2 and coalesce(data->>'lot','') = $3`, [l.p, loc, x.lot], db)).rows[0].s) - moves.filter((m) => m.p === l.p && m.lot === x.lot).reduce((a, m) => a + m.q, 0);
        if (oh < x.q - 1e-9) ex.push({ kind: 'negative_stock', detail: `${pr.data.name}: ${r3(oh)} on the shop floor, sold ${x.q}` });
        moves.push({ p: l.p, lot: x.lot, q: x.q, cost });
      }
      outLines.push({ p: l.p, q: qty, pk: l.pk, price, d: Number(l.d) || 0, g: Number(l.g) || 0, net: Number(l.net) || 0, tax: Number(l.tax) || 0, tr: l.tr, rv: l.rv, cp: Number(l.cp) || 0, cost, lots: l.lots || [] });
    }
    const disc = r2(num(raw.disc) || 0), tax = r2(num(raw.tax) || 0), total = r2(num(raw.total));
    if (!(total >= 0) || disc < 0 || tax < 0) throw E('POS_BAD_TOTAL', 'The sale totals are not valid', 422);
    const gTill = r2(num(raw.gross)); if (Math.abs(gTill - gross) > 0.02) ex.push({ kind: 'gross_differs', detail: `Till gross ${gTill}, lines add up to ${gross}` });
    if (Math.abs(r2(gross - disc + tax) - total) > 0.02) throw E('POS_UNBALANCED', `Totals do not add up (gross ${gross} - discount ${disc} + tax ${tax} is not ${total})`, 422);
    const by = {}; for (const p of Array.isArray(raw.pays) ? raw.pays : []) { if (!METHODS.includes(p.m)) throw E('POS_BAD_PAY', `Unknown payment method ${text(p.m, 20)}`, 422); const a = num(p.amt); if (!(a > 0)) throw E('POS_BAD_PAY', 'A payment amount must be above zero', 422); by[p.m] = r2((by[p.m] || 0) + a); }
    const paid = r2(Object.values(by).reduce((a, x) => a + x, 0)); if (Math.abs(paid - total) > 0.02) throw E('POS_UNDERPAID', `Payments add up to ${paid} but the sale total is ${total}`, 422);
    let cust = text(raw.custId, 60); if (cust) { const c = (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [cust, user.company], db)).rows[0]; if (!c) throw E('POS_NO_CUSTOMER', 'The customer on this sale does not exist', 422); }
    if (by.credit > 0 && (!cust || cust === 'P_walkin')) throw E('POS_CREDIT_CUSTOMER', 'A sale on account needs a customer', 422);
    const gifts = []; for (const g of Array.isArray(raw.gifts) ? raw.gifts : []) { const code = text(g.code, 30).toUpperCase(), amt = r2(num(g.amt)); if (!(amt > 0)) continue; const v = (await q(`select data from records where coll = 'vouchers' and company_id = $1 and upper(data->>'code') = $2 and data->>'kind' = 'gift' limit 1`, [user.company, code], db)).rows[0]; if (!v) ex.push({ kind: 'gift_unknown', detail: `Gift card ${code} was not found` }); else if (amt > r2((Number(v.data.amt) || 0) - (await giftUsed(db, user, code))) + 0.001) ex.push({ kind: 'gift_over', detail: `Gift card ${code} was used for more than its balance` }); gifts.push({ code, amt }); }
    if (r2(gifts.reduce((a, g) => a + g.amt, 0)) !== r2(by.gift || 0)) ex.push({ kind: 'gift_differs', detail: 'Gift card amounts do not match the gift payment' });
    const coupon = text(raw.coupon, 30).toUpperCase(); if (coupon) { const v = (await q(`select 1 from records where coll = 'vouchers' and company_id = $1 and upper(data->>'code') = $2 limit 1`, [user.company, coupon], db)).rows[0]; if (!v) ex.push({ kind: 'coupon_unknown', detail: `Coupon ${coupon} was not found` }); }
    if (by.credit > 0) { const c = (await q(`select data from records where coll = 'partners' and id = $1`, [cust], db)).rows[0]; if (c && Number(c.data.limit) > 0) { const owed = Number((await q(`select coalesce(sum((data->>'total')::numeric),0) as s from records where coll = 'invoices' and company_id = $1 and data->>'custId' = $2`, [user.company, cust], db)).rows[0].s); if (r2(owed + by.credit) > Number(c.data.limit) + 0.001) ex.push({ kind: 'credit_limit', detail: `${c.data.name} is above the credit limit of ${c.data.limit}` }); } }
    // post: stock, journals, optional invoice, the sale record itself
    let n = 0; for (const m of moves) await q('select public.wms_post_move($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [`pos:${id}:${n++}`, user.id, user.role, branch, m.p, loc, -r3(m.q), 'sale', no, m.cost, m.lot, true], db);
    const jr = await ledger.post(ctx, db, { branch, date, ref: no, memo: 'POS sale', lines: [{ acc: '1000', dr: by.cash || 0 }, { acc: '1010', dr: r2((by.card || 0) + (by.transfer || 0)) }, { acc: '1100', dr: by.credit || 0 }, { acc: '2300', dr: by.gift || 0 }, { acc: '4010', dr: disc }, { acc: '4000', cr: gross }, { acc: '2200', cr: tax }, { acc: '5000', dr: cogs }, { acc: '1200', cr: cogs }] });
    const stamp = Date.now(); let invId = '', invNo = '';
    if (by.credit > 0) {
      invId = rid('IN');
      const code = text((await q(`select data from records where coll = 'branches' and id = $1`, [branch], db)).rows[0]?.data.code, 10) || branch;
      invNo = (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, 'INV', '', `INV-${code}-S`, 4], db)).rows[0].n;
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('invoices',$1,$2,$3,$4,$5)`, [invId, JSON.stringify({ id: invId, no: invNo, branchId: branch, doId: '', custId: cust, date, t: stamp, net: by.credit, tax: 0, total: by.credit, saleId: id, saleNo: no, pos: true, u: stamp, by: user.id, source: 'server' }), stamp, branch, user.company], db);
    }
    const data = { ...raw, id, no, branchId: branch, date, lines: outLines, gross, disc, tax, total, pays: Object.keys(by).map((m) => ({ m, amt: by[m] })), gifts, ...(invId ? { invId } : {}), journal: jr && jr.no, by: raw.by || user.id, upBy: user.id, gw: 1, source: 'server', u: stamp };
    await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('sales',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, branch, user.company], db);
    // loyalty: the server works out the points itself from the settings and the stored lines; the till's own figures are only compared
    let ptsPosted = 0;
    if (cust && cust !== 'P_walkin' && st.loyOn === true && Number(st.loyAmt) > 0) {
      ptsPosted = 1;
      const per = Number(st.loyPer) || 0, amt = Number(st.loyAmt) || 0, lv = Number(st.loyVal) || 0;
      const netL = r2(outLines.reduce((a, l) => a + l.net, 0)), rvL = r2(lines.reduce((a, l) => a + (Number(l.rv) || 0), 0));
      const redeem = lv ? Math.round(rvL / lv) : 0, earn = amt ? Math.floor(netL / amt * per) : 0;
      if (redeem > 0) {
        const bal = Number((await q(`select coalesce(sum((data->>'pts')::numeric),0) as s from records where coll = 'points' and company_id = $1 and data->>'cust' = $2`, [user.company, cust], db)).rows[0].s);
        if (bal < redeem - 1e-9) ex.push({ kind: 'points_overdrawn', detail: `Customer had ${bal} points, sale used ${redeem}` });
        await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('points',$1,$2,$3,$4,$5) on conflict do nothing`, [`LP:${id}:redeem`, JSON.stringify({ id: `LP:${id}:redeem`, t: stamp, branchId: branch, cust, pts: -redeem, type: 'redeem', ref: no, u: stamp, source: 'server' }), stamp, branch, user.company], db);
      }
      if (earn > 0) await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('points',$1,$2,$3,$4,$5) on conflict do nothing`, [`LP:${id}:earn`, JSON.stringify({ id: `LP:${id}:earn`, t: stamp, branchId: branch, cust, pts: earn, type: 'earn', ref: no, u: stamp, source: 'server' }), stamp, branch, user.company], db);
      if (Number(raw.earned || 0) !== earn || Number(raw.redeemPts || 0) !== redeem) ex.push({ kind: 'points_differ', detail: `Till said earn ${Number(raw.earned || 0)} / redeem ${Number(raw.redeemPts || 0)}; server used ${earn} / ${redeem}` });
      await q(`update records set data = data || $2::jsonb where coll = 'sales' and id = $1`, [id, JSON.stringify({ earned: earn, redeemPts: redeem })], db);
    }
    for (const e of ex) { const xid = rid('PX'); await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('pos_exceptions',$1,$2,$3,$4,$5)`, [xid, JSON.stringify({ id: xid, saleId: id, saleNo: no, branchId: branch, kind: e.kind, detail: e.detail, status: 'open', t: stamp, u: stamp, by: user.id }), stamp, branch, user.company], db); }
    await audit(ctx, { module: 'pos', entity: 'sale', record: id, action: 'upload', after: { no, total, exceptions: ex.length }, branch }, db);
    return { id, status: 'accepted', no, invoiceNo: invNo, points: ptsPosted, exceptions: ex };
  }

  async function upload(ctx, b) {
    const user = ctx.user; need(user, SELL, 'upload till sales');
    const branch = branchOf(user, b.branch), sales = Array.isArray(b.sales) ? b.sales : [];
    if (!sales.length) throw E('ERP_BAD_INPUT', 'Nothing to upload', 422); if (sales.length > MAX_BATCH) throw E('ERP_BAD_INPUT', `Upload at most ${MAX_BATCH} sales at a time`, 422);
    const results = [];
    for (const raw of sales) {
      try { results.push(await tx((db) => acceptOne(ctx, db, branch, raw))); }
      catch (e) { const w = e instanceof WmsError ? e : fromDb(e); results.push({ id: text(raw && raw.id, 60), status: 'rejected', code: w.code || 'POS_ERROR', error: w.message }); }
    }
    const c = (s) => results.filter((x) => x.status === s).length;
    return { accepted: c('accepted'), duplicate: c('duplicate'), rejected: c('rejected'), results };
  }


  // ---- a till return (refund / store credit) for a sale the server already holds ----
  const GA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  async function newGiftCode(db, user) { for (;;) { let c = 'GC-'; for (let i = 0; i < 8; i++) c += GA[Math.floor(Math.random() * GA.length)]; if (!(await q(`select 1 from records where coll = 'vouchers' and company_id = $1 and upper(data->>'code') = $2`, [user.company, c], db)).rows[0]) return c; } }
  async function returnOne(ctx, db, branch, raw) {
    const user = ctx.user, id = text(raw && raw.id, 60); if (!id) throw E('POS_BAD_RETURN', 'The return has no id', 422);
    await q('select pg_advisory_xact_lock(hashtextextended($1, 0))', ['pos:ret:' + id], db);
    const have = (await q(`select data from records where coll = 'returns' and id = $1 and company_id = $2`, [id, user.company], db)).rows[0];
    if (have) return { id, status: 'duplicate', no: have.data.no, giftCode: have.data.giftCode || '', exceptions: [] };
    const srcId = text(raw.srcId, 60);
    await q('select pg_advisory_xact_lock(hashtextextended($1, 0))', ['pos:' + srcId, 0].slice(0, 1), db);
    const src = (await q(`select data from records where coll = 'sales' and id = $1 and company_id = $2`, [srcId, user.company], db)).rows[0];
    if (!src) throw E('POS_SALE_MISSING', 'The sale being returned is not on the server yet. Upload the sale first.', 409);
    const sale = src.data; if (sale.branchId !== branch) throw E('POS_BRANCH', 'Return it at the branch where it was sold', 403);
    const no = text(raw.no, 40); if (!no) throw E('POS_BAD_RETURN', 'The return has no number', 422);
    const clash = (await q(`select 1 from records where coll = 'returns' and company_id = $1 and branch_id = $2 and data->>'no' = $3`, [user.company, branch, no], db)).rows[0];
    if (clash) throw E('POS_DUP_NO', `Return ${no} already exists with a different id`, 409);
    const method = text(raw.method, 10), restock = text(raw.restock, 10) || 'resale';
    if (!['1000', '1010', '2300'].includes(method)) throw E('POS_BAD_RETURN', 'Settlement must be cash, bank or store credit', 422);
    if (!['resale', 'inspect', 'damaged'].includes(restock)) throw E('POS_BAD_RETURN', 'Unknown goods condition', 422);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(raw.date || '') ? raw.date : day();
    const prior = (await q(`select data from records where coll = 'returns' and company_id = $1 and data->>'kind' = 'cust' and data->>'srcId' = $2`, [user.company, srcId], db)).rows.map((r) => r.data);
    const doneQ = (i) => prior.reduce((a, r) => a + (r.lines || []).filter((l) => l.i === i).reduce((s, l) => s + (Number(l.q) || 0), 0), 0);
    const sl = Array.isArray(sale.lines) ? sale.lines : [], items = [], seen = new Set();
    for (const x of Array.isArray(raw.lines) ? raw.lines : []) {
      const i = Number(x.i), k = num(x.q); const l = sl[i]; if (!Number.isInteger(i) || !l) throw E('POS_BAD_RETURN', 'A returned line is not on the sale', 422); if (seen.has(i)) throw E('POS_BAD_RETURN', 'A line is listed twice', 422); seen.add(i);
      if (!(k > 0)) throw E('POS_BAD_QTY', 'Return quantity must be above zero', 422);
      const left = r3(Number(l.q) - doneQ(i)); if (k > left + 1e-9) throw E('POS_OVER_RETURN', `Only ${left} of line ${i + 1} can still be returned`, 409);
      const f = k / Number(l.q); let lots = []; let n = k; const used = {}; for (const r of prior) for (const y of (r.lines || []).filter((z) => z.i === i)) for (const z of y.lots || []) used[z.lot] = (used[z.lot] || 0) + z.q;
      for (const s of (l.lots && l.lots.length ? l.lots : [{ lot: '', q: Number(l.q) }])) { const room = r3(Number(s.q) - (used[s.lot || ''] || 0)); if (room <= 0) continue; const t = r3(Math.min(room, n)); lots.push({ lot: s.lot || '', q: t }); n = r3(n - t); if (n <= 0) break; }
      if (n > 0) lots.push({ lot: '', q: n });
      items.push({ i, p: l.p, q: k, net: r2(Number(l.net) * f), tax: r2(Number(l.tax) * f), g: r2(Number(l.g) * f), cost: r2((Number(l.cost) || 0) * k), rv: r2((Number(l.rv) || 0) * f), lots });
    }
    if (!items.length) throw E('POS_BAD_RETURN', 'Nothing to return', 422);
    const net = r2(items.reduce((a, x) => a + x.net, 0)), tax = r2(items.reduce((a, x) => a + x.tax, 0)), total = r2(net + tax), cost = r2(items.reduce((a, x) => a + x.cost, 0));
    const ex = [], st = await settings(db, user), stamp = Date.now();
    if (Number(st.refundAbove) > 0 && total > Number(st.refundAbove) && !text(raw.apprBy, 80)) ex.push({ kind: 'refund_unapproved', detail: `Refund ${total} is above the limit ${st.refundAbove} and the till shows no supervisor approval` });
    let cp = 0, docKind = '', docId = '';
    if (sale.invId) {
      const iv = (await q(`select data from records where coll = 'invoices' and id = $1 and company_id = $2`, [sale.invId, user.company], db)).rows[0];
      if (iv) {
        const cred = (await q(`select coalesce(sum((data->>'credit')::numeric),0) as s from records where coll = 'returns' and company_id = $1 and data->>'docId' = $2`, [user.company, sale.invId], db)).rows[0].s;
        const pd = (await q(`select coalesce(sum((data->>'amt')::numeric),0) as s from records where coll = 'payments' and company_id = $1 and data->>'doc' = $2`, [user.company, sale.invId], db)).rows[0].s;
        const due = r2(Number(iv.data.total) - Number(cred) - Number(pd)); cp = r2(Math.min(total, Math.max(0, due))); if (cp > 0) { docKind = 'inv'; docId = sale.invId; }
      }
    }
    const loc = await shopLoc(db, user, branch); if (restock === 'resale' && !loc) throw E('POS_NO_SHOP', 'This branch has no shop-floor location', 409);
    let stockBack = false;
    if (restock === 'resale') { let n = 0; for (const x of items) for (const y of x.lots) await q('select public.wms_post_move($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [`posret:${id}:${n++}`, user.id, user.role, branch, x.p, loc, r3(y.q), 'return', no, x.cost / x.q, y.lot, true], db); stockBack = true; }
    if (restock === 'inspect') ex.push({ kind: 'return_to_inspect', detail: `${no}: goods are held back for inspection. No stock was put back. Restock or write off by hand.` });
    const L = [{ acc: '4020', dr: net }, { acc: '2200', dr: tax }, { acc: method, cr: r2(total - cp) }];
    if (cp > 0) L.push({ acc: '1100', cr: cp });
    if (stockBack) L.push({ acc: '1200', dr: cost }, { acc: '5000', cr: cost });
    const jr = await ledger.post(ctx, db, { branch, date, ref: no, memo: 'Sales return ' + sale.no, lines: L });
    let giftCode = ''; const amt = r2(total - cp);
    if (method === '2300' && amt > 0) {
      const want = text(raw.giftCode, 20).toUpperCase(); giftCode = /^GC-[A-HJ-NP-Z2-9]{8}$/.test(want) && !(await q(`select 1 from records where coll = 'vouchers' and company_id = $1 and upper(data->>'code') = $2`, [user.company, want], db)).rows[0] ? want : await newGiftCode(db, user); const vid = rid('VC');
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('vouchers',$1,$2,$3,$4,$5)`, [vid, JSON.stringify({ id: vid, kind: 'gift', code: giftCode, amt, to: '', note: 'Store credit for ' + no, on: true, branchId: branch, by: user.id, date, t: stamp, u: stamp, credit: true, source: 'server' }), stamp, branch, user.company], db);
    }
    const allDone = sl.every((l, i) => doneQ(i) + (items.find((x) => x.i === i)?.q || 0) >= Number(l.q) - 1e-4);
    if (sale.coupon && !sale.couponVoid && allDone) await q(`update records set data = data || '{"couponVoid":true}'::jsonb where coll = 'sales' and id = $1`, [srcId], db);
    let ptsPosted = 0;
    if (sale.custId && sale.custId !== 'P_walkin' && st.loyOn === true && Number(st.loyAmt) > 0) {
      ptsPosted = 1;
      const sNet = r2(sl.reduce((a, l) => a + (Number(l.net) || 0), 0)), back = -Math.round((Number(sale.earned) || 0) * (sNet ? net / sNet : 0)), lv = Number(st.loyVal) || 0, rest = lv ? Math.round(items.reduce((a, x) => a + x.rv, 0) / lv) : 0;
      for (const [t, pts] of [['reverse', back], ['restore', rest]]) if (pts) await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('points',$1,$2,$3,$4,$5) on conflict do nothing`, [`LP:${id}:${t}`, JSON.stringify({ id: `LP:${id}:${t}`, t: stamp, branchId: branch, cust: sale.custId, pts, type: t, ref: no, u: stamp, source: 'server' }), stamp, branch, user.company], db);
    }
    const data = { id, no, kind: 'cust', branchId: branch, date, t: stamp, srcType: 'sale', srcId, srcNo: sale.no, partnerId: sale.custId || 'P_walkin', lines: items, net, tax, total, reason: text(raw.reason, 100), restock, method, by: raw.by || user.id, apprBy: text(raw.apprBy, 80), docKind, docId, credit: cp, ...(giftCode ? { giftCode } : {}), journal: jr && jr.no, upBy: user.id, gw: 1, source: 'server', u: stamp };
    await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('returns',$1,$2,$3,$4,$5)`, [id, JSON.stringify(data), stamp, branch, user.company], db);
    for (const e of ex) { const xid = rid('PX'); await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('pos_exceptions',$1,$2,$3,$4,$5)`, [xid, JSON.stringify({ id: xid, saleId: srcId, saleNo: sale.no, returnNo: no, branchId: branch, kind: e.kind, detail: e.detail, status: 'open', t: stamp, u: stamp, by: user.id }), stamp, branch, user.company], db); }
    await audit(ctx, { module: 'pos', entity: 'return', record: id, action: 'upload', after: { no, srcNo: sale.no, total, method, exceptions: ex.length }, branch }, db);
    return { id, status: 'accepted', no, total, giftCode, points: ptsPosted, exceptions: ex };
  }
  async function uploadReturns(ctx, b) {
    const user = ctx.user; need(user, SELL, 'upload till returns');
    const branch = branchOf(user, b.branch), rows = Array.isArray(b.returns) ? b.returns : [];
    if (!rows.length) throw E('ERP_BAD_INPUT', 'Nothing to upload', 422); if (rows.length > MAX_BATCH) throw E('ERP_BAD_INPUT', `Upload at most ${MAX_BATCH} returns at a time`, 422);
    const results = [];
    for (const raw of rows) {
      try { results.push(await tx((db) => returnOne(ctx, db, branch, raw))); }
      catch (e) { const w = e instanceof WmsError ? e : fromDb(e); results.push({ id: text(raw && raw.id, 60), status: 'rejected', code: w.code || 'POS_ERROR', error: w.message }); }
    }
    const c = (s) => results.filter((x) => x.status === s).length;
    return { accepted: c('accepted'), duplicate: c('duplicate'), rejected: c('rejected'), results };
  }

  async function exceptions(user, P) {
    need(user, SEE, 'see till exceptions');
    const w = [`coll = 'pos_exceptions'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } else if (P.branch) { a.push(P.branch); w.push(`branch_id = $${a.length}`); }
    if (P.status) { a.push(P.status); w.push(`data->>'status' = $${a.length}`); }
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by u desc limit 500`, a)).rows.map((r) => r.data) };
  }
  async function resolve(ctx, id, b) {
    const user = ctx.user; need(user, BOSS, 'resolve till exceptions');
    return tx(async (db) => {
      const r = (await q(`select data, branch_id from records where coll = 'pos_exceptions' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0];
      if (!r) throw E('ERP_NOT_FOUND', 'No such exception', 404); if (user.branch && user.branch !== 'ALL' && r.branch_id !== user.branch) throw E('ERP_FORBIDDEN', 'Another branch', 403);
      if (r.data.status !== 'open') throw E('POS_CLOSED', 'Already resolved', 409);
      const note = text(b.note, 300); if (!note) throw E('ERP_BAD_INPUT', 'Write a short note saying what was done', 422);
      const stamp = Date.now(), d = { ...r.data, status: 'resolved', note, resolvedBy: user.id, resolvedAt: stamp, u: stamp };
      await q(`update records set data = $2, u = $3 where coll = 'pos_exceptions' and id = $1`, [id, JSON.stringify(d), stamp], db);
      await audit(ctx, { module: 'pos', entity: 'exception', record: id, action: 'resolve', after: { note }, branch: r.branch_id }, db);
      return { exception: { id, ...d } };
    });
  }
  async function summary(user, P) {
    need(user, SEE, 'see the till summary');
    const branch = branchOf(user, P.branch), d = /^\d{4}-\d{2}-\d{2}$/.test(P.date || '') ? P.date : day();
    const rows = (await q(`select data from records where coll = 'sales' and company_id = $1 and branch_id = $2 and data->>'date' = $3`, [user.company, branch, d])).rows.map((r) => r.data);
    const by = {}; for (const s of rows) for (const p of s.pays || []) by[p.m] = r2((by[p.m] || 0) + p.amt);
    const open = Number((await q(`select count(*) as c from records where coll = 'pos_exceptions' and company_id = $1 and branch_id = $2 and data->>'status' = 'open'`, [user.company, branch])).rows[0].c);
    return { branch, date: d, count: rows.length, fromServer: rows.filter((s) => s.source === 'server').length, total: r2(rows.reduce((a, s) => a + (s.total || 0), 0)), tax: r2(rows.reduce((a, s) => a + (s.tax || 0), 0)), byMethod: by, openExceptions: open };
  }
  return { catalogue, upload, uploadReturns, exceptions, resolveException: resolve, summary };
}
