// Administration (module 19): users, access limits, branches, numbering, settings, module cut-over, message outbox.
// Administrator only (cut-over and settings are readable by everyone signed in). The server validates every value; nothing here trusts the browser.
// Creating a login or resetting a password needs the Supabase service key. That key lives only in the server's environment (SUPABASE_SERVICE_KEY), never in the app.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
export const ROLE_LIST = ['admin', 'manager', 'purchasing', 'warehouse', 'sales', 'accounts', 'cashier', 'supervisor', 'inventory', 'purchasing_mgr', 'sales_mgr', 'production', 'hr', 'driver', 'projects', 'auditor'];
export const CUT_ONLY = ['posgw'];   // cut-over keys that are not menu modules
export const MODULES = ['pos', 'po', 'stock', 'wms', 'mfg', 'sales', 'crm', 'hr', 'proj', 'desk', 'log', 'rpt', 'acct'];
const KINDS = ['warehouse', 'shop'];
// setting name -> [kind, min, max] (numbers) or [kind, maxLength] (text) or [kind] (flag)
const SETTINGS = { taxRate: ['n', 0, 100], payDays: ['n', 0, 365], payPension: ['n', 0, 100], payTax: ['n', 0, 100], maxDisc: ['n', 0, 100], refundAbove: ['n', 0, 1e9], lockMin: ['n', 1, 1440], poApprove: ['n', 0, 1e12], matchTol: ['n', 0, 100], termsDays: ['n', 0, 365], fyStart: ['n', 1, 12], loyPer: ['n', 0, 1e6], loyAmt: ['n', 0, 1e9], loyVal: ['n', 0, 1e6], loyMin: ['n', 0, 1e9], loyMax: ['n', 0, 100], baseCode: ['t', 8], loyOn: ['b'], posGateway: ['b'] };

