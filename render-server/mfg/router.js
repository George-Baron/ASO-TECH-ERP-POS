// HTTP router for /mfg/v1/*.
import { API_INDEX } from './apiindex.js';
import { WmsError } from '../wms/errors.js';
export function makeMfgRouter({ authenticate, services: s, readBody }) {
  const J = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  const d = decodeURIComponent;
  return async function handle(req, res, parts, origin) {
    const cors = { 'access-control-allow-origin': origin || '*', 'access-control-allow-headers': 'authorization, content-type, idempotency-key, x-branch', 'access-control-allow-methods': 'GET, POST, OPTIONS', vary: 'origin' };
    for (const k in cors) res.setHeader(k, cors[k]);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    const url = new URL(req.url, 'http://x'); const r = parts.slice(2), m = req.method, sp = (k) => url.searchParams.get(k);
    try {
      if (parts[1] !== 'v1') throw new WmsError('MFG_NOT_FOUND', 'Use /mfg/v1', 404);
      if (r[0] === 'health' && m === 'GET') return J(res, 200, await s.health());
      const u = await authenticate(req);
      const body = async () => { try { return JSON.parse((await readBody(req)) || '{}'); } catch { throw new WmsError('WMS_BAD_REQUEST', 'Body must be JSON', 400); } };
      const key = req.headers['idempotency-key'] ? u.id + ':' + String(req.headers['idempotency-key']).slice(0, 80) : null;
      if (r[0] === 'me' && m === 'GET') return J(res, 200, await s.me(u));
      if (r[0] === 'audit' && m === 'GET') return J(res, 200, await s.audit(u));
      if (['plants', 'workcentres', 'machines'].includes(r[0])) {
        if (!r[1] && m === 'GET') return J(res, 200, await s.list(u, r[0]));
        if (!r[1] && m === 'POST') return J(res, 200, await s.master(u, r[0], null, await body(), key));
        if (r[1] && r[2] === 'check' && r[0] === 'machines' && m === 'GET') return J(res, 200, await s.machineCheck(u, d(r[1])));
        if (r[1] && !r[2] && m === 'POST') return J(res, 200, await s.master(u, r[0], d(r[1]), await body(), key));
      }
      if (r[0] === 'products') {
        if (!r[1] && m === 'GET') return J(res, 200, await s.list(u, 'products'));
        if (r[1] && !r[2] && m === 'POST') return J(res, 200, await s.productSave(u, d(r[1]), await body()));
        if (r[1] && r[2] === 'where-used' && m === 'GET') return J(res, 200, await s.whereUsed(u, d(r[1])));
        if (r[1] && r[2] === 'explode' && m === 'GET') return J(res, 200, await s.explode(u, d(r[1]), sp('qty'), sp('date')));
        if (r[1] && r[2] === 'cost' && m === 'GET') return J(res, 200, await s.cost(u, d(r[1]), sp('qty'), sp('date')));
        if (r[1] && r[2] === 'routing-calc' && m === 'GET') return J(res, 200, await s.routingCalc(u, d(r[1]), sp('qty'), sp('date')));
      }
      if (r[0] === 'changes') {
        if (!r[1] && m === 'GET') return J(res, 200, await s.list(u, 'changes'));
        if (!r[1] && m === 'POST') return J(res, 200, await s.changeCreate(u, await body(), key));
        if (r[1] && r[2] && m === 'POST') return J(res, 200, await s.changeStep(u, d(r[1]), r[2], await body()));
      }
      if (r[0] === 'boms') {
        if (!r[1] && m === 'GET') return J(res, 200, await s.list(u, 'boms'));
        if (!r[1] && m === 'POST') return J(res, 200, await s.bomCreate(u, await body(), key));
        if (r[1] === 'import' && m === 'POST') return J(res, 200, await s.importLegacy(u));
        if (r[1] === 'compare' && m === 'GET') return J(res, 200, await s.compare(u, sp('a'), sp('b')));
        if (r[1] === 'versions' && r[2] && !r[3] && m === 'GET') return J(res, 200, await s.bomGet(u, d(r[2])));
        if (r[1] === 'versions' && r[2] && r[3] === 'save' && m === 'POST') return J(res, 200, await s.bomSave(u, d(r[2]), await body()));
        if (r[1] === 'versions' && r[2] && r[3] && m === 'POST') return J(res, 200, await s.bomStep(u, d(r[2]), r[3], await body()));
        if (r[1] && r[2] === 'draft' && m === 'POST') return J(res, 200, await s.bomDraft(u, d(r[1])));
      }
      if (r[0] === 'routings') {
        if (!r[1] && m === 'GET') return J(res, 200, await s.list(u, 'routings'));
        if (!r[1] && m === 'POST') return J(res, 200, await s.routingCreate(u, await body(), key));
        if (r[1] === 'versions' && r[2] && !r[3] && m === 'GET') return J(res, 200, await s.routingGet(u, d(r[2])));
        if (r[1] === 'versions' && r[2] && r[3] === 'save' && m === 'POST') return J(res, 200, await s.routingSave(u, d(r[2]), await body()));
        if (r[1] === 'versions' && r[2] && r[3] && m === 'POST') return J(res, 200, await s.routingStep(u, d(r[2]), r[3], await body()));
        if (r[1] && r[2] === 'draft' && m === 'POST') return J(res, 200, await s.routingDraft(u, d(r[1])));
      }
      if (['params', 'demands', 'reservations', 'schedules', 'calendar'].includes(r[0]) && !r[1] && m === 'GET') return J(res, 200, await s.list(u, r[0]));
      if (r[0] === 'params' && r[1] && m === 'POST') return J(res, 200, await s.paramSave(u, d(r[1]), await body()));
      if (r[0] === 'calendar' && m === 'POST') return J(res, 200, await s.calendarSave(u, await body(), r[1] === 'remove'));
      if (r[0] === 'demands') {
        if (!r[1] && m === 'POST') return J(res, 200, await s.demandCreate(u, await body(), key));
        if (r[1] && r[2] === 'cancel' && m === 'POST') return J(res, 200, await s.demandCancel(u, d(r[1])));
      }
      if (r[0] === 'mps') {
        if (!r[1] && m === 'GET') return J(res, 200, await s.list(u, 'mps'));
        if (!r[1] && m === 'POST') return J(res, 200, await s.mpsCreate(u, await body(), key));
        if (r[1] === 'lines' && r[2] && r[3] === 'cancel' && m === 'POST') return J(res, 200, await s.mpsLineCancel(u, d(r[2])));
        if (r[1] === 'lines' && r[2] && r[3] === 'reserve' && m === 'POST') return J(res, 200, await s.reserve(u, d(r[2])));
        if (r[1] === 'lines' && r[2] && r[3] === 'release' && m === 'POST') return J(res, 200, await s.reserveRelease(u, d(r[2])));
        if (r[1] === 'lines' && r[2] && r[3] === 'schedule' && m === 'POST') return J(res, 200, await s.schedule(u, d(r[2])));
        if (r[1] && !r[2] && m === 'GET') return J(res, 200, await s.mpsGet(u, d(r[1])));
        if (r[1] && r[2] === 'save' && m === 'POST') return J(res, 200, await s.mpsSave(u, d(r[1]), await body()));
        if (r[1] && r[2] && m === 'POST') return J(res, 200, await s.mpsStep(u, d(r[1]), r[2], await body()));
      }
      if (r[0] === 'mrp') {
        if (!r[1] && m === 'GET') return J(res, 200, await s.list(u, 'mrp'));
        if (r[1] === 'run' && m === 'POST') return J(res, 200, await s.mrpRun(u, await body(), key));
        if (r[1] === 'lines' && r[2] && r[3] === 'dismiss' && m === 'POST') return J(res, 200, await s.mrpDismiss(u, d(r[2]), await body()));
        if (r[1] && r[2] === 'requisition' && m === 'POST') return J(res, 200, await s.mrpRequisition(u, d(r[1]), await body(), key));
        if (r[1] && !r[2] && m === 'GET') return J(res, 200, await s.mrpGet(u, d(r[1])));
      }
      if (r[0] === 'schedules' && r[1] && !r[2] && m === 'GET') return J(res, 200, await s.schedGet(u, d(r[1])));
      if (r[0] === 'schedules' && r[1] && r[2] === 'cancel' && m === 'POST') return J(res, 200, await s.schedCancel(u, d(r[1])));
      if (r[0] === 'capacity' && m === 'GET') return J(res, 200, await s.capacity(u, sp('from'), sp('to')));
      if (r[0] === 'rough-cut' && m === 'GET') return J(res, 200, await s.roughCut(u, sp('from'), sp('to')));
      if (r[0] === 'dashboard' && m === 'GET') return J(res, 200, await s.dashboard(u));
      if (r[0] === 'alerts' && m === 'GET') return J(res, 200, await s.alerts(u));
      if (r[0] === 'consolidated' && m === 'GET') return J(res, 200, await s.consolidated(u));
      if (r[0] === 'reports' && m === 'GET') return J(res, 200, r[1] ? await s.report(u, d(r[1]), sp('from'), sp('to')) : await s.reportList(u));
      if (r[0] === 'api' && m === 'GET') return J(res, 200, API_INDEX);
      if (r[0] === 'quality') {
        if (r[1] && !r[2] && m === 'GET') return J(res, 200, await s.qlist(u, r[1]));
        if (r[1] === 'plans' && !r[2] && m === 'POST') return J(res, 200, await s.qcPlan(u, await body()));
        if (r[1] === 'inspections' && r[2] && r[3] === 'decide' && m === 'POST') return J(res, 200, await s.decide(u, d(r[2]), await body(), key));
        if (r[1] === 'ncrs' && r[2] && r[3] === 'dispose' && m === 'POST') return J(res, 200, await s.dispose(u, d(r[2]), await body()));
        if (r[1] === 'capas' && !r[2] && m === 'POST') return J(res, 200, await s.capaCreate(u, await body()));
        if (r[1] === 'capas' && r[2] && r[3] && m === 'POST') return J(res, 200, await s.capaStep(u, d(r[2]), r[3], await body()));
      }
      if (r[0] === 'trace' && m === 'GET') return J(res, 200, await s.trace(u, sp('product'), sp('lot')));
      if (r[0] === 'variance' && m === 'GET') return J(res, 200, await s.varianceReport(u, sp('from'), sp('to')));
      if (r[0] === 'orders' && r[1] && r[2] === 'variance' && m === 'GET') return J(res, 200, await s.variance(u, d(r[1])));
      if (r[0] === 'maintenance') {
        if (r[1] === 'due' && m === 'GET') return J(res, 200, await s.maintDue(u, sp('ahead')));
        if (r[1] === 'plans' && m === 'POST') return J(res, 200, await s.maintPlan(u, await body()));
        if (!r[1] && m === 'POST') return J(res, 200, await s.maintOpen(u, await body()));
        if (r[1] && r[2] === 'done' && m === 'POST') return J(res, 200, await s.maintDone(u, d(r[1]), await body()));
      }
      if (r[0] === 'incidents') {
        if (!r[1] && m === 'POST') return J(res, 200, await s.incCreate(u, await body()));
        if (r[1] && r[2] === 'close' && m === 'POST') return J(res, 200, await s.incClose(u, d(r[1]), await body()));
      }
      if (r[0] === 'control' && m === 'GET') return J(res, 200, await s.control(u));
      if (r[0] === 'orders') {
        if (!r[1] && m === 'GET') return J(res, 200, await s.orders(u, sp('status')));
        if (!r[1] && m === 'POST') return J(res, 200, await s.orderCreate(u, await body(), key));
        if (r[1] === 'tx' && r[2] && r[3] === 'reverse' && m === 'POST') return J(res, 200, await s.txReverse(u, d(r[2]), await body()));
        const id = r[1] && d(r[1]);
        if (id && !r[2] && m === 'GET') return J(res, 200, await s.orderGet(u, id));
        if (id && r[2] === 'release' && m === 'POST') return J(res, 200, await s.orderRelease(u, id));
        if (id && r[2] === 'cancel' && m === 'POST') return J(res, 200, await s.orderCancel(u, id, await body()));
        if (id && r[2] === 'issue' && m === 'POST') return J(res, 200, await s.issue(u, id, await body(), key));
        if (id && r[2] === 'return' && m === 'POST') return J(res, 200, await s.ret(u, id, await body(), key));
        if (id && r[2] === 'scrap' && m === 'POST') return J(res, 200, await s.scrap(u, id, await body(), key));
        if (id && r[2] === 'receive' && m === 'POST') return J(res, 200, await s.receive(u, id, await body(), key));
        if (id && r[2] === 'complete' && m === 'POST') return J(res, 200, await s.complete(u, id));
        if (id && r[2] === 'close' && m === 'POST') return J(res, 200, await s.close(u, id, await body()));
        if (id && r[2] === 'ops' && r[3] && r[4] && m === 'POST') {
          const seq = d(r[3]), act = r[4], b = await body();
          if (act === 'start') return J(res, 200, await s.opStart(u, id, seq, b));
          if (act === 'report') return J(res, 200, await s.opReport(u, id, seq, b, key));
          if (act === 'finish') return J(res, 200, await s.opFinish(u, id, seq));
          if (act === 'skip') return J(res, 200, await s.opSkip(u, id, seq, b));
          if (act === 'subcon-send') return J(res, 200, await s.subSend(u, id, seq, b, key));
          if (act === 'subcon-receive') return J(res, 200, await s.subReceive(u, id, seq, b, key));
        }
      }
      if (r[0] === 'downtime') {
        if (!r[1] && m === 'GET') return J(res, 200, await s.downtime(u));
        if (r[1] === 'start' && m === 'POST') return J(res, 200, await s.downStart(u, await body()));
        if (r[1] === 'report' && m === 'GET') return J(res, 200, await s.downReport(u, sp('from'), sp('to')));
        if (r[1] && r[2] === 'end' && m === 'POST') return J(res, 200, await s.downEnd(u, d(r[1])));
      }
      if (r[0] === 'wip' && m === 'GET') return J(res, 200, await s.wipReport(u));
      throw new WmsError('MFG_NOT_FOUND', 'No such manufacturing route', 404);
    } catch (e) {
      if (e instanceof WmsError) return J(res, e.status, { error: e.message, code: e.code });
      console.error('mfg error', e && e.message); return J(res, 500, { error: 'Server error', code: 'MFG_INTERNAL' });
    }
  };
}
