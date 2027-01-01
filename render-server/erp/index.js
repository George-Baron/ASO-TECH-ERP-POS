// Shared enterprise gateway: /erp/v1/*. The one door the main app uses to reach server-side business logic.
// Identity comes only from the verified Supabase token plus the profiles table; role, company and branch are never taken from the request.
import crypto from 'node:crypto';
import { makeAuth, mfaGate } from '../wms/auth.js';
import { makeRepo } from '../wms/repository.js';
import { WmsError } from '../wms/errors.js';
import { makeApprovals } from './approvals.js';
import { makeIdentity } from './identity.js';
import { makeDocuments } from './documents.js';
import { makeInventory } from './inventory.js';
import { makeProcurement } from './procurement.js';
import { makeRfq } from './rfq.js';
import { makeReceipts } from './receipts.js';
import { makeLedger } from './ledger.js';
import { makeAccounting } from './accounting.js';
import { makeSales } from './sales.js';
import { makePos } from './pos.js';
import { makeCrm } from './crm.js';
import { makeHr } from './hr.js';
import { makeHr2 } from './hr2.js';
import { makeCrm2 } from './crm2.js';
import { makeProducts2 } from './products2.js';
import { makeProjects } from './projects.js';
import { makeHelpdesk } from './helpdesk.js';
import { makeHelpdesk2 } from './helpdesk2.js';
import { makeLogistics } from './logistics.js';
import { makeReports } from './reports.js';
import { makeReports2 } from './reports2.js';
import { makeAdmin } from './admin.js';
import { makeNotify } from './notify.js';
import { makeDocMail } from './docmail.js';
import { makeClaims } from './claims.js';
import { makeProcIO } from './procio.js';
import { makeSubcon } from './subcon.js';
import { makeAi } from './ai.js';
import { makeAi2 } from './ai2.js';
import { makeAccounting2 } from './accounting2.js';
import { makeAccounting3 } from './accounting3.js';
import { makeProducts } from './products.js';

export const API_VERSION = 'erp/v1';
const RID = /^[A-Za-z0-9_-]{8,64}$/;
const AUDIT_READERS = ['admin', 'manager', 'auditor'];

export function makeErp(pool, env = process.env, fetchImpl = fetch, hooks = {}) {
  const q = (s, p) => pool.query(s, p);
  // The audit service. Every module calls this from its services. It never throws into the caller's business flow unless `must` is set.
  async function audit(ctx, ev, db = pool) {
    const u = ctx.user || {};
    await db.query(
      'insert into erp_audit(user_id,user_name,role,company_id,branch_id,module,entity,record_id,action,before,after,request_id,source,reason) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
      [u.id || null, u.name || null, u.role || null, u.company || null, ev.branch ?? u.branch ?? null, ev.module, ev.entity, ev.record == null ? null : String(ev.record), ev.action,
        ev.before == null ? null : JSON.stringify(ev.before), ev.after == null ? null : JSON.stringify(ev.after), ctx.requestId || null, ctx.source || 'api', ev.reason || null]);
  }
  async function auditList(user, p) {
    const lim = Math.min(Math.max(parseInt(p.limit, 10) || 50, 1), 200), off = Math.max(parseInt(p.offset, 10) || 0, 0);
    const w = ['company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); }
    for (const [k, col] of [['module', 'module'], ['entity', 'entity'], ['record', 'record_id'], ['action', 'action'], ['user', 'user_id::text']]) if (p[k]) { a.push(String(p[k]).slice(0, 80)); w.push(`${col} = $${a.length}`); }
    if (p.from) { a.push(String(p.from).slice(0, 10)); w.push(`at >= $${a.length}::date`); }
    if (p.to) { a.push(String(p.to).slice(0, 10)); w.push(`at < ($${a.length}::date + 1)`); }
    a.push(lim, off);
    const { rows } = await q(`select id, at, user_name, role, branch_id, module, entity, record_id, action, before, after, request_id, source, reason from erp_audit where ${w.join(' and ')} order by id desc limit $${a.length - 1} offset $${a.length}`, a);
    return { rows, limit: lim, offset: off };
  }
  async function nextNumber(user, b) {
    const key = String(b.key || '').toUpperCase();
    const branch = b.perBranch ? (user.branch && user.branch !== 'ALL' ? user.branch : String(b.branch || '').slice(0, 60)) : '';
    if (b.perBranch && !branch) throw new WmsError('ERP_BRANCH_REQUIRED', 'Choose a branch for a per-branch number', 400);
    const period = b.period ? String(b.period).slice(0, 7) : '';
    if (period && !/^\d{4}(-\d{2})?$/.test(period)) throw new WmsError('ERP_BAD_INPUT', 'Period must look like 2026 or 2026-12', 422);
    const { rows } = await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, key, period, b.prefix ? String(b.prefix).slice(0, 12) : null, Math.min(Math.max(parseInt(b.width, 10) || 5, 1), 12)]).catch((e) => { const m = /^ERP_BAD_INPUT:\s*(.*)$/s.exec(e.message || ''); throw m ? new WmsError('ERP_BAD_INPUT', m[1], 422) : e; });
    return { number: rows[0].n };
  }
  const approvals = makeApprovals(pool, audit);
  const identity = makeIdentity(pool, audit);
  const documents = makeDocuments(pool, audit);
  const inventory = makeInventory(pool, audit, approvals);
  const ledger = makeLedger(pool, audit);
  let notifyRef = null;
  const procurement = { ...makeProcurement(pool, audit, approvals, ledger), ...makeClaims(pool, audit, ledger, () => notifyRef), ...makeProcIO(pool, audit), ...makeSubcon(pool, audit, ledger) };
  const accounting = { ...makeAccounting(pool, audit, ledger), ...makeAccounting2(pool, audit, ledger), ...makeAccounting3(pool, audit, ledger) };
  const products0 = makeProducts(pool, audit);
  const products = { ...products0, ...makeProducts2(pool, audit, products0, (user, product, branch) => inventory.available(user, { product, branch })) };
  const sales = makeSales(pool, audit, approvals, ledger);
  const pos = makePos(pool, audit, ledger);
  const crm0 = makeCrm(pool, audit);
  const crm = { ...crm0, ...makeCrm2(pool, audit, crm0) };
  const hr0 = makeHr(pool, audit, ledger);
  Object.assign(procurement, makeReceipts(pool, audit));
  Object.assign(procurement, makeRfq(pool, audit, procurement, inventory, () => notifyRef));
  const hr = { ...hr0, ...makeHr2(pool, audit, hr0, () => notifyRef) };
  const projects = makeProjects(pool, audit);
  const helpdesk = { ...makeHelpdesk(pool, audit), ...makeHelpdesk2(pool, audit, () => notifyRef) };
  const logistics = makeLogistics(pool, audit, sales);
  const reports0 = makeReports(pool);
  const reports = { ...reports0, ...makeReports2(pool, audit, reports0, () => notifyRef) };
  const admin = makeAdmin(pool, audit, env, fetchImpl);
  const notify = makeNotify(pool, audit, env, fetchImpl); notifyRef = notify;
  const docmail = makeDocMail(pool, audit, () => notify);
  const ai = { ...makeAi(pool, audit, hooks), ...makeAi2(pool, audit, env, fetchImpl, reports0) };
  return { audit, auditList, nextNumber, approvals, identity, documents, inventory, products, procurement, accounting, sales, pos, crm, hr, projects, helpdesk, logistics, reports, admin, notify, docmail, ai };
}

