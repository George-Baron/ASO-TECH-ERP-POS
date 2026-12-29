// Email and SMS channels: a queue (erp_outbox) plus provider adapters chosen by server settings.
// Email: Resend-style HTTP API (RESEND_API_KEY, EMAIL_FROM). SMS: Twilio-style API (TWILIO_SID, TWILIO_TOKEN, SMS_FROM).
// Without provider settings messages stay queued and the screen says so. Nothing is sent from the browser and no provider key is ever shown.
import { WmsError, fromDb } from '../wms/errors.js';
const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
export function makeNotify(pool, audit, env = {}, fetchImpl = fetch) {
  const q = (s, p) => pool.query(s, p);
  const only = (u) => { if (u.role !== 'admin') throw E('ERP_FORBIDDEN', 'Only an administrator can do this', 403); };
  const channels = () => ({ email: !!(env.RESEND_API_KEY && env.EMAIL_FROM), sms: !!(env.TWILIO_SID && env.TWILIO_TOKEN && env.SMS_FROM) });
  async function enqueue(company, channel, to, subject, body, ref, db) {
    const addr = text(to, 160); if (!addr) return null;
    if (channel === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addr)) return null;
    if (channel === 'sms' && !/^\+?[0-9 ()-]{7,20}$/.test(addr)) return null;
    return (await (db || pool).query(`insert into erp_outbox(company_id,channel,to_addr,subject,body,ref) values ($1,$2,$3,$4,$5,$6) returning id`, [company, channel, addr, text(subject, 200) || null, text(body, 2000), text(ref, 80) || null])).rows[0].id;
  }
  async function sendOne(m) {
    if (m.channel === 'email') {
      const r = await fetchImpl(env.EMAIL_API_URL || 'https://api.resend.com/emails', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.RESEND_API_KEY }, body: JSON.stringify({ from: env.EMAIL_FROM, to: [m.to_addr], subject: m.subject || 'Notice', text: m.body }) });
      if (!r.ok) throw new Error('email provider answered ' + r.status);
    } else {
      const base = env.SMS_API_URL || `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_SID)}/Messages.json`;
      const r = await fetchImpl(base, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: 'Basic ' + Buffer.from(env.TWILIO_SID + ':' + env.TWILIO_TOKEN).toString('base64') }, body: new URLSearchParams({ To: m.to_addr, From: env.SMS_FROM, Body: m.body }).toString() });
      if (!r.ok) throw new Error('sms provider answered ' + r.status);
    }
  }
  // sends queued messages (oldest first, at most 25, 5 tries each); returns counts
  async function flush() {
    const on = channels(), res = { sent: 0, failed: 0, waiting: 0 };
    const rows = (await q(`select * from erp_outbox where status = 'queued' and tries < 5 order by id limit 25`)).rows;
    for (const m of rows) {
      if (!on[m.channel]) { res.waiting++; continue; }
      try { await sendOne(m); await q(`update erp_outbox set status = 'sent', sent_at = now(), tries = tries + 1, last_error = null where id = $1`, [m.id]); res.sent++; }
      catch (e) { const dead = m.tries + 1 >= 5; await q(`update erp_outbox set tries = tries + 1, last_error = $2, status = $3 where id = $1`, [m.id, String(e.message).slice(0, 200), dead ? 'failed' : 'queued']); res.failed++; }
    }
    return res;
  }
  async function list(user, p) {
    only(user); const lim = Math.min(Math.max(parseInt(p.limit, 10) || 50, 1), 200);
    const rows = (await q(`select id, channel, to_addr, subject, status, tries, last_error, ref, created_at, sent_at from erp_outbox where company_id = $1 ${p.status ? 'and status = $3' : ''} order by id desc limit $2`, p.status ? [user.company, lim, text(p.status, 10)] : [user.company, lim])).rows;
    return { rows, channels: channels() };
  }
  async function test(ctx, b) {
    only(ctx.user); const ch = b.channel === 'sms' ? 'sms' : 'email';
    const id = await enqueue(ctx.user.company, ch, b.to, 'Test message from ASO-TECH', 'This is a test message. If you can read it, the ' + ch + ' channel works.', 'test');
    if (!id) throw E('ADM_BAD_INPUT', ch === 'email' ? 'That email address does not look right' : 'That phone number does not look right', 422);
    const r = await flush(); await audit(ctx, { module: 'admin', entity: 'outbox', record: String(id), action: 'test', after: { channel: ch } });
    return { ok: true, id, channels: channels(), ...r };
  }
  const w = (f) => async (...a) => { try { return await f(...a); } catch (e) { throw e instanceof WmsError ? e : fromDb(e); } };
  return { enqueue, flush: w(flush), list: w(list), test: w(test), channels };
}
