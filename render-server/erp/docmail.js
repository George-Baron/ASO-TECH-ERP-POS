// Emailing and printing quotations and purchase orders. Email goes through the message queue (notify.js); the print view is a
// plain page the browser prints or saves as PDF. Prices and totals are read from the saved record, never from the request.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const SELL = ['admin', 'manager', 'sales'], BUY = ['admin', 'manager', 'purchasing'];

export function makeDocMail(pool, audit, getNotify) {
  const q = (s, p) => pool.query(s, p);
  const wrap = async (fn) => { try { return await fn(); } catch (e) { throw fromDb(e); } };
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const seeBranch = (user, b) => !user.branch || user.branch === 'ALL' || user.branch === b;
  const load = async (coll, user, id) => { const r = (await q(`select data from records where coll = $1 and id = $2 and company_id = $3`, [coll, id, user.company])).rows[0]; if (!r || r.data.del || !seeBranch(user, r.data.branchId)) throw E('ERP_NOT_FOUND', 'Document not found', 404); return r.data; };
  const partner = async (user, id) => (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [id, user.company])).rows[0]?.data || {};
  const names = async (user, ids) => { const out = {}; if (!ids.length) return out; for (const r of (await q(`select id, data->>'name' as n, data->>'sku' as sku from records where coll = 'products' and company_id = $1 and id = any($2::text[])`, [user.company, ids])).rows) out[r.id] = r.n || r.id; return out; };
  const company = async (user) => { const s = (await q(`select data from records where coll = '_settings' and id = 'main' and company_id = $1`, [user.company])).rows[0]?.data || {}; return text(s.company || s.name || s.biz, 80) || 'ASO-TECH SERVICES'; };
  const calc = (o, kind) => {
    const rows = (o.lines || []).map((l) => {
      const price = kind === 'quote' ? Number(l.price) : Number(l.c), q = Number(l.q), d = Number(l.d) || 0, cp = Number(l.cp) || 0, tr = kind === 'quote' ? Number(l.tr) || 0 : 0;
      const net = Math.max(0, q * price * (1 - d / 100) - cp); return { p: l.p, q, price, d, net: r2(net), tax: r2(net * tr / 100) };
    });
    const net = r2(rows.reduce((a, x) => a + x.net, 0)), tax = r2(rows.reduce((a, x) => a + x.tax, 0)); return { rows, net, tax, total: r2(net + tax + (kind === 'quote' ? Number(o.fee) || 0 : 0)) };
  };
  async function view(kind, ctx, id, b = {}) {
    const user = ctx.user, isQ = kind === 'quote';
    need(user, isQ ? SELL : BUY, isQ ? 'send quotations' : 'send purchase orders');
    const o = await load(isQ ? 'quotes' : 'po', user, id);
    const who = await partner(user, isQ ? o.custId : o.vendorId), t = calc(o, kind), nm = await names(user, (o.lines || []).map((l) => l.p)), co = await company(user);
    return { user, isQ, o, who, t, nm, co, to: text(b.to, 160) || text(who.email, 160) };
  }
  // text of the email: short, plain, from the saved record
  function body(v) {
    const { isQ, o, who, t, nm, co } = v;
    const lines = t.rows.map((x, i) => `${i + 1}. ${nm[x.p] || x.p}  x ${x.q}  @ ${money(x.price)}${x.d ? ` (-${x.d}%)` : ''}  = ${money(x.net)}`);
    const head = isQ ? `Dear ${who.name || 'customer'},\n\nHere is quotation ${o.no} from ${co}${o.valid ? `, valid until ${o.valid}` : ''}.\n` : `Dear ${who.name || 'supplier'},\n\nPlease supply the goods on purchase order ${o.no} from ${co}.\n`;
    const foot = `\nTotal: ${money(t.total)}${isQ && t.tax ? ` (includes tax ${money(t.tax)})` : ''}\n${o.note ? `\nNote: ${o.note}\n` : ''}\nThank you.\n${co}`;
    return `${head}\n${lines.join('\n')}\n${foot}`.slice(0, 1990);
  }
  async function send(kind, ctx, id, b) {
    return wrap(async () => {
      const v = await view(kind, ctx, id, b), { isQ, o, user } = v, notify = getNotify();
      if (isQ && !['sent', 'accepted'].includes(o.status)) throw E('DOC_NOT_READY', `Quotation ${o.no} is ${o.status}. Send it for approval first, then email it.`, 409);
      if (!isQ && !['confirmed', 'partial'].includes(o.status)) throw E('DOC_NOT_READY', `Purchase order ${o.no} is ${o.status}. Approve it before emailing the supplier.`, 409);
      if (!v.to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.to)) throw E('DOC_NO_EMAIL', `There is no valid email address for ${isQ ? 'this customer' : 'this supplier'}. Type one in, or add it to the contact.`, 422);
      const subject = `${isQ ? 'Quotation' : 'Purchase order'} ${o.no} from ${v.co}`;
      const mid = await notify.enqueue(user.company, 'email', v.to, subject, body(v), `${kind}:${o.no}`);
      if (!mid) throw E('DOC_NO_EMAIL', 'That email address was not accepted', 422);
      await audit(ctx, { module: isQ ? 'sales' : 'procurement', entity: kind, record: id, action: 'email', after: { to: v.to, no: o.no, message: mid }, branch: o.branchId });
      return { queued: true, message: mid, to: v.to, subject, channels: notify.channels(), note: notify.channels().email ? 'Queued. It goes out within a minute.' : 'Queued, but no email service is set up yet, so it will wait until the administrator adds one (Render settings RESEND_API_KEY and EMAIL_FROM).' };
    });
  }
  async function print(kind, ctx, id) {
    return wrap(async () => {
      const v = await view(kind, ctx, id), { isQ, o, who, t, nm, co } = v;
      const rows = t.rows.map((x, i) => `<tr><td>${i + 1}</td><td>${esc(nm[x.p] || x.p)}</td><td class="n">${x.q}</td><td class="n">${money(x.price)}</td><td class="n">${x.d || ''}</td><td class="n">${money(x.net)}</td></tr>`).join('');
      const html = `<!doctype html><meta charset="utf-8"><title>${esc(o.no)}</title><style>body{font:14px/1.45 system-ui,sans-serif;margin:32px;color:#111}h1{margin:0 0 4px}table{border-collapse:collapse;width:100%;margin-top:16px}th,td{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left}.n{text-align:right}.t{margin-top:12px;text-align:right}@media print{button{display:none}}</style>
<button onclick="print()">Print or save as PDF</button><h1>${isQ ? 'Quotation' : 'Purchase order'} ${esc(o.no)}</h1><div>${esc(co)}</div><p>Date: ${esc(o.date || '')}${isQ && o.valid ? ` &nbsp; Valid until: ${esc(o.valid)}` : ''}<br>${isQ ? 'Customer' : 'Supplier'}: <b>${esc(who.name || '')}</b>${who.address ? '<br>' + esc(who.address) : ''}${who.email ? '<br>' + esc(who.email) : ''}</p>
<table><tr><th>#</th><th>Item</th><th class="n">Qty</th><th class="n">${isQ ? 'Price' : 'Cost'}</th><th class="n">Disc %</th><th class="n">Amount</th></tr>${rows}</table>
<div class="t">${isQ ? `Subtotal ${money(t.net)}<br>Tax ${money(t.tax)}<br>` : ''}<b>Total ${money(t.total)}</b></div>${o.note ? `<p>Note: ${esc(o.note)}</p>` : ''}`;
      return { html, no: o.no };
    });
  }
  return { quoteEmail: (c, id, b) => send('quote', c, id, b), quotePrint: (c, id) => print('quote', c, id), poEmail: (c, id, b) => send('po', c, id, b), poPrint: (c, id) => print('po', c, id) };
}
