// Manufacturing services: permission, input checks, failure audit. No SQL here.
import { createHash } from 'node:crypto';
import { WmsError, fromDb } from '../wms/errors.js';
import { can } from './permissions.js';
const hash = (o) => createHash('sha256').update(JSON.stringify(o)).digest('hex');
const KINDS = { plants: 'plant', workcentres: 'workcentre', machines: 'machine' };
export function makeMfgServices(repo) {
  const bad = (m) => new WmsError('MFG_BAD_INPUT', m, 422);
  const inBranch = (u) => { if (!u.branch || u.branch === 'ALL') throw new WmsError('WMS_BRANCH_REQUIRED', 'Choose a branch (send the x-branch header)', 400); };
  const guard = (u, perm) => { if (!can(u.role, perm)) throw new WmsError('WMS_FORBIDDEN', 'Your role (' + u.role + ') is not allowed to do this', 403); };
  const txt = (v, n, what) => { if (typeof v !== 'string' || !v.trim() || v.length > n) throw bad(what + ' is required (text up to ' + n + ' characters)'); return v; };
  const obj = (v, what) => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(what + ' must be an object'); return v; };
  const qty = (v) => { const n = +v; if (!(n > 0) || !isFinite(n) || n > 1e8) throw bad('quantity must be above zero'); return n; };
  const date = (v) => { if (v == null || v === '') return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v))) throw bad('date must look like 2026-12-31'); return v; };
  async function run(u, action, entity, fn, detail) {
    try { return await fn(); } catch (e) { const x = fromDb(e); try { await repo.audit({ actor: u.id, role: u.role, branch: u.branch, action, entity, ok: false, detail: { ...detail, error: x.message, code: x.code } }); } catch {} throw x; }
  }
  const view = (u) => { inBranch(u); guard(u, 'mfg.view'); };
  const edit = (u) => { inBranch(u); guard(u, 'mfg.edit'); };
  const plan = (u) => { inBranch(u); guard(u, 'mfg.plan'); };
  const need = (perm) => (u) => { inBranch(u); guard(u, perm); };
  const ordr = need('mfg.order'), qual = need('mfg.quality'), cfg = need('mfg.config'), stock = need('mfg.stock'), floor = need('mfg.floor');
  const seqn = (v) => { if (!Number.isInteger(+v) || +v < 1) throw bad('operation number is required'); return +v; };
  const nn = (v, what) => { const n = +v; if (!isFinite(n) || n < 0 || n > 1e8) throw bad(what + ' must be zero or more'); return n; };
  const approve = (u) => { inBranch(u); guard(u, 'mfg.approve'); };
  return {
    me: async (u) => ({ id: u.id, role: u.role, branch: u.branch, name: u.name, perms: ['mfg.view', 'mfg.edit', 'mfg.plan', 'mfg.order', 'mfg.stock', 'mfg.floor', 'mfg.quality', 'mfg.approve', 'mfg.config'].filter(p => can(u.role, p)) }),
    health: async () => ({ ok: true, schema: await repo.version() }),
    async list(u, kind) { view(u); if (!['plants', 'workcentres', 'machines', 'products', 'changes', 'boms', 'routings', 'params', 'calendar', 'demands', 'mps', 'mrp', 'reservations', 'schedules'].includes(kind)) throw new WmsError('MFG_NOT_FOUND', 'No such list', 404); return repo.list(kind, u.branch); },
    async audit(u) { view(u); if (!(u.role === 'admin' || u.role === 'manager' || u.role === 'auditor')) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return repo.list('audit', u.branch); },
    async master(u, kind, id, body, key) { inBranch(u); guard(u, 'mfg.config'); obj(body, 'body'); txt(body.code, 20, 'code'); txt(body.name, 80, 'name');
      return run(u, kind + '.save', kind, () => repo.masterSave(key, hash([kind, id, body]), u, KINDS[kind], id, body), { id }); },
    async machineCheck(u, id) { view(u); return run(u, 'machine.check', 'machine', () => repo.machineCheck(u, id), { id }); },
    async productSave(u, product, body) { edit(u); txt(product, 80, 'product'); obj(body, 'body'); return run(u, 'product.save', 'product', () => repo.productSave(u, product, body), { product }); },
    async changeCreate(u, body, key) { edit(u); obj(body, 'body'); txt(body.product, 80, 'product'); txt(body.reason, 500, 'reason');
      return run(u, 'change.create', 'change', () => repo.changeCreate(key, hash(body), u, body), { product: body.product }); },
    async changeStep(u, id, step, body) { if (step === 'submit') edit(u); else if (step === 'implement' || step === 'approve' || step === 'reject') approve(u); else throw bad('unknown step');
      return run(u, 'change.' + step, 'change', () => repo.changeStep(u, id, step, body && body.comment), { id }); },
    async bomCreate(u, body, key) { edit(u); obj(body, 'body'); txt(body.product, 80, 'product'); txt(body.name, 120, 'name'); return run(u, 'bom.create', 'bom', () => repo.bomCreate(key, hash(body), u, body), { product: body.product }); },
    async bomGet(u, ver) { view(u); const r = await repo.bomVer(u.branch, ver); if (!r) throw new WmsError('MFG_NOT_FOUND', 'BOM version not found', 404); return r; },
    async bomDraft(u, id) { edit(u); return run(u, 'bom.draft', 'bom', () => repo.bomDraft(u, id), { id }); },
    async bomSave(u, ver, body) { edit(u); obj(body, 'body'); if (body.lines && !Array.isArray(body.lines)) throw bad('lines must be a list'); return run(u, 'bom.save', 'bom_ver', () => repo.bomSave(u, ver, body), { ver }); },
    async bomStep(u, ver, step, body) { if (step === 'submit') edit(u); else if (step === 'approve' || step === 'reject') approve(u); else throw bad('unknown step');
      return run(u, 'bom.' + step, 'bom_ver', () => repo.bomStep(u, ver, step, body && body.comment), { ver }); },
    async explode(u, product, q, d) { view(u); return run(u, 'bom.explode', 'bom', () => repo.explode(u, txt(product, 80, 'product'), qty(q), date(d)), { product }); },
    async whereUsed(u, product) { view(u); return repo.whereUsed(u, txt(product, 80, 'product')); },
    async compare(u, a, b) { view(u); return run(u, 'bom.compare', 'bom', () => repo.compare(u, txt(a, 80, 'a'), txt(b, 80, 'b')), {}); },
    async cost(u, product, q, d) { view(u); return run(u, 'bom.cost', 'bom', () => repo.cost(u, txt(product, 80, 'product'), qty(q), date(d)), { product }); },
    async routingCreate(u, body, key) { edit(u); obj(body, 'body'); txt(body.product, 80, 'product'); txt(body.name, 120, 'name'); return run(u, 'routing.create', 'routing', () => repo.routingCreate(key, hash(body), u, body), { product: body.product }); },
    async routingGet(u, ver) { view(u); const r = await repo.routingVer(u.branch, ver); if (!r) throw new WmsError('MFG_NOT_FOUND', 'Routing version not found', 404); return r; },
    async routingDraft(u, id) { edit(u); return run(u, 'routing.draft', 'routing', () => repo.routingDraft(u, id), { id }); },
    async routingSave(u, ver, body) { edit(u); obj(body, 'body'); if (body.ops && !Array.isArray(body.ops)) throw bad('ops must be a list'); return run(u, 'routing.save', 'routing_ver', () => repo.routingSave(u, ver, body), { ver }); },
    async routingStep(u, ver, step, body) { if (step === 'submit') edit(u); else if (step === 'approve' || step === 'reject') approve(u); else throw bad('unknown step');
      return run(u, 'routing.' + step, 'routing_ver', () => repo.routingStep(u, ver, step, body && body.comment), { ver }); },
    async routingCalc(u, product, q, d) { view(u); return run(u, 'routing.calc', 'routing', () => repo.routingCalc(u, txt(product, 80, 'product'), qty(q), date(d)), { product }); },
    async calendarSave(u, body, remove) { inBranch(u); guard(u, 'mfg.config'); obj(body, 'body'); return run(u, 'calendar.save', 'calendar', () => repo.calendarSave(u, date(body.day) || (() => { throw bad('day is required'); })(), body.reason, remove), {}); },
    async paramSave(u, product, body) { plan(u); txt(product, 80, 'product'); obj(body, 'body'); return run(u, 'param.save', 'product', () => repo.paramSave(u, product, body), { product }); },
    async demandCreate(u, body, key) { plan(u); obj(body, 'body'); txt(body.product, 80, 'product'); const q = qty(body.qty); const d = date(body.due); if (!d) throw bad('due date is required');
      return run(u, 'demand.create', 'demand', () => repo.demandCreate(key, hash(body), u, { ...body, qty: q, due: d }), { product: body.product }); },
    async demandCancel(u, id) { plan(u); return run(u, 'demand.cancel', 'demand', () => repo.demandCancel(u, id), { id }); },
    async mpsCreate(u, body, key) { plan(u); obj(body, 'body'); txt(body.name, 120, 'name'); return run(u, 'mps.create', 'mps', () => repo.mpsCreate(key, hash(body), u, body), {}); },
    async mpsGet(u, id) { view(u); const r = await repo.mpsGet(u, id); if (!r) throw new WmsError('MFG_NOT_FOUND', 'Plan not found', 404); return r; },
    async mpsSave(u, id, body) { plan(u); obj(body, 'body'); if (!Array.isArray(body.lines)) throw bad('lines must be a list'); return run(u, 'mps.save', 'mps', () => repo.mpsSave(u, id, body.lines), { id }); },
    async mpsStep(u, id, step, body) { if (step === 'submit') plan(u); else if (step === 'approve' || step === 'reject') approve(u); else throw bad('unknown step');
      return run(u, 'mps.' + step, 'mps', () => repo.mpsStep(u, id, step, body && body.comment), { id }); },
    async mpsLineCancel(u, id) { plan(u); return run(u, 'mps.line.cancel', 'mps_line', () => repo.mpsLineCancel(u, id), { id }); },
    async mrpRun(u, body, key) { plan(u); obj(body, 'body'); const h = body.horizon_days; if (h != null && !(Number.isInteger(+h) && +h >= 1 && +h <= 730)) throw bad('horizon must be 1 to 730 days');
      return run(u, 'mrp.run', 'mrp', () => repo.mrpRun(key, hash(body), u, body), {}); },
    async mrpGet(u, id) { view(u); return run(u, 'mrp.get', 'mrp', () => repo.mrpGet(u, id), { id }); },
    async mrpDismiss(u, id, body) { plan(u); obj(body, 'body'); return run(u, 'mrp.dismiss', 'mrp_line', () => repo.mrpDismiss(u, id, body.reason), { id }); },
    async mrpRequisition(u, run_, body, key) { plan(u); obj(body, 'body'); if (body.lines != null && !(Array.isArray(body.lines) && body.lines.every((x) => typeof x === 'string'))) throw bad('lines must be a list of ids');
      return run(u, 'mrp.requisition', 'mrp', () => repo.mrpRequisition(key, hash([run_, body]), u, run_, body.lines), { run: run_ }); },
    async reserve(u, line) { plan(u); return run(u, 'reserve', 'mps_line', () => repo.reserve(u, line), { line }); },
    async reserveRelease(u, line) { plan(u); return run(u, 'reserve.release', 'mps_line', () => repo.reserveRelease(u, line), { line }); },
    async schedule(u, line) { plan(u); return run(u, 'schedule', 'mps_line', () => repo.schedule(u, line), { line }); },
    async schedGet(u, id) { view(u); const r = await repo.schedGet(u, id); if (!r) throw new WmsError('MFG_NOT_FOUND', 'Schedule not found', 404); return r; },
    async schedCancel(u, id) { plan(u); return run(u, 'schedule.cancel', 'sched', () => repo.schedCancel(u, id), { id }); },
    async capacity(u, f, t) { view(u); if (!date(f) || !date(t)) throw bad('from and to dates are required'); return run(u, 'capacity', 'capacity', () => repo.capacity(u, f, t), {}); },
    async roughCut(u, f, t) { view(u); if (!date(f) || !date(t)) throw bad('from and to dates are required'); return run(u, 'roughcut', 'capacity', () => repo.roughCut(u, f, t), {}); },
    // ---- Phase 3: execution
    async orders(u, status) { view(u); return repo.orderList(u.branch, status || null); },
    async orderGet(u, id) { view(u); const r = await repo.orderGet(u, id); if (!r) throw new WmsError('MFG_NOT_FOUND', 'Order not found', 404); return r; },
    async orderCreate(u, body, key) { ordr(u); obj(body, 'body'); txt(body.product, 80, 'product'); qty(body.qty); date(body.due); return run(u, 'order.create', 'order', () => repo.orderCreate(key, hash(body), u, body), { product: body.product }); },
    async orderRelease(u, id) { approve(u); return run(u, 'order.release', 'order', () => repo.orderRelease(u, id), { id }); },
    async orderCancel(u, id, body) { ordr(u); obj(body, 'body'); txt(body.reason, 300, 'reason'); return run(u, 'order.cancel', 'order', () => repo.orderCancel(u, id, body.reason), { id }); },
    async issue(u, id, body, key) { stock(u); obj(body, 'body'); txt(body.component, 80, 'component'); qty(body.qty); txt(body.loc, 80, 'location'); return run(u, 'issue', 'order', () => repo.issue(key, hash([id, body]), u, id, body), { id, component: body.component }); },
    async ret(u, id, body, key) { stock(u); obj(body, 'body'); txt(body.component, 80, 'component'); qty(body.qty); txt(body.loc, 80, 'location'); return run(u, 'return', 'order', () => repo.ret(key, hash([id, body]), u, id, body), { id, component: body.component }); },
    async scrap(u, id, body, key) { stock(u); obj(body, 'body'); txt(body.component, 80, 'component'); qty(body.qty); txt(body.reason, 300, 'reason'); return run(u, 'scrap', 'order', () => repo.scrap(key, hash([id, body]), u, id, body), { id }); },
    async opStart(u, id, seq, body) { floor(u); obj(body, 'body'); return run(u, 'op.start', 'order', () => repo.opStart(u, id, seqn(seq), body.machine), { id, seq }); },
    async opReport(u, id, seq, body, key) { floor(u); obj(body, 'body'); nn(body.good || 0, 'good'); nn(body.scrap || 0, 'scrap'); nn(body.hours || 0, 'hours'); if (body.people != null && !Array.isArray(body.people)) throw bad('people must be a list'); return run(u, 'op.report', 'order', () => repo.opReport(key, hash([id, seq, body]), u, id, seqn(seq), body), { id, seq }); },
    async opFinish(u, id, seq) { floor(u); return run(u, 'op.finish', 'order', () => repo.opFinish(u, id, seqn(seq)), { id, seq }); },
    async opSkip(u, id, seq, body) { floor(u); obj(body, 'body'); txt(body.reason, 300, 'reason'); return run(u, 'op.skip', 'order', () => repo.opSkip(u, id, seqn(seq), body.reason), { id, seq }); },
    async subSend(u, id, seq, body, key) { floor(u); obj(body, 'body'); qty(body.qty); return run(u, 'subcon.send', 'order', () => repo.subSend(key, hash([id, seq, body]), u, id, seqn(seq), body), { id, seq }); },
    async subReceive(u, id, seq, body, key) { floor(u); obj(body, 'body'); qty(body.qty); nn(body.fee || 0, 'fee'); return run(u, 'subcon.receive', 'order', () => repo.subReceive(key, hash([id, seq, body]), u, id, seqn(seq), body), { id, seq }); },
    async downStart(u, body) { floor(u); obj(body, 'body'); txt(body.workcentre, 80, 'work centre'); txt(body.reason, 300, 'reason'); return run(u, 'downtime.start', 'downtime', () => repo.downStart(u, body), {}); },
    async downEnd(u, id) { floor(u); return run(u, 'downtime.end', 'downtime', () => repo.downEnd(u, id), { id }); },
    async downtime(u) { view(u); return repo.downList(u.branch); },
    async receive(u, id, body, key) { stock(u); obj(body, 'body'); qty(body.qty); txt(body.loc, 80, 'location'); return run(u, 'receive', 'order', () => repo.receive(key, hash([id, body]), u, id, body), { id }); },
    async complete(u, id) { ordr(u); return run(u, 'order.complete', 'order', () => repo.complete(u, id), { id }); },
    async close(u, id, body) { approve(u); obj(body, 'body'); return run(u, 'order.close', 'order', () => repo.close(u, id, body.note), { id }); },
    async txReverse(u, tx, body) { approve(u); obj(body, 'body'); txt(body.reason, 300, 'reason'); return run(u, 'tx.reverse', 'order', () => repo.txReverse(u, tx, body.reason), { tx }); },
    async wipReport(u) { view(u); return repo.wipReport(u); },
    async downReport(u, f, t) { view(u); if (!date(f) || !date(t)) throw bad('from and to dates are required'); return repo.downReport(u, f, t); },
    // ---- Phase 4
    async qlist(u, kind) { view(u); if (!['plans', 'inspections', 'ncrs', 'capas', 'maint', 'maintplans', 'incidents'].includes(kind)) throw new WmsError('MFG_NOT_FOUND', 'No such list', 404); return repo.qlist(u.branch, kind); },
    async qcPlan(u, b) { qual(u); obj(b, 'body'); txt(b.product, 80, 'product'); txt(b.name, 80, 'name'); if (b.kind && !['number', 'passfail'].includes(b.kind)) throw bad('kind must be number or passfail'); return run(u, 'qc.plan', 'qc_plan', () => repo.qcPlanSave(u, b), { product: b.product }); },
    async decide(u, id, b, key) { qual(u); obj(b, 'body'); nn(b.accept, 'accepted quantity'); if (b.results != null && !Array.isArray(b.results)) throw bad('results must be a list'); return run(u, 'qc.decide', 'inspection', () => repo.decide(key, hash([id, b]), u, id, b), { id }); },
    async dispose(u, id, b) { qual(u); obj(b, 'body'); txt(b.disposition, 20, 'disposition'); txt(b.note, 300, 'note'); return run(u, 'ncr.dispose', 'ncr', () => repo.dispose(u, id, b), { id }); },
    async capaCreate(u, b) { qual(u); obj(b, 'body'); txt(b.action, 500, 'action'); txt(b.owner, 80, 'owner'); date(b.due); return run(u, 'capa.create', 'capa', () => repo.capaCreate(u, b), {}); },
    async capaStep(u, id, step, b) { qual(u); obj(b, 'body'); return run(u, 'capa.' + step, 'capa', () => repo.capaStep(u, id, step, b.note), { id }); },
    async trace(u, product, lot) { view(u); txt(product, 80, 'product'); return repo.trace(u, product, lot || ''); },
    async variance(u, id) { view(u); return run(u, 'variance', 'order', () => repo.variance(u, id), { id }); },
    async varianceReport(u, f, t) { view(u); if (!date(f) || !date(t)) throw bad('from and to dates are required'); return repo.varianceReport(u, f, t); },
    async maintPlan(u, b) { cfg(u); obj(b, 'body'); txt(b.machine, 80, 'machine'); txt(b.task, 200, 'task'); if (!Number.isInteger(+b.days)) throw bad('interval must be whole days'); return run(u, 'maint.plan', 'machine', () => repo.maintPlan(u, b), { machine: b.machine }); },
    async maintOpen(u, b) { floor(u); obj(b, 'body'); txt(b.machine, 80, 'machine'); txt(b.description, 300, 'description'); return run(u, 'maint.open', 'machine', () => repo.maintOpen(u, b), { machine: b.machine }); },
    async maintDone(u, id, b) { floor(u); obj(b, 'body'); txt(b.note, 300, 'note'); return run(u, 'maint.done', 'machine', () => repo.maintDone(u, id, b.note), { id }); },
    async maintDue(u, ahead) { view(u); return repo.maintDue(u, Math.max(0, Math.min(365, +ahead || 0))); },
    async incCreate(u, b) { floor(u); obj(b, 'body'); txt(b.description, 500, 'description'); txt(b.severity, 20, 'severity'); return run(u, 'incident.create', 'incident', () => repo.incCreate(u, b), {}); },
    async incClose(u, id, b) { qual(u); obj(b, 'body'); txt(b.action, 500, 'action'); return run(u, 'incident.close', 'incident', () => repo.incClose(u, id, b.action), { id }); },
    async control(u) { view(u); if (!['admin', 'manager', 'auditor'].includes(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return repo.control(u); },
    // ---- Phase 5
    async dashboard(u) { view(u); return repo.dashboard(u); },
    async alerts(u) { view(u); return repo.alerts(u); },
    async consolidated(u) { if (!['admin', 'auditor'].includes(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Only administrators and auditors can see all factories together', 403); return repo.consolidated(); },
    async reportList(u) { view(u); return repo.reportList(); },
    async report(u, name, f, t) { view(u); if (!/^[a-z_]{1,40}$/.test(String(name || ''))) throw new WmsError('MFG_NOT_FOUND', 'No such report', 404); if (!date(f) || !date(t)) throw bad('from and to dates are required'); try { return await repo.report(u, name, f, t); } catch (e) { throw fromDb(e); } },
    async importLegacy(u) { inBranch(u); guard(u, 'mfg.config'); return run(u, 'import.legacy', 'bom', () => repo.importLegacy(u), {}); },
  };
}