export function makeAdmin(pool, audit, env = {}, fetchImpl = fetch) {
  const q = (s, p, db) => (db || pool).query(s, p);
  const only = (user) => { if (user.role !== 'admin') throw E('ERP_FORBIDDEN', 'Only an administrator can do this', 403); };
  const domain = () => String(env.ASO_EMAIL_DOMAIN || 'aso-tech.app').toLowerCase();
  const sbUrl = () => String(env.SUPABASE_URL || '').replace(/\/$/, '');
  const adminApi = async (method, path, body) => {
    if (!sbUrl() || !env.SUPABASE_SERVICE_KEY) throw E('ADM_NO_SERVICE_KEY', 'Creating logins and resetting passwords from here needs SUPABASE_SERVICE_KEY set in the server settings (Render). Until then use Settings → Users & roles.', 501);
    const r = await fetchImpl(sbUrl() + '/auth/v1/admin' + path, { method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.SUPABASE_SERVICE_KEY, apikey: env.SUPABASE_SERVICE_KEY }, body: body ? JSON.stringify(body) : undefined });
    let j = {}; try { j = await r.json(); } catch {}
    if (!r.ok) throw E('ADM_AUTH_API', (j && (j.msg || j.message || j.error_description)) ? 'The login service said: ' + String(j.msg || j.message || j.error_description).slice(0, 160) : 'The login service refused the request', r.status === 422 ? 422 : 502);
    return j;
  };
  const adminCount = async (company, exceptId, db) => Number((await q(`select count(*) c from public.profiles where company_id = $1 and role = 'admin' and active and id::text <> $2`, [company, exceptId || ''], db)).rows[0].c);
  const branchOk = async (company, b, db) => b === 'ALL' || !!(await q(`select 1 from records where coll = 'branches' and id = $1 and company_id = $2`, [b, company], db)).rows[0];

  // ---- users ----
  async function users(user) {
    only(user);
    const rows = (await q(`select p.id, p.username, p.name, p.role, p.branch_id as branch, p.active, p.created_at,
        (select max(at) from erp_login_event e where e.user_id = p.id and e.kind = 'success') as last_login,
        (select locked_until from erp_user_lock l where l.user_id = p.id and l.locked_until > now()) as locked_until,
        coalesce((select array_agg(module order by module) from erp_access_deny d where d.user_id = p.id), '{}') as denied,
        c.email, c.phone
      from public.profiles p left join erp_contact c on c.user_id = p.id where p.company_id = $1 order by p.created_at, p.username`, [user.company])).rows;
    return { rows, roles: ROLE_LIST, serviceKey: !!(sbUrl() && env.SUPABASE_SERVICE_KEY) };
  }
  async function userUpdate(ctx, id, b) {
    const user = ctx.user; only(user);
    const db = await pool.connect();
    try {
      await db.query('begin');
      const cur = (await q(`select id, username, name, role, branch_id, active from public.profiles where id::text = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0];
      if (!cur) throw E('ERP_NOT_FOUND', 'User not found', 404);
      const next = { name: cur.name, role: cur.role, branch_id: cur.branch_id, active: cur.active };
      if (b.name !== undefined) { next.name = text(b.name, 80); if (!next.name) throw E('ADM_BAD_INPUT', 'Name is required', 422); }
      if (b.role !== undefined) { if (!ROLE_LIST.includes(b.role)) throw E('ADM_BAD_ROLE', 'Unknown role', 422); next.role = b.role; }
      if (b.branch !== undefined) { const br = text(b.branch, 60); if (!(await branchOk(user.company, br, db))) throw E('ADM_BAD_BRANCH', 'That branch does not exist', 422); next.branch_id = br; }
      if (b.active !== undefined) next.active = !!b.active;
      const losingAdmin = cur.role === 'admin' && cur.active && (next.role !== 'admin' || !next.active);
      if (losingAdmin) {
        if (cur.id === user.id) throw E('ADM_SELF', 'You cannot remove your own administrator access. Ask another administrator.', 409);
        if ((await adminCount(user.company, cur.id, db)) < 1) throw E('ADM_LAST_ADMIN', 'This is the last active administrator', 409);
      }
      if (cur.id === user.id && !next.active) throw E('ADM_SELF', 'You cannot switch off your own account', 409);
      await q('update public.profiles set name = $2, role = $3, branch_id = $4, active = $5 where id = $1', [cur.id, next.name, next.role, next.branch_id, next.active], db);
      await audit(ctx, { module: 'admin', entity: 'user', record: cur.id, action: 'update', before: { name: cur.name, role: cur.role, branch: cur.branch_id, active: cur.active }, after: { name: next.name, role: next.role, branch: next.branch_id, active: next.active }, reason: text(b.reason, 200) || null }, db);
      if (b.email !== undefined || b.phone !== undefined) {
        const email = b.email === undefined ? undefined : text(b.email, 160).toLowerCase(), phone = b.phone === undefined ? undefined : text(b.phone, 30);
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw E('ADM_BAD_INPUT', 'That email address does not look right', 422);
        if (phone && !/^\+?[0-9 ()-]{7,20}$/.test(phone)) throw E('ADM_BAD_INPUT', 'That phone number does not look right', 422);
        await q(`insert into erp_contact(user_id,email,phone) values ($1,$2,$3) on conflict (user_id) do update set email = coalesce($4, erp_contact.email), phone = coalesce($5, erp_contact.phone), updated_at = now()`, [cur.id, email || null, phone || null, email === undefined ? null : email || null, phone === undefined ? null : phone || null], db);
      }
      await db.query('commit');
      if (cur.active && !next.active && sbUrl() && env.SUPABASE_SERVICE_KEY) { try { await adminApi('PUT', '/users/' + cur.id, { ban_duration: '876000h' }); } catch {} }
      if (!cur.active && next.active && sbUrl() && env.SUPABASE_SERVICE_KEY) { try { await adminApi('PUT', '/users/' + cur.id, { ban_duration: 'none' }); } catch {} }
      return { ok: true };
    } catch (e) { await db.query('rollback').catch(() => {}); throw e instanceof WmsError ? e : fromDb(e); } finally { db.release(); }
  }
  async function userCreate(ctx, b) {
    const user = ctx.user; only(user);
    const un = text(b.username, 40).toLowerCase(), name = text(b.name, 80), role = b.role || 'sales', branch = text(b.branch || 'ALL', 60), pw = String(b.password || '');
    if (!/^[a-z0-9._-]{3,40}$/.test(un)) throw E('ADM_BAD_INPUT', 'Username: 3 to 40 letters, numbers, dot, dash or underscore', 422);
    if (!name) throw E('ADM_BAD_INPUT', 'Name is required', 422);
    if (!ROLE_LIST.includes(role)) throw E('ADM_BAD_ROLE', 'Unknown role', 422);
    if (pw.length < 10) throw E('ADM_WEAK_PASSWORD', 'The password must be at least 10 characters', 422);
    if (!(await branchOk(user.company, branch))) throw E('ADM_BAD_BRANCH', 'That branch does not exist', 422);
    if ((await q('select 1 from public.profiles where lower(username) = $1', [un])).rows[0]) throw E('ADM_USERNAME_TAKEN', 'That username is already used', 409);
    const made = await adminApi('POST', '/users', { email: un + '@' + domain(), password: pw, email_confirm: true });
    const id = made.id || (made.user && made.user.id); if (!id) throw E('ADM_AUTH_API', 'The login service did not return the new user', 502);
    try {
      await q('insert into public.profiles(id,username,name,role,branch_id,active,company_id) values ($1,$2,$3,$4,$5,true,$6)', [id, un, name, role, branch, user.company]);
    } catch (e) { try { await adminApi('DELETE', '/users/' + id); } catch {} throw fromDb(e); }
    await audit(ctx, { module: 'admin', entity: 'user', record: id, action: 'create', after: { username: un, name, role, branch } });
    return { ok: true, id };
  }
  async function passwordReset(ctx, id, b) {
    const user = ctx.user; only(user);
    const pw = String(b.password || ''); if (pw.length < 10) throw E('ADM_WEAK_PASSWORD', 'The password must be at least 10 characters', 422);
    const t = (await q('select id, username from public.profiles where id::text = $1 and company_id = $2', [id, user.company])).rows[0];
    if (!t) throw E('ERP_NOT_FOUND', 'User not found', 404);
    await adminApi('PUT', '/users/' + t.id, { password: pw });
    await audit(ctx, { module: 'admin', entity: 'user', record: t.id, action: 'password_reset' });   // the password itself is never logged
    return { ok: true };
  }

  // ---- access limits ----
  async function accessList(user) {
    only(user);
    const rows = (await q(`select p.id as user_id, p.username, p.name, p.role, p.active, coalesce((select array_agg(module order by module) from erp_access_deny d where d.user_id = p.id), '{}') as denied
      from public.profiles p where p.company_id = $1 order by p.username`, [user.company])).rows;
    return { rows, modules: MODULES };
  }
  async function accessSet(ctx, b) {
    const user = ctx.user; only(user);
    const mod = text(b.module, 10), uid = text(b.user_id, 60), allowed = b.allowed !== false;
    if (!MODULES.includes(mod)) throw E('ADM_BAD_MODULE', 'Unknown module', 422);
    const t = (await q('select id, role from public.profiles where id::text = $1 and company_id = $2', [uid, user.company])).rows[0];
    if (!t) throw E('ERP_NOT_FOUND', 'User not found', 404);
    if (t.id === user.id) throw E('ADM_SELF', 'You cannot limit your own access', 409);
    if (allowed) await q('delete from erp_access_deny where user_id = $1 and module = $2', [t.id, mod]);
    else await q('insert into erp_access_deny(user_id,module,reason,set_by) values ($1,$2,$3,$4) on conflict (user_id, module) do update set reason = excluded.reason, set_by = excluded.set_by, at = now()', [t.id, mod, text(b.reason, 200) || null, user.id]);
    await audit(ctx, { module: 'admin', entity: 'access', record: t.id, action: allowed ? 'allow' : 'deny', after: { module: mod }, reason: text(b.reason, 200) || null });
    return { ok: true };
  }

  // ---- branches ----
  async function branches(user) {
    const rows = (await q(`select b.id, b.data->>'name' as name, b.data->>'code' as code, coalesce(b.data->>'kind', 'shop') as kind, not coalesce((b.data->>'inactive')::boolean, false) as active,
        (select count(*)::int from public.profiles p where p.branch_id = b.id and p.active) as users from records b where b.coll = 'branches' and b.company_id = $1 order by b.data->>'code'`, [user.company])).rows;
    return { rows };
  }
  async function branchSave(ctx, id, b) {
    const user = ctx.user; only(user);
    const db = await pool.connect();
    try {
      await db.query('begin');
      let cur = null;
      if (id) { cur = (await q(`select id, data from records where coll = 'branches' and id = $1 and company_id = $2 for update`, [id, user.company], db)).rows[0]; if (!cur) throw E('ERP_NOT_FOUND', 'Branch not found', 404); }
      const data = { ...(cur ? cur.data : {}) };
      if (b.name !== undefined) { data.name = text(b.name, 80); if (!data.name) throw E('ADM_BAD_INPUT', 'Name is required', 422); }
      if (b.kind !== undefined) { if (!KINDS.includes(b.kind)) throw E('ADM_BAD_INPUT', 'Kind must be warehouse or shop', 422); data.kind = b.kind; }
      if (!cur) {
        const code = text(b.code, 10).toUpperCase(); if (!/^[A-Z0-9]{2,10}$/.test(code)) throw E('ADM_BAD_INPUT', 'Code: 2 to 10 capital letters or digits', 422);
        if (!data.name) throw E('ADM_BAD_INPUT', 'Name is required', 422);
        if ((await q(`select 1 from records where coll = 'branches' and company_id = $1 and upper(data->>'code') = $2`, [user.company, code], db)).rows[0]) throw E('ADM_CODE_TAKEN', 'That branch code is already used', 409);
        data.code = code; data.kind = data.kind || 'shop'; id = 'BR-' + code;
        if ((await q(`select 1 from records where coll = 'branches' and id = $1`, [id], db)).rows[0]) throw E('ADM_CODE_TAKEN', 'That branch code is already used', 409);
      } else if (b.code !== undefined && String(b.code).toUpperCase() !== String(data.code || '').toUpperCase()) throw E('ADM_CODE_LOCKED', 'A branch code cannot change, because it is printed in document numbers', 409);
      if (b.active !== undefined) {
        const off = !b.active;
        if (off && cur && Number((await q(`select count(*) c from public.profiles where branch_id = $1 and active`, [id], db)).rows[0].c) > 0) throw E('ADM_BRANCH_IN_USE', 'Move or switch off the users of this branch first', 409);
        if (off && Number((await q(`select count(*) c from records where coll = 'branches' and company_id = $1 and id <> $2 and not coalesce((data->>'inactive')::boolean, false)`, [user.company, id || ''], db)).rows[0].c) < 1) throw E('ADM_LAST_BRANCH', 'This is the last active branch', 409);
        data.inactive = off;
      }
      data.id = id;
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('branches',$1,$2,$3,$1,$4) on conflict (coll,id) do update set data = excluded.data, u = excluded.u`, [id, JSON.stringify(data), Date.now(), user.company], db);
      await audit(ctx, { module: 'admin', entity: 'branch', record: id, action: cur ? 'update' : 'create', before: cur ? cur.data : null, after: data }, db);
      await db.query('commit');
      return { ok: true, id };
    } catch (e) { await db.query('rollback').catch(() => {}); throw e instanceof WmsError ? e : fromDb(e); } finally { db.release(); }
  }

  // ---- numbering ----
  async function numbering(user) {
    only(user);
    return { rows: (await q('select branch_id as branch, key, period, next_value from erp_sequence where company_id = $1 order by key, branch_id, period', [user.company])).rows };
  }
  async function numberingSet(ctx, b) {
    const user = ctx.user; only(user);
    const key = text(b.key, 20), next = Math.floor(Number(b.next));
    if (!Number.isFinite(next) || next < 1 || next > 1e9) throw E('ADM_BAD_INPUT', 'The next number must be a whole number from 1 to 1,000,000,000', 422);
    const row = (await q(`select next_value from erp_sequence where company_id = $1 and branch_id = $2 and key = $3 and period = $4`, [user.company, text(b.branch, 60), key, text(b.period, 20)])).rows[0];
    if (!row) throw E('ERP_NOT_FOUND', 'That counter does not exist yet', 404);
    if (next <= Number(row.next_value)) throw E('ADM_SEQ_BACK', 'A counter can only move forward, otherwise a number could be used twice', 409);
    await q(`update erp_sequence set next_value = $5 where company_id = $1 and branch_id = $2 and key = $3 and period = $4`, [user.company, text(b.branch, 60), key, text(b.period, 20), next]);
    await audit(ctx, { module: 'admin', entity: 'numbering', record: key, action: 'advance', before: { next: Number(row.next_value) }, after: { next, branch: text(b.branch, 60) }, reason: text(b.reason, 200) || null });
    return { ok: true };
  }

  // ---- settings ----
  async function settings(user) {
    const d = (await q(`select data from records where coll = '_settings' and id = 'main' and company_id = $1`, [user.company])).rows[0];
    const c = (await q('select name from erp_company where id = $1', [user.company])).rows[0];
    const all = (d && d.data) || {}, out = {}; for (const k of Object.keys(SETTINGS)) if (all[k] !== undefined) out[k] = all[k];
    return { settings: out, companyName: c ? c.name : '', editable: Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => [k, v[0]])) };
  }
  async function settingsSave(ctx, b) {
    const user = ctx.user; only(user);
    const patch = {};
    for (const [k, v] of Object.entries(b.settings || {})) {
      const def = SETTINGS[k]; if (!def) throw E('ADM_BAD_SETTING', `"${k}" is not a setting that can be changed here`, 422);
      if (def[0] === 'n') { const n = Number(v); if (v === '' || v === null || !Number.isFinite(n) || n < def[1] || n > def[2]) throw E('ADM_BAD_SETTING', `${k} must be a number from ${def[1]} to ${def[2]}`, 422); patch[k] = n; }
      else if (def[0] === 'b') { if (typeof v !== 'boolean') throw E('ADM_BAD_SETTING', `${k} must be on or off`, 422); patch[k] = v; }
      else { const t = text(v, def[1]); if (!t) throw E('ADM_BAD_SETTING', `${k} cannot be empty`, 422); patch[k] = t.toUpperCase(); }
    }
    const name = b.companyName === undefined ? null : text(b.companyName, 120);
    if (name === '') throw E('ADM_BAD_SETTING', 'The company name cannot be empty', 422);
    if (!Object.keys(patch).length && !name) throw E('ADM_BAD_SETTING', 'Nothing to change', 422);
    const before = (await q(`select data from records where coll = '_settings' and id = 'main' and company_id = $1`, [user.company])).rows[0];
    const was = {}; for (const k of Object.keys(patch)) was[k] = before && before.data ? before.data[k] : null;
    if (Object.keys(patch).length) await q(`insert into records(coll,id,data,u,company_id) values ('_settings','main',$1,$2,$3) on conflict (coll,id) do update set data = records.data || excluded.data, u = excluded.u`, [JSON.stringify(patch), Date.now(), user.company]);
    if (name) await q('update erp_company set name = $2 where id = $1', [user.company, name]);
    await audit(ctx, { module: 'admin', entity: 'settings', record: 'main', action: 'update', before: was, after: { ...patch, ...(name ? { companyName: name } : {}) }, reason: text(b.reason, 200) || null });
    return { ok: true };
  }

  // ---- module cut-over: once a module is cut over, the app hides its older browser tools for everyone ----
  async function cutover(user) {
    const rows = (await q('select module, active from erp_cutover where company_id = $1', [user.company])).rows;
    return { modules: [...MODULES, ...CUT_ONLY], active: rows.filter((r) => r.active).map((r) => r.module) };
  }
  async function cutoverSet(ctx, b) {
    const user = ctx.user; only(user);
    const mod = text(b.module, 10); if (![...MODULES, ...CUT_ONLY].includes(mod)) throw E('ADM_BAD_MODULE', 'Unknown module', 422);
    const on = b.active !== false;
    await q('insert into erp_cutover(company_id,module,active,set_by) values ($1,$2,$3,$4) on conflict (company_id,module) do update set active = excluded.active, set_by = excluded.set_by, at = now()', [user.company, mod, on, user.id]);
    await audit(ctx, { module: 'admin', entity: 'cutover', record: mod, action: on ? 'cut_over' : 'revert' });
    return { ok: true };
  }

  const w = (f) => async (...a) => { try { return await f(...a); } catch (e) { throw e instanceof WmsError ? e : fromDb(e); } };
  return { users: w(users), userUpdate, userCreate: w(userCreate), passwordReset: w(passwordReset), accessList: w(accessList), accessSet: w(accessSet), branches: w(branches), branchSave, numbering: w(numbering), numberingSet: w(numberingSet), settings: w(settings), settingsSave: w(settingsSave), cutover: w(cutover), cutoverSet: w(cutoverSet) };
}
