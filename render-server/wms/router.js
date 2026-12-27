// HTTP router for /wms/v1/*. Framework-free; mounted by server.js.
import { WmsError } from './errors.js';
export function makeRouter({ authenticate, services, readBody }) {
  const J = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
  return async function handle(req, res, parts, origin) {
    const cors = { 'access-control-allow-origin': origin || '*', 'access-control-allow-headers': 'authorization, content-type, idempotency-key, x-branch', 'access-control-allow-methods': 'GET, POST, OPTIONS', vary: 'origin' };
    for (const k in cors) res.setHeader(k, cors[k]);
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    const url = new URL(req.url, 'http://x'); const r = parts.slice(2), m = req.method;   // parts: ['wms','v1',...]
    try {
      if (parts[1] !== 'v1') throw new WmsError('WMS_NOT_FOUND', 'Use /wms/v1', 404);
      if (r[0] === 'health' && m === 'GET') return J(res, 200, await services.health());
      const u = await authenticate(req);
      const body = async () => { try { return JSON.parse((await readBody(req)) || '{}'); } catch { throw new WmsError('WMS_BAD_REQUEST', 'Body must be JSON', 400); } };
      if (r[0] === 'me' && m === 'GET') return J(res, 200, await services.me(u));
      if (r[0] === 'flags' && m === 'GET') return J(res, 200, await services.flags(u));
      if (r[0] === 'flags' && r[1] && m === 'POST') { const b = await body(); return J(res, 200, await services.setFlag(u, r[1], b.enabled === true)); }
      if (r[0] === 'stock' && !r[1] && m === 'GET') return J(res, 200, await services.stock(u, { product: url.searchParams.get('product'), loc: url.searchParams.get('loc') }));
      if (r[0] === 'stock' && r[1] === 'reconcile' && m === 'GET') return J(res, 200, await services.reconcile(u));
      if (r[0] === 'available' && r[1] && m === 'GET') return J(res, 200, await services.available(u, decodeURIComponent(r[1])));
      if (r[0] === 'locations') {
        if (!r[1] && m === 'GET') return J(res, 200, await services.locations(u));
        if (!r[1] && m === 'POST') return J(res, 200, await services.locationSave(u, null, await body()));
        if (r[1] === 'by-code' && r[2] && m === 'GET') return J(res, 200, await services.locationByCode(u, decodeURIComponent(r[2])));
        if (r[1] && !r[2] && m === 'POST') return J(res, 200, await services.locationSave(u, decodeURIComponent(r[1]), await body()));
        if (r[1] && r[2] === 'block' && m === 'POST') return J(res, 200, await services.locationBlock(u, decodeURIComponent(r[1]), await body()));
        if (r[1] && r[2] === 'retire' && m === 'POST') return J(res, 200, await services.locationRetire(u, decodeURIComponent(r[1])));
      }
      if (r[0] === 'docks') {
        if (!r[1] && m === 'GET') return J(res, 200, await services.docks(u));
        if (!r[1] && m === 'POST') return J(res, 200, await services.dockSave(u, null, await body()));
        if (r[1] && m === 'POST') return J(res, 200, await services.dockSave(u, decodeURIComponent(r[1]), await body()));
      }
      if (r[0] === 'asn') {
        if (!r[1] && m === 'GET') return J(res, 200, await services.asnList(u, url.searchParams.get('status')));
        if (!r[1] && m === 'POST') return J(res, 200, await services.asnCreate(u, await body()));
        if (r[1] && !r[2] && m === 'GET') return J(res, 200, await services.asnGet(u, decodeURIComponent(r[1])));
        if (r[1] && r[2] === 'schedule' && m === 'POST') return J(res, 200, await services.asnSchedule(u, decodeURIComponent(r[1]), await body()));
        if (r[1] && (r[2] === 'arrive' || r[2] === 'cancel') && m === 'POST') return J(res, 200, await services.asnStatus(u, decodeURIComponent(r[1]), r[2] === 'arrive' ? 'arrived' : 'cancelled'));
      }
      if (r[0] === 'packing') {
        if (r[1] === 'orders' && m === 'GET') return J(res, 200, await services.packOrders(u));
        if (r[1] === 'items' && r[2] && m === 'GET') return J(res, 200, await services.packItems(u, decodeURIComponent(r[2])));
        if (r[1] === 'add' && m === 'POST') return J(res, 200, await services.packAdd(u, await body(), req.headers['idempotency-key']));
        if (r[1] === 'remove' && m === 'POST') return J(res, 200, await services.packRemove(u, await body()));
        if (r[1] === 'close' && m === 'POST') return J(res, 200, await services.packClose(u, await body()));
        if (r[1] === 'cancel' && m === 'POST') return J(res, 200, await services.packCancel(u, await body()));
        if (r[1] === 'packages' && !r[2] && m === 'GET') return J(res, 200, await services.packages(u, url.searchParams.get('do')));
        if (r[1] === 'packages' && r[2] && m === 'GET') return J(res, 200, await services.packageGet(u, decodeURIComponent(r[2])));
      }
      if (r[0] === 'shipments') {
        if (!r[1] && m === 'GET') return J(res, 200, await services.shipments(u, url.searchParams.get('status')));
        if (!r[1] && m === 'POST') return J(res, 200, await services.shipmentCreate(u, await body()));
        if (r[1] && !r[2] && m === 'GET') return J(res, 200, await services.shipmentGet(u, decodeURIComponent(r[1])));
        if (r[1] && r[2] === 'add' && m === 'POST') return J(res, 200, await services.shipmentAdd(u, decodeURIComponent(r[1]), await body()));
        if (r[1] && r[2] === 'remove' && m === 'POST') return J(res, 200, await services.shipmentRemove(u, decodeURIComponent(r[1]), await body()));
        if (r[1] && r[2] === 'dispatch' && m === 'POST') return J(res, 200, await services.shipmentDispatch(u, decodeURIComponent(r[1]), req.headers['idempotency-key']));
      }
      if (r[0] === 'delivery') {
        if (r[1] === 'orders' && m === 'GET') return J(res, 200, await services.podOrders(u));
        if (r[1] === 'pod' && m === 'POST') return J(res, 200, await services.podRecord(u, await body()));
      }
      if (r[0] === 'ops' && r[1] === 'status' && m === 'GET') return J(res, 200, await services.opsStatus(u));
      if (r[0] === 'command' && m === 'GET') return J(res, 200, await services.command(u));
      if (r[0] === 'agents') {
        if (!r[1] && m === 'GET') return J(res, 200, await services.agents(u));
        if (r[1] === 'level' && m === 'POST') return J(res, 200, await services.agentLevel(u, await body()));
        if (r[1] === 'run' && m === 'POST') return J(res, 200, await services.agentRun(u, await body()));
        if (r[1] === 'findings' && !r[2] && m === 'GET') return J(res, 200, await services.findings(u, { status: url.searchParams.get('status'), agent: url.searchParams.get('agent') }));
        if (r[1] === 'findings' && r[2] && r[3] === 'accept' && m === 'POST') return J(res, 200, await services.findingAccept(u, decodeURIComponent(r[2]), req.headers['idempotency-key']));
        if (r[1] === 'findings' && r[2] && r[3] === 'dismiss' && m === 'POST') return J(res, 200, await services.findingDismiss(u, decodeURIComponent(r[2]), await body()));
      }
      if (r[0] === 'counts') {
        const idem = req.headers['idempotency-key'];
        if (!r[1] && m === 'GET') return J(res, 200, await services.counts(u, url.searchParams.get('status')));
        if (!r[1] && m === 'POST') return J(res, 200, await services.countCreate(u, await body(), idem));
        if (r[1] && !r[2] && m === 'GET') return J(res, 200, await services.countGet(u, decodeURIComponent(r[1])));
        if (r[1] && r[2] === 'submit' && m === 'POST') return J(res, 200, await services.countSubmit(u, { ...(await body()), count: decodeURIComponent(r[1]) }, idem));
        if (r[1] && r[2] === 'close' && m === 'POST') return J(res, 200, await services.countClose(u, decodeURIComponent(r[1])));
        if (r[1] && r[2] === 'recount' && m === 'POST') return J(res, 200, await services.countRecount(u, decodeURIComponent(r[1]), await body()));
        if (r[1] && r[2] === 'post' && m === 'POST') return J(res, 200, await services.countPost(u, decodeURIComponent(r[1]), await body(), idem));
        if (r[1] && r[2] === 'cancel' && m === 'POST') return J(res, 200, await services.countCancel(u, decodeURIComponent(r[1])));
      }
      if (r[0] === 'returns') {
        if (!r[1] && m === 'GET') return J(res, 200, await services.returns(u));
        if (r[1] === 'receive' && m === 'POST') return J(res, 200, await services.returnReceive(u, await body(), req.headers['idempotency-key']));
      }
      if (r[0] === 'quality') {
        if (r[1] === 'held' && m === 'GET') return J(res, 200, await services.qualityHeld(u));
        if (r[1] === 'hold' && m === 'POST') return J(res, 200, await services.qualityHold(u, await body(), req.headers['idempotency-key']));
        if (r[1] === 'decide' && m === 'POST') return J(res, 200, await services.qualityDecide(u, await body(), req.headers['idempotency-key']));
      }
      if (r[0] === 'xdock') {
        if (r[1] === 'plan' && m === 'GET') return J(res, 200, await services.xdockPlan(u));
        if (r[1] === 'apply' && m === 'POST') return J(res, 200, await services.xdockApply(u, await body(), req.headers['idempotency-key']));
      }
      if (r[0] === 'replen') {
        if (r[1] === 'rules' && !r[2] && m === 'GET') return J(res, 200, await services.replRules(u));
        if (r[1] === 'rules' && !r[2] && m === 'POST') return J(res, 200, await services.replRuleSave(u, null, await body()));
        if (r[1] === 'rules' && r[2] && m === 'POST') return J(res, 200, await services.replRuleSave(u, decodeURIComponent(r[2]), await body()));
        if (r[1] === 'generate' && m === 'POST') return J(res, 200, await services.replGenerate(u));
        if (r[1] === 'tasks' && m === 'GET') return J(res, 200, await services.replTasks(u, url.searchParams.get('status')));
        if (r[1] === 'confirm' && m === 'POST') return J(res, 200, await services.replConfirm(u, await body(), req.headers['idempotency-key']));
        if (r[1] === 'cancel' && m === 'POST') return J(res, 200, await services.replCancel(u, await body()));
      }
      if (r[0] === 'picking') {
        if (r[1] === 'orders' && m === 'GET') return J(res, 200, await services.pickOrders(u));
        if (r[1] === 'reserve' && m === 'POST') return J(res, 200, await services.reserve(u, await body(), req.headers['idempotency-key']));
        if (r[1] === 'release' && m === 'POST') return J(res, 200, await services.release(u, await body()));
        if (r[1] === 'waves' && !r[2] && m === 'GET') return J(res, 200, await services.waves(u));
        if (r[1] === 'waves' && !r[2] && m === 'POST') return J(res, 200, await services.waveCreate(u, await body(), req.headers['idempotency-key']));
        if (r[1] === 'list' && m === 'GET') return J(res, 200, await services.pickList(u, { do: url.searchParams.get('do'), wave: url.searchParams.get('wave') }));
        if (r[1] === 'confirm' && m === 'POST') return J(res, 200, await services.pickConfirm(u, await body(), req.headers['idempotency-key']));
      }
      if (r[0] === 'inbound') {
        if (r[1] === 'orders' && m === 'GET') return J(res, 200, await services.openOrders(u));
        if (r[1] === 'receive' && m === 'POST') return J(res, 200, await services.receive(u, await body(), req.headers['idempotency-key']));
        if (r[1] === 'waiting' && m === 'GET') return J(res, 200, await services.waiting(u));
        if (r[1] === 'suggest' && r[2] && m === 'GET') return J(res, 200, await services.putawaySuggest(u, decodeURIComponent(r[2]), url.searchParams.get('qty')));
        if (r[1] === 'putaway' && m === 'POST') return J(res, 200, await services.putaway(u, await body(), req.headers['idempotency-key']));
      }
      if (r[0] === 'inspections') {
        if (!r[1] && m === 'GET') return J(res, 200, await services.inspections(u, url.searchParams.get('status')));
        if (r[1] === 'decide' && m === 'POST') return J(res, 200, await services.inspectDecide(u, await body(), req.headers['idempotency-key']));
      }
      if (r[0] === 'pallets') {
        if (!r[1] && m === 'GET') return J(res, 200, await services.pallets(u, url.searchParams.get('status')));
        if (!r[1] && m === 'POST') return J(res, 200, await services.palletCreate(u));
        if (r[1] && !r[2] && m === 'GET') return J(res, 200, await services.palletGet(u, decodeURIComponent(r[1])));
        if (r[1] && r[2] === 'add' && m === 'POST') return J(res, 200, await services.palletAdd(u, decodeURIComponent(r[1]), await body()));
        if (r[1] && r[2] === 'remove' && m === 'POST') return J(res, 200, await services.palletRemove(u, decodeURIComponent(r[1]), await body()));
        if (r[1] && r[2] === 'close' && m === 'POST') return J(res, 200, await services.palletClose(u, decodeURIComponent(r[1]), await body()));
        if (r[1] && r[2] === 'cancel' && m === 'POST') return J(res, 200, await services.palletCancel(u, decodeURIComponent(r[1])));
      }
      if (r[0] === 'shipments' && r[1] && r[2] === 'pallet' && m === 'POST') return J(res, 200, await services.shipmentAddPallet(u, decodeURIComponent(r[1]), await body()));
      if (r[0] === 'shipments' && r[1] && r[2] === 'unpallet' && m === 'POST') return J(res, 200, await services.shipmentRemovePallet(u, decodeURIComponent(r[1]), await body()));
      if (r[0] === 'shipments' && r[1] && r[2] === 'track' && m === 'POST') return J(res, 200, await services.shipmentTrack(u, decodeURIComponent(r[1]), await body()));
      if (r[0] === 'shipments' && r[1] && r[2] === 'tracking' && m === 'GET') return J(res, 200, await services.shipmentTracking(u, decodeURIComponent(r[1])));
      if (r[0] === 'carriers') {
        if (!r[1] && m === 'GET') return J(res, 200, await services.carriers(u));
        if (!r[1] && m === 'POST') return J(res, 200, await services.carrierSave(u, await body()));
      }
      if (r[0] === 'alerts') {
        if (!r[1] && m === 'GET') return J(res, 200, await services.alerts(u, url.searchParams.get('open')));
        if (r[1] === 'rule' && m === 'GET') return J(res, 200, await services.alertRule(u));
        if (r[1] === 'rule' && m === 'POST') return J(res, 200, await services.alertRuleSave(u, await body()));
        if (r[1] && r[2] === 'ack' && m === 'POST') return J(res, 200, await services.alertAck(u, decodeURIComponent(r[1])));
      }
      if (r[0] === 'credit-notes') {
        if (!r[1] && m === 'GET') return J(res, 200, await services.creditNotes(u, url.searchParams.get('status')));
        if (r[1] === 'decide' && m === 'POST') return J(res, 200, await services.creditDecide(u, await body(), req.headers['idempotency-key']));
      }
      if (r[0] === 'labels' && r[1] && r[2] && m === 'GET') return J(res, 200, await services.label(u, decodeURIComponent(r[1]), decodeURIComponent(r[2]), url.searchParams.get('format')));
      if (r[0] === 'moves' && m === 'POST') return J(res, 200, await services.postMove(u, await body(), req.headers['idempotency-key']));
      if (r[0] === 'scan' && r[1] === 'resolve' && m === 'POST') return J(res, 200, await services.resolve(u, await body()));
      if (r[0] === 'batch' && m === 'POST') return J(res, 200, await services.batch(u, await body()));
      if (r[0] === 'scan' && m === 'POST') return J(res, 200, await services.scan(u, (await body()).code));
      if (r[0] === 'audit' && m === 'GET') return J(res, 200, await services.audit(u, url.searchParams.get('limit')));
      throw new WmsError('WMS_NOT_FOUND', 'Not found', 404);
    } catch (e) {
      if (e instanceof WmsError) return J(res, e.status, { error: e.message, code: e.code });
      console.error('wms error', e && e.message); return J(res, 500, { error: 'Server error', code: 'WMS_INTERNAL' });
    }
  };
}
