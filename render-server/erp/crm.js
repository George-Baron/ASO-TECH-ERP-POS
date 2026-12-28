// CRM service (module 7): leads, pipeline, contact history, win to customer, customer overview.
// Records stay in the shapes the app uses: leads (with comms inside), comms (customer contact history), partners.
// Server decides: numbering, stage rules, who may change a lead, duplicate customers on win, forecast weights.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const EDIT = ['admin', 'manager', 'sales'];
const VIEW = ['admin', 'manager', 'sales', 'accounts'];
const BOSS = ['admin', 'manager'];
const STAGES = ['new', 'contacted', 'qualified', 'proposal', 'won', 'lost'];
const WEIGHT = { new: 10, contacted: 25, qualified: 50, proposal: 75, won: 100, lost: 0 };
const KINDS = ['call', 'email', 'visit', 'whatsapp', 'note'];
const day = () => new Date().toISOString().slice(0, 10);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');

export function makeCrm(pool, audit) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const rid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const branchOf = (user, b) => {
    const want = text(b, 60);
    if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; }
    if (!want) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); return want;
  };
  const seeBranch = (user, b) => !(user.branch && user.branch !== 'ALL' && b !== user.branch);
  const numberFor = async (db, user, branch, key) => { const code = text((await q(`select data from records where coll = 'branches' and id = $1`, [branch], db)).rows[0]?.data.code, 10) || branch; return (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, key, '', `${key}-${code}-S`, 4], db)).rows[0].n; };
  const getLead = async (db, user, id, lock) => {
    const r = (await q(`select data from records where coll = 'leads' and id = $1 and company_id = $2${lock ? ' for update' : ''}`, [id, user.company], db)).rows[0];
    if (!r) throw E('ERP_NOT_FOUND', 'No such lead', 404); if (!seeBranch(user, r.data.branchId)) throw E('ERP_FORBIDDEN', 'That lead belongs to another branch', 403); return r.data;
  };
  const canTouch = (user, l) => { if (!BOSS.includes(user.role) && l.owner !== user.id) throw E('ERP_FORBIDDEN', 'Only the owner of a lead or a manager can change it', 403); };
  const save = (db, user, l) => q(`update records set data = $2, u = $3 where coll = 'leads' and id = $1 and company_id = $4`, [l.id, JSON.stringify(l), l.u, user.company], db);

  function clean(b, partial) {
    const o = {};
    for (const [k, n] of [['name', 120], ['company', 120], ['phone', 40], ['email', 120], ['source', 60]]) if (!partial || b[k] !== undefined) o[k] = text(b[k], n);
    if (!partial || b.value !== undefined) { const v = b.value === '' || b.value == null ? 0 : num(b.value); if (!(v >= 0)) throw E('CRM_BAD_VALUE', 'Expected value cannot be negative', 422); o.value = r2(v); }
    if (!partial || b.next !== undefined) { if (b.next && !isDay(b.next)) throw E('ERP_BAD_INPUT', 'Next follow-up must be a date', 422); o.next = b.next || ''; }
    if (o.email && !/^\S+@\S+\.\S+$/.test(o.email)) throw E('CRM_BAD_EMAIL', 'That email address does not look right', 422);
    return o;
  }

  async function leadCreate(ctx, b) {
    const user = ctx.user; need(user, EDIT, 'create leads'); const branch = branchOf(user, b.branch), o = clean(b, false);
    if (!o.name) throw E('CRM_NAME', 'Contact name is required', 422);
    return tx(async (db) => {
      const dup = o.email || o.phone ? (await q(`select data from records where coll = 'leads' and company_id = $1 and data->>'stage' not in ('won','lost') and ((nullif($2,'') is not null and lower(data->>'email') = lower($2)) or (nullif($3,'') is not null and data->>'phone' = $3)) limit 1`, [user.company, o.email, o.phone], db)).rows[0] : null;
      if (dup && !b.allowDuplicate) throw E('CRM_DUPLICATE', `An open lead (${dup.data.no}, ${dup.data.name}) already has this email or phone`, 409);
      const stamp = Date.now(), id = rid('LD'), no = await numberFor(db, user, branch, 'LEAD');
      const l = { id, no, branchId: branch, ...o, stage: 'new', owner: user.id, ownerName: user.name || '', comms: [], partner: '', created: day(), t: stamp, u: stamp, src: 'server' };
      await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('leads',$1,$2,$3,$4,$5)`, [id, JSON.stringify(l), stamp, branch, user.company], db);
      await audit(ctx, { module: 'crm', entity: 'lead', record: id, action: 'create', after: { no, name: o.name, value: o.value }, branch }, db);
      return { lead: l };
    });
  }
  async function leadUpdate(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'change leads');
    return tx(async (db) => {
      const l = await getLead(db, user, id, true); canTouch(user, l);
      if (['won', 'lost'].includes(l.stage)) throw E('CRM_CLOSED', `This lead is already ${l.stage}`, 409);
      const o = clean(b, true); if (o.name === '') throw E('CRM_NAME', 'Contact name is required', 422);
      const n = { ...l, ...o, u: Date.now() }; await save(db, user, n);
      await audit(ctx, { module: 'crm', entity: 'lead', record: id, action: 'update', before: { value: l.value }, after: { value: n.value }, branch: l.branchId }, db);
      return { lead: n };
    });
  }
  async function leadAssign(ctx, id, b) {
    const user = ctx.user; need(user, BOSS, 'reassign leads');
    return tx(async (db) => {
      const l = await getLead(db, user, id, true);
      const p = (await q(`select id, name, role, branch_id from profiles where id::text = $1 and company_id = $2 and active`, [text(b.owner, 60), user.company], db)).rows[0];
      if (!p || !EDIT.includes(p.role)) throw E('CRM_BAD_OWNER', 'Choose an active sales user, manager or administrator', 422);
      const n = { ...l, owner: String(p.id), ownerName: p.name || '', u: Date.now() }; await save(db, user, n);
      await audit(ctx, { module: 'crm', entity: 'lead', record: id, action: 'assign', after: { owner: n.owner }, branch: l.branchId }, db);
      return { lead: n };
    });
  }
  async function contact(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'log contacts');
    const kind = text(b.kind, 20), txt = text(b.text, 1000); if (!KINDS.includes(kind)) throw E('CRM_BAD_KIND', 'Choose call, email, visit, whatsapp or note', 422); if (!txt) throw E('CRM_TEXT', 'Write what was discussed', 422);
    if (b.next && !isDay(b.next)) throw E('ERP_BAD_INPUT', 'Next follow-up must be a date', 422);
    return tx(async (db) => {
      const l = await getLead(db, user, id, true); canTouch(user, l); if (['won', 'lost'].includes(l.stage)) throw E('CRM_CLOSED', `This lead is already ${l.stage}`, 409);
      const n = { ...l, comms: [...(l.comms || []), { at: Date.now(), by: user.name || user.id, kind, txt }], ...(b.next ? { next: b.next } : {}), u: Date.now() }; await save(db, user, n);
      await audit(ctx, { module: 'crm', entity: 'lead', record: id, action: 'contact', after: { kind }, branch: l.branchId }, db);
      return { lead: n };
    });
  }
  async function stage(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'move leads'); const to = text(b.stage, 20); if (!STAGES.includes(to)) throw E('CRM_BAD_STAGE', 'Unknown stage', 422);
    return tx(async (db) => {
      const l = await getLead(db, user, id, true); canTouch(user, l);
      if (['won', 'lost'].includes(l.stage)) throw E('CRM_CLOSED', `This lead is already ${l.stage} and cannot be moved`, 409);
      if (to === l.stage) throw E('CRM_SAME', 'The lead is already at that stage', 409);
      const n = { ...l, stage: to, stageOn: day(), u: Date.now() }; let customer = null;
      if (to === 'lost') { const r = text(b.reason, 300); if (!r) throw E('CRM_REASON', 'A reason is required to mark a lead lost', 422); n.lostReason = r; }
      if (to === 'won') {
        if (!(l.value > 0) && !b.confirmZero) throw E('CRM_ZERO_VALUE', 'The expected value is zero. Confirm to mark it won anyway.', 409);
        if (!l.partner) {
          const dup = (await q(`select id, data from records where coll = 'partners' and company_id = $1 and data->>'type' = 'customer' and not coalesce((data->>'del')::boolean,false) and ((nullif($2,'') is not null and lower(data->>'email') = lower($2)) or (nullif($3,'') is not null and data->>'phone' = $3)) limit 1`, [user.company, l.email || '', l.phone || ''], db)).rows[0];
          if (dup) { n.partner = dup.id; customer = { ...dup.data, id: dup.id, existing: true }; }
          else {
            const cid = rid('C'), stamp = Date.now(), c = { id: cid, name: l.company || l.name, type: 'customer', phone: l.phone, email: l.email, disc: 0, terms: 0, u: stamp, src: 'crm' };
            await q(`insert into records(coll,id,data,u,company_id) values ('partners',$1,$2,$3,$4)`, [cid, JSON.stringify(c), stamp, user.company], db); n.partner = cid; customer = c;
          }
        }
      }
      await save(db, user, n);
      await audit(ctx, { module: 'crm', entity: 'lead', record: id, action: 'stage', before: { stage: l.stage }, after: { stage: to }, branch: l.branchId }, db);
      return { lead: n, ...(customer ? { customer } : {}) };
    });
  }
  async function leadList(user, P) {
    need(user, VIEW, 'see leads'); const w = [`coll = 'leads'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } else if (P.branch) { a.push(P.branch); w.push(`branch_id = $${a.length}`); }
    if (P.stage) { a.push(P.stage); w.push(`data->>'stage' = $${a.length}`); }
    if (P.mine) { a.push(user.id); w.push(`data->>'owner' = $${a.length}`); }
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by u desc limit 1000`, a)).rows.map((r) => r.data) };
  }
  async function leadGet(user, id) { need(user, VIEW, 'see leads'); return { lead: await getLead(pool, user, id) }; }
  async function pipeline(user, P) {
    const { rows } = await leadList(user, P); const open = rows.filter((l) => !['won', 'lost'].includes(l.stage)), today = day();
    const by = Object.fromEntries(STAGES.map((s) => [s, { count: 0, value: 0 }])); for (const l of rows) { by[l.stage].count++; by[l.stage].value = r2(by[l.stage].value + (l.value || 0)); }
    const won = by.won.count, lost = by.lost.count;
    return { stages: by, openCount: open.length, openValue: r2(open.reduce((a, l) => a + (l.value || 0), 0)), forecast: r2(open.reduce((a, l) => a + (l.value || 0) * WEIGHT[l.stage] / 100, 0)), weights: WEIGHT,
      overdue: open.filter((l) => l.next && l.next < today).map((l) => ({ id: l.id, no: l.no, name: l.name, next: l.next, ownerName: l.ownerName })), winRate: won + lost ? Math.round((100 * won) / (won + lost)) : null, wonValue: by.won.value };
  }
  async function customers(user, P) {
    need(user, VIEW, 'see customers');
    const { rows } = await q(`select p.id, p.data, coalesce(s.n,0)+coalesce(i.n,0) as orders, coalesce(s.t,0)+coalesce(i.t,0) as total, greatest(coalesce(s.d,''),coalesce(i.d,'')) as last,
      (select count(*) from records c where c.coll = 'comms' and c.data->>'partner' = p.id) as contacts
      from records p
      left join (select data->>'custId' as c, count(*) n, sum((data->>'total')::numeric) t, max(data->>'date') d from records where coll = 'sales' and company_id = $1 group by 1) s on s.c = p.id
      left join (select data->>'custId' as c, count(*) n, sum((data->>'total')::numeric) t, max(data->>'date') d from records where coll = 'invoices' and company_id = $1 group by 1) i on i.c = p.id
      where p.coll = 'partners' and p.company_id = $1 and p.data->>'type' = 'customer' and p.id <> 'P_walkin' and not coalesce((p.data->>'del')::boolean,false) order by total desc limit 500`, [user.company]);
    return { rows: rows.map((r) => ({ id: r.id, name: r.data.name, phone: r.data.phone || '', email: r.data.email || '', orders: Number(r.orders), total: r2(r.total), last: r.last || '', contacts: Number(r.contacts) })) };
  }
  async function custContacts(user, id) {
    need(user, VIEW, 'see customer contacts');
    return { rows: (await q(`select data from records where coll = 'comms' and company_id = $1 and data->>'partner' = $2 order by u desc limit 200`, [user.company, id])).rows.map((r) => r.data) };
  }
  async function custContact(ctx, id, b) {
    const user = ctx.user; need(user, EDIT, 'log contacts'); const kind = text(b.kind, 20), txt = text(b.text, 1000);
    if (!KINDS.includes(kind)) throw E('CRM_BAD_KIND', 'Choose call, email, visit, whatsapp or note', 422); if (!txt) throw E('CRM_TEXT', 'Write what was discussed', 422);
    const c = (await q(`select data from records where coll = 'partners' and id = $1 and company_id = $2`, [id, user.company])).rows[0]; if (!c || c.data.type !== 'customer') throw E('CRM_NO_CUSTOMER', 'No such customer', 404);
    const branch = branchOf(user, b.branch), stamp = Date.now(), cid = rid('CM');
    const d = { id: cid, partner: id, at: stamp, by: user.name || user.id, kind, txt, branchId: branch, next: isDay(b.next) ? b.next : '', t: stamp, u: stamp, src: 'server' };
    await q(`insert into records(coll,id,data,u,branch_id,company_id) values ('comms',$1,$2,$3,$4,$5)`, [cid, JSON.stringify(d), stamp, branch, user.company]);
    await audit(ctx, { module: 'crm', entity: 'customer_contact', record: cid, action: 'create', after: { partner: id, kind }, branch });
    return { contact: d };
  }
  const w = (f) => async (...a) => { try { return await f(...a); } catch (e) { throw e instanceof WmsError ? e : fromDb(e); } };
  return { leadCreate: w(leadCreate), leadUpdate: w(leadUpdate), leadAssign: w(leadAssign), contact: w(contact), stage: w(stage), leadList: w(leadList), leadGet: w(leadGet), pipeline: w(pipeline), customers: w(customers), custContacts: w(custContacts), custContact: w(custContact) };
}
