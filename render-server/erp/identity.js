// Sign-in history and temporary lock (foundation slice 3).
// Honest scope: people sign in directly with Supabase Auth, so this server cannot stop a password guess made straight at Supabase.
// What it does: records sign-ins and reported failures, and refuses ALL /erp/v1 requests from a locked user. Administrators can lock and unlock.
// Real password-guess limits, password length and MFA are Supabase Auth settings the owner switches on (docs/IDENTITY_SETTINGS.md).
import { WmsError } from '../wms/errors.js';
const MAX_FAILS = 5, WINDOW_MIN = 15, LOCK_MIN = 15;
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));

export function makeIdentity(pool, audit) {
  const q = (s, p) => pool.query(s, p);
  async function lockInfo(userId) {
    const { rows } = await q('select locked_until, reason from erp_user_lock where user_id = $1 and locked_until > now()', [userId]);
    return rows[0] || null;
  }
  async function success(ctx, meta) {
    const u = ctx.user;
    await q('insert into erp_login_event(user_id,username,kind,ip,user_agent,request_id) values ($1,$2,$3,$4,$5,$6)', [u.id, u.name || null, 'success', meta.ip, meta.ua, ctx.requestId]);
    return { ok: true };
  }
  // called without a sign-in: the answer never says whether the username exists
  async function failed(username, meta) {
    const name = text(username, 80).toLowerCase(); if (!name) return { ok: true };
    const p = (await q('select id from public.profiles where lower(username) = $1 and active', [name])).rows[0];
    await q('insert into erp_login_event(user_id,username,kind,ip,user_agent) values ($1,$2,$3,$4,$5)', [p ? p.id : null, name, 'failed', meta.ip, meta.ua]);
    if (p) {
      const n = (await q(`select count(*)::int c from erp_login_event where user_id = $1 and kind = 'failed' and at > now() - ($2 || ' minutes')::interval and at > coalesce((select max(at) from erp_login_event where user_id = $1 and kind in ('success','unlocked')), '-infinity')`, [p.id, String(WINDOW_MIN)])).rows[0].c;
      if (n >= MAX_FAILS) {
        await q(`insert into erp_user_lock(user_id,locked_until,reason) values ($1, now() + ($2 || ' minutes')::interval, $3) on conflict (user_id) do update set locked_until = excluded.locked_until, reason = excluded.reason, locked_at = now()`, [p.id, String(LOCK_MIN), `${n} failed sign-ins`]);
        await q('insert into erp_login_event(user_id,username,kind,ip,user_agent) values ($1,$2,$3,$4,$5)', [p.id, name, 'locked', meta.ip, meta.ua]);
        await audit({ user: { id: null, company: 'MAIN' }, source: 'auth' }, { module: 'identity', entity: 'user', record: p.id, action: 'auto_lock', after: { fails: n, minutes: LOCK_MIN } });
      }
    }
    return { ok: true };
  }
  async function history(user, p) {
    const lim = Math.min(Math.max(parseInt(p.limit, 10) || 50, 1), 200);
    const all = user.role === 'admin' && p.all;
    const { rows } = all
      ? await q(`select e.id, e.at, e.username, e.kind, e.ip, e.user_agent from erp_login_event e left join public.profiles pr on pr.id = e.user_id where pr.company_id = $1 or e.user_id is null order by e.id desc limit $2`, [user.company, lim])
      : await q('select id, at, username, kind, ip, user_agent from erp_login_event where user_id = $1 order by id desc limit $2', [user.id, lim]);
    return { rows };
  }
  async function locks(user) {
    const { rows } = await q(`select l.user_id, pr.username, pr.name, l.locked_until, l.reason from erp_user_lock l join public.profiles pr on pr.id = l.user_id where l.locked_until > now() and pr.company_id = $1 order by l.locked_at desc`, [user.company]);
    return { rows };
  }
  async function lock(ctx, b) {
    const id = text(b.user_id, 60); const mins = Math.min(Math.max(parseInt(b.minutes, 10) || 60, 1), 60 * 24 * 30);
    const t = (await q('select id from public.profiles where id::text = $1 and company_id = $2', [id, ctx.user.company])).rows[0];
    if (!t) throw new WmsError('ERP_NOT_FOUND', 'User not found', 404);
    if (t.id === ctx.user.id) throw new WmsError('ERP_BAD_INPUT', 'You cannot lock yourself', 422);
    await q(`insert into erp_user_lock(user_id,locked_until,reason) values ($1, now() + ($2 || ' minutes')::interval, $3) on conflict (user_id) do update set locked_until = excluded.locked_until, reason = excluded.reason, locked_at = now()`, [t.id, String(mins), text(b.reason, 200) || 'Locked by administrator']);
    await q('insert into erp_login_event(user_id,kind) values ($1,$2)', [t.id, 'locked']);
    await audit(ctx, { module: 'identity', entity: 'user', record: t.id, action: 'lock', after: { minutes: mins }, reason: text(b.reason, 200) || null });
    return { ok: true };
  }
  async function unlock(ctx, b) {
    const id = text(b.user_id, 60);
    const t = (await q('select id from public.profiles where id::text = $1 and company_id = $2', [id, ctx.user.company])).rows[0];
    if (!t) throw new WmsError('ERP_NOT_FOUND', 'User not found', 404);
    await q('delete from erp_user_lock where user_id = $1', [t.id]);
    await q('insert into erp_login_event(user_id,kind) values ($1,$2)', [t.id, 'unlocked']);
    await audit(ctx, { module: 'identity', entity: 'user', record: t.id, action: 'unlock' });
    return { ok: true };
  }
  return { lockInfo, success, failed, history, locks, lock, unlock };
}
