// Rules for migration 010 features: who may do what, input checks, audit of failures. No SQL here.
import { WmsError, fromDb } from './errors.js';
import { can, canRead } from './permissions.js';
import { code128, gs1Numeric, svg, zpl } from './code128.js';
import { lookup } from 'node:dns/promises';
import net from 'node:net';

// Webhook safety: https only, and never a private, loopback or link-local address (checked when the address is saved and again just before sending).
export function privateAddress(ip) {
  if (net.isIPv6(ip)) { const l = ip.toLowerCase(); return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l.startsWith('::ffff:') && privateAddress(l.slice(7)); }
  const p = ip.split('.').map(Number); if (p.length !== 4 || p.some((x) => !(x >= 0 && x <= 255))) return true;
  return p[0] === 10 || p[0] === 127 || p[0] === 0 || (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127) || p[0] >= 224;
}
export function webhookHostOk(urlText) {
  let u; try { u = new URL(urlText); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const h = u.hostname.replace(/^\[|\]$/g, ''); if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return false;
  return net.isIP(h) ? !privateAddress(h) : h.includes('.');
}

export function makeGapsServices(repo, { resolve = lookup, fetchImpl = globalThis.fetch, signer } = {}) {
  const inBranch = (u) => { if (!u.branch || u.branch === 'ALL') throw new WmsError('WMS_BRANCH_REQUIRED', 'Choose a branch (send the x-branch header)', 400); };
  const approver = (u) => u.role === 'admin' || u.role === 'manager';
  const mustApprove = (u) => { if (!approver(u)) throw new WmsError('WMS_FORBIDDEN', 'Only a manager or administrator can do this', 403); };
  const guard = (u, perm) => { if (!can(u.role, perm)) throw new WmsError('WMS_FORBIDDEN', 'Your role (' + u.role + ') is not allowed to do this', 403); };
  const read = (u) => { if (!canRead(u.role)) throw new WmsError('WMS_FORBIDDEN', 'Not allowed', 403); };
  const needKey = (k) => { if (!k) throw new WmsError('WMS_NO_KEY', 'Send an Idempotency-Key header so a retry cannot post twice', 400); };
  const text = (v, n, what) => { if (typeof v !== 'string' || !v.length || v.length > n) throw new WmsError('WMS_BAD_REQUEST', what + ' is required (text, at most ' + n + ' characters)', 400); return v; };
  async function audited(u, action, entity, fn, detail) {
    try { return await fn(); } catch (e) { const x = fromDb(e); try { await repo.audit({ actor: u.id, role: u.role, branch: u.branch, action, entity, ok: false, detail: { ...detail, error: x.message, code: x.code } }); } catch { /* audit is best effort on failure paths */ } throw x; }
  }
  const svc = {
    // inspections
    async inspections(u, status) { inBranch(u); read(u); return repo.inspections(u.branch, status || null); },
    async inspectDecide(u, body, key) { inBranch(u); mustApprove(u); needKey(key); text(body.inspection, 80, 'inspection');
      if (typeof body.accept !== 'number' || !isFinite(body.accept)) throw new WmsError('WMS_BAD_REQUEST', 'accept (number) is required', 400);
      return audited(u, 'inspect', 'qc', () => repo.inspectDecide(u, u.id + ':' + key, body), { inspection: body.inspection }); },
    // pallets
    async palletCreate(u) { inBranch(u); guard(u, 'do.load'); return audited(u, 'pallet_create', 'pallet', () => repo.palletCreate(u), {}); },
    async palletAdd(u, id, b) { inBranch(u); guard(u, 'do.load'); text(b.package, 80, 'package'); return audited(u, 'pallet_add', 'pallet', () => repo.palletAdd(u, id, b.package), { id }); },
    async palletRemove(u, id, b) { inBranch(u); guard(u, 'do.load'); text(b.package, 80, 'package'); return audited(u, 'pallet_remove', 'pallet', () => repo.palletRemove(u, id, b.package), { id }); },
    async palletClose(u, id, b) { inBranch(u); guard(u, 'do.load'); if (b.weight != null && (typeof b.weight !== 'number' || !isFinite(b.weight))) throw new WmsError('WMS_BAD_REQUEST', 'weight must be a number', 400);
      return audited(u, 'pallet_close', 'pallet', () => repo.palletClose(u, id, b.weight), { id }); },
    async palletCancel(u, id) { inBranch(u); guard(u, 'do.load'); return audited(u, 'pallet_cancel', 'pallet', () => repo.palletCancel(u, id), { id }); },
    async pallets(u, status) { inBranch(u); read(u); return repo.pallets(u.branch, status || null); },
    async palletGet(u, id) { inBranch(u); read(u); const p = await repo.palletGet(u.branch, id); if (!p) { const r = await repo.palletReceived(u.branch, id); if (r) return { received: r }; throw new WmsError('WMS_NOT_FOUND', 'No pallet with that number', 404); } return p; },
    async shipmentAddPallet(u, id, b) { inBranch(u); guard(u, 'do.load'); text(b.pallet, 80, 'pallet'); return audited(u, 'shipment_add_pallet', 'shipment', () => repo.shipmentAddPallet(u, id, b.pallet), { id }); },
    async shipmentRemovePallet(u, id, b) { inBranch(u); guard(u, 'do.load'); text(b.pallet, 80, 'pallet'); return audited(u, 'shipment_remove_pallet', 'shipment', () => repo.shipmentRemovePallet(u, id, b.pallet), { id }); },
    // carriers
    async carriers(u) { read(u); return repo.carriers(); },
    async carrierSave(u, b) { mustApprove(u); text(b.code, 20, 'code'); text(b.name, 80, 'name'); text(b.trackingUrl, 300, 'trackingUrl');
      return audited(u, 'carrier_save', 'carrier', () => repo.carrierSave(u, { ...b, code: String(b.code).toUpperCase() }), { code: b.code }); },
    async shipmentTrack(u, id, b) { inBranch(u); guard(u, 'do.load'); text(b.carrier, 20, 'carrier'); text(b.tracking, 40, 'tracking');
      return audited(u, 'shipment_track', 'shipment', () => repo.shipmentTrack(u, id, b.carrier, b.tracking), { id }); },
    async shipmentTracking(u, id) { inBranch(u); read(u); const t = await repo.shipmentTracking(u.branch, id); if (!t) throw new WmsError('WMS_NOT_FOUND', 'No such shipment', 404); return t; },
    // alerts
    async alertRule(u) { inBranch(u); read(u); return (await repo.alertRule(u.branch)) || { min_severity: 'high', enabled: false, webhook_set: false }; },
    async alertRuleSave(u, b) { inBranch(u); mustApprove(u);
      if (b.webhookUrl != null && b.webhookUrl !== '' && !webhookHostOk(String(b.webhookUrl))) throw new WmsError('WMS_BAD_INPUT', 'The webhook address must be a public https address (no sign-in details, no local or private addresses)', 422);
      return audited(u, 'alert_rule', 'alert_rule', () => repo.alertRuleSave(u, { ...b, webhookUrl: b.webhookUrl || null }), {}); },
    async alerts(u, open) { inBranch(u); read(u); return repo.alerts(u.branch, open === '1' || open === true); },
    async alertAck(u, id) { inBranch(u); guard(u, 'stock.move'); return audited(u, 'alert_ack', 'alert', () => repo.alertAck(u, id), { id }); },
    // Called by the scheduler for one branch: collect new alerts, then deliver to the webhook if there is one.
    async alertCycle(branch) {
      const created = await repo.alertCollect(branch); let sent = 0, failed = 0;
      for (const a of await repo.alertsToDeliver(branch)) {
        try {
          if (!webhookHostOk(a.webhook_url)) throw new Error('address not allowed');
          const host = new URL(a.webhook_url).hostname.replace(/^\[|\]$/g, '');
          if (!net.isIP(host)) { const addrs = await resolve(host, { all: true }); if (!addrs.length || addrs.some((x) => privateAddress(x.address))) throw new Error('address resolves to a private network'); }
          const body = JSON.stringify({ id: a.id, branch, severity: a.severity, title: a.title, at: a.created_at });
          const headers = { 'content-type': 'application/json' }; if (signer) headers['x-aso-signature'] = signer(body);
          const r = await fetchImpl(a.webhook_url, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(5000) });
          if (!(r.status >= 200 && r.status < 300)) throw new Error('the receiver answered ' + r.status);
          await repo.alertDelivered(a.id, null); sent++;
        } catch (e) { await repo.alertDelivered(a.id, String(e.message).slice(0, 150)); failed++; }
      }
      return { created, sent, failed };
    },
    // credit notes
    async creditNotes(u, status) { inBranch(u); read(u); return repo.creditNotes(u.branch, status || null); },
    async creditDecide(u, body, key) { inBranch(u); mustApprove(u); needKey(key); text(body.id, 80, 'id');
      if (body.decision !== 'approve' && body.decision !== 'reject') throw new WmsError('WMS_BAD_REQUEST', 'decision must be approve or reject', 400);
      return audited(u, 'credit_' + body.decision, 'credit_note', () => repo.creditDecide(u, u.id + ':' + key, body), { id: body.id }); },
    // labels
    async label(u, kind, id, format) {
      inBranch(u); read(u);
      if (!['location', 'product', 'pallet', 'package'].includes(kind)) throw new WmsError('WMS_BAD_REQUEST', 'kind must be location, product, pallet or package', 400);
      const s = await repo.labelSource(u.branch, kind, id); if (!s) throw new WmsError('WMS_NOT_FOUND', 'Nothing to print a label for', 404);
      let spec;
      if (kind === 'location') spec = { title: s.name, lines: ['Location (' + s.type + ')'], code: s.code, human: s.code };
      else if (kind === 'product') spec = { title: s.name, lines: [s.sku ? 'SKU ' + s.sku : ''], code: s.code, human: s.code };
      else if (kind === 'pallet') spec = { title: 'PALLET', lines: ['Status: ' + s.status], gs1: '00' + s.sscc, human: '(00) ' + s.sscc };
      else spec = { title: s.no, lines: [s.do_no ? 'Order ' + s.do_no : '', s.weight ? s.weight + ' kg' : ''], code: s.no, human: s.no };
      const mods = spec.gs1 ? gs1Numeric(spec.gs1) : code128(spec.code);
      const out = { kind, id: s.id, text: [spec.title, ...spec.lines.filter(Boolean)], code: spec.gs1 ? spec.gs1 : spec.code, human: spec.human };
      if (format === 'zpl') out.zpl = zpl(spec); else if (format === 'svg') out.svg = svg(mods, { text: spec.human, title: spec.title }); else { out.zpl = zpl(spec); out.svg = svg(mods, { text: spec.human, title: spec.title }); }
      return out;
    },
  };
  return svc;
}
