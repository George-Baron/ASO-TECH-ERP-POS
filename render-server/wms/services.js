// Domain services. They enforce permission, flag, audit and idempotency, and call the repository. No SQL here.
import { WmsError, fromDb } from './errors.js';
import { can, canRead } from './permissions.js';
import { classify } from './barcode.js';

const PERM_FOR_TYPE = { receipt: 'po.receive', transfer: 'xfer', adjust: 'stock.adjust', pick: 'do.pick', delivery: 'do.pick', load: 'do.pick', return: 'stock.move', vreturn: 'stock.move' };

const AGENTS = ['replenish', 'shortage', 'expiry', 'putaway', 'xdock', 'count', 'anomaly'];
export function makeServices(repo) {
  const inBranch = (u) => { if (!u.branch || u.branch === 'ALL') throw new WmsError('WMS_BRANCH_REQUIRED', 'Choose a branch (send the x-branch header)', 400); };
  const approver = (u) => u.role === 'admin' || u.role === 'manager';
  const mustApprove = (u) => { if (!approver(u)) throw new WmsError('WMS_FORBIDDEN', 'Only a manager or administrator can do this', 403); };
  const guard = (u, perm) => { if (!can(u.role, perm)) throw new WmsError('WMS_FORBIDDEN', 'Your role (' + u.role + ') is not allowed to do this', 403); };
  async function audited(u, action, entity, fn, detail) {
    try { const r = await fn(); return r; }
    catch (e) { const x = fromDb(e); try { await repo.audit({ actor: u.id, role: u.role, branch: u.branch, action, entity, ok: false, detail: { ...detail, error: x.message, code: x.code } }); } catch {} throw x; }
  }
  return {
    me: async (u) => ({ id: u.id, role: u.role, branch: u.branch, name: u.name }),
    health: async () => ({ ok: true, schema: await repo.version() }),
    flags: async (u) => { if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return repo.flags(); },
    async setFlag(u, module, enabled) {
      if (u.role !== 'admin') throw new WmsError('WMS_FORBIDDEN', 'Only an administrator can switch a WMS module', 403);
      if (!(await repo.setFlag(module, enabled))) throw new WmsError('WMS_NOT_FOUND', 'No such module', 404);
      await repo.audit({ actor: u.id, role: u.role, branch: u.branch, action: 'set_flag', entity: 'flag', entityId: module, detail: { enabled: !!enabled } });
      return { module, enabled: !!enabled };
    },
    // Inventory transaction service: the single entry for warehouse stock changes.
    async postMove(u, body, key) { inBranch(u);
      const type = body.type;
      guard(u, PERM_FOR_TYPE[type] || 'stock.move');
      if (type === 'sale' || type === 'opening' || type === 'cancel' || type === 'reversal') throw new WmsError('WMS_BAD_TYPE', type + ' moves are not posted through the warehouse API', 422);
      if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header so a retry cannot post twice', 400);
      if (typeof body.product !== 'string' || typeof body.loc !== 'string' || typeof body.qty !== 'number' || !isFinite(body.qty)) throw new WmsError('WMS_BAD_REQUEST', 'product, loc (text) and qty (number) are required', 400);
      if (body.allowNegative) throw new WmsError('WMS_BAD_REQUEST', 'Negative stock cannot be allowed over the API', 400);
      return audited(u, 'post_move', 'move', () => repo.postMove({ key: u.id + ':' + key, actor: u.id, role: u.role, branch: u.branch, product: body.product, loc: body.loc, qty: body.qty,
        type, ref: String(body.ref || '').slice(0, 80), cost: +body.cost || 0, lot: String(body.lot || '').slice(0, 40), allowNegative: false }), { product: body.product, loc: body.loc, qty: body.qty, type });
    },
    // Warehouse and location management
    async locations(u) { inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return repo.locations(u.branch); },
    async locationByCode(u, code) { inBranch(u);
      if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403);
      const l = await repo.locationByBarcode(u.branch, String(code || '').slice(0, 80)); if (!l) throw new WmsError('WMS_NO_LOCATION', 'No location matches that code', 404); return l;
    },
    async locationSave(u, id, body) { inBranch(u);
      guard(u, 'settings.edit');
      const data = {}; for (const k of ['name', 'type', 'parentId', 'capacity', 'barcode', 'pickSeq']) if (k in body) data[k] = body[k];
      return audited(u, id ? 'location_update' : 'location_create', 'location', () => repo.locationSave(u, id, data), { id });
    },
    async locationBlock(u, id, body) { inBranch(u);
      guard(u, 'putaway.edit');
      const blocked = body.blocked === true;
      return audited(u, 'location_block', 'location', () => repo.locationSave(u, id, { status: blocked ? 'blocked' : 'active', blockReason: blocked ? String(body.reason || '').slice(0, 120) : '' }), { id, blocked });
    },
    async locationRetire(u, id) { inBranch(u); guard(u, 'settings.edit'); return audited(u, 'location_retire', 'location', () => repo.locationRetire(u, id), { id }); },
    // Inbound
    async dockSave(u, id, body) { inBranch(u); guard(u, 'po.receive'); return audited(u, 'dock_save', 'dock', () => repo.dockSave(u, id, body.name, body.active), { id }); },
    async docks(u) { inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return repo.docks(u.branch); },
    async asnCreate(u, body) { inBranch(u); guard(u, 'po.create'); return audited(u, 'asn_create', 'asn', () => repo.asnCreate(u, body), { po: body.po }); },
    async asnSchedule(u, id, body) { inBranch(u); guard(u, 'po.receive'); return audited(u, 'asn_schedule', 'asn', () => repo.asnSchedule(u, id, body.dock, body.start, body.end), { id }); },
    async asnStatus(u, id, status) { inBranch(u); guard(u, 'po.receive'); return audited(u, 'asn_' + status, 'asn', () => repo.asnStatus(u, id, status), { id }); },
    async asnList(u, status) { inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return repo.asnList(u.branch, status); },
    async asnGet(u, id) { inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); const a = await repo.asnGet(u.branch, id); if (!a) throw new WmsError('WMS_NOT_FOUND', 'No such notice', 404); return a; },
    async openOrders(u) {
      inBranch(u); guard(u, 'po.receive'); const os = await repo.openOrders(u.branch);
      const names = new Map((await repo.productNames([...new Set(os.flatMap((o) => (o.lines || []).map((l) => l.p)))])).map((p) => [p.id, p]));
      return os.map((o) => ({ ...o, items: (o.lines || []).map((l, i) => ({ line: i, p: l.p, name: (names.get(l.p) || {}).name || '?', sku: (names.get(l.p) || {}).sku || '', track: (names.get(l.p) || {}).track || '', qc: !!(names.get(l.p) || {}).qc, q: l.q, rec: l.rec || 0 })) }));
    },
    async receive(u, body, key) {
      inBranch(u); guard(u, 'po.receive');
      if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header so a retry cannot receive twice', 400);
      if (typeof body.po !== 'string' || !Array.isArray(body.lines)) throw new WmsError('WMS_BAD_REQUEST', 'po (text) and lines (list) are required', 400);
      return audited(u, 'receive', 'grn', () => repo.receive(u, u.id + ':' + key, body), { po: body.po });
    },
    async putawaySuggest(u, product, qty) { inBranch(u); guard(u, 'putaway.edit'); return { product, loc: await repo.putawaySuggest(u.branch, product, +qty || 1) }; },
    async waiting(u) { inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return repo.waiting(u.branch); },
    async putaway(u, body, key) {
      inBranch(u); guard(u, 'putaway.edit');
      if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      if (typeof body.product !== 'string' || typeof body.to !== 'string' || typeof body.qty !== 'number') throw new WmsError('WMS_BAD_REQUEST', 'product, to (text) and qty (number) are required', 400);
      return audited(u, 'putaway', 'move', () => repo.putaway(u, u.id + ':' + key, body), { product: body.product, to: body.to, qty: body.qty });
    },
    // Packing
    async packOrders(u) { inBranch(u); guard(u, 'do.pick'); return repo.packOrders(u.branch); },
    async packItems(u, doId) { inBranch(u); guard(u, 'do.pick'); return repo.packItems(u.branch, doId); },
    async packAdd(u, body, key) { inBranch(u); guard(u, 'do.pick'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      if (typeof body.do !== 'string' || typeof body.product !== 'string' || typeof body.qty !== 'number') throw new WmsError('WMS_BAD_REQUEST', 'do, product (text) and qty (number) are required', 400);
      return audited(u, 'pack_add', 'package', () => repo.packAdd(u, u.id + ':' + key, body), { do: body.do }); },
    async packRemove(u, body) { inBranch(u); guard(u, 'do.pick'); return audited(u, 'pack_remove', 'package', () => repo.packRemove(u, body), { package: body.package }); },
    async packClose(u, body) { inBranch(u); guard(u, 'do.pick'); if (body.weight != null && typeof body.weight !== 'number') throw new WmsError('WMS_BAD_REQUEST', 'weight must be a number', 400);
      return audited(u, 'pack_close', 'package', () => repo.packClose(u, body), { package: body.package }); },
    async packCancel(u, body) { inBranch(u); guard(u, 'do.pick'); return audited(u, 'pack_cancel', 'package', () => repo.packCancel(u, body.package), { package: body.package }); },
    async packages(u, doId) { inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return repo.packages(u.branch, doId); },
    async packageGet(u, id) { inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); const k = await repo.packageGet(u.branch, id); if (!k) throw new WmsError('WMS_NOT_FOUND', 'No such package', 404); return k; },
    // Shipments and dispatch
    async shipmentCreate(u, body) { inBranch(u); guard(u, 'do.load'); return audited(u, 'shipment_create', 'shipment', () => repo.shipmentCreate(u, body), {}); },
    async shipmentAdd(u, id, body) { inBranch(u); guard(u, 'do.load'); return audited(u, 'shipment_add', 'shipment', () => repo.shipmentAdd(u, id, body.package), { id }); },
    async shipmentRemove(u, id, body) { inBranch(u); guard(u, 'do.load'); return audited(u, 'shipment_remove', 'shipment', () => repo.shipmentRemove(u, id, body.package), { id }); },
    async shipmentDispatch(u, id, key) { inBranch(u); guard(u, 'do.load'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      return audited(u, 'dispatch', 'shipment', () => repo.shipmentDispatch(u, u.id + ':' + key, id), { id }); },
    async shipments(u, status) { inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return repo.shipments(u.branch, status); },
    async shipmentGet(u, id) { inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); const k = await repo.shipmentGet(u.branch, id); if (!k) throw new WmsError('WMS_NOT_FOUND', 'No such shipment', 404); return k; },
    async podOrders(u) { inBranch(u); guard(u, 'do.deliver'); return repo.podOrders(u.branch); },
    async podRecord(u, body) { inBranch(u); guard(u, 'do.deliver'); if (typeof body.do !== 'string' || typeof body.receiver !== 'string') throw new WmsError('WMS_BAD_REQUEST', 'do and receiver (text) are required', 400);
      return audited(u, 'pod', 'do', () => repo.podRecord(u, body), { do: body.do }); },
    async stock(u, query) { inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return repo.onHand(u.branch, query); },
    async reconcile(u) { inBranch(u); guard(u, 'stock.adjust'); const d = await repo.reconcile(u.branch); return { ok: d.length === 0, differences: d }; },
    async audit(u, limit) { if (u.role !== 'admin' && u.role !== 'manager') throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return repo.auditList(limit); },
    scan: async (u, code) => { if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); return classify(code); },
    // Resolve a scan to a product (with units per scan, lot, expiry) or a location. `expect` ('product' or 'location') only decides which wins when a code matches both.
    async resolve(u, body) {
      inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403);
      const code = String(body.code == null ? '' : body.code).trim().slice(0, 200), expect = body.expect;
      const c = classify(code); let out;
      if (c.kind === 'empty') out = { kind: 'empty' };
      else if (c.kind === 'invalid') out = { kind: 'invalid', error: c.error };
      else {
        const cand = new Set(); const add = (x) => { if (x) cand.add(x); };
        if (c.kind === 'gs1') { add(c.gtin); add(c.gtin.replace(/^0+/, '')); add(c.gtin.slice(1)); } else { add(code); if (/^\d+$/.test(code)) add(code.replace(/^0+/, '')); }
        const prods = c.kind === 'gs1' && !c.gtin ? [] : await repo.productsByCode([...cand]);
        const loc = c.kind === 'gs1' ? null : await repo.locationByBarcode(u.branch, code);
        const pkg = !prods.length && !loc && c.kind === 'text' ? await repo.packageByNo(u.branch, code) : null;
        if (c.kind === 'gs1' && c.sscc && !c.gtin) out = { kind: 'sscc', sscc: c.sscc };
        else if (loc && (!prods.length || expect === 'location')) out = { kind: 'location', location: { id: loc.id, name: loc.name, type: loc.type, status: loc.status || 'active' } };
        else if (prods.length === 1) { const p = prods[0]; out = { kind: 'product', product: { id: p.id, name: p.name, sku: p.sku, track: p.track }, units: p.units, via: p.via };
          if (c.kind === 'gs1') { out.lot = c.lot; out.expiry = c.expiry; if (c.qty) out.units = c.qty; } }
        else if (pkg) out = { kind: 'package', package: { id: pkg.id, no: pkg.no, status: pkg.status, do_no: pkg.do_no } };
        else if (prods.length > 1) out = { kind: 'ambiguous', candidates: prods.slice(0, 5).map((p) => ({ id: p.id, name: p.name, sku: p.sku })) };
        else out = { kind: 'unknown' };
      }
      try { await repo.scanLog({ device: body.device, user: u.id, branch: u.branch, code, kind: out.kind, ok: ['product', 'location', 'sscc'].includes(out.kind) }); } catch {}
      return out;
    },
    // Replay a queue from a phone. Every item carries its own id (used as the idempotency key), so sending the same queue twice changes nothing.
    async batch(u, body) {
      inBranch(u);
      if (!Array.isArray(body.items) || !body.items.length || body.items.length > 50) throw new WmsError('WMS_BAD_REQUEST', 'Send 1 to 50 items', 400);
      const ops = { receive: (it) => this.receive(u, it.body || {}, it.id), putaway: (it) => this.putaway(u, it.body || {}, it.id), move: (it) => this.putaway(u, it.body || {}, it.id), pick: (it) => this.pickConfirm(u, it.body || {}, it.id), pod: (it) => this.podRecord(u, it.body || {}), repl: (it) => this.replConfirm(u, it.body || {}, it.id), count: (it) => this.countSubmit(u, it.body || {}, it.id) };
      const out = []; let ok = 0, failed = 0;
      for (const it of body.items) {
        if (!it || typeof it.id !== 'string' || !/^[\w.:-]{8,80}$/.test(it.id) || !ops[it.op]) { out.push({ id: it && it.id, ok: false, status: 400, code: 'WMS_BAD_REQUEST', error: 'Item needs an id (8-80 letters/digits) and op receive, putaway, move or pick' }); failed++; continue; }
        try { out.push({ id: it.id, ok: true, result: await ops[it.op](it) }); ok++; }
        catch (e) { const x = fromDb(e); if (!(x instanceof WmsError)) { out.push({ id: it.id, ok: false, status: 500, code: 'WMS_INTERNAL', error: 'Server error' }); } else out.push({ id: it.id, ok: false, status: x.status, code: x.code, error: x.message }); failed++; }
      }
      try { await repo.deviceSeen({ id: String(body.device || 'unknown').slice(0, 60), branch: u.branch, user: u.id, name: body.deviceName, ok, failed }); } catch {}
      return { results: out, ok, failed };
    },
    async available(u, product) {     // on hand everywhere, held for draft orders, and free to promise (storage bins only, expired lots left out)
      inBranch(u); if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403);
      const rows = await repo.onHand(u.branch, { product }); const f = await repo.freeStock(u.branch, product);
      return { product, on_hand: rows.reduce((a, r) => a + r.qty, 0), reserved: f.held, available: f.free, rows };
    },
    // Reservation and picking
    async pickOrders(u) { inBranch(u); guard(u, 'do.pick'); return repo.pickOrders(u.branch); },
    async reserve(u, body, key) { inBranch(u); guard(u, 'do.pick'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      if (typeof body.do !== 'string') throw new WmsError('WMS_BAD_REQUEST', 'do (text) is required', 400);
      return audited(u, 'reserve', 'do', () => repo.reserve(u, u.id + ':' + key, body.do), { do: body.do }); },
    async waveCreate(u, body, key) { inBranch(u); guard(u, 'do.pick'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      if (!Array.isArray(body.dos) || body.dos.some((x) => typeof x !== 'string')) throw new WmsError('WMS_BAD_REQUEST', 'dos (list of order ids) is required', 400);
      return audited(u, 'wave_create', 'wave', () => repo.waveCreate(u, u.id + ':' + key, body.dos), { n: body.dos.length }); },
    async release(u, body) { inBranch(u); guard(u, 'do.pick'); if (typeof body.do !== 'string') throw new WmsError('WMS_BAD_REQUEST', 'do (text) is required', 400);
      return audited(u, 'release', 'do', () => repo.release(u, body.do), { do: body.do }); },
    async waves(u) { inBranch(u); guard(u, 'do.pick'); return repo.waves(u.branch); },
    async pickList(u, q) {
      inBranch(u); guard(u, 'do.pick');
      const rows = await repo.pickList(u.branch, { doId: q.do, waveId: q.wave });
      return rows.sort((a, b) => String(a.loc_name).localeCompare(String(b.loc_name), undefined, { numeric: true }) || String(a.pname).localeCompare(String(b.pname)));
    },
    async pickConfirm(u, body, key) {
      inBranch(u); guard(u, 'do.pick'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      if (typeof body.reservation !== 'string' || typeof body.loc !== 'string' || typeof body.qty !== 'number' || !isFinite(body.qty)) throw new WmsError('WMS_BAD_REQUEST', 'reservation, loc (text) and qty (number) are required', 400);
      return audited(u, 'pick', 'reservation', () => repo.pickConfirm(u, u.id + ':' + key, body), { reservation: body.reservation, qty: body.qty });
    },
    // Cross-dock and replenishment
    async xdockPlan(u) { inBranch(u); guard(u, 'do.pick'); return repo.xdockPlan(u.branch); },
    async xdockApply(u, body, key) { inBranch(u); guard(u, 'do.pick'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      const items = Array.isArray(body.items) ? body.items : [body];
      if (!items.length || items.some((x) => !x || typeof x.do !== 'string' || typeof x.product !== 'string')) throw new WmsError('WMS_BAD_REQUEST', 'do and product (text) are required', 400);
      const out = [];
      for (const [i, it] of items.entries()) out.push(await audited(u, 'xdock', 'do', () => repo.xdockApply(u, u.id + ':' + key + ':' + i, it.do, it.product), { do: it.do, product: it.product }));
      return items.length === 1 && !Array.isArray(body.items) ? out[0] : { applied: out }; },
    async replRules(u) { inBranch(u); guard(u, 'putaway.edit'); return repo.replRules(u.branch); },
    async replRuleSave(u, id, b) { inBranch(u); guard(u, 'putaway.edit');
      if (typeof b.product !== 'string' || typeof b.loc !== 'string' || typeof b.min !== 'number' || typeof b.max !== 'number') throw new WmsError('WMS_BAD_REQUEST', 'product, loc (text), min and max (numbers) are required', 400);
      return audited(u, 'repl_rule_save', 'rule', () => repo.replRuleSave(u, id, b), { product: b.product, loc: b.loc }); },
    async replGenerate(u) { inBranch(u); guard(u, 'putaway.edit'); return repo.replGenerate(u); },
    async replTasks(u, status) { inBranch(u); guard(u, 'putaway.edit'); return repo.replTasks(u.branch, status); },
    async replConfirm(u, body, key) { inBranch(u); guard(u, 'putaway.edit'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      if (typeof body.task !== 'string' || typeof body.from !== 'string' || typeof body.to !== 'string' || typeof body.qty !== 'number' || !isFinite(body.qty)) throw new WmsError('WMS_BAD_REQUEST', 'task, from, to (text) and qty (number) are required', 400);
      return audited(u, 'repl_confirm', 'task', () => repo.replConfirm(u, u.id + ':' + key, body), { task: body.task, qty: body.qty }); },
    async replCancel(u, body) { inBranch(u); guard(u, 'putaway.edit'); if (typeof body.task !== 'string') throw new WmsError('WMS_BAD_REQUEST', 'task (text) is required', 400);
      return audited(u, 'repl_cancel', 'task', () => repo.replCancel(u, body.task), { task: body.task }); },
    // Counting, returns, quality
    async counts(u, status) { inBranch(u); guard(u, 'stock.move'); return repo.counts(u.branch, status); },
    async countCreate(u, body, key) { inBranch(u); guard(u, 'stock.adjust'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      if (!Array.isArray(body.locs) || body.locs.some((x) => typeof x !== 'string')) throw new WmsError('WMS_BAD_REQUEST', 'locs (list of bin ids) is required', 400);
      return audited(u, 'count_create', 'count', () => repo.countCreate(u, u.id + ':' + key, body.locs, body.blind !== false), { bins: body.locs.length }); },
    async countGet(u, id) { inBranch(u); guard(u, 'stock.move'); const c = await repo.countBlind(u.branch, id); if (!c) throw new WmsError('WMS_NO_COUNT', 'That count does not exist', 404);
      return repo.countGet(u.branch, id, c.blind && (c.status === 'open' || !approver(u))); },
    async countSubmit(u, body, key) { inBranch(u); guard(u, 'stock.move'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      if (typeof body.count !== 'string' || typeof body.loc !== 'string' || typeof body.product !== 'string' || typeof body.qty !== 'number' || !isFinite(body.qty)) throw new WmsError('WMS_BAD_REQUEST', 'count, loc, product (text) and qty (number) are required', 400);
      return audited(u, 'count_submit', 'count', () => repo.countSubmit(u, u.id + ':' + key, body), { count: body.count, qty: body.qty }); },
    async countClose(u, id) { inBranch(u); guard(u, 'stock.move'); return audited(u, 'count_close', 'count', () => repo.countClose(u, id), { id }); },
    async countRecount(u, id, body) { inBranch(u); mustApprove(u); if (!Array.isArray(body.lines) || body.lines.some((x) => typeof x !== 'string')) throw new WmsError('WMS_BAD_REQUEST', 'lines (list of line ids) is required', 400);
      return audited(u, 'count_recount', 'count', () => repo.countRecount(u, id, body.lines), { id }); },
    async countPost(u, id, body, key) { inBranch(u); mustApprove(u); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      return audited(u, 'count_post', 'count', () => repo.countPost(u, u.id + ':' + key, id, body.reason || ''), { id }); },
    async countCancel(u, id) { inBranch(u); mustApprove(u); return audited(u, 'count_cancel', 'count', () => repo.countCancel(u, id), { id }); },
    async returnReceive(u, body, key) { inBranch(u); guard(u, 'stock.move'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      if (typeof body.product !== 'string' || typeof body.qty !== 'number' || !isFinite(body.qty) || typeof body.reason !== 'string' || typeof body.disposition !== 'string') throw new WmsError('WMS_BAD_REQUEST', 'product, qty, reason and disposition are required', 400);
      return audited(u, 'return', 'return', () => repo.returnReceive(u, u.id + ':' + key, body), { product: body.product, qty: body.qty }); },
    async returns(u) { inBranch(u); guard(u, 'stock.move'); return repo.returns(u.branch); },
    async qualityHold(u, body, key) { inBranch(u); guard(u, 'stock.move'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      if (typeof body.product !== 'string' || typeof body.from !== 'string' || typeof body.qty !== 'number' || !isFinite(body.qty) || typeof body.reason !== 'string') throw new WmsError('WMS_BAD_REQUEST', 'product, from, qty and reason are required', 400);
      return audited(u, 'quality_hold', 'product', () => repo.qualityHold(u, u.id + ':' + key, body), { product: body.product, qty: body.qty }); },
    async qualityDecide(u, body, key) { inBranch(u); guard(u, 'stock.move'); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      if (typeof body.product !== 'string' || typeof body.qty !== 'number' || !isFinite(body.qty) || typeof body.decision !== 'string') throw new WmsError('WMS_BAD_REQUEST', 'product, qty and decision are required', 400);
      if (body.decision !== 'release') mustApprove(u);
      return audited(u, 'quality_decide', 'product', () => repo.qualityDecide(u, u.id + ':' + key, body), { product: body.product, qty: body.qty, decision: body.decision }); },
    async qualityHeld(u) { inBranch(u); guard(u, 'stock.move'); return repo.qualityHeld(u.branch); },
    // Command centre and rule-based assistants
    async command(u) { inBranch(u); guard(u, 'stock.move'); return repo.command(u.branch); },
    async agents(u) { inBranch(u); guard(u, 'stock.move'); const set = await repo.agentSettings(u.branch);
      return AGENTS.map((a) => { const s = set.find((x) => x.agent === a); return { agent: a, level: s ? s.level : 'observe', threshold: s ? s.threshold : 50000, may_act: a === 'replenish' || a === 'xdock' }; }); },
    async agentLevel(u, body) { inBranch(u); mustApprove(u); if (!AGENTS.includes(body.agent) || typeof body.level !== 'string') throw new WmsError('WMS_BAD_REQUEST', 'agent and level are required', 400);
      return audited(u, 'agent_level', 'agent', () => repo.agentLevelSave(u, body), { agent: body.agent, level: body.level }); },
    async agentRun(u, body) { inBranch(u); guard(u, 'stock.adjust'); if (body.agent && !AGENTS.includes(body.agent)) throw new WmsError('WMS_NOT_FOUND', 'No such assistant', 404);
      return audited(u, 'agents_run', 'branch', () => repo.agentRun(u, body.agent), { agent: body.agent || 'all' }); },
    async findings(u, q) { inBranch(u); guard(u, 'stock.move'); return repo.findings(u.branch, q.status || 'open', q.agent); },
    async findingDismiss(u, id, body) { inBranch(u); guard(u, 'stock.adjust'); return audited(u, 'finding_dismiss', 'finding', () => repo.findingResolve(u, id, 'dismissed', String(body.note || '').slice(0, 200)), { id }); },
    // Accepting runs the suggested action through the same services as a person would, with the accepting person's own role and permissions.
    async findingAccept(u, id, key) { inBranch(u); if (!key) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header', 400);
      const f = await repo.finding(u.branch, id); if (!f) throw new WmsError('WMS_NOT_FOUND', 'That finding does not exist', 404);
      if (f.status !== 'open') throw new WmsError('WMS_TASK_STATE', 'This finding is already ' + f.status, 409);
      const a = f.action; if (!a || !a.kind) throw new WmsError('WMS_AGENT_LEVEL', 'This finding has no action to accept. Handle it by hand, then dismiss it.', 409);
      const lvl = await repo.agentLevel(u.branch, f.agent); if (lvl !== 'suggest' && lvl !== 'auto') throw new WmsError('WMS_AGENT_LEVEL', 'This assistant is set to ' + lvl + '. Set it to suggest to accept its actions.', 409);
      const k = key + ':' + id; let res;
      if (a.kind === 'replen') res = await this.replGenerate(u);
      else if (a.kind === 'xdock') res = await this.xdockApply(u, { do: a.do, product: a.product }, k);
      else if (a.kind === 'hold') res = await this.qualityHold(u, { product: a.product, lot: a.lot, from: a.from, qty: a.qty, reason: a.reason || 'Assistant suggestion' }, k);
      else if (a.kind === 'count') res = await this.countCreate(u, { locs: a.locs, blind: true }, k);
      else throw new WmsError('WMS_AGENT_LEVEL', 'Unknown action', 409);
      await repo.findingResolve(u, id, 'done', 'accepted: ' + a.kind);
      return { id, status: 'done', result: res };
    },
    async opsStatus(u) { inBranch(u); mustApprove(u); const [st, rec] = await Promise.all([repo.opsStatus(u.branch), repo.reconcile(u.branch)]);
      const problems = []; if (st.stuck_requests > 0) problems.push(st.stuck_requests + ' request(s) stuck for over 5 minutes'); if (rec.length) problems.push(rec.length + ' stock difference(s) between the ledger and the view'); if (st.urgent_findings) problems.push(st.urgent_findings + ' urgent finding(s)');
      return { ...st, ledger_ok: rec.length === 0, healthy: problems.length === 0, problems }; },
  };
}