// simple per-user rate limiter (in memory: one limit per server instance)
function makeLimiter(perMinute0) {
  const hits = new Map();
  return (key, perMinute = perMinute0) => {
    const now = Date.now(), cut = now - 60000; let a = hits.get(key) || [];
    a = a.filter((t) => t > cut);
    if (a.length >= perMinute) { hits.set(key, a); return Math.ceil((a[0] + 60000 - now) / 1000); }
    a.push(now); hits.set(key, a);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.length || v[v.length - 1] < cut) hits.delete(k);
    return 0;
  };
}

export function mountErp({ pool, env, readBody, verify, fetchImpl, erp }) {
  const svc = erp || makeErp(pool, env, fetchImpl);
  const repo = makeRepo(pool);
  const authenticate = makeAuth({ supabaseUrl: env.SUPABASE_URL, anonKey: env.SUPABASE_ANON_KEY, repo, verify, fetchImpl, mfa: mfaGate(pool, env.REQUIRE_MFA === '1') });
  const limit = makeLimiter(parseInt(env.ERP_RATE_PER_MINUTE, 10) || 240);
  const handler = async (req, res, parts, origin) => {
    const requestId = RID.test(String(req.headers['x-request-id'] || '')) ? String(req.headers['x-request-id']) : crypto.randomUUID();
    const J = (code, o, extra = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-request-id': requestId, ...extra }); res.end(JSON.stringify(o)); };
    res.setHeader('access-control-allow-origin', origin || '*');
    res.setHeader('access-control-allow-headers', 'authorization, content-type, idempotency-key, x-branch, x-request-id');
    res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS'); res.setHeader('access-control-expose-headers', 'x-request-id, retry-after');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    const url = new URL(req.url, 'http://x'); const r = parts.slice(2), m = req.method;
    try {
      if (parts[1] !== 'v1') throw new WmsError('ERP_NOT_FOUND', 'Use /erp/v1', 404);
      if (r[0] === 'health' && m === 'GET') { await pool.query('select 1'); return J(200, { ok: true, api: API_VERSION, time: new Date().toISOString() }); }
      const meta = { ip: String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim().slice(0, 60), ua: String(req.headers['user-agent'] || '').slice(0, 200) };
      if (r[0] === 'auth' && r[1] === 'failed' && m === 'POST') {
        const w = limit('ip:' + meta.ip, 20); if (w) return J(429, { error: 'Too many requests. Try again shortly.', code: 'ERP_RATE_LIMITED', request_id: requestId }, { 'retry-after': String(w) });
        let b = {}; try { b = JSON.parse((await readBody(req)) || '{}'); } catch {}
        return J(200, await svc.identity.failed(b.username, meta));
      }
      const u = await authenticate(req).catch((e) => { throw e instanceof WmsError ? new WmsError(e.code.replace(/^WMS_/, 'ERP_'), e.message, e.status) : e; });
      const cp = (await pool.query('select company_id from public.profiles where id = $1', [u.id])).rows[0];
      const user = { ...u, company: (cp && cp.company_id) || 'MAIN' };
      const wait = limit(user.id);
      if (wait) return J(429, { error: 'Too many requests. Try again shortly.', code: 'ERP_RATE_LIMITED', request_id: requestId }, { 'retry-after': String(wait) });
      const ctx = { user, requestId, source: String(req.headers['x-source'] || 'web').slice(0, 20) };
      const body = async () => { try { return JSON.parse((await readBody(req)) || '{}'); } catch { throw new WmsError('ERP_BAD_REQUEST', 'Body must be JSON', 400); } };
      const MODMAP = { inventory: 'stock', products: 'stock', procurement: 'po', accounting: 'acct', sales: 'sales', pos: 'pos', crm: 'crm', hr: 'hr', projects: 'proj', helpdesk: 'desk', logistics: 'log', insights: 'rpt' };
      if (MODMAP[r[0]] && (user.denied || []).includes(MODMAP[r[0]])) throw new WmsError('ERP_FORBIDDEN', 'An administrator has switched off your access to this module', 403);
      if (r[0] === 'cutover' && m === 'GET') return J(200, await svc.admin.cutover(user));
      if (r[0] === 'admin') {
        const A = svc.admin, N = svc.notify;
        if (r[1] === 'users') {
          if (!r[2] && m === 'GET') return J(200, await A.users(user));
          if (!r[2] && m === 'POST') return J(201, await A.userCreate(ctx, await body()));
          if (r[2] && !r[3] && m === 'POST') return J(200, await A.userUpdate(ctx, r[2], await body()));
          if (r[2] && r[3] === 'password' && m === 'POST') return J(200, await A.passwordReset(ctx, r[2], await body()));
        }
        if (r[1] === 'access') { if (!r[2] && m === 'GET') return J(200, await A.accessList(user)); if (!r[2] && m === 'POST') return J(200, await A.accessSet(ctx, await body())); }
        if (r[1] === 'branches') {
          if (!r[2] && m === 'GET') return J(200, await A.branches(user));
          if (!r[2] && m === 'POST') return J(201, await A.branchSave(ctx, null, await body()));
          if (r[2] && m === 'POST') return J(200, await A.branchSave(ctx, r[2], await body()));
        }
        if (r[1] === 'numbering') { if (!r[2] && m === 'GET') return J(200, await A.numbering(user)); if (!r[2] && m === 'POST') return J(200, await A.numberingSet(ctx, await body())); }
        if (r[1] === 'settings') { if (!r[2] && m === 'GET') return J(200, await A.settings(user)); if (!r[2] && m === 'POST') return J(200, await A.settingsSave(ctx, await body())); }
        if (r[1] === 'cutover' && !r[2] && m === 'POST') return J(200, await A.cutoverSet(ctx, await body()));
        if (r[1] === 'outbox') {
          if (!r[2] && m === 'GET') return J(200, await N.list(user, Object.fromEntries(url.searchParams)));
          if (r[2] === 'flush' && m === 'POST') { if (user.role !== 'admin') throw new WmsError('ERP_FORBIDDEN', 'Only an administrator can do this', 403); return J(200, await N.flush()); }
          if (r[2] === 'test' && m === 'POST') return J(200, await N.test(ctx, await body()));
        }
      }
      if (r[0] === 'ai') {
        const I = svc.ai, P = Object.fromEntries(url.searchParams);
        if (r[1] === 'chat' && m === 'POST') return J(200, await I.chat(ctx, await body()));
        if (r[1] === 'rules') {
          if (r[2] === 'catalogue' && m === 'GET') return J(200, await I.ruleCatalogue(user));
          if (!r[2] && m === 'GET') return J(200, await I.ruleList(user));
          if (!r[2] && m === 'POST') return J(201, await I.ruleSave(ctx, await body()));
          if (r[2] === 'run' && m === 'POST') return J(200, await I.ruleRun(ctx, ''));
          if (r[2] && r[3] === 'run' && m === 'POST') return J(200, await I.ruleRun(ctx, r[2]));
          if (r[2] && r[3] && m === 'POST') return J(200, await I.ruleStep(ctx, r[2], r[3]));
        }
        if (r[1] === 'agents' && !r[2] && m === 'GET') return J(200, await I.agents(user));
        if (r[1] === 'agents' && r[2] && !r[3] && m === 'POST') return J(200, await I.setAgent(ctx, r[2], await body()));
        if (r[1] === 'agents' && r[2] && r[3] === 'run' && m === 'POST') return J(200, await I.run(ctx, r[2]));
        if (r[1] === 'runs' && m === 'GET') return J(200, await I.runs(user, P));
        if (r[1] === 'suggestions' && !r[2] && m === 'GET') return J(200, await I.suggestions(user));
        if (r[1] === 'suggestions' && r[2] && r[3] === 'decide' && m === 'POST') return J(200, await I.decide(ctx, r[2], await body()));
      }
      if (r[0] === 'me' && m === 'GET') {
        const { rows } = await pool.query('select id, name from erp_company where id = $1', [user.company]);
        return J(200, { user: { id: user.id, name: user.name, role: user.role, branch: user.branch, company: user.company, denied: user.denied || [] }, company: rows[0] || { id: user.company }, api: API_VERSION, server_time: new Date().toISOString(), request_id: requestId });
      }
      if (r[0] === 'audit' && m === 'GET') {
        if (!AUDIT_READERS.includes(user.role)) throw new WmsError('ERP_FORBIDDEN', 'Your role cannot read the audit log', 403);
        return J(200, await svc.auditList(user, Object.fromEntries(url.searchParams)));
      }
      if (r[0] === 'numbering' && r[1] === 'next' && m === 'POST') {
        if (!['admin', 'manager', 'purchasing', 'warehouse', 'sales', 'accounts'].includes(user.role)) throw new WmsError('ERP_FORBIDDEN', 'Your role cannot take document numbers', 403);
        const b = await body(); const idem = String(req.headers['idempotency-key'] || '').slice(0, 100);
        const hash = crypto.createHash('sha256').update(JSON.stringify(b)).digest('hex');
        if (idem) {
          const { rows } = await pool.query('select request_hash, status, response from erp_idempotency where user_id = $1 and route = $2 and key = $3', [user.id, 'numbering/next', idem]);
          if (rows[0]) { if (rows[0].request_hash !== hash) throw new WmsError('ERP_IDEMPOTENCY_MISMATCH', 'This idempotency key was already used for a different request', 409); return J(rows[0].status, { ...rows[0].response, replayed: true, request_id: requestId }); }
        }
        const out = await svc.nextNumber(user, b);
        await svc.audit(ctx, { module: 'foundation', entity: 'numbering', record: out.number, action: 'next', after: { key: b.key }, branch: user.branch });
        if (idem) await pool.query('insert into erp_idempotency(user_id, route, key, request_hash, status, response) values ($1,$2,$3,$4,$5,$6) on conflict do nothing', [user.id, 'numbering/next', idem, hash, 200, JSON.stringify(out)]);
        return J(200, { ...out, request_id: requestId });
      }
      if (r[0] === 'products') {
        const R = svc.products; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'lookup' && m === 'GET') return J(200, await R.lookup(user, P.code));
        if (r[1] === 'categories' && m === 'GET') return J(200, await R.categories(user));
        if (r[1] === 'scan' && m === 'GET') return J(200, await R.scan(user, P));
        if (r[1] === 'barcode-check' && m === 'GET') return J(200, await R.barcodeCheck(user, P));
        if (r[1] === 'barcode' && m === 'POST') return J(201, await R.barcodeGenerate(ctx, await body()));
        if (r[1] === 'labels' && m === 'GET') return J(200, await R.labels(user, P));
        if (r[1] && r[2] === 'register-code' && m === 'POST') return J(200, await R.registerCode(ctx, r[1], await body()));
        if (r[1] && r[2] === 'duplicate' && m === 'POST') return J(201, await R.duplicate(ctx, r[1], await body()));
        if (r[1] && r[2] === 'approve' && m === 'POST') return J(200, await R.approve(ctx, r[1]));
        if (r[1] && r[2] === 'variants' && m === 'GET') return J(200, await R.variantList(user, r[1]));
        if (r[1] && r[2] === 'variants' && m === 'POST') return J(201, await R.variants(ctx, r[1], await body()));
        if (!r[1] && m === 'GET') return J(200, await R.list(user, P));
        if (!r[1] && m === 'POST') return J(201, { ...(await R.create(ctx, await body())), request_id: requestId });
        if (r[1] && r[2] === 'price-history' && m === 'GET') return J(200, await R.priceHistory(user, r[1], P));
        if (r[1] && !r[2] && m === 'GET') return J(200, await R.get(user, r[1]));
        if (r[1] && !r[2] && (m === 'POST' || m === 'PUT')) return J(200, { ...(await R.update(ctx, r[1], await body())), request_id: requestId });
        if (r[1] && !r[2] && m === 'DELETE') return J(200, await R.remove(ctx, r[1]));
      }
      if (r[0] === 'inventory') {
        const V = svc.inventory; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'available' && m === 'GET') return J(200, await V.available(user, P));
        if (r[1] === 'lots' && !r[2] && m === 'GET') return J(200, await V.lots(user, P));
        if (r[1] === 'lots' && !r[2] && m === 'POST') return J(201, await V.lotCreate(ctx, await body()));
        if (r[1] === 'quality' && m === 'GET') return J(200, await V.quality(user, P));
        if (r[1] === 'fefo' && m === 'GET') return J(200, await V.fefo(user, P));
        if (r[1] === 'convert' && m === 'GET') return J(200, await V.convert(user, P));
        if (r[1] === 'reorder' && m === 'GET') return J(200, await V.reorder(user, P));
        if (r[1] === 'moves' && m === 'GET') return J(200, await V.moves(user, P));
        if (r[1] === 'valuation' && m === 'GET') return J(200, await V.valuation(user, P));
        if (r[1] === 'reconcile' && m === 'GET') return J(200, await V.reconcile(user, P));
        if (r[1] === 'reservations') {
          if (!r[2] && m === 'GET') return J(200, await V.reservations(user, P));
          if (!r[2] && m === 'POST') { const o = await V.reserve(ctx, await body()); return J(o.replayed ? 200 : 201, { ...o, request_id: requestId }); }
          if (r[2] && r[3] === 'release' && m === 'POST') return J(200, await V.release(ctx, r[2]));
          if (r[2] && r[3] === 'consume' && m === 'POST') return J(200, await V.consume(ctx, r[2], await body()));
        }
        if (r[1] === 'adjustments') {
          if (!r[2] && m === 'GET') return J(200, await V.adjustments(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.adjustCreate(ctx, await body())), request_id: requestId });
          if (r[2] && r[3] === 'apply' && m === 'POST') return J(200, await V.adjustApply(ctx, r[2]));
        }
      }
      if (r[0] === 'sales') {
        const V = svc.sales; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'quotes') {
          if (r[2] && r[3] === 'email' && m === 'POST') return J(200, await svc.docmail.quoteEmail(ctx, r[2], await body()));
          if (r[2] && r[3] === 'print' && m === 'GET') return J(200, await svc.docmail.quotePrint(ctx, r[2]));
          if (!r[2] && m === 'GET') return J(200, await V.quoteList(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.quoteCreate(ctx, await body())), request_id: requestId });
          if (r[2] && !r[3] && m === 'GET') return J(200, await V.quoteGet(user, r[2]));
          if (r[2] && !r[3] && (m === 'POST' || m === 'PUT')) return J(200, { ...(await V.quoteUpdate(ctx, r[2], await body())), request_id: requestId });
          if (r[2] && r[3] === 'send' && m === 'POST') return J(200, { ...(await V.quoteSend(ctx, r[2])), request_id: requestId });
          if (r[2] && r[3] === 'settle' && m === 'POST') return J(200, await V.quoteSettle(ctx, r[2]));
          if (r[2] && r[3] === 'decide' && m === 'POST') return J(200, await V.quoteDecide(ctx, r[2], await body()));
          if (r[2] && r[3] === 'convert' && m === 'POST') return J(200, { ...(await V.quoteConvert(ctx, r[2])), request_id: requestId });
        }
        if (r[1] === 'orders') {
          if (!r[2] && m === 'GET') return J(200, await V.orderList(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.orderCreate(ctx, await body())), request_id: requestId });
          if (r[2] && !r[3] && m === 'GET') return J(200, await V.orderGet(user, r[2]));
          if (r[2] && !r[3] && (m === 'POST' || m === 'PUT')) return J(200, { ...(await V.orderUpdate(ctx, r[2], await body())), request_id: requestId });
          if (r[2] && r[3] === 'cancel' && m === 'POST') return J(200, await V.orderCancel(ctx, r[2], await body()));
          if (r[2] && r[3] === 'deliver' && m === 'POST') return J(200, { ...(await V.orderDeliver(ctx, r[2], await body())), request_id: requestId });
        }
        if (r[1] === 'returns') {
          if (!r[2] && m === 'GET') return J(200, await V.returnList(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.returnCreate(ctx, await body())), request_id: requestId });
          if (r[2] === 'returnable' && r[3] && m === 'GET') return J(200, await V.returnable(user, decodeURIComponent(r[3])));
        }
        if (r[1] === 'vouchers') {
          if (!r[2] && m === 'GET') return J(200, await V.voucherList(user));
          if (r[2] === 'coupon' && m === 'POST') return J(201, await V.couponCreate(ctx, await body()));
          if (r[2] === 'gift' && m === 'POST') return J(201, { ...(await V.giftSell(ctx, await body())), request_id: requestId });
          if (r[2] === 'check' && m === 'GET') return J(200, await V.voucherCheck(user, P));
          if (r[2] && r[3] === 'switch' && m === 'POST') return J(200, await V.voucherSwitch(ctx, r[2], await body()));
        }
        if (r[1] === 'recurring') {
          if (!r[2] && m === 'GET') return J(200, await V.recurringList(user));
          if (!r[2] && m === 'POST') return J(200, await V.recurringSave(ctx, await body()));
          if (r[2] === 'run' && m === 'POST') return J(200, await V.recurringRun(ctx, await body()));
        }
        if (r[1] === 'web') {
          if (!r[2] && m === 'GET') return J(200, await V.webList(user, P));
          if (r[2] && r[3] === 'confirm' && m === 'POST') return J(200, await V.webConfirm(ctx, r[2]));
          if (r[2] && r[3] === 'cancel' && m === 'POST') return J(200, await V.webCancel(ctx, r[2]));
        }
        if (r[1] === 'invoices' && !r[2] && m === 'GET') return J(200, await V.invoiceList(user, P));
        if (r[1] === 'statement' && r[2] && m === 'GET') return J(200, await V.statement(user, decodeURIComponent(r[2])));
        if (r[1] === 'rules' && !r[2] && m === 'GET') return J(200, await V.ruleList(user));
        if (r[1] === 'rules' && !r[2] && m === 'POST') return J(200, await V.ruleSave(ctx, await body()));
        if (r[1] === 'price' && m === 'GET') return J(200, await V.pricePreview(user, P));
        if (r[1] === 'report' && m === 'GET') return J(200, await V.salesReport(user, P));
      }
      if (r[0] === 'accounting') {
        const A = svc.accounting; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'accounts') { if (!r[2] && m === 'GET') return J(200, await A.accounts(user)); if (!r[2] && m === 'POST') return J(200, await A.accountSave(ctx, await body())); }
        if (r[1] === 'journals') {
          if (!r[2] && m === 'GET') return J(200, await A.journalList(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await A.journalPost(ctx, await body())), request_id: requestId });
          if (r[2] === 'import' && m === 'POST') return J(200, await A.journalImport(ctx, await body()));
          if (r[2] && r[3] === 'reverse' && m === 'POST') return J(201, await A.journalReverse(ctx, r[2], await body()));
        }
        if (r[1] === 'periods') {
          if (!r[2] && m === 'GET') return J(200, await A.periods(user));
          if (r[2] === 'generate' && m === 'POST') return J(200, await A.periodGenerate(ctx, await body()));
          if (r[2] && m === 'POST') return J(200, await A.periodSet(ctx, r[2], await body()));
        }
        if (r[1] === 'reports' && m === 'GET') { if (r[2] === 'pl') return J(200, await A.profitLoss(user, P)); if (r[2] === 'bs') return J(200, await A.balanceSheet(user, P)); }
        if (r[1] === 'currencies') { if (!r[2] && m === 'GET') return J(200, await A.currencies(user)); if (!r[2] && m === 'POST') return J(200, await A.currencySave(ctx, await body())); if (r[2] === 'rates' && m === 'GET') return J(200, await A.rates(user, P)); }
        if (r[1] === 'fx-journals' && m === 'POST') return J(201, { ...(await A.fxJournal(ctx, await body())), request_id: requestId });
        if (r[1] === 'analytics') { if (!r[2] && m === 'GET') return J(200, await A.analytics(user)); if (!r[2] && m === 'POST') return J(200, await A.analyticSave(ctx, await body())); if (r[2] === 'report' && m === 'GET') return J(200, await A.analyticReport(user, P)); }
        if (r[1] === 'tax-returns') { if (m === 'GET') return J(200, await A.taxReturns(user)); if (m === 'POST') return J(201, await A.taxFile(ctx, await body())); }
        if (r[1] === 'reports' && r[2] === 'tax' && m === 'GET') return J(200, await A.taxReport(user, P));
        if (r[1] === 'year-end' && m === 'POST') return J(201, await A.yearEnd(ctx, await body()));
        if (r[1] === 'budgets') { if (m === 'GET') return J(200, await A.budgetReport(user, P)); if (m === 'POST') return J(200, await A.budgetSave(ctx, await body())); }
        if (r[1] === 'assets') {
          if (!r[2] && m === 'GET') return J(200, await A.faList(user, P));
          if (!r[2] && m === 'POST') return J(201, await A.faCreate(ctx, await body()));
          if (r[2] && r[3] === 'schedule' && m === 'GET') return J(200, await A.faSchedule(user, r[2]));
          if (r[2] && r[3] === 'dispose' && m === 'POST') return J(200, await A.faDispose(ctx, r[2], await body()));
        }
        if (r[1] === 'depreciation' && m === 'POST') return J(200, await A.depRun(ctx, await body()));
        if (r[1] === 'bank') {
          if (!r[2] && m === 'GET') return J(200, await A.bankStatus(user, P));
          if (r[2] === 'statement' && m === 'POST') return J(200, await A.stmtAdd(ctx, await body()));
          if (r[2] === 'match' && m === 'POST') return J(200, await A.autoMatch(ctx, await body()));
          if (r[2] === 'reconcile' && !r[3] && m === 'POST') return J(201, await A.recFinish(ctx, await body()));
          if (r[2] === 'reconcile' && r[3] && r[4] === 'undo' && m === 'POST') return J(200, await A.recUndo(ctx, r[3]));
        }
        if (r[1] === 'payments' && !r[2] && m === 'POST') return J(201, { ...(await A.pay(ctx, await body())), request_id: requestId });
        if (r[1] === 'trial-balance' && m === 'GET') return J(200, await A.trialBalance(user, P));
        if (r[1] === 'ledger' && r[2] && m === 'GET') return J(200, await A.accountLedger(user, r[2], P));
      }
      if (r[0] === 'staff' && m === 'GET') {
        if (!['admin', 'manager', 'sales', 'accounts', 'warehouse', 'purchasing'].includes(user.role)) return J(403, { error: 'Your role cannot list staff' });
        const rows = (await pool.query(`select id::text as id, name, role, branch_id from profiles where company_id = $1 and active order by name`, [user.company])).rows;
        const only = url.searchParams.get('roles') ? String(url.searchParams.get('roles')).split(',') : null;
        return J(200, { rows: rows.filter((x) => (!only || only.includes(x.role)) && (user.branch === 'ALL' || !user.branch || x.branch_id === 'ALL' || x.branch_id === user.branch)) });
      }
      if (r[0] === 'insights' && ['catalogue', 'run', 'export', 'saved'].includes(r[1])) {
        const V = svc.reports; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'catalogue' && m === 'GET') return J(200, await V.reportCatalogue(user));
        if (r[1] === 'run' && m === 'GET') return J(200, await V.reportRun(user, P));
        if (r[1] === 'export' && m === 'GET') return J(200, await V.reportExport(user, P));
        if (r[1] === 'saved' && !r[2] && m === 'GET') return J(200, await V.reportList(user));
        if (r[1] === 'saved' && !r[2] && m === 'POST') return J(201, await V.reportSave(ctx, await body()));
        if (r[1] === 'saved' && r[2] === 'run-due' && m === 'POST') { if (user.role !== 'admin') return J(403, { error: 'Only an administrator can run schedules now', code: 'ERP_FORBIDDEN' }); return J(200, await V.reportRunDue()); }
        if (r[1] === 'saved' && r[2] && r[3] === 'run' && m === 'GET') return J(200, await V.reportRunSaved(user, r[2]));
        if (r[1] === 'saved' && r[2] && r[3] === 'delete' && m === 'POST') return J(200, await V.reportDelete(ctx, r[2]));
      }
      if (r[0] === 'insights' && m === 'GET') {
        const V = svc.reports; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'kpis') return J(200, await V.kpis(user, P));
        if (r[1] === 'receivables') return J(200, await V.aged(user, P, 'receivables'));
        if (r[1] === 'payables') return J(200, await V.aged(user, P, 'payables'));
        if (r[1] === 'cash') return J(200, await V.cash(user, P));
        if (r[1] === 'sales' && ['product', 'customer', 'branch'].includes(r[2])) return J(200, await V.salesBy(user, P, r[2]));
      }
      if (r[0] === 'pos') {
        const V = svc.pos; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'catalogue' && m === 'GET') return J(200, await V.catalogue(user, P));
        if (r[1] === 'sales' && m === 'POST') return J(200, { ...(await V.upload(ctx, await body())), request_id: requestId });
        if (r[1] === 'returns' && m === 'POST') return J(200, { ...(await V.uploadReturns(ctx, await body())), request_id: requestId });
        if (r[1] === 'exceptions' && !r[2] && m === 'GET') return J(200, await V.exceptions(user, P));
        if (r[1] === 'exceptions' && r[2] && r[3] === 'resolve' && m === 'POST') return J(200, await V.resolveException(ctx, r[2], await body()));
        if (r[1] === 'summary' && m === 'GET') return J(200, await V.summary(user, P));
      }
      if (r[0] === 'crm') {
        const V = svc.crm; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'leads' && r[2] !== 'export' && r[2] !== 'import') {
          if (!r[2] && m === 'GET') return J(200, await V.leadList(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.leadCreate(ctx, await body())), request_id: requestId });
          if (r[2] && !r[3] && m === 'GET') return J(200, await V.leadGet(user, r[2]));
          if (r[2] && !r[3] && (m === 'POST' || m === 'PUT')) return J(200, await V.leadUpdate(ctx, r[2], await body()));
          if (r[2] && r[3] === 'contact' && m === 'POST') return J(200, await V.contact(ctx, r[2], await body()));
          if (r[2] && r[3] === 'stage' && m === 'POST') return J(200, await V.stage(ctx, r[2], await body()));
          if (r[2] && r[3] === 'assign' && m === 'POST') return J(200, await V.leadAssign(ctx, r[2], await body()));
        }
        if (r[1] === 'leads' && r[2] === 'export' && m === 'GET') return J(200, await V.leadExport(user, P));
        if (r[1] === 'leads' && r[2] === 'import' && m === 'POST') return J(200, await V.leadImport(ctx, await body()));
        if (r[1] === 'customers' && r[2] === 'export' && m === 'GET') return J(200, await V.custExport(user, P));
        if (r[1] === 'tasks') {
          if (!r[2] && m === 'GET') return J(200, await V.taskList(user, P));
          if (!r[2] && m === 'POST') return J(201, await V.taskCreate(ctx, await body()));
          if (r[2] && r[3] && m === 'POST') return J(200, await V.taskStep(ctx, r[2], r[3], await body()));
        }
        if (r[1] === 'pipeline' && m === 'GET') return J(200, await V.pipeline(user, P));
        if (r[1] === 'customers') {
          if (!r[2] && m === 'GET') return J(200, await V.customers(user, P));
          if (r[2] && r[3] === 'contacts' && m === 'GET') return J(200, await V.custContacts(user, r[2]));
          if (r[2] && r[3] === 'contacts' && m === 'POST') return J(201, await V.custContact(ctx, r[2], await body()));
        }
      }
      if (r[0] === 'hr') {
        const V = svc.hr; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'employees') {
          if (!r[2] && m === 'GET') return J(200, await V.empList(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.empCreate(ctx, await body())), request_id: requestId });
          if (r[2] && m !== 'GET') return J(200, await V.empUpdate(ctx, r[2], await body()));
        }
        if (r[1] === 'attendance') {
          if (m === 'GET') return J(200, await V.attList(user, P));
          if (m === 'POST') return J(200, await V.attMark(ctx, await body()));
        }
        if (r[1] === 'leaves') {
          if (!r[2] && m === 'GET') return J(200, await V.leaveList(user, P));
          if (!r[2] && m === 'POST') return J(201, await V.leaveRequest(ctx, await body()));
          if (r[2] && r[3] === 'decide' && m === 'POST') return J(200, await V.leaveDecideChecked(ctx, r[2], await body()));
          if (r[2] === 'balances' && m === 'GET') return J(200, await V.leaveBalances(user, P));
        }
        if (r[1] === 'payroll') {
          if (!r[2] && m === 'GET') return J(200, await V.payList(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.payPrepare(ctx, await body())), request_id: requestId });
          if (r[2] && !r[3] && m === 'GET') return J(200, await V.payGet(user, r[2]));
          if (r[2] && r[3] && r[3] !== 'payslips' && m === 'POST') return J(200, await V.payStep(ctx, r[2], r[3], await body()));
        }
        if (r[1] === 'payroll' && r[2] && r[3] === 'payslip' && m === 'GET') return J(200, await V.slipPrint(user, r[2], P.emp || ''));
        if (r[1] === 'payroll' && r[2] && r[3] === 'payslips' && r[4] === 'email' && m === 'POST') return J(200, await V.slipEmail(ctx, r[2], await body()));
        if (r[1] === 'jobs') {
          if (!r[2] && m === 'GET') return J(200, await V.jobList(user, P));
          if (!r[2] && m === 'POST') return J(200, await V.jobSave(ctx, await body()));
        }
        if (r[1] === 'applicants') {
          if (!r[2] && m === 'GET') return J(200, await V.appList(user, P));
          if (!r[2] && m === 'POST') return J(201, await V.appAdd(ctx, await body()));
          if (r[2] && r[3] === 'stage' && m === 'POST') return J(200, await V.appStage(ctx, r[2], await body()));
          if (r[2] && r[3] === 'hire' && m === 'POST') return J(200, await V.appHire(ctx, r[2], await body()));
        }
        if (r[1] === 'summary' && m === 'GET') return J(200, await V.summary(user, P));
      }
      if (r[0] === 'projects') {
        const V = svc.projects; const P = Object.fromEntries(url.searchParams);
        if (!r[1] && m === 'GET') return J(200, await V.list(user, P));
        if (!r[1] && m === 'POST') return J(201, { ...(await V.create(ctx, await body())), request_id: requestId });
        if (r[1] === 'tasks' && !r[2] && m === 'GET') return J(200, await V.tasks(user, P));
        if (r[1] === 'tasks' && r[2] && r[3] === 'status' && m === 'POST') return J(200, await V.taskSet(ctx, r[2], await body()));
        if (r[1] && r[1] !== 'tasks' && r[2] === 'gantt' && m === 'GET') return J(200, await V.gantt(user, r[1]));
        if (r[1] && r[1] !== 'tasks' && !r[2] && m === 'GET') return J(200, await V.get(user, r[1]));
        if (r[1] && r[1] !== 'tasks' && !r[2] && (m === 'POST' || m === 'PUT')) return J(200, await V.update(ctx, r[1], await body()));
        if (r[1] && r[2] === 'status' && m === 'POST') return J(200, await V.status(ctx, r[1], await body()));
        if (r[1] && r[2] === 'tasks' && m === 'POST') return J(201, await V.taskAdd(ctx, r[1], await body()));
        if (r[1] && r[2] === 'time' && m === 'POST') return J(201, await V.logTime(ctx, r[1], await body()));
        if (r[1] && r[2] === 'costs' && m === 'POST') return J(201, await V.addCost(ctx, r[1], await body()));
      }
      if (r[0] === 'helpdesk') {
        const V = svc.helpdesk; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'tickets') {
          if (!r[2] && m === 'GET') return J(200, await V.list(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.create(ctx, await body())), request_id: requestId });
          if (r[2] && !r[3] && m === 'GET') return J(200, await V.get(user, r[2]));
          if (r[2] && r[3] === 'status' && m === 'POST') return J(200, await V.status(ctx, r[2], await body()));
          if (r[2] && r[3] === 'assign' && m === 'POST') return J(200, await V.assign(ctx, r[2], await body()));
          if (r[2] && r[3] === 'priority' && m === 'POST') return J(200, await V.priority(ctx, r[2], await body()));
          if (r[2] && r[3] === 'note' && m === 'POST') return J(200, await V.note(ctx, r[2], await body()));
          if (r[2] && r[3] === 'email' && m === 'POST') return J(200, await V.email(ctx, r[2], await body()));
        }
        if (r[1] === 'report' && m === 'GET') return J(200, await V.report(user, P));
        if (r[1] === 'sla' && m === 'GET') return J(200, await V.slaGet(user));
        if (r[1] === 'sla' && m === 'POST') return J(200, await V.sla(ctx, await body()));
      }
      if (r[0] === 'logistics') {
        const V = svc.logistics; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'vehicles') {
          if (!r[2] && m === 'GET') return J(200, await V.vehicleList(user, P));
          if (!r[2] && m === 'POST') return J(201, await V.vehicleSave(ctx, await body()));
          if (r[2] && m !== 'GET') return J(200, await V.vehicleSave(ctx, await body(), r[2]));
        }
        if (r[1] === 'trips') {
          if (!r[2] && m === 'GET') return J(200, await V.tripList(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.tripPlan(ctx, await body())), request_id: requestId });
          if (r[2] === 'ready' && m === 'GET') return J(200, await V.readyOrders(user, P));
          if (r[2] && !r[3] && m === 'GET') return J(200, await V.tripGet(user, r[2]));
          if (r[2] && r[3] === 'dispatch' && m === 'POST') return J(200, await V.tripDispatch(ctx, r[2], await body()));
          if (r[2] && r[3] === 'stop' && m === 'POST') return J(200, await V.stopResult(ctx, r[2], await body()));
          if (r[2] && r[3] === 'sequence' && m === 'POST') return J(200, await V.tripSequence(ctx, r[2], await body()));
          if (r[2] && r[3] === 'complete' && m === 'POST') return J(200, await V.tripComplete(ctx, r[2], await body()));
          if (r[2] && r[3] === 'cancel' && m === 'POST') return J(200, await V.tripCancel(ctx, r[2], await body()));
        }
        if (r[1] === 'fuel' && m === 'GET') return J(200, await V.fuelList(user, P));
        if (r[1] === 'fuel' && m === 'POST') return J(201, await V.fuelAdd(ctx, await body()));
        if (r[1] === 'report' && m === 'GET') return J(200, await V.report(user, P));
      }
      if (r[0] === 'procurement') {
        const V = svc.procurement; const P = Object.fromEntries(url.searchParams);
        if (r[1] === 'prices' && r[2] === 'import' && m === 'POST') return J(200, await V.priceImport(ctx, await body()));
        if (r[1] === 'prices' && r[2] === 'export' && m === 'GET') return J(200, await V.priceExport(user, P));
        if (r[1] === 'pos' && r[2] === 'export' && m === 'GET') return J(200, await V.orderExport(user, P));
        if (r[1] === 'subcontracts') {
          if (!r[2] && m === 'GET') return J(200, await V.subList(user, P));
          if (!r[2] && m === 'POST') return J(201, await V.subCreate(ctx, await body()));
          if (r[2] && !r[3] && m === 'GET') return J(200, await V.subGet(user, r[2]));
          if (r[2] && r[3] === 'send' && m === 'POST') return J(200, await V.subSend(ctx, r[2], await body()));
          if (r[2] && r[3] === 'receive' && m === 'POST') return J(200, await V.subReceive(ctx, r[2], await body()));
          if (r[2] && r[3] === 'close' && m === 'POST') return J(200, await V.subClose(ctx, r[2]));
          if (r[2] && r[3] === 'cancel' && m === 'POST') return J(200, await V.subCancel(ctx, r[2]));
        }
        if (r[1] === 'claims') {
          if (r[2] === 'export' && m === 'GET') return J(200, await V.claimExport(user, P));
          if (!r[2] && m === 'GET') return J(200, await V.claimList(user, P));
          if (!r[2] && m === 'POST') return J(201, await V.claimCreate(ctx, await body()));
          if (r[2] && !r[3] && m === 'GET') return J(200, await V.claimGet(user, r[2]));
          if (r[2] && r[3] === 'send' && m === 'POST') return J(200, await V.claimSend(ctx, r[2], await body()));
          if (r[2] && r[3] === 'settle' && m === 'POST') return J(200, await V.claimSettle(ctx, r[2], await body()));
          if (r[2] && r[3] === 'close' && m === 'POST') return J(200, await V.claimReject(ctx, r[2], await body()));
        }
        if (r[1] === 'pos') {
          if (r[2] && r[3] === 'email' && m === 'POST') return J(200, await svc.docmail.poEmail(ctx, r[2], await body()));
          if (r[2] && r[3] === 'print' && m === 'GET') return J(200, await svc.docmail.poPrint(ctx, r[2]));
          if (!r[2] && m === 'GET') return J(200, await V.list(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.create(ctx, await body())), request_id: requestId });
          if (r[2] && !r[3] && m === 'GET') return J(200, await V.get(user, r[2]));
          if (r[2] && !r[3] && (m === 'POST' || m === 'PUT')) return J(200, { ...(await V.update(ctx, r[2], await body())), request_id: requestId });
          if (r[2] && r[3] === 'submit' && m === 'POST') return J(200, { ...(await V.submit(ctx, r[2])), request_id: requestId });
          if (r[2] && r[3] === 'settle' && m === 'POST') return J(200, await V.settle(ctx, r[2]));
          if (r[2] && r[3] === 'cancel' && m === 'POST') return J(200, await V.cancel(ctx, r[2], await body()));
          if (r[2] && r[3] === 'close' && m === 'POST') return J(200, await V.close(ctx, r[2], await body()));
        }
        if (r[1] === 'returns') {
          if (!r[2] && m === 'GET') return J(200, await V.returnList(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.vendorReturn(ctx, await body())), request_id: requestId });
        }
        if (r[1] === 'bills') {
          if (!r[2] && m === 'GET') return J(200, await V.billList(user, P));
          if (!r[2] && m === 'POST') return J(201, { ...(await V.billCreate(ctx, await body())), request_id: requestId });
        }
        if (r[1] === 'prices') {
          if (r[2] === 'best' && m === 'GET') return J(200, await V.priceBest(user, P));
          if (!r[2] && m === 'GET') return J(200, await V.priceList(user, P));
          if (!r[2] && m === 'POST') return J(200, await V.priceSave(ctx, await body()));
        }
        if (r[1] === 'requests' && r[2] === 'suggest' && m === 'GET') return J(200, await V.reqSuggest(user, P));
        if (r[1] === 'requests' && r[2] === 'import' && m === 'POST') return J(200, await V.reqImport(ctx, await body()));
        if (r[1] === 'requests' && !r[2] && m === 'POST') return J(201, await V.reqCreate(ctx, await body()));
        if (r[1] === 'receipts') {
          if (!r[2] && m === 'GET') return J(200, await V.rctList(user, P));
          if (!r[2] && m === 'POST') return J(201, await V.rctStart(ctx, await body()));
          if (r[2] && !r[3] && m === 'GET') return J(200, await V.rctGet(user, r[2]));
          if (r[2] && r[3] === 'save' && m === 'POST') return J(200, await V.rctFill(ctx, r[2], await body()));
          if (r[2] && r[3] === 'submit' && m === 'POST') return J(200, await V.rctSubmit(ctx, r[2]));
          if (r[2] && r[3] === 'validate' && m === 'POST') return J(200, await V.rctValidate(ctx, r[2]));
          if (r[2] && r[3] === 'send-back' && m === 'POST') return J(200, await V.rctSendBack(ctx, r[2], await body()));
          if (r[2] && r[3] === 'cancel' && m === 'POST') return J(200, await V.rctCancel(ctx, r[2], await body()));
        }
        if (r[1] === 'rfqs') {
          if (!r[2] && m === 'GET') return J(200, await V.rfqList(user, P));
          if (!r[2] && m === 'POST') return J(201, await V.rfqCreate(ctx, await body()));
          if (r[2] && !r[3] && m === 'GET') return J(200, await V.rfqGet(user, r[2]));
          if (r[2] && r[3] === 'send' && m === 'POST') return J(200, await V.rfqSend(ctx, r[2]));
          if (r[2] && r[3] === 'print' && m === 'GET') return J(200, await V.rfqPrint(user, r[2]));
          if (r[2] && r[3] === 'quote' && m === 'POST') return J(200, await V.quoteSave(ctx, r[2], await body()));
          if (r[2] && r[3] === 'compare' && m === 'GET') return J(200, await V.rfqCompare(user, r[2]));
          if (r[2] && r[3] === 'award' && m === 'POST') return J(201, await V.rfqAward(ctx, r[2], await body()));
          if (r[2] && r[3] === 'cancel' && m === 'POST') return J(200, await V.rfqCancel(ctx, r[2], await body()));
        }
        if (r[1] === 'requests' && !r[2] && m === 'GET') return J(200, await V.requestList(user, P));
        if (r[1] === 'requests' && r[2] && r[3] === 'decide' && m === 'POST') return J(200, await V.requestDecide(ctx, r[2], await body()));
        if (r[1] === 'requests' && r[2] && r[3] === 'orders' && m === 'POST') return J(201, await V.requestToOrders(ctx, r[2]));
      }
      if (r[0] === 'documents') {
        const D = svc.documents;
        if (!r[1] && m === 'POST') { let b; try { b = JSON.parse((await readBody(req, 8e6)) || '{}'); } catch (e) { throw new WmsError(/too large/i.test(e.message) ? 'ERP_FILE_TOO_LARGE' : 'ERP_BAD_REQUEST', /too large/i.test(e.message) ? 'Files can be at most 5 MB' : 'Body must be JSON', /too large/i.test(e.message) ? 413 : 400); } return J(201, { ...(await D.upload(ctx, b)), request_id: requestId }); }
        if (!r[1] && m === 'GET') return J(200, await D.list(user, Object.fromEntries(url.searchParams)));
        if (r[1] && r[2] === 'download' && m === 'GET') {
          const d = await D.download(ctx, r[1]);
          res.writeHead(200, { 'content-type': d.content_type, 'content-length': d.size_bytes, 'content-disposition': `attachment; filename="${d.filename.replace(/[^\w.\- ]/g, '_')}"`, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store', 'x-request-id': requestId, 'content-security-policy': "default-src 'none'; sandbox" });
          return res.end(d.data);
        }
        if (r[1] && !r[2] && m === 'DELETE') return J(200, await D.remove(ctx, r[1]));
      }
      if (r[0] === 'auth') {
        const I = svc.identity; const adm = () => { if (user.role !== 'admin') throw new WmsError('ERP_FORBIDDEN', 'Only an administrator can do this', 403); };
        if (r[1] === 'success' && m === 'POST') return J(200, await I.success(ctx, meta));
        if (r[1] === 'history' && m === 'GET') { const P = Object.fromEntries(url.searchParams); if (P.all) adm(); return J(200, await I.history(user, P)); }
        if (r[1] === 'locks' && m === 'GET') { adm(); return J(200, await I.locks(user)); }
        if (r[1] === 'lock' && m === 'POST') { adm(); return J(200, await I.lock(ctx, await body())); }
        if (r[1] === 'unlock' && m === 'POST') { adm(); return J(200, await I.unlock(ctx, await body())); }
      }
      if (r[0] === 'approvals' || r[0] === 'notifications') {
        const A = svc.approvals; const isAdmin = user.role === 'admin';
        const adm = () => { if (!isAdmin) throw new WmsError('ERP_FORBIDDEN', 'Only an administrator can do this', 403); };
        const P = Object.fromEntries(url.searchParams);
        if (r[0] === 'notifications') {
          if (r[1] === 'count' && m === 'GET') return J(200, { ...(await A.unreadCount(user)), request_id: requestId });
          if (r[1] === 'read' && m === 'POST') return J(200, { ...(await A.markRead(user, await body())), request_id: requestId });
          if (!r[1] && m === 'GET') return J(200, await A.notifications(user, P));
        } else {
          if (r[1] === 'policies') {
            if (!r[2] && m === 'GET') { if (!['admin', 'manager', 'auditor'].includes(user.role)) throw new WmsError('ERP_FORBIDDEN', 'Your role cannot read approval policies', 403); return J(200, await A.listPolicies(user)); }
            if (!r[2] && m === 'POST') { adm(); return J(201, { ...(await A.createPolicy(ctx, await body())), request_id: requestId }); }
            if (r[2] && r[3] === 'active' && m === 'POST') { adm(); return J(200, await A.setPolicyActive(ctx, r[2], (await body()).active)); }
          }
          if (r[1] === 'delegations') {
            if (!r[2] && m === 'GET') return J(200, await A.listDelegations(user));
            if (!r[2] && m === 'POST') return J(201, await A.createDelegation(ctx, await body()));
            if (r[2] && r[3] === 'end' && m === 'POST') return J(200, await A.endDelegation(ctx, r[2]));
          }
          if (r[1] === 'check' && m === 'GET') return J(200, await A.check(user, P.module, P.entity, P.record));
          if (!r[1] && m === 'GET') return J(200, await A.list(user, P));
          if (!r[1] && m === 'POST') { const b = await body(); return J(200, { ...(await A.submit(ctx, b)), request_id: requestId }); }
          if (r[1] && !r[2] && m === 'GET') return J(200, await A.get(user, r[1]));
          if (r[1] && r[2] === 'decide' && m === 'POST') return J(200, await A.decide(ctx, r[1], await body()));
          if (r[1] && r[2] === 'cancel' && m === 'POST') return J(200, await A.cancel(ctx, r[1], await body()));
          if (r[1] && r[2] === 'resubmit' && m === 'POST') return J(200, await A.resubmit(ctx, r[1], await body()));
        }
      }
      throw new WmsError('ERP_NOT_FOUND', 'Not found', 404);
    } catch (e) {
      if (e && e.status && e.code) return J(e.status, { error: e.message, code: e.code, request_id: requestId });
      console.error('erp error', requestId, e && e.message); return J(500, { error: 'Server error', code: 'ERP_SERVER', request_id: requestId });
    }
  };
  handler.svc = svc;
  return handler;
}
