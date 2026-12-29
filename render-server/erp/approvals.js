// Approval workflow engine + in-app notifications (foundation slice 2).
// All decisions are made here, on the server, inside one transaction with the request row locked.
// The browser only asks; it never says who may approve, what the amount is, or what state a request is in.
import { WmsError } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const text = (v, max = 200) => (v == null ? '' : String(v).trim().slice(0, max));

export function makeApprovals(pool, audit) {
  const tx = async (fn) => {
    const c = await pool.connect();
    try { await c.query('begin'); const out = await fn(c); await c.query('commit'); return out; }
    catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); }
  };
  const L = (user) => user.branch && user.branch !== 'ALL' ? user.branch : null;

  async function notify(db, company, userIds, n) {
    for (const uid of [...new Set(userIds)]) {
      if (!uid) continue;
      await db.query('insert into erp_notification(company_id,user_id,kind,title,body,link,request_id) values ($1,$2,$3,$4,$5,$6,$7)',
        [company, uid, n.kind, n.title, n.body || null, n.link ? JSON.stringify(n.link) : null, n.requestId || null]);
      try {   // a copy by email or text when the person has contact details (needs migration 021); a failure here never blocks the approval
        await db.query('savepoint ntf');
        await db.query(`insert into erp_outbox(company_id,channel,to_addr,subject,body,ref) select $2, 'email', email, $3, $4, 'notification' from erp_contact where user_id = $1 and email is not null`, [uid, company, String(n.title).slice(0, 200), String(n.body || n.title).slice(0, 2000)]);
        await db.query(`insert into erp_outbox(company_id,channel,to_addr,subject,body,ref) select $2, 'sms', phone, null, $3, 'notification' from erp_contact where user_id = $1 and phone is not null`, [uid, company, String(n.title).slice(0, 300)]);
        await db.query('release savepoint ntf');
      } catch { await db.query('rollback to savepoint ntf').catch(() => {}); }
    }
  }
  // people who can act at this level now: users holding a step role (branch rule applies) plus anyone with an active delegation from such a user
  async function approversFor(db, req, level) {
    const { rows: steps } = await db.query('select role from erp_approval_step where policy_id = $1 and level = $2', [req.policy_id, level]);
    const roles = steps.map((s) => s.role); if (!roles.length) return [];
    const { rows } = await db.query(`select id from profiles where active and company_id = $1 and role = any($2) and (branch_id = 'ALL' or branch_id is null or $3::text is null or branch_id = $3)`, [req.company_id, roles, req.branch_id]);
    const ids = rows.map((r) => r.id);
    if (ids.length) {
      const d = await db.query('select to_user from erp_delegation where active and from_user = any($1) and valid_from <= now() and valid_to >= now()', [ids]);
      for (const r of d.rows) ids.push(r.to_user);
    }
    return ids.filter((i) => i !== req.requested_by || !req.separation);
  }
  const link = (req) => ({ page: 'inbox', request: req.id });
  const nowPlus = (h) => (h ? `now() + ($1::int || ' hours')::interval` : null);

  async function findPolicy(db, company, module, entity, amount, branch) {
    const { rows } = await db.query(`select * from erp_approval_policy where active and company_id = $1 and module = $2 and entity = $3 and min_amount <= $4 and (max_amount is null or $4 <= max_amount) and (branch_id is null or branch_id = $5::text)
      order by (branch_id is not null) desc, min_amount desc, created_at limit 1`, [company, module, entity, amount, branch || null]);
    return rows[0] || null;
  }
  // levels needed: walk levels upward, stop at the first level whose every step covers the amount (null limit = unlimited)
  async function levelsFor(db, policy, amount) {
    const { rows } = await db.query('select level, approval_limit from erp_approval_step where policy_id = $1 order by level', [policy.id]);
    const byLevel = new Map(); for (const r of rows) { if (!byLevel.has(r.level)) byLevel.set(r.level, []); byLevel.get(r.level).push(r.approval_limit); }
    const out = [];
    for (const [lv, lims] of [...byLevel].sort((a, b) => a[0] - b[0])) { out.push(lv); if (lims.every((x) => x == null || num(x) >= amount)) break; }
    return out;
  }

  // module services call this with a server-computed amount
  async function submit(ctx, b, db0) {
    const user = ctx.user;
    const module = text(b.module, 40), entity = text(b.entity, 60), record = text(b.record, 120);
    const amount = b.amount == null ? 0 : num(b.amount);
    if (!module || !entity || !record) throw E('ERP_BAD_INPUT', 'module, entity and record are required', 422);
    if (!(amount >= 0)) throw E('ERP_BAD_INPUT', 'amount must be zero or more', 422);
    const branch = b.branch || L(user) || null;
    if (L(user) && branch !== L(user)) throw E('ERP_FORBIDDEN', 'You can only submit for your own branch', 403);
    const run = async (db) => {
      const policy = await findPolicy(db, user.company, module, entity, amount, branch);
      if (!policy) return { required: false, status: 'not_required' };
      const levels = await levelsFor(db, policy, amount);
      if (!levels.length) throw E('ERP_APPROVAL_POLICY_EMPTY', 'The matching policy has no approval steps', 409);
      let version = 1; if (b.resubmitOf) {
        const old = (await db.query('select * from erp_approval_request where id = $1 and company_id = $2 for update', [b.resubmitOf, user.company])).rows[0];
        if (!old) throw E('ERP_NOT_FOUND', 'Request not found', 404);
        if (old.requested_by !== user.id && user.role !== 'admin') throw E('ERP_FORBIDDEN', 'Only the requester can resubmit', 403);
        if (!['rejected', 'expired', 'cancelled'].includes(old.status)) throw E('ERP_APPROVAL_STATE', 'Only a rejected, expired or cancelled request can be resubmitted', 409);
        if (old.record_id !== record || old.module !== module || old.entity !== entity) throw E('ERP_BAD_INPUT', 'Resubmit must be for the same record', 422);
        version = old.version + 1;
      }
      let ins;
      try {
        ins = await db.query(`insert into erp_approval_request(company_id,branch_id,module,entity,record_id,amount,policy_id,levels,current_level,version,resubmit_of,requested_by,requested_by_name,payload,reason,separation,expires_at,escalate_at)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, ${policy.expire_hours ? `now() + interval '${parseInt(policy.expire_hours, 10)} hours'` : 'null'}, ${policy.escalate_hours ? `now() + interval '${parseInt(policy.escalate_hours, 10)} hours'` : 'null'}) returning *`,
          [user.company, branch, module, entity, record, amount, policy.id, levels, levels[0], version, b.resubmitOf || null, user.id, user.name || null, JSON.stringify(b.payload || {}), text(b.reason, 500) || null, policy.separation]);
      } catch (e) { if (e.code === '23505') throw E('ERP_APPROVAL_OPEN', 'This record already has a request waiting for approval', 409); throw e; }
      const req = ins.rows[0];
      await db.query('insert into erp_approval_action(request_id,level,user_id,user_name,role,action,comment,request_id_http) values ($1,$2,$3,$4,$5,$6,$7,$8)', [req.id, null, user.id, user.name, user.role, b.resubmitOf ? 'resubmit' : 'submit', text(b.reason, 500) || null, ctx.requestId || null]);
      await audit(ctx, { module: 'approvals', entity: 'request', record: req.id, action: b.resubmitOf ? 'resubmit' : 'submit', after: { module, entity, record, amount, levels, version }, branch }, db);
      await notify(db, user.company, await approversFor(db, req, levels[0]), { kind: 'approval_needed', title: `Approval needed: ${entity} ${record}`, body: `${user.name || 'A user'} asks for approval, amount ${amount}`, link: link(req), requestId: req.id });
      return { required: true, status: 'pending', request: req };
    };
    return db0 ? run(db0) : tx(run);
  }

  // what capacity (step role) can this user act in on this request right now?
  async function capacity(db, user, req) {
    if (req.status !== 'pending') return null;
    const { rows: steps } = await db.query('select role, required from erp_approval_step where policy_id = $1 and level = $2', [req.policy_id, req.current_level]);
    const { rows: acts } = await db.query(`select user_id, on_behalf_of, role from erp_approval_action where request_id = $1 and level = $2 and action = 'approve'`, [req.id, req.current_level]);
    const done = (uid) => acts.some((a) => a.user_id === uid || a.on_behalf_of === uid);
    if (req.branch_id && L(user) && L(user) !== req.branch_id) return null;
    if (req.separation && req.requested_by === user.id) return null;
    if (done(user.id)) return null;
    const open = (role) => { const st = steps.find((s) => s.role === role); return st && acts.filter((a) => a.role === role).length < st.required; };
    if (open(user.role)) return { role: user.role, onBehalfOf: null };
    if (req.escalated_level === req.current_level && user.role === 'admin') return { role: 'admin', onBehalfOf: null, escalated: true };
    const { rows: dels } = await db.query(`select d.from_user, p.role, p.branch_id from erp_delegation d join profiles p on p.id = d.from_user where d.active and d.to_user = $1 and d.company_id = $2 and d.valid_from <= now() and d.valid_to >= now() and p.active`, [user.id, user.company]);
    for (const d of dels) if (open(d.role) && !done(d.from_user) && !(req.separation && d.from_user === req.requested_by)) return { role: d.role, onBehalfOf: d.from_user };
    return null;
  }

  async function decide(ctx, id, b) {
    const user = ctx.user; const decision = text(b.decision, 10); const comment = text(b.comment, 1000);
    if (!['approve', 'reject'].includes(decision)) throw E('ERP_BAD_INPUT', 'decision must be approve or reject', 422);
    if (decision === 'reject' && !comment) throw E('ERP_BAD_INPUT', 'A reason is required to reject', 422);
    return tx(async (db) => {
      const req = (await db.query('select * from erp_approval_request where id = $1 and company_id = $2 for update', [id, user.company])).rows[0];
      if (!req) throw E('ERP_NOT_FOUND', 'Request not found', 404);
      if (req.status !== 'pending') throw E('ERP_APPROVAL_STATE', `This request is already ${req.status}`, 409);
      if (req.separation && req.requested_by === user.id) throw E('ERP_APPROVAL_SEPARATION', 'You cannot decide your own request', 403);
      const cap = await capacity(db, user, req);
      if (!cap) throw E('ERP_APPROVAL_NOT_ALLOWED', 'You are not an approver for this step, or you already decided it', 403);
      await db.query('insert into erp_approval_action(request_id,level,user_id,user_name,role,action,comment,on_behalf_of,request_id_http) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [id, req.current_level, user.id, user.name, cap.role, decision, comment || null, cap.onBehalfOf, ctx.requestId || null]);
      if (cap.onBehalfOf) await db.query(`insert into erp_approval_action(request_id,level,user_id,user_name,role,action,comment,on_behalf_of,request_id_http) values ($1,$2,$3,$4,$5,'delegate_used',$6,$7,$8)`, [id, req.current_level, user.id, user.name, cap.role, 'acting for a delegator', cap.onBehalfOf, ctx.requestId || null]);
      let status = 'pending', current = req.current_level;
      if (decision === 'reject') status = 'rejected';
      else {
        const { rows: steps } = await db.query('select role, required from erp_approval_step where policy_id = $1 and level = $2', [req.policy_id, req.current_level]);
        const { rows: acts } = await db.query(`select role from erp_approval_action where request_id = $1 and level = $2 and action = 'approve'`, [id, req.current_level]);
        const satisfied = cap.escalated || steps.every((s) => acts.filter((a) => a.role === s.role).length >= s.required);
        if (satisfied) {
          const next = req.levels[req.levels.indexOf(req.current_level) + 1];
          if (next == null) status = 'approved'; else current = next;
        }
      }
      const moved = current !== req.current_level;
      await db.query(`update erp_approval_request set status = $2, current_level = $3, decided_at = case when $2 <> 'pending' then now() end, escalated_level = case when $4 then null else escalated_level end where id = $1`, [id, status, current, moved]);
      await audit(ctx, { module: 'approvals', entity: 'request', record: id, action: decision, before: { status: req.status, level: req.current_level }, after: { status, level: current, on_behalf_of: cap.onBehalfOf }, branch: req.branch_id, reason: comment || null }, db);
      const fresh = { ...req, current_level: current };
      if (status === 'approved') await notify(db, user.company, [req.requested_by], { kind: 'approval_approved', title: `Approved: ${req.entity} ${req.record_id}`, body: comment || null, link: link(req), requestId: id });
      else if (status === 'rejected') await notify(db, user.company, [req.requested_by], { kind: 'approval_rejected', title: `Rejected: ${req.entity} ${req.record_id}`, body: comment, link: link(req), requestId: id });
      else if (moved) await notify(db, user.company, await approversFor(db, fresh, current), { kind: 'approval_needed', title: `Approval needed: ${req.entity} ${req.record_id}`, body: `Next level, amount ${req.amount}`, link: link(req), requestId: id });
      return { status, current_level: current };
    });
  }

  async function cancel(ctx, id, b) {
    const user = ctx.user;
    return tx(async (db) => {
      const req = (await db.query('select * from erp_approval_request where id = $1 and company_id = $2 for update', [id, user.company])).rows[0];
      if (!req) throw E('ERP_NOT_FOUND', 'Request not found', 404);
      if (req.requested_by !== user.id && user.role !== 'admin') throw E('ERP_FORBIDDEN', 'Only the requester or an administrator can cancel', 403);
      if (req.status !== 'pending') throw E('ERP_APPROVAL_STATE', `This request is already ${req.status}`, 409);
      await db.query(`update erp_approval_request set status = 'cancelled', decided_at = now() where id = $1`, [id]);
      await db.query(`insert into erp_approval_action(request_id,level,user_id,user_name,role,action,comment,request_id_http) values ($1,$2,$3,$4,$5,'cancel',$6,$7)`, [id, req.current_level, user.id, user.name, user.role, text(b.comment, 500) || null, ctx.requestId || null]);
      await audit(ctx, { module: 'approvals', entity: 'request', record: id, action: 'cancel', before: { status: 'pending' }, after: { status: 'cancelled' }, branch: req.branch_id }, db);
      return { status: 'cancelled' };
    });
  }
  async function resubmit(ctx, id, b) {
    const old = (await pool.query('select module, entity, record_id, amount, branch_id, payload from erp_approval_request where id = $1 and company_id = $2', [id, ctx.user.company])).rows[0];
    if (!old) throw E('ERP_NOT_FOUND', 'Request not found', 404);
    return submit(ctx, { module: old.module, entity: old.entity, record: old.record_id, amount: b.amount == null ? old.amount : b.amount, branch: old.branch_id, payload: b.payload || old.payload, reason: b.reason, resubmitOf: id });
  }

  // background: expire old requests, escalate slow ones (notify administrators once per level)
  async function runDue() {
    return tx(async (db) => {
      const ex = (await db.query(`select * from erp_approval_request where status = 'pending' and expires_at <= now() for update skip locked`)).rows;
      for (const r of ex) {
        await db.query(`update erp_approval_request set status = 'expired', decided_at = now() where id = $1`, [r.id]);
        await db.query(`insert into erp_approval_action(request_id,level,action,comment) values ($1,$2,'expire','No decision before the expiry time')`, [r.id, r.current_level]);
        await audit({ user: { company: r.company_id }, source: 'job' }, { module: 'approvals', entity: 'request', record: r.id, action: 'expire', after: { status: 'expired' }, branch: r.branch_id }, db);
        await notify(db, r.company_id, [r.requested_by], { kind: 'approval_expired', title: `Expired: ${r.entity} ${r.record_id}`, body: 'No one decided in time. You can resubmit it.', link: link(r), requestId: r.id });
      }
      const es = (await db.query(`select * from erp_approval_request where status = 'pending' and escalate_at <= now() and (escalated_level is null or escalated_level <> current_level) for update skip locked`)).rows;
      for (const r of es) {
        await db.query('update erp_approval_request set escalated_level = current_level, escalate_at = null where id = $1', [r.id]);
        await db.query(`insert into erp_approval_action(request_id,level,action,comment) values ($1,$2,'escalate','Waiting too long, administrators told')`, [r.id, r.current_level]);
        await audit({ user: { company: r.company_id }, source: 'job' }, { module: 'approvals', entity: 'request', record: r.id, action: 'escalate', after: { level: r.current_level }, branch: r.branch_id }, db);
        const admins = (await db.query(`select id from profiles where active and company_id = $1 and role = 'admin'`, [r.company_id])).rows.map((x) => x.id);
        await notify(db, r.company_id, admins, { kind: 'approval_escalated', title: `Escalated: ${r.entity} ${r.record_id}`, body: `Waiting at level ${r.current_level}, amount ${r.amount}`, link: link(r), requestId: r.id });
      }
      return { expired: ex.length, escalated: es.length };
    });
  }

  async function get(user, id) {
    const req = (await pool.query('select * from erp_approval_request where id = $1 and company_id = $2', [id, user.company])).rows[0];
    if (!req) throw E('ERP_NOT_FOUND', 'Request not found', 404);
    const lim = L(user);
    if (lim && req.branch_id && req.branch_id !== lim && req.requested_by !== user.id) throw E('ERP_NOT_FOUND', 'Request not found', 404);
    const history = (await pool.query('select id, at, level, user_name, role, action, comment, on_behalf_of from erp_approval_action where request_id = $1 order by id', [id])).rows;
    const steps = req.policy_id ? (await pool.query('select level, role, required, approval_limit from erp_approval_step where policy_id = $1 order by level, role', [req.policy_id])).rows : [];
    const can = await capacity(pool, user, req);
    return { request: req, history, steps, can_decide: !!can };
  }
  async function list(user, p) {
    const lim = L(user); const w = ['company_id = $1'], a = [user.company];
    if (lim) { a.push(lim); w.push(`(branch_id is null or branch_id = $${a.length} or requested_by = '${user.id}')`); }
    if (p.requested) w.push(`requested_by = '${user.id}'`);
    if (p.status || p.mine === 'pending') { a.push(p.mine === 'pending' ? 'pending' : text(p.status, 20)); w.push(`status = $${a.length}`); }
    for (const k of ['module', 'entity']) if (p[k]) { a.push(text(p[k], 60)); w.push(`${k} = $${a.length}`); }
    const { rows } = await pool.query(`select * from erp_approval_request where ${w.join(' and ')} order by created_at desc limit 300`, a);
    if (p.mine !== 'pending') return { rows };
    const mine = []; for (const r of rows) if (await capacity(pool, user, r)) mine.push(r);
    return { rows: mine };
  }
  async function check(user, module, entity, record) {
    const r = (await pool.query('select id, status, version, decided_at from erp_approval_request where company_id = $1 and module = $2 and entity = $3 and record_id = $4 order by created_at desc limit 1', [user.company, module, entity, record])).rows[0];
    return r ? { found: true, id: r.id, status: r.status, approved: r.status === 'approved', version: r.version } : { found: false, approved: false };
  }

  // policies (administrators)
  async function createPolicy(ctx, b) {
    const user = ctx.user; const module = text(b.module, 40), entity = text(b.entity, 60), name = text(b.name, 120);
    if (!module || !entity || !name) throw E('ERP_BAD_INPUT', 'name, module and entity are required', 422);
    const steps = Array.isArray(b.steps) ? b.steps : [];
    if (!steps.length || steps.length > 20) throw E('ERP_BAD_INPUT', 'Give 1 to 20 approval steps', 422);
    const clean = steps.map((s) => ({ level: parseInt(s.level, 10), role: text(s.role, 40), required: s.required == null ? 1 : parseInt(s.required, 10), limit: s.limit == null || s.limit === '' ? null : num(s.limit) }));
    for (const s of clean) if (!(s.level >= 1) || !s.role || !(s.required >= 1) || (s.limit != null && !(s.limit >= 0))) throw E('ERP_BAD_INPUT', 'Each step needs a level, role, count and an optional limit', 422);
    const min = b.min_amount == null ? 0 : num(b.min_amount), max = b.max_amount == null || b.max_amount === '' ? null : num(b.max_amount);
    if (!(min >= 0) || (max != null && !(max >= min))) throw E('ERP_BAD_INPUT', 'Amount range is not valid', 422);
    return tx(async (db) => {
      const p = (await db.query(`insert into erp_approval_policy(company_id,module,entity,name,min_amount,max_amount,branch_id,separation,expire_hours,escalate_hours,created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
        [user.company, module, entity, name, min, max, b.branch_id || null, b.separation !== false, b.expire_hours ? parseInt(b.expire_hours, 10) : null, b.escalate_hours ? parseInt(b.escalate_hours, 10) : null, user.id])).rows[0];
      for (const s of clean) await db.query('insert into erp_approval_step(policy_id,level,role,required,approval_limit) values ($1,$2,$3,$4,$5) on conflict (policy_id,level,role) do update set required = excluded.required, approval_limit = excluded.approval_limit', [p.id, s.level, s.role, s.required, s.limit]);
      await audit(ctx, { module: 'approvals', entity: 'policy', record: p.id, action: 'create', after: { ...b }, branch: null }, db);
      return { policy: p };
    });
  }
  async function listPolicies(user) {
    const { rows } = await pool.query(`select p.*, coalesce((select json_agg(s order by s.level, s.role) from erp_approval_step s where s.policy_id = p.id), '[]') as steps from erp_approval_policy p where company_id = $1 order by module, entity, min_amount`, [user.company]);
    return { rows };
  }
  async function setPolicyActive(ctx, id, active) {
    const { rowCount } = await pool.query('update erp_approval_policy set active = $3 where id = $1 and company_id = $2', [id, ctx.user.company, !!active]);
    if (!rowCount) throw E('ERP_NOT_FOUND', 'Policy not found', 404);
    await audit(ctx, { module: 'approvals', entity: 'policy', record: id, action: active ? 'activate' : 'deactivate', after: { active: !!active } });
    return { ok: true };
  }
  // delegations
  async function createDelegation(ctx, b) {
    const user = ctx.user; const to = text(b.to_user, 60);
    const from = user.role === 'admin' && b.from_user ? text(b.from_user, 60) : user.id;
    const to_ = (await pool.query('select id, active from profiles where id::text = $1 and company_id = $2', [to, user.company])).rows[0];
    if (!to_ || !to_.active) throw E('ERP_BAD_INPUT', 'Choose an active colleague', 422);
    if (to_.id === from) throw E('ERP_BAD_INPUT', 'You cannot delegate to yourself', 422);
    const vf = b.valid_from ? new Date(b.valid_from) : new Date(), vt = new Date(b.valid_to);
    if (isNaN(vt) || isNaN(vf) || vt <= vf) throw E('ERP_BAD_INPUT', 'valid_to must be after valid_from', 422);
    const d = (await pool.query('insert into erp_delegation(company_id,from_user,to_user,valid_from,valid_to) values ($1,$2,$3,$4,$5) returning *', [user.company, from, to_.id, vf, vt])).rows[0];
    await audit(ctx, { module: 'approvals', entity: 'delegation', record: d.id, action: 'create', after: { from, to: to_.id, valid_to: vt } });
    return { delegation: d };
  }
  async function listDelegations(user) {
    const { rows } = await pool.query('select * from erp_delegation where company_id = $1 and active and (from_user = $2 or to_user = $2 or $3) order by created_at desc', [user.company, user.id, user.role === 'admin']);
    return { rows };
  }
  async function endDelegation(ctx, id) {
    const { rowCount } = await pool.query('update erp_delegation set active = false where id = $1 and company_id = $2 and (from_user = $3 or $4)', [id, ctx.user.company, ctx.user.id, ctx.user.role === 'admin']);
    if (!rowCount) throw E('ERP_NOT_FOUND', 'Delegation not found', 404);
    await audit(ctx, { module: 'approvals', entity: 'delegation', record: id, action: 'end' });
    return { ok: true };
  }
  // notifications (in-app). Other channels stay queued; nothing here claims delivery.
  async function notifications(user, p) {
    const { rows } = await pool.query(`select id, kind, title, body, link, request_id, created_at, read_at from erp_notification where user_id = $1 and channel = 'in_app' ${p.unread ? 'and read_at is null' : ''} order by created_at desc limit 100`, [user.id]);
    return { rows };
  }
  async function unreadCount(user) { return { count: (await pool.query(`select count(*)::int c from erp_notification where user_id = $1 and channel = 'in_app' and read_at is null`, [user.id])).rows[0].c }; }
  async function markRead(user, b) {
    if (b.all) await pool.query(`update erp_notification set read_at = now() where user_id = $1 and read_at is null`, [user.id]);
    else if (Array.isArray(b.ids) && b.ids.length) await pool.query(`update erp_notification set read_at = now() where user_id = $1 and id::text = any($2) and read_at is null`, [user.id, b.ids.map(String).slice(0, 200)]);
    return unreadCount(user);
  }
  return { submit, decide, cancel, resubmit, runDue, get, list, check, createPolicy, listPolicies, setPolicyActive, createDelegation, listDelegations, endDelegation, notifications, unreadCount, markRead, notify };
}
