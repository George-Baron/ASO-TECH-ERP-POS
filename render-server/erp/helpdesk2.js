// Helpdesk extra: email the customer from a ticket. The message goes through the message queue; the ticket keeps a note of what was sent.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const EDIT = ['admin', 'manager', 'sales', 'sales_mgr', 'supervisor'];

export function makeHelpdesk2(pool, audit, getNotify) {
  const q = (s, p, db = pool) => db.query(s, p);
  async function email(ctx, id, b) {
    const user = ctx.user; if (!EDIT.includes(user.role)) throw E('ERP_FORBIDDEN', 'Your role cannot email customers from tickets', 403);
    const msg = text(b.message, 1500); if (!msg) throw E('TKT_TEXT', 'Write the message', 422);
    const c = await pool.connect();
    try {
      await c.query('begin');
      const r = (await q(`select data from records where coll = 'tickets' and id = $1 and company_id = $2 for update`, [id, user.company], c)).rows[0];
      if (!r) throw E('TKT_NOT_FOUND', 'No such ticket', 404); const t = r.data;
      if (user.branch && user.branch !== 'ALL' && t.branchId !== user.branch) throw E('ERP_FORBIDDEN', 'That ticket belongs to another branch', 403);
      if (t.status === 'closed') throw E('TKT_CLOSED', 'A closed ticket is final', 409);
      const cust = t.custId ? (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [t.custId, user.company], c)).rows[0]?.data : null;
      const to = text(b.to, 160) || text(cust && cust.email, 160);
      if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw E('DOC_NO_EMAIL', 'There is no valid email address for this customer. Type one in, or add it to the customer.', 422);
      const notify = getNotify(), s = (await q(`select data from records where coll = '_settings' and company_id = $1 limit 1`, [user.company], c)).rows[0]?.data || {}, co = text(s.company || s.name || s.biz, 80) || 'ASO-TECH SERVICES';
      const mid = await notify.enqueue(user.company, 'email', to, `Ticket ${t.no}: ${t.title}`, `${cust && cust.name ? 'Dear ' + cust.name + ',\n\n' : ''}${msg}\n\nTicket: ${t.no}\n${co}`, `ticket:${t.no}`, c);
      if (!mid) throw E('DOC_NO_EMAIL', 'That email address was not accepted', 422);
      const n = { ...t, u: Date.now(), notes: [...(t.notes || []), { t: Date.now(), by: user.name || user.id, txt: `Emailed ${to}: ${msg.slice(0, 200)}` }] };
      await q(`update records set data = $2, u = $3 where coll = 'tickets' and id = $1 and company_id = $4`, [id, JSON.stringify(n), n.u, user.company], c);
      await audit(ctx, { module: 'helpdesk', entity: 'ticket', record: id, action: 'email', after: { to, message: mid }, branch: t.branchId }, c);
      await c.query('commit');
      return { queued: true, to, ticket: n, channels: notify.channels(), note: notify.channels().email ? 'Queued. It goes out within a minute.' : 'Queued, but no email service is set up yet, so it will wait until the admin connects one.' };
    } catch (e) { await c.query('rollback').catch(() => {}); throw fromDb(e); } finally { c.release(); }
  }
  return { email };
}
